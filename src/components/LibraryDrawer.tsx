import { useRef, useState } from 'react';
import {
  Cloud,
  Download,
  FileText,
  FlaskConical,
  Loader2,
  RefreshCw,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type { PocketBaseStatus } from '../lib/pocketbaseClient';
import type { SchematicProject } from '../types/schematic';

interface LibraryDrawerProps {
  open: boolean;
  projects: SchematicProject[];
  activeProjectId: string | null;
  pbStatus: PocketBaseStatus;
  isUploading: boolean;
  uploadStatus: string;
  isSyncingCloud: boolean;
  onClose: () => void;
  onUploadFile: (file: File) => void;
  onLoadSample: () => void;
  onRefreshCloud: () => void;
  onSelectProject: (id: string) => void;
  onDeleteProject: (id: string) => void;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function LibraryDrawer({
  open,
  projects,
  activeProjectId,
  pbStatus,
  isUploading,
  uploadStatus,
  isSyncingCloud,
  onClose,
  onUploadFile,
  onLoadSample,
  onRefreshCloud,
  onSelectProject,
  onDeleteProject,
}: LibraryDrawerProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  if (!open) return null;

  const handleFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      alert('Please select a PDF schematic file (.pdf).');
      return;
    }
    onUploadFile(file);
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-md flex-col border-l border-slate-800 bg-slate-950 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3.5">
          <div>
            <h2 className="text-base font-bold text-slate-100">
              Schematic Library
            </h2>
            <p className="text-xs text-slate-400">
              {pbStatus.collectionsReady
                ? 'Synced with PocketBase + cached locally offline'
                : 'Stored locally on your device for offline access'}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {pbStatus.reachable && (
              <button
                onClick={onRefreshCloud}
                disabled={isSyncingCloud}
                title="Sync schematics & wire_traces from PocketBase"
                className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-cyan-400 hover:text-cyan-300 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw
                  className={`h-4 w-4 ${isSyncingCloud ? 'animate-spin' : ''}`}
                />
              </button>
            )}
            <button
              onClick={onClose}
              className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Upload Zone */}
        <div className="p-4 border-b border-slate-800/80 space-y-2.5">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            className="hidden"
            onChange={(e) => {
              handleFiles(e.target.files);
              e.target.value = '';
            }}
          />

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              handleFiles(e.dataTransfer.files);
            }}
            onClick={() => !isUploading && fileInputRef.current?.click()}
            className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-5 text-center transition cursor-pointer ${
              dragging
                ? 'border-amber-400 bg-amber-500/10'
                : 'border-slate-700 bg-slate-900/70 hover:border-amber-500/60 hover:bg-slate-900'
            }`}
          >
            {isUploading ? (
              <>
                <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
                <p className="mt-2 text-xs font-medium text-amber-200">
                  {uploadStatus || 'Indexing PDF schematic…'}
                </p>
              </>
            ) : (
              <>
                <Upload className="h-7 w-7 text-amber-400" />
                <p className="mt-2 text-sm font-semibold text-slate-100">
                  Upload PDF Schematic
                </p>
                <p className="mt-0.5 text-xs text-slate-400">
                  Tap to browse files or drop a multi-page PDF here
                </p>
              </>
            )}
          </div>

          <button
            onClick={onLoadSample}
            disabled={isUploading}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-3 py-2.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50 transition cursor-pointer"
          >
            <FlaskConical className="h-4 w-4" />
            <span>Load Sample EPLAN Multi-Sheet Schematic</span>
          </button>
        </div>

        {/* Saved Schematics List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {projects.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">
              No saved schematics yet. Upload a PDF or load the sample panel drawing.
            </p>
          ) : (
            projects.map((p) => {
              const active = p.id === activeProjectId;
              return (
                <div
                  key={p.id}
                  onClick={() => {
                    onSelectProject(p.id);
                    onClose();
                  }}
                  className={`group flex items-start justify-between gap-2 rounded-xl border p-3 transition cursor-pointer ${
                    active
                      ? 'border-amber-500/60 bg-amber-500/10'
                      : 'border-slate-800 bg-slate-900/60 hover:border-slate-700 hover:bg-slate-900'
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <div
                      className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                        active
                          ? 'bg-amber-500/20 text-amber-400'
                          : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      <FileText className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-100">
                        {p.name}
                      </p>
                      {p.job && (p.job.jobNumber || p.job.customer) && (
                        <p className="mt-0.5 truncate font-mono text-[11px] text-amber-300/90">
                          {[p.job.jobNumber, p.job.customer, p.job.voltage]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}
                      <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                        {p.pageCount} {p.pageCount === 1 ? 'page' : 'pages'} ·{' '}
                        {formatSize(p.fileSize)}
                      </p>
                      <div className="mt-2 flex items-end justify-between gap-2">
                        <div className="flex flex-wrap gap-1">
                          {p.isShared && (
                            <span className="inline-flex items-center gap-1 rounded bg-cyan-500/15 border border-cyan-500/30 px-1.5 py-0.5 text-[10px] font-medium text-cyan-300">
                              <Cloud className="h-2.5 w-2.5" /> Shared
                            </span>
                          )}
                          {p.remoteOnly && (
                            <span className="inline-flex items-center gap-1 rounded bg-violet-500/15 border border-violet-500/30 px-1.5 py-0.5 text-[10px] font-medium text-violet-300">
                              <Download className="h-2.5 w-2.5" /> Tap to Sync Offline
                            </span>
                          )}
                          {p.eplan?.detected && (
                            <span className="rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[10px] font-mono font-medium text-amber-300">
                              EPLAN · {p.eplan.locations.length} Enclosures
                            </span>
                          )}
                          {p.aiIndexedAt && (
                            <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                              <Sparkles className="h-2.5 w-2.5" /> AI Pre-Indexed
                            </span>
                          )}
                          {p.isScannedPdf && (
                            <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-medium text-cyan-300">
                              {p.pages.some((pg) => pg.ocrCompleted)
                                ? 'OCR Ready'
                                : 'Scanned PDF'}
                            </span>
                          )}
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                            {p.cachedConnections.length} wires indexed
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteProject(p.id);
                          }}
                          className="shrink-0 rounded-md border border-rose-500/50 bg-rose-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-rose-400 hover:bg-rose-500/20 hover:text-rose-300 transition cursor-pointer"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
