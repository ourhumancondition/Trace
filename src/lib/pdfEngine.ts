import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type {
  HighlightBox,
  PageIndex,
  TextItemBox,
  VectorSegment,
} from '../types/schematic';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

export type LoadedPdf = PDFDocumentProxy;
export type ActiveRenderTask = ReturnType<PDFPageProxy['render']>;

export async function loadPdfDocument(data: ArrayBuffer): Promise<LoadedPdf> {
  // Always clone so PDF.js worker transfer does not detach caller's buffer
  const copy = new Uint8Array(data.slice(0));
  const loadingTask = pdfjsLib.getDocument({ data: copy });
  return loadingTask.promise;
}

function multiplyMatrices(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMatrix(m: number[], x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

async function extractVectorSegments(
  page: PDFPageProxy,
  pageNum: number,
  viewport: pdfjsLib.PageViewport
): Promise<VectorSegment[]> {
  const segments: VectorSegment[] = [];
  const MAX_SEGMENTS = 3500;

  try {
    const opList = await page.getOperatorList();
    const OPS = pdfjsLib.OPS;

    let ctm = [1, 0, 0, 1, 0, 0];
    const stack: number[][] = [];
    let curX = 0;
    let curY = 0;
    let startX = 0;
    let startY = 0;

    const pushSeg = (x1: number, y1: number, x2: number, y2: number) => {
      if (segments.length >= MAX_SEGMENTS) return;
      const [px1, py1] = applyMatrix(ctm, x1, y1);
      const [px2, py2] = applyMatrix(ctm, x2, y2);
      const [vx1, vy1] = viewport.convertToViewportPoint(px1, py1);
      const [vx2, vy2] = viewport.convertToViewportPoint(px2, py2);

      const nx1 = vx1 / viewport.width;
      const ny1 = vy1 / viewport.height;
      const nx2 = vx2 / viewport.width;
      const ny2 = vy2 / viewport.height;

      const dx = nx2 - nx1;
      const dy = ny2 - ny1;
      const len = Math.hypot(dx, dy);

      // Ignore microscopic ticks and huge page-frame borders
      if (len < 0.004 || len > 0.92) return;
      if (
        nx1 < -0.02 ||
        nx1 > 1.02 ||
        ny1 < -0.02 ||
        ny1 > 1.02 ||
        nx2 < -0.02 ||
        nx2 > 1.02 ||
        ny2 < -0.02 ||
        ny2 > 1.02
      ) {
        return;
      }

      segments.push({
        page: pageNum,
        x1: Number(nx1.toFixed(4)),
        y1: Number(ny1.toFixed(4)),
        x2: Number(nx2.toFixed(4)),
        y2: Number(ny2.toFixed(4)),
      });
    };

    const processSubOp = (subOp: number, args: number[], idxRef: { i: number }) => {
      if (subOp === OPS.moveTo) {
        curX = args[idxRef.i++];
        curY = args[idxRef.i++];
        startX = curX;
        startY = curY;
      } else if (subOp === OPS.lineTo) {
        const nx = args[idxRef.i++];
        const ny = args[idxRef.i++];
        pushSeg(curX, curY, nx, ny);
        curX = nx;
        curY = ny;
      } else if (subOp === OPS.curveTo) {
        idxRef.i += 4;
        const nx = args[idxRef.i++];
        const ny = args[idxRef.i++];
        pushSeg(curX, curY, nx, ny);
        curX = nx;
        curY = ny;
      } else if (subOp === OPS.curveTo2 || subOp === OPS.curveTo3) {
        idxRef.i += 2;
        const nx = args[idxRef.i++];
        const ny = args[idxRef.i++];
        pushSeg(curX, curY, nx, ny);
        curX = nx;
        curY = ny;
      } else if (subOp === OPS.closePath) {
        pushSeg(curX, curY, startX, startY);
        curX = startX;
        curY = startY;
      } else if (subOp === OPS.rectangle) {
        const rx = args[idxRef.i++];
        const ry = args[idxRef.i++];
        const rw = args[idxRef.i++];
        const rh = args[idxRef.i++];
        const [p1x, p1y] = applyMatrix(ctm, rx, ry);
        const [p2x, p2y] = applyMatrix(ctm, rx + rw, ry + rh);
        const [v1x, v1y] = viewport.convertToViewportPoint(p1x, p1y);
        const [v2x, v2y] = viewport.convertToViewportPoint(p2x, p2y);
        const nw = Math.abs(v2x - v1x) / viewport.width;
        const nh = Math.abs(v2y - v1y) / viewport.height;
        if (nw < 0.004 && nh >= 0.008) {
          pushSeg(rx + rw / 2, ry, rx + rw / 2, ry + rh);
        } else if (nh < 0.004 && nw >= 0.008) {
          pushSeg(rx, ry + rh / 2, rx + rw, ry + rh / 2);
        }
      }
    };

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];
      if (fn === OPS.save) {
        stack.push([...ctm]);
      } else if (fn === OPS.restore) {
        const prev = stack.pop();
        if (prev) ctm = prev;
      } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
        ctm = multiplyMatrices(ctm, args as number[]);
      } else if (fn === OPS.constructPath && Array.isArray(args)) {
        const ops = args[0] as number[];
        const coords = args[1] as number[];
        if (Array.isArray(ops) && Array.isArray(coords)) {
          const idxRef = { i: 0 };
          for (let j = 0; j < ops.length; j++) {
            processSubOp(ops[j], coords, idxRef);
          }
        }
      } else if (
        fn === OPS.moveTo ||
        fn === OPS.lineTo ||
        fn === OPS.rectangle ||
        fn === OPS.closePath
      ) {
        const idxRef = { i: 0 };
        processSubOp(fn, (args as number[]) || [], idxRef);
      }
    }
  } catch (err) {
    console.warn(`Vector extraction skipped on page ${pageNum}:`, err);
  }

  return segments;
}

