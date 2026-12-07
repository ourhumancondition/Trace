import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Loader2,
  MapPin,
  Search,
  Sparkles,
  Trash2,
  WifiOff,
  Zap,
} from 'lucide-react';
import type {
  HighlightBox,
  SchematicProject,
  TraceAnswer,
  WireConnection,
} from '../types/schematic';

interface QueryPanelProps {
  project: SchematicProject;
  isTracing: boolean;
  statusMessage: string;
  onAskQuestion: (question: string) => void;
  onJumpToPage: (page: number, highlights: HighlightBox[]) => void;
  onDeleteAnswer: (answerId: string) => void;
  onClearHistory: () => void;
}

export function QueryPanel({
  project,
  isTracing,
  statusMessage,
  onAskQuestion,
  onJumpToPage,
  onDeleteAnswer,
  onClearHistory,
}: QueryPanelProps) {
  const [input, setInput] = useState('');

  // Extract real wire numbers, terminals, or device tags from the loaded schematic as 1-tap suggestion chips
  const quickSuggestions = useMemo(() => {
    const found = new Set<string>();

    // Prefer extracted EPLAN wire numbers & terminal pins when EPLAN schematic is detected!
    if (project.eplan?.detected && project.eplan.hops.length > 0) {
      for (const hop of project.eplan.hops) {
        if (hop.wireNumber && /^\d{1,2}-\d{1,3}[A-Z]?$/i.test(hop.wireNumber)) {
          found.add(hop.wireNumber);
          if (found.size >= 3) break;
        }
      }
      for (const hop of project.eplan.hops) {
        const shortTerm = hop.localTerminal?.match(/-\d+X\d+:\d+$/i)?.[0];
        if (shortTerm) {
          found.add(shortTerm);
          if (found.size >= 5) break;
        }
      }
      for (const hop of project.eplan.hops) {
        if (hop.signalName && /^(I|Q)\d+\.\d+$/i.test(hop.signalName)) {
          found.add(hop.signalName);
          if (found.size >= 6) break;
        }
      }
    }

    if (found.size < 4) {
      const tagPattern =
        /^(-\d+X\d+(?::\d+)?|\d{1,2}-\d{1,3}|FT|LS|PS|PB|TT|SOL|TB|PLC|CR|M|K|J|X|W|VFD)[A-Z0-9\-:/]{0,12}$/i;

      for (const page of project.pages) {
        for (const item of page.textItems) {
          const clean = item.text.trim().split(/\s+/)[0];
          if (tagPattern.test(clean) && clean.length >= 3) {
            found.add(clean);
            if (found.size >= 6) break;
          }
        }
        if (found.size >= 6) break;
      }
    }

    if (found.size === 0) {
      return ['17-2', '-26X1:2', 'I4.3', '23-2'];
    }
    return Array.from(found).slice(0, 6);
  }, [project.eplan, project.pages]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isTracing) return;
    onAskQuestion(trimmed);
    setInput('');
  };

  const handleQuickTag = (tag: string) => {
    if (isTracing) return;
    onAskQuestion(`What terminal do I connect ${tag} to?`);
  };

  return (
    <div className="flex h-full flex-col bg-slate-950">
      {/* Query Input Header */}
      <div className="border-b border-slate-800/90 p-3 sm:p-4 bg-slate-950">
        <form onSubmit={handleSubmit} className="relative flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={isTracing}
              placeholder='Ask e.g. "What terminal do I connect wire 17-2 to?" or "-26X1:2"'
              className="w-full rounded-xl border border-slate-700/90 bg-slate-900 py-3 pl-9 pr-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-500/70 focus:outline-none focus:ring-2 focus:ring-amber-500/20 disabled:opacity-60"
            />
          </div>
          <button
            type="submit"
            disabled={!input.trim() || isTracing}
            className="flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-amber-500 px-4 py-3 text-sm font-semibold text-slate-950 hover:bg-amber-400 active:scale-[0.98] disabled:opacity-40 transition cursor-pointer"
          >
            {isTracing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Zap className="h-4 w-4" />
            )}
            <span className="hidden sm:inline">Trace</span>
          </button>
        </form>

        {/* 1-Tap Schematic Tag Chips */}
        <div className="mt-2.5 flex items-center gap-1.5 overflow-x-auto pb-0.5">
          <span className="shrink-0 text-[11px] font-medium text-slate-500">
            Quick trace:
          </span>
          {quickSuggestions.map((tag) => (
            <button
              key={tag}
              onClick={() => handleQuickTag(tag)}
              disabled={isTracing}
              className="shrink-0 rounded-lg border border-slate-800 bg-slate-900/90 px-2.5 py-1 font-mono text-xs text-slate-300 hover:border-amber-500/50 hover:text-amber-300 transition cursor-pointer"
            >
              {tag}
            </button>
          ))}
        </div>
      </div>

      {/* Active Tracing Progress Banner */}
      {isTracing && (
        <div className="flex items-center gap-2.5 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-400" />
          <span>{statusMessage || 'Tracing schematic connections…'}</span>
        </div>
      )}

      {/* Results Feed */}
      <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-4">
        {project.chatHistory.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center px-4 py-10">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900 text-amber-400">
              <Zap className="h-6 w-6" />
            </div>
            <h3 className="text-sm font-semibold text-slate-200">
              Search one end, find the termination
            </h3>
            <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-slate-400">
              Type any device ID, wire number, sensor, or terminal (like{' '}
              <code className="rounded bg-slate-800 px-1 py-0.5 font-mono text-amber-300">
                FT-201
              </code>{' '}
              or{' '}
              <code className="rounded bg-slate-800 px-1 py-0.5 font-mono text-amber-300">
                W-402
              </code>
              ) to trace what terminal it lands on — using Gemini Vision online or
              automatic local fallback offline.
            </p>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Trace History ({project.chatHistory.length})
              </span>
              <button
                onClick={onClearHistory}
                className="flex items-center gap-1 text-[11px] text-slate-500 hover:text-rose-400 transition cursor-pointer"
              >
                <Trash2 className="h-3 w-3" />
                Clear
              </button>
            </div>

            {project.chatHistory.map((answer) => (
              <AnswerCard
                key={answer.id}
                answer={answer}
                onJumpToPage={onJumpToPage}
                onDelete={() => onDeleteAnswer(answer.id)}
              />
            ))}
          </>
        )}
      </div>
    </div>
  );
}

