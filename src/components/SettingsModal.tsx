import { useEffect, useState } from 'react';
import {
  Check,
  Cloud,
  CloudOff,
  Copy,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  RefreshCw,
  Smartphone,
  Sparkles,
  WifiOff,
  X,
} from 'lucide-react';
import pbSchemaRaw from '../../pb_schema.json?raw';
import type { PocketBaseStatus } from '../lib/pocketbaseClient';
import type { AppSettings } from '../types/schematic';

interface SettingsModalProps {
  open: boolean;
  settings: AppSettings;
  pbStatus: PocketBaseStatus;
  onSaveLocal: (next: AppSettings) => void;
  onSaveToPocketBase: (params: {
    geminiApiKey?: string;
    geminiModel: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  onRefreshPocketBase: () => Promise<void>;
  onClose: () => void;
}

export function SettingsModal({
  open,
  settings,
  pbStatus,
  onSaveLocal,
  onSaveToPocketBase,
  onRefreshPocketBase,
  onClose,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [showKey, setShowKey] = useState(false);
  const [savingShared, setSavingShared] = useState(false);
  const [refreshingPb, setRefreshingPb] = useState(false);
  const [copiedSchema, setCopiedSchema] = useState(false);
  const [sharedFeedback, setSharedFeedback] = useState<{
    type: 'ok' | 'err';
    msg: string;
  } | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(settings);
      setSharedFeedback(null);
      setCopiedSchema(false);
    }
  }, [open, settings]);