/**
 * Merges fragmented PDF glyph runs while keeping horizontal and vertical (90-deg EPLAN)
 * text items cleanly separated!
 */
function mergeAdjacentTextItems(items: TextItemBox[]): TextItemBox[] {
  if (items.length <= 1) return items;

  const horiz = items.filter((i) => i.orientation === 'horizontal');
  const vert = items.filter((i) => i.orientation === 'vertical');

  // 1. Merge horizontal items on the same baseline
  horiz.sort((a, b) => {
    const dy = Math.abs(a.y - b.y);
    const tol = Math.max(a.h, b.h) * 0.45;
    if (dy <= tol) return a.x - b.x;
    return a.y - b.y;
  });

  const mergedH: TextItemBox[] = [];
  for (const item of horiz) {
    const prev = mergedH[mergedH.length - 1];
    if (prev) {
      const sameLine = Math.abs(prev.y - item.y) <= Math.max(prev.h, item.h) * 0.45;
      const prevRight = prev.x + prev.w;
      const gap = item.x - prevRight;
      const charWidthEst = Math.max(prev.h * 0.55, 0.004);

      if (sameLine && gap >= -charWidthEst * 0.35 && gap <= charWidthEst * 0.55) {
        const joiner = gap > charWidthEst * 0.22 ? ' ' : '';
        prev.text = `${prev.text}${joiner}${item.text}`.trim();
        const newRight = Math.max(prevRight, item.x + item.w);
        const newBottom = Math.max(prev.y + prev.h, item.y + item.h);
        prev.y = Math.min(prev.y, item.y);
        prev.w = newRight - prev.x;
        prev.h = newBottom - prev.y;
        continue;
      }
    }
    mergedH.push({ ...item });
  }

  // 2. Merge vertical (90-degree rotated EPLAN wire/interruption) fragments along the same X column
  // In EPLAN, vertical text reads bottom-to-top (smaller pdfY -> larger pdfY, i.e. larger viewport y -> smaller viewport y)
  vert.sort((a, b) => {
    const dx = Math.abs(a.x - b.x);
    const tol = Math.max(a.w, b.w) * 0.5;
    if (dx <= tol) return b.y - a.y; // bottom-to-top reading order
    return a.x - b.x;
  });

  const mergedV: TextItemBox[] = [];
  for (const item of vert) {
    const prev = mergedV[mergedV.length - 1];
    if (prev) {
      const sameCol = Math.abs(prev.x - item.x) <= Math.max(prev.w, item.w) * 0.5;
      // Since prev is below item (reading upward), gap = prev.y - (item.y + item.h)
      const gap = prev.y - (item.y + item.h);
      const charAdvanceEst = Math.max(prev.w * 0.6, 0.004);

      if (sameCol && gap >= -charAdvanceEst * 0.35 && gap <= charAdvanceEst * 0.55) {
        const joiner = gap > charAdvanceEst * 0.22 ? ' ' : '';
        prev.text = `${prev.text}${joiner}${item.text}`.trim();
        const newTop = Math.min(prev.y, item.y);
        const newBottom = Math.max(prev.y + prev.h, item.y + item.h);
        const newLeft = Math.min(prev.x, item.x);
        const newRight = Math.max(prev.x + prev.w, item.x + item.w);
        prev.x = newLeft;
        prev.y = newTop;
        prev.w = newRight - newLeft;
        prev.h = newBottom - newTop;
        continue;
      }
    }
    mergedV.push({ ...item });
  }

  return [...mergedH, ...mergedV];
}