function AnswerCard({
  answer,
  onJumpToPage,
  onDelete,
}: {
  answer: TraceAnswer;
  onJumpToPage: (page: number, highlights: HighlightBox[]) => void;
  onDelete: () => void;
}) {
  const isGemini = answer.engine === 'gemini';

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/75 overflow-hidden shadow-lg shadow-black/20">
      {/* Question & Engine Badge */}
      <div className="flex items-start justify-between gap-2 border-b border-slate-800/80 bg-slate-900 px-3.5 py-2.5">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-100 leading-snug">
            {answer.question}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Searched:{' '}
            <span className="font-mono text-amber-300/90">
              {answer.searchedTerm}
            </span>
          </p>
        </div>
        <span
          className={`shrink-0 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
            isGemini
              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
              : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
          }`}
        >
          {isGemini ? (
            <>
              <Sparkles className="h-3 w-3" /> Gemini
            </>
          ) : (
            <>
              <WifiOff className="h-3 w-3" /> Offline
            </>
          )}
        </span>
      </div>

      {/* Automatic Offline Fallback Notice */}
      {answer.fallbackReason && (
        <div className="flex items-start gap-2 border-b border-amber-500/20 bg-amber-500/10 px-3.5 py-2 text-[11px] text-amber-200/90">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-400" />
          <span>{answer.fallbackReason}</span>
        </div>
      )}

      {/* Body */}
      <div className="p-3.5 space-y-3">
        <p className="text-xs leading-relaxed text-slate-300">{answer.summary}</p>

        {/* Big Field-Readable Termination Cards */}
        {answer.connections.length > 0 && (
          <div className="space-y-2.5">
            {answer.connections.map((conn) => (
              <ConnectionTile
                key={conn.id}
                conn={conn}
                highlights={answer.highlights}
                onJumpToPage={onJumpToPage}
              />
            ))}
          </div>
        )}

        {/* Cited Pages Bar + Bottom-Right Delete Button */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {answer.citedPages.length > 0 && (
              <>
                <span className="text-[11px] text-slate-500">
                  View on schematic:
                </span>
                {answer.citedPages.map((p) => (
                  <button
                    key={p}
                    onClick={() => onJumpToPage(p, answer.highlights)}
                    className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-xs font-mono font-medium text-cyan-300 hover:bg-cyan-500/20 transition cursor-pointer"
                  >
                    <MapPin className="h-3 w-3" />
                    Page {p}
                  </button>
                ))}
              </>
            )}
          </div>

          <button
            type="button"
            onClick={onDelete}
            className="ml-auto rounded-md border border-rose-500/50 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-400 hover:bg-rose-500/20 hover:text-rose-300 transition cursor-pointer"
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}

function ConnectionTile({
  conn,
  highlights,
  onJumpToPage,
}: {
  conn: WireConnection;
  highlights: HighlightBox[];
  onJumpToPage: (page: number, highlights: HighlightBox[]) => void;
}) {
  const confBadge =
    conn.confidence === 'high'
      ? 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30'
      : conn.confidence === 'medium'
      ? 'text-amber-300 bg-amber-500/15 border-amber-500/30'
      : 'text-slate-300 bg-slate-700/40 border-slate-600/40';

  return (
    <div className="rounded-xl border border-slate-700/80 bg-slate-950/90 p-3 space-y-2.5">
      {/* Enclosure Path & Description Header (EPLAN multi-enclosure context) */}
      {(conn.enclosurePath || conn.signalName || conn.description) && (
        <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
          {conn.enclosurePath && (
            <span className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300/90">
              {conn.enclosurePath}
            </span>
          )}
          {conn.signalName && (
            <span className="rounded-md border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 font-mono text-[10px] text-violet-300">
              Signal: {conn.signalName}
            </span>
          )}
        </div>
      )}

      {/* From -> Destination Hero Strip */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto_1.2fr] sm:items-center">
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-400/90">
            Known End
          </div>
          <div className="mt-0.5 font-mono text-sm font-bold text-amber-100 break-words">
            {conn.source}
          </div>
        </div>

        <div className="flex flex-row sm:flex-col items-center justify-center gap-1 px-1">
          {conn.wireTag && (
            <span className="rounded bg-cyan-500/15 border border-cyan-500/30 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-cyan-300">
              {conn.wireTag}
            </span>
          )}
          <ArrowRight className="h-4 w-4 text-slate-500 rotate-90 sm:rotate-0" />
        </div>

        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/12 px-3 py-2">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-400">
            Terminate To
          </div>
          <div className="mt-0.5 font-mono text-base font-extrabold text-emerald-200 break-words">
            {conn.destination}
          </div>
        </div>
      </div>

      {/* Wire Spec & Hops */}
      {(conn.wireSpec || conn.hops.length > 2 || (conn.sheetRefs && conn.sheetRefs.length > 0)) && (
        <div className="flex flex-col gap-1 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            {conn.wireSpec && (
              <span className="rounded-md bg-slate-800 px-2 py-0.5 font-mono text-slate-300">
                {conn.wireSpec}
              </span>
            )}
            {conn.hops.length > 2 && (
              <span className="text-slate-400 font-mono break-all">
                Path: {conn.hops.join(' → ')}
              </span>
            )}
          </div>
          {conn.sheetRefs && conn.sheetRefs.length > 0 && (
            <span className="text-[10px] font-mono text-slate-500">
              Sheets: {conn.sheetRefs.join(' · ')}
            </span>
          )}
        </div>
      )}

      {/* Footer Metadata */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-800/80 text-[11px]">
        <div className="flex items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-medium capitalize ${confBadge}`}
          >
            <CheckCircle2 className="h-3 w-3" />
            {conn.confidence}
          </span>
          {conn.zone && (
            <span className="text-slate-500 font-mono">{conn.zone}</span>
          )}
        </div>

        {conn.pages.length > 0 && (
          <button
            onClick={() => onJumpToPage(conn.pages[0], highlights)}
            className="font-mono text-cyan-400 hover:text-cyan-300 underline underline-offset-2 cursor-pointer"
          >
            Locate Pg {conn.pages.join(', ')}
          </button>
        )}
      </div>

      {conn.notes && (
        <p className="text-[11px] text-slate-400 leading-relaxed">
          Note: {conn.notes}
        </p>
      )}
    </div>
  );
}
