import { useEffect, useState } from 'react';
import {
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Smartphone,
  Sparkles,
  WifiOff,
  X,
} from 'lucide-react';
import type { AppSettings } from '../types/schematic';

interface SettingsModalProps {
  open: boolean;
  settings: AppSettings;
  onSave: (next: AppSettings) => void;
  onClose: () => void;
}

export function SettingsModal({
  open,
  settings,
  onSave,
  onClose,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    if (open) setDraft(settings);
  }, [open, settings]);

  if (!open) return null;

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(draft);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-amber-400" />
            <h2 className="text-base font-bold text-slate-100">
              Gemini Vision &amp; Offline Fallback Settings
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
                Get free key <ExternalLink className="h-3 w-3" />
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
                className="w-full rounded-xl border border-slate-700 bg-slate-900 py-2.5 pl-3.5 pr-10 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-amber-500/70 focus:outline-none"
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
            <p className="text-[11px] leading-relaxed text-slate-400">
              Stored only in your browser&apos;s local storage on this device. Sent
              directly to Google&apos;s Gemini API when online. When offline, WireTrace
              automatically falls back to the local PDF vector/rung/OCR engine.
            </p>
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
                  Always use the local vector/rung/cached tracer without calling Gemini
                  (useful for testing offline behavior or saving mobile data).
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
                    Auto-Cache Gemini Answers for Offline
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    Every connection Gemini finds is automatically saved to the
                    schematic&apos;s local Wire Schedule for instant offline recall later.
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

          {/* Install Guide for Mac & Android */}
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
              Save Settings
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