export async function indexPdfDocument(
  pdfDoc: LoadedPdf,
  onProgress?: (current: number, total: number) => void
): Promise<{ pages: PageIndex[]; isScannedPdf: boolean }> {
  const total = pdfDoc.numPages;
  const pages: PageIndex[] = [];
  let totalTextItems = 0;

  // For compact schematics (<= 16 pages), also extract vector wire paths.
  // For large multi-sheet EPLAN books (e.g. 144 pages), text + orientation + EPLAN topology is
  // instant (~2s) and keeps IndexedDB fast on Android phones!
  const shouldExtractVectors = total <= 16;

  for (let p = 1; p <= total; p++) {
    onProgress?.(p, total);
    const page = await pdfDoc.getPage(p);
    const viewport = page.getViewport({ scale: 1.0 });

    const textContent = await page.getTextContent();
    const rawItems: TextItemBox[] = [];

    for (let idx = 0; idx < textContent.items.length; idx++) {
      const raw = textContent.items[idx];
      if (!('str' in raw)) continue;
      const text = raw.str.trim();
      if (!text) continue;

      const tx = pdfjsLib.Util.transform(viewport.transform, raw.transform);
      const scaleX = Math.hypot(tx[0], tx[1]) || 8;
      const scaleY = Math.hypot(tx[2], tx[3]) || scaleX || 8;
      const angle = Math.atan2(tx[1], tx[0]);
      const isVertical = Math.abs(Math.sin(angle)) > 0.7;

      const advancePx = Math.max(
        raw.width ? raw.width * viewport.scale : text.length * scaleX * 0.55,
        6
      );

      let xPx: number;
      let yPx: number;
      let wPx: number;
      let hPx: number;

      if (isVertical) {
        // Rotated 90 deg CCW (standard EPLAN vertical wire/label text, reading bottom-to-top)
        const readsUp = tx[1] < 0;
        wPx = Math.max(scaleY * 1.15, 7);
        hPx = Math.max(advancePx, 8);
        xPx = readsUp ? tx[4] - wPx : tx[4];
        yPx = readsUp ? tx[5] - hPx : tx[5];
      } else {
        wPx = Math.max(advancePx, 6);
        hPx = Math.max(scaleY * 1.15, 7);
        xPx = tx[4];
        yPx = tx[5] - scaleY;
      }

      rawItems.push({
        id: `p${p}-t${idx}`,
        text,
        page: p,
        x: Math.max(0, Math.min(1, xPx / viewport.width)),
        y: Math.max(0, Math.min(1, yPx / viewport.height)),
        w: Math.max(0.004, Math.min(1, wPx / viewport.width)),
        h: Math.max(0.006, Math.min(1, hPx / viewport.height)),
        pdfX: raw.transform[4],
        pdfY: raw.transform[5],
        pdfW: raw.width || 0,
        pdfH: scaleY,
        orientation: isVertical ? 'vertical' : 'horizontal',
        source: 'pdf',
      });
    }

    const mergedItems = mergeAdjacentTextItems(rawItems);
    totalTextItems += mergedItems.length;

    const segments = shouldExtractVectors
      ? await extractVectorSegments(page, p, viewport)
      : [];

    pages.push({
      page: p,
      width: viewport.width,
      height: viewport.height,
      textItems: mergedItems,
      segments,
      hasNativeText: mergedItems.length >= 3,
      ocrCompleted: false,
    });
  }

  return {
    pages,
    isScannedPdf: totalTextItems < Math.max(3, total * 2),
  };
}

