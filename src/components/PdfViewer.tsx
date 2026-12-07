import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Layers,
  Maximize2,
  ScanText,
  ZoomIn,
  ZoomOut,
  Crosshair,
  Loader2,
  X,
} from 'lucide-react';
import type { ActiveRenderTask, LoadedPdf } from '../lib/pdfEngine';
import { renderPageToCanvas } from '../lib/pdfEngine';
import type { HighlightBox, SchematicProject } from '../types/schematic';

interface PdfViewerProps {
  project: SchematicProject;
  pdfDoc: LoadedPdf | null;
  currentPage: number;
  onPageChange: (page: number) => void;
  highlights: HighlightBox[];
  ocrProgress: { status: string; progress: number } | null;
  onRunOcr: () => void;
}

export function PdfViewer({
  project,
  pdfDoc,
  currentPage,
  onPageChange,
  highlights,
  ocrProgress,
  onRunOcr,
}: PdfViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [scale, setScale] = useState<number | null>(null);
  const [canvasDims, setCanvasDims] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [rendering, setRendering] = useState(false);
  const [sheetNavOpen, setSheetNavOpen] = useState(false);
  const [sheetFilter, setSheetFilter] = useState('');
  const renderTaskRef = useRef<ActiveRenderTask | null>(null);
  const renderLockRef = useRef<Promise<void>>(Promise.resolve());
  const renderSerialRef = useRef(0);

  const currentEplanMeta = useMemo(
    () => project.eplan?.pages.find((p) => p.pdfPage === currentPage),
    [project.eplan, currentPage]
  );

  const groupedSheets = useMemo(() => {
    if (!project.eplan?.detected) return [];
    const q = sheetFilter.trim().toLowerCase();
    const groups = new Map<string, typeof project.eplan.pages>();
    for (const pg of project.eplan.pages) {
      if (q) {
        const hay = `${pg.mountingLocation} ${pg.logicalPage} ${pg.description} ${pg.pdfPage}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const key = pg.mountingLocation || '+GENERAL';
      const arr = groups.get(key) || [];
      arr.push(pg);
      groups.set(key, arr);
    }
    return Array.from(groups.entries());
  }, [project.eplan, sheetFilter]);

  // Drag-to-pan state
  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({ active: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 });

  // Pinch-to-zoom ref for Android touch screens
  const pinchRef = useRef<{ initialDist: number; initialScale: number } | null>(null);

  const pageHighlights = highlights.filter((h) => h.page === currentPage);
  const pagesWithHighlights = Array.from(new Set(highlights.map((h) => h.page))).sort(
    (a, b) => a - b
  );

  const currentPageMeta = project.pages.find((p) => p.page === currentPage);
  const needsOcr =
    currentPageMeta && !currentPageMeta.hasNativeText && !currentPageMeta.ocrCompleted;

  // Compute initial fit-width scale when project or container opens
  const fitToWidth = async () => {
    if (!pdfDoc || !containerRef.current) return;
    const page = await pdfDoc.getPage(currentPage);
    const baseVp = page.getViewport({ scale: 1.0 });
    const availW = Math.max(280, containerRef.current.clientWidth - 28);
    const fitScale = Math.max(0.45, Math.min(2.2, availW / baseVp.width));
    setScale(Number(fitScale.toFixed(2)));
  };

  useEffect(() => {
    void fitToWidth();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfDoc, project.id]);

  // Render PDF page strictly serialized via renderLockRef (safe under React 19 StrictMode & rapid zoom)
  useEffect(() => {
    let cancelled = false;
    if (!pdfDoc || !canvasRef.current || scale === null) return;

    const serial = ++renderSerialRef.current;

    if (renderTaskRef.current) {
      try {
        renderTaskRef.current.cancel();
      } catch {
        // ignore
      }
    }

    const run = async () => {
      if (cancelled || serial !== renderSerialRef.current || !canvasRef.current) {
        return;
      }

      setRendering(true);
      try {
        const dims = await renderPageToCanvas(
          pdfDoc,
          currentPage,
          canvasRef.current,
          scale,
          {
            isCancelled: () => cancelled || serial !== renderSerialRef.current,
            onTaskCreated: (task) => {
              renderTaskRef.current = task;
            },
          }
        );
        if (dims && !cancelled && serial === renderSerialRef.current) {
          setCanvasDims(dims);
        }
      } catch (err) {
        const isCancel =
          err instanceof Error &&
          (err.name === 'RenderingCancelledException' ||
            err.message.includes('Rendering cancelled'));
        if (!isCancel) {
          console.error('PDF render failed:', err);
        }
      } finally {
        renderTaskRef.current = null;
        if (!cancelled && serial === renderSerialRef.current) {
          setRendering(false);
        }
      }
    };

    renderLockRef.current = renderLockRef.current.then(run, run);

    return () => {
      cancelled = true;
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [pdfDoc, currentPage, scale]);

  // Auto-scroll first destination or source highlight into center view
  useEffect(() => {
    if (
      !containerRef.current ||
      canvasDims.width === 0 ||
      pageHighlights.length === 0
    ) {
      return;
    }
    const target =
      pageHighlights.find((h) => h.kind === 'destination') || pageHighlights[0];
    const container = containerRef.current;
    const targetX = (target.x + target.w / 2) * canvasDims.width;
    const targetY = (target.y + target.h / 2) * canvasDims.height;

    container.scrollTo({
      left: Math.max(0, targetX - container.clientWidth / 2),
      top: Math.max(0, targetY - container.clientHeight / 2),
      behavior: 'smooth',
    });
  }, [highlights, currentPage, canvasDims.width, canvasDims.height]);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (!containerRef.current) return;
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: containerRef.current.scrollLeft,
      scrollTop: containerRef.current.scrollTop,
    };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragRef.current.active || !containerRef.current) return;
    e.preventDefault();
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    containerRef.current.scrollLeft = dragRef.current.scrollLeft - dx;
    containerRef.current.scrollTop = dragRef.current.scrollTop - dy;
  };

  const handleMouseUp = () => {
    dragRef.current.active = false;
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.15 : -0.15;
      setScale((s) =>
        Number(Math.max(0.4, Math.min(3.5, (s ?? 1.0) + delta)).toFixed(2))
      );
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      pinchRef.current = { initialDist: dist, initialScale: scale ?? 1.0 };
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchRef.current) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      const ratio = dist / pinchRef.current.initialDist;
      const next = Math.max(
        0.4,
        Math.min(3.5, pinchRef.current.initialScale * ratio)
      );
      setScale(Number(next.toFixed(2)));
    }
  };

  const handleTouchEnd = () => {
    pinchRef.current = null;
  };

  const highlightStyle = (kind: HighlightBox['kind']) => {
    switch (kind) {
      case 'source':
        return {
          border: 'border-amber-400 bg-amber-400/20 highlight-pulse',
          badge: 'bg-amber-500 text-slate-950',
          tag: 'FROM',
        };
      case 'destination':
        return {
          border: 'border-emerald-400 bg-emerald-400/25 ring-2 ring-emerald-400/50',
          badge: 'bg-emerald-400 text-slate-950',
          tag: 'TERMINATE',
        };
      case 'wire':
        return {
          border: 'border-cyan-400 bg-cyan-400/20',
          badge: 'bg-cyan-400 text-slate-950',
          tag: 'WIRE',
        };
      default:
        return {
          border: 'border-violet-400 bg-violet-400/20',
          badge: 'bg-violet-400 text-slate-950',
          tag: 'HOP',
        };
    }
  };

  return (
    <div className="flex h-full flex-col bg-[#080d18]">
      {/* Viewer Controls Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/80 px-3 py-2">
        {/* Page Navigation */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => onPageChange(Math.max(1, currentPage - 1))}
            disabled={currentPage <= 1}
            className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
            title="Previous Page"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="min-w-[82px] text-center font-mono text-xs text-slate-300">
            Pg {currentPage} / {project.pageCount}
          </span>
          <button
            onClick={() =>
              onPageChange(Math.min(project.pageCount, currentPage + 1))
            }
            disabled={currentPage >= project.pageCount}
            className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
            title="Next Page"
          >
            <ChevronRight className="h-4 w-4" />
          </button>

          {/* EPLAN Sheet / Enclosure Jump Button */}
          {project.eplan?.detected && (
            <button
              onClick={() => setSheetNavOpen((v) => !v)}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                sheetNavOpen
                  ? 'border-amber-500 bg-amber-500/20 text-amber-200'
                  : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-amber-500/50'
              }`}
              title="Jump by EPLAN Mounting Location & Sheet"
            >
              <Layers className="h-3.5 w-3.5 text-amber-400 shrink-0" />
              <span className="max-w-[140px] sm:max-w-[220px] truncate font-mono text-[11px]">
                {currentEplanMeta
                  ? `${currentEplanMeta.mountingLocation} / ${currentEplanMeta.logicalPage}`
                  : 'Sheets'}
              </span>
            </button>
          )}

          {/* Highlighted Page Quick-Jump Chips */}
          {pagesWithHighlights.length > 0 && (
            <div className="hidden sm:flex items-center gap-1 ml-1 pl-2 border-l border-slate-800">
              <Crosshair className="h-3.5 w-3.5 text-amber-400" />
              {pagesWithHighlights.map((p) => (
                <button
                  key={p}
                  onClick={() => onPageChange(p)}
                  className={`rounded-md px-2 py-0.5 text-[11px] font-mono transition cursor-pointer ${
                    p === currentPage
                      ? 'bg-amber-500 text-slate-950 font-bold'
                      : 'bg-amber-500/15 text-amber-300 border border-amber-500/30 hover:bg-amber-500/25'
                  }`}
                >
                  P{p}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Zoom + OCR Controls */}
        <div className="flex items-center gap-1.5">
          {(needsOcr || project.isScannedPdf) && (
            <button
              onClick={onRunOcr}
              disabled={!!ocrProgress}
              className="flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-60 cursor-pointer"
              title="Extract text offline from scanned PDF pages using local OCR"
            >
              {ocrProgress ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span className="hidden sm:inline">
                    {Math.round(ocrProgress.progress * 100)}%
                  </span>
                </>
              ) : (
                <>
                  <ScanText className="h-3.5 w-3.5" />
                  <span>Offline OCR</span>
                </>
              )}
            </button>
          )}

          <button
            onClick={() =>
              setScale((s) => Number(Math.max(0.4, (s ?? 1.0) - 0.2).toFixed(2)))
            }
            className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 cursor-pointer"
            title="Zoom Out"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <span className="w-11 text-center font-mono text-xs text-slate-400">
            {Math.round((scale ?? 1.0) * 100)}%
          </span>
          <button
            onClick={() =>
              setScale((s) => Number(Math.min(3.5, (s ?? 1.0) + 0.2).toFixed(2)))
            }
            className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 cursor-pointer"
            title="Zoom In"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            onClick={() => void fitToWidth()}
            className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 cursor-pointer"
            title="Fit Width"
          >
            <Maximize2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* EPLAN Current Sheet Subtitle Bar */}
      {project.eplan?.detected && currentEplanMeta && (
        <div className="flex items-center justify-between gap-2 border-b border-slate-800/70 bg-slate-900/50 px-3 py-1 text-[11px] text-slate-400">
          <span className="truncate">
            <strong className="font-mono text-amber-300/90">
              {currentEplanMeta.mountingLocation}
            </strong>{' '}
            · Sheet{' '}
            <span className="font-mono text-slate-200">
              {currentEplanMeta.logicalPage}
            </span>{' '}
            — {currentEplanMeta.description}
          </span>
          <span className="shrink-0 rounded bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.2 font-mono text-[10px] text-emerald-300">
            EPLAN IEC-81346
          </span>
        </div>
      )}

      {/* EPLAN Sheet & Mounting Location Jump Overlay */}
      {sheetNavOpen && project.eplan?.detected && (
        <div className="border-b border-slate-700 bg-slate-950/98 px-3 py-3 max-h-72 flex flex-col gap-2 shadow-xl">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={sheetFilter}
              onChange={(e) => setSheetFilter(e.target.value)}
              placeholder="Jump to enclosure, sheet #, or description (e.g. Rigid, 26, DI Module)…"
              className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-500/70 focus:outline-none"
            />
            <button
              onClick={() => setSheetNavOpen(false)}
              className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="overflow-y-auto space-y-2.5 pr-1">
            {groupedSheets.map(([loc, pgs]) => (
              <div key={loc}>
                <div className="sticky top-0 bg-slate-950/95 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-400">
                  {loc} ({pgs.length})
                </div>
                <div className="mt-1 grid grid-cols-1 sm:grid-cols-2 gap-1">
                  {pgs.map((pg) => (
                    <button
                      key={pg.pdfPage}
                      onClick={() => {
                        onPageChange(pg.pdfPage);
                        setSheetNavOpen(false);
                      }}
                      className={`flex items-center justify-between gap-2 rounded-lg border px-2 py-1 text-left text-[11px] transition cursor-pointer ${
                        pg.pdfPage === currentPage
                          ? 'border-amber-500 bg-amber-500/15 text-amber-200'
                          : 'border-slate-800/80 bg-slate-900/60 text-slate-300 hover:border-cyan-500/40'
                      }`}
                    >
                      <span className="truncate">
                        <span className="font-mono font-semibold text-cyan-300 mr-1.5">
                          {pg.logicalPage}
                        </span>
                        {pg.description}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-slate-500">
                        Pg {pg.pdfPage}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* OCR Progress Bar */}
      {ocrProgress && (
        <div className="border-b border-cyan-500/30 bg-cyan-950/40 px-3 py-1.5 flex items-center justify-between gap-3 text-xs text-cyan-200">
          <span>{ocrProgress.status}</span>
          <div className="w-32 h-1.5 rounded-full bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-cyan-400 transition-all"
              style={{ width: `${Math.round(ocrProgress.progress * 100)}%` }}
            />
          </div>
        </div>
      )}

      {/* Interactive Blueprint Canvas Viewport */}
      <div
        ref={containerRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onWheel={handleWheel}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        className="blueprint-grid relative flex-1 overflow-auto p-3 sm:p-5 cursor-grab active:cursor-grabbing select-none"
      >
        <div
          className="relative mx-auto shadow-2xl shadow-black/70 ring-1 ring-slate-700/60 bg-white"
          style={{
            width: canvasDims.width || 'auto',
            height: canvasDims.height || 'auto',
          }}
        >
          <canvas ref={canvasRef} className="block" />

          {rendering && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/20 backdrop-blur-[1px]">
              <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
            </div>
          )}

          {/* Highlight Bounding Box Overlays */}
          {canvasDims.width > 0 &&
            pageHighlights.map((box, idx) => {
              const st = highlightStyle(box.kind);
              const pad = 4;
              const left = Math.max(0, box.x * canvasDims.width - pad);
              const top = Math.max(0, box.y * canvasDims.height - pad);
              const width = Math.max(24, box.w * canvasDims.width + pad * 2);
              const height = Math.max(16, box.h * canvasDims.height + pad * 2);

              return (
                <div
                  key={`${box.page}-${box.kind}-${idx}`}
                  className={`pointer-events-none absolute rounded border-2 ${st.border}`}
                  style={{ left, top, width, height }}
                >
                  <span
                    className={`absolute -top-4 left-0 whitespace-nowrap rounded px-1 py-0.2 text-[9px] font-bold tracking-wider shadow ${st.badge}`}
                  >
                    {st.tag}
                  </span>
                </div>
              );
            })}
        </div>
      </div>

      {/* Legend Bar */}
      {pageHighlights.length > 0 && (
        <div className="flex items-center justify-center gap-4 border-t border-slate-800/80 bg-slate-950/90 px-3 py-1.5 text-[11px] text-slate-400">
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-amber-400" /> Known End
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-cyan-400" /> Wire Tag
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400" /> Panel Termination
          </span>
        </div>
      )}
    </div>
  );
}
