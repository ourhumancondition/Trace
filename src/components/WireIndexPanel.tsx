import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Database,
  Loader2,
  MapPin,
  Search,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import type { SchematicProject, WireConnection } from '../types/schematic';

interface WireIndexPanelProps {
  project: SchematicProject;
  isOnline: boolean;
  hasApiKey: boolean;
  isPreIndexing: boolean;
  preIndexStatus: string;
  onPreIndexWithGemini: () => void;
  onSelectConnection: (conn: WireConnection) => void;
  onDeleteConnection: (conn: WireConnection) => void;
}

export function WireIndexPanel({
  project,
  isOnline,
  hasApiKey,
  isPreIndexing,
  preIndexStatus,
  onPreIndexWithGemini,
  onSelectConnection,
  onDeleteConnection,
}: WireIndexPanelProps) {
  const [filter, setFilter] = useState('');

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return project.cachedConnections;
    return project.cachedConnections.filter((c) => {
      const hay = [
        c.source,
        c.destination,
        c.wireTag || '',
        c.wireSpec || '',
        ...c.hops,
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [project.cachedConnections, filter]);

  return (
    <div className="flex h-full flex-col bg-slate-950">
      {/* Top Offline Index Action Banner */}
      <div className="border-b border-slate-800/90 p-3 sm:p-4 space-y-3">
        <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <Database className="h-3.5 w-3.5 text-cyan-400" />
                <span>Offline Termination Schedule</span>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                {project.aiIndexedAt
                  ? `Pre-indexed with Gemini (${project.cachedConnections.length} runs saved locally for offline field lookup).`
                  : `${project.cachedConnections.length} baseline runs extracted locally. Pre-index with Gemini while on Wi-Fi for full AI-grade offline lookup.`}
              </p>
            </div>
          </div>

          <button
            onClick={onPreIndexWithGemini}
            disabled={isPreIndexing || !isOnline || !hasApiKey}
            className="mt-2.5 flex w-full items-center justify-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-40 transition cursor-pointer"
          >
            {isPreIndexing ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{preIndexStatus || 'Pre-indexing with Gemini…'}</span>
              </>
            ) : !isOnline ? (
              <>
                <WifiOff className="h-3.5 w-3.5" />
                <span>Connect to Internet to AI Pre-Index</span>
              </>
            ) : !hasApiKey ? (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                <span>Add Gemini API Key in Settings to Pre-Index</span>
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  {project.aiIndexedAt
                    ? 'Refresh Offline AI Index with Gemini'
                    : 'Pre-Index Entire Schematic for Offline Use'}
                </span>
              </>
            )}
          </button>
        </div>

        {/* Instant 0ms Local Filter */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Instant filter by device, wire #, or terminal…"
            className="w-full rounded-xl border border-slate-800 bg-slate-900 py-2.5 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500/60 focus:outline-none"
          />
        </div>
      </div>

      {/* Termination Rows */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {filtered.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            No cached wire connections match &ldquo;{filter}&rdquo;.
          </div>
        ) : (
          filtered.map((conn) => (
            <div
              key={conn.id}
              onClick={() => onSelectConnection(conn)}
              className="w-full text-left rounded-xl border border-slate-800/90 bg-slate-900/60 p-3 hover:border-cyan-500/50 hover:bg-slate-900 transition cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-bold text-amber-300 truncate">
                  {conn.source}
                </span>
                <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 shrink-0">
                  <MapPin className="h-2.5 w-2.5 text-cyan-400" />
                  Pg {conn.pages.join(',')}
                </span>
              </div>

              <div className="mt-1.5 flex items-center gap-1.5">
                {conn.wireTag && (
                  <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-300 shrink-0">
                    {conn.wireTag}
                  </span>
                )}
                <ArrowRight className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                <span className="font-mono text-xs font-bold text-emerald-300 truncate">
                  {conn.destination}
                </span>
              </div>

              <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-slate-500">
                <span className="truncate">
                  {conn.origin === 'gemini' || conn.origin === 'offline-cache'
                    ? 'AI Cached'
                    : 'Local Scan'}
                  {conn.wireSpec ? ` · ${conn.wireSpec}` : ''}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteConnection(conn);
                  }}
                  className="shrink-0 rounded-md border border-rose-500/50 bg-rose-500/10 px-2 py-0.5 text-[11px] font-semibold text-rose-400 hover:bg-rose-500/20 hover:text-rose-300 transition cursor-pointer"
                >
                  Delete
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
