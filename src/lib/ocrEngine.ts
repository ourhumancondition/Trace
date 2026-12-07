import { createWorker } from 'tesseract.js';
import type { LoadedPdf } from './pdfEngine';
import { renderPageToImageBase64 } from './pdfEngine';
import type { PageIndex, TextItemBox } from '../types/schematic';

export async function runOfflineOcrOnPages(
  pdfDoc: LoadedPdf,
  pages: PageIndex[],
  targetPageNums?: number[],
  onProgress?: (status: string, progress: number) => void
): Promise<PageIndex[]> {
  const pagesToProcess = targetPageNums
    ? pages.filter((p) => targetPageNums.includes(p.page) && !p.ocrCompleted)
    : pages.filter((p) => !p.hasNativeText && !p.ocrCompleted);

  if (pagesToProcess.length === 0) return pages;

  onProgress?.('Loading local OCR engine…', 0.05);
  const worker = await createWorker('eng', 1, {
    logger: (m) => {
      if (m.status === 'recognizing text' && typeof m.progress === 'number') {
        onProgress?.('Scanning schematic labels offline…', m.progress);
      }
    },
  });

  const updated = pages.map((p) => ({ ...p, textItems: [...p.textItems] }));

  try {
    for (let i = 0; i < pagesToProcess.length; i++) {
      const pageMeta = pagesToProcess[i];
      onProgress?.(
        `OCR Page ${pageMeta.page} of ${pages.length}…`,
        i / pagesToProcess.length
      );

      const rendered = await renderPageToImageBase64(
        pdfDoc,
        pageMeta.page,
        2200,
        'image/png'
      );
      const dataUrl = `data:${rendered.mimeType};base64,${rendered.base64}`;
      const result = await worker.recognize(dataUrl);

      const ocrItems: TextItemBox[] = [];
      const blocks = result.data.blocks || [];
      let wordIdx = 0;

      for (const block of blocks) {
        for (const para of block.paragraphs) {
          for (const line of para.lines) {
            for (const word of line.words) {
              const text = word.text.trim();
              if (!text || word.confidence < 35) continue;
              const { x0, y0, x1, y1 } = word.bbox;
              ocrItems.push({
                id: `p${pageMeta.page}-ocr-${wordIdx++}`,
                text,
                page: pageMeta.page,
                x: Math.max(0, x0 / rendered.width),
                y: Math.max(0, y0 / rendered.height),
                w: Math.max(0.005, (x1 - x0) / rendered.width),
                h: Math.max(0.008, (y1 - y0) / rendered.height),
                pdfX: x0,
                pdfY: y0,
                pdfW: x1 - x0,
                pdfH: y1 - y0,
                orientation: 'horizontal',
                source: 'ocr',
              });
            }
          }
        }
      }

      const targetIdx = updated.findIndex((p) => p.page === pageMeta.page);
      if (targetIdx >= 0) {
        updated[targetIdx] = {
          ...updated[targetIdx],
          textItems: [...updated[targetIdx].textItems, ...ocrItems],
          ocrCompleted: true,
        };
      }
    }
  } finally {
    await worker.terminate();
  }

  onProgress?.('Offline OCR complete', 1);
  return updated;
}