  if (!open) return null;

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveLocal(draft);
    onClose();
  };

  const handleSaveForEveryone = async () => {
    setSavingShared(true);
    setSharedFeedback(null);
    try {
      const res = await onSaveToPocketBase({
        geminiApiKey: draft.geminiApiKey.trim() || undefined,
        geminiModel: draft.geminiModel.trim() || 'gemini-3.5-flash-lite',
      });
      if (res.ok) {
        onSaveLocal({
          ...draft,
          geminiModel: draft.geminiModel.trim() || 'gemini-3.5-flash-lite',
        });
        setSharedFeedback({
          type: 'ok',
          msg: 'Saved to wiretrace.pockethost.io! Everyone who opens the app now gets this Gemini API key & model automatically.',
        });
      } else {
        setSharedFeedback({
          type: 'err',
          msg: res.error || 'Could not save to PocketBase.',
        });
      }
    } finally {
      setSavingShared(false);
    }
  };

  const handleCopySchema = async () => {
    try {
      await navigator.clipboard.writeText(pbSchemaRaw);
      setCopiedSchema(true);
      setTimeout(() => setCopiedSchema(false), 3000);
    } catch {
      alert('Copy failed — you can also copy pb_schema.json from your GitHub Trace repo.');
    }
  };

  const handleRecheck = async () => {
    setRefreshingPb(true);
    try {
      await onRefreshPocketBase();
    } finally {
      setRefreshingPb(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-amber-400" />
            <h2 className="text-base font-bold text-slate-100">
              Gemini Vision &amp; PocketBase Sync Settings
            </h2>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-5 max-h-[82vh] overflow-y-auto">
          {/* PocketBase Status Banner */}
          {pbStatus.reachable && pbStatus.collectionsReady ? (
            <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/25 p-3.5 text-xs space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
                  <Cloud className="h-4 w-4" />
                  <span>PocketBase Connected ({pbStatus.traceRowCount} synced wires)</span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRecheck()}
                  disabled={refreshingPb}
                  className="text-emerald-300/80 hover:text-emerald-200 cursor-pointer"
                  title="Sync now"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshingPb ? 'animate-spin' : ''}`} />
                </button>
              </div>
              <p className="text-[11px] text-emerald-100/80 leading-relaxed">
                Connected to <span className="font-mono">{pbStatus.url}</span>. Shared Gemini
                key, uploaded PDFs, and all AI-traced wire connections sync automatically for
                everyone and cache locally for offline field use.
              </p>
            </div>
          ) : pbStatus.reachable && !pbStatus.collectionsReady ? (
            <div className="rounded-xl border border-amber-500/40 bg-amber-950/25 p-3.5 text-xs space-y-2.5">
              <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                <Database className="h-4 w-4" />
                <span>One-Time PocketBase Table Setup Needed</span>
              </div>
              <p className="text-[11px] text-amber-100/85 leading-relaxed">
                <span className="font-mono">wiretrace.pockethost.io</span> is online, but needs
                its 3 tables (<span className="font-mono">{pbStatus.missingCollections.join(', ')}</span>).
                Import them in 5 seconds:
              </p>
              <ol className="list-decimal list-inside text-[11px] text-amber-100/85 space-y-1">
                <li>Click <strong>Copy Schema JSON</strong> below.</li>
                <li>
                  Open{' '}
                  <a
                    href={`${pbStatus.url}/_/#/settings/import-collections`}
                    target="_blank"
                    rel="noreferrer"
                    className="underline text-cyan-300 hover:text-cyan-200"
                  >
                    PocketBase Admin → Import collections
                  </a>{' '}
                  and paste + click <strong>Load &amp; Review → Confirm</strong>.
                </li>
                <li>Click <strong>Re-Check Connection</strong> below.</li>
              </ol>
              <div className="flex flex-wrap gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => void handleCopySchema()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400 cursor-pointer"
                >
                  {copiedSchema ? (
                    <>
                      <Check className="h-3.5 w-3.5" /> Copied Schema JSON!
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" /> Copy Schema JSON
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void handleRecheck()}
                  disabled={refreshingPb}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-slate-800 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshingPb ? 'animate-spin' : ''}`} />
                  Re-Check Connection
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-700 bg-slate-900/70 p-3.5 text-xs space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-slate-300">
                <CloudOff className="h-4 w-4 text-amber-400" />
                <span>Offline — Using Local Synced Cache</span>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Cannot reach <span className="font-mono">{pbStatus.url}</span> right now. All
                previously synced PDFs and <span className="font-mono">wire_traces</span> AI
                results remain available locally offline.
              </p>
            </div>
          )}

          {/* Gemini API Key */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-300">
                <KeyRound className="h-3.5 w-3.5 text-amber-400" />
                Gemini API Key (Mode 2 — Online Vision)
              </label>
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs text-cyan-400 hover:text-cyan-300"
              >
                Get key <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <div className="relative">
              <input
                type={showKey ? 'text' : 'password'}
                value={draft.geminiApiKey}
                onChange={(e) =>
                  setDraft({ ...draft, geminiApiKey: e.target.value })
                }
                placeholder="AIzaSy..."
                className="w-full rounded-xl border border-slate-700 bg-slate-900 py-2.5 pl-3.5 pr-10 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-500/70 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                {showKey ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>

            {pbStatus.reachable && pbStatus.collectionsReady && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={savingShared || (!draft.geminiApiKey.trim() && !pbStatus.hasSharedKey)}
                  onClick={() => void handleSaveForEveryone()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-40 transition cursor-pointer"
                >
                  {savingShared ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Globe className="h-3.5 w-3.5" />
                  )}
                  <span>Save API Key &amp; Model for Everyone (PocketBase)</span>
                </button>
              </div>
            )}

            {sharedFeedback && (
              <p
                className={`text-xs rounded-lg px-3 py-2 border ${
                  sharedFeedback.type === 'ok'
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                }`}
              >
                {sharedFeedback.msg}
              </p>
            )}
          </div>

          {/* Model Selection */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300">
              Gemini Model
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {[
                {
                  id: 'gemini-3.5-flash-lite',
                  name: '3.5 Flash-Lite',
                  desc: 'Recommended · Fast & high quota',
                },
                {
                  id: 'gemini-3.1-flash-lite',
                  name: '3.1 Flash-Lite',
                  desc: 'Lightweight multimodal',
                },
                {
                  id: 'gemini-2.5-flash',
                  name: '2.5 Flash',
                  desc: 'Balanced legacy model',
                },
                {
                  id: 'gemini-2.5-pro',
                  name: '2.5 Pro',
                  desc: 'Dense multi-sheet schematics',
                },
              ].map((m) => (
                <button
                  type="button"
                  key={m.id}
                  onClick={() => setDraft({ ...draft, geminiModel: m.id })}
                  className={`rounded-xl border p-2.5 text-left transition cursor-pointer ${
                    draft.geminiModel === m.id
                      ? 'border-amber-500 bg-amber-500/15'
                      : 'border-slate-800 bg-slate-900 hover:border-slate-700'
                  }`}
                >
                  <div className="text-xs font-bold text-slate-100">{m.name}</div>
                  <div className="mt-0.5 text-[10px] text-slate-400">{m.desc}</div>
                </button>
              ))}
            </div>

            <div className="pt-1">
              <label className="block text-[11px] text-slate-400 mb-1">
                Active Model ID (editable for custom / newer Gemini models)
              </label>
              <input
                type="text"
                value={draft.geminiModel}
                onChange={(e) =>
                  setDraft({ ...draft, geminiModel: e.target.value.trim() })
                }
                placeholder="gemini-3.5-flash-lite"
                className="w-full rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-200 focus:border-amber-500/70 focus:outline-none"
              />
            </div>
          </div>

          {/* Offline Controls */}
          <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
            <label className="flex items-start justify-between gap-3 cursor-pointer">
              <div>
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                  <WifiOff className="h-3.5 w-3.5 text-amber-400" />
                  Force Offline Fallback Mode
                </div>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Always use the local synced wire_traces table + EPLAN IEC-81346 tracer
                  without calling Gemini.
                </p>
              </div>
              <input
                type="checkbox"
                checked={draft.forceOffline}
                onChange={(e) =>
                  setDraft({ ...draft, forceOffline: e.target.checked })
                }
                className="mt-1 h-4 w-4 accent-amber-500"
              />
            </label>

            <div className="border-t border-slate-800 pt-2.5">
              <label className="flex items-start justify-between gap-3 cursor-pointer">
                <div>
                  <div className="text-xs font-semibold text-slate-200">
                    Auto-Save AI Traces to PocketBase &amp; Offline Cache
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    Every wire connection Gemini discovers is written to the{' '}
                    <span className="font-mono">wire_traces</span> table and synced to all
                    devices for offline use.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={draft.autoCacheAiResults}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      autoCacheAiResults: e.target.checked,
                    })
                  }
                  className="mt-1 h-4 w-4 accent-emerald-500"
                />
              </label>
            </div>
          </div>

          {/* Install Guide */}
          <div className="rounded-xl border border-cyan-500/25 bg-cyan-950/20 p-3.5 text-[11px] text-cyan-100/90 space-y-1.5">
            <div className="flex items-center gap-1.5 font-semibold text-cyan-300">
              <Smartphone className="h-3.5 w-3.5" />
              Use Offline on Mac Desktop &amp; Android Phone
            </div>
            <p>
              <strong>Android (Chrome):</strong> Open this app, tap the menu (⋮) →{' '}
              <em>Add to Home screen</em> / <em>Install app</em>.
            </p>
            <p>
              <strong>Mac (Chrome / Edge / Safari):</strong> Click the Install icon in
              the address bar (or Safari → <em>File → Add to Dock</em>).
            </p>
          </div>

          {/* Footer Buttons */}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-800 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-400 cursor-pointer"
            >
              <Check className="h-4 w-4" />
              Save Locally
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