export async function renderPageToCanvas(
  pdfDoc: LoadedPdf,
  pageNum: number,
  canvas: HTMLCanvasElement,
  scale: number,
  options?: {
    isCancelled?: () => boolean;
    onTaskCreated?: (task: ActiveRenderTask) => void;
  }
): Promise<{ width: number; height: number } | null> {
  const page = await pdfDoc.getPage(pageNum);
  if (options?.isCancelled?.()) return null;

  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const viewport = page.getViewport({ scale });
  const renderViewport = page.getViewport({ scale: scale * dpr });

  canvas.width = Math.floor(renderViewport.width);
  canvas.height = Math.floor(renderViewport.height);
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not acquire 2D canvas context');

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (options?.isCancelled?.()) return null;

  const task = page.render({
    canvasContext: ctx,
    viewport: renderViewport,
  });
  options?.onTaskCreated?.(task);
  await task.promise;

  return { width: viewport.width, height: viewport.height };
}

export async function renderPageToImageBase64(
  pdfDoc: LoadedPdf,
  pageNum: number,
  targetMaxDim = 1800,
  mimeType: 'image/jpeg' | 'image/png' = 'image/jpeg'
): Promise<{ base64: string; mimeType: string; width: number; height: number }> {
  const page = await pdfDoc.getPage(pageNum);
  const baseViewport = page.getViewport({ scale: 1.0 });
  const maxDim = Math.max(baseViewport.width, baseViewport.height);
  const scale = Math.min(3.0, Math.max(1.2, targetMaxDim / maxDim));
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvasContext: ctx,
    viewport,
  }).promise;

  const dataUrl = canvas.toDataURL(mimeType, mimeType === 'image/jpeg' ? 0.88 : undefined);
  const base64 = dataUrl.split(',')[1] || '';

  return {
    base64,
    mimeType,
    width: canvas.width,
    height: canvas.height,
  };
}

export async function renderCropAroundBoxBase64(
  pdfDoc: LoadedPdf,
  box: HighlightBox,
  padX = 0.22,
  padY = 0.16
): Promise<{ base64: string; mimeType: string }> {
  const page = await pdfDoc.getPage(box.page);
  const baseViewport = page.getViewport({ scale: 1.0 });
  const scale = Math.min(3.5, Math.max(2.0, 2600 / Math.max(baseViewport.width, baseViewport.height)));
  const viewport = page.getViewport({ scale });

  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = Math.floor(viewport.width);
  fullCanvas.height = Math.floor(viewport.height);
  const fullCtx = fullCanvas.getContext('2d');
  if (!fullCtx) throw new Error('Canvas 2D unavailable');

  fullCtx.fillStyle = '#ffffff';
  fullCtx.fillRect(0, 0, fullCanvas.width, fullCanvas.height);
  await page.render({ canvasContext: fullCtx, viewport }).promise;

  const sx = Math.max(0, Math.floor((box.x - padX) * fullCanvas.width));
  const sy = Math.max(0, Math.floor((box.y - padY) * fullCanvas.height));
  const ex = Math.min(fullCanvas.width, Math.ceil((box.x + box.w + padX) * fullCanvas.width));
  const ey = Math.min(fullCanvas.height, Math.ceil((box.y + box.h + padY) * fullCanvas.height));

  const cw = Math.max(64, ex - sx);
  const ch = Math.max(64, ey - sy);

  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = cw;
  cropCanvas.height = ch;
  const cropCtx = cropCanvas.getContext('2d');
  if (!cropCtx) throw new Error('Canvas 2D unavailable');

  cropCtx.drawImage(fullCanvas, sx, sy, cw, ch, 0, 0, cw, ch);

  const dataUrl = cropCanvas.toDataURL('image/jpeg', 0.9);
  return {
    base64: dataUrl.split(',')[1] || '',
    mimeType: 'image/jpeg',
  };
}
