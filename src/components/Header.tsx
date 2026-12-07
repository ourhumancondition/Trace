import {
  Cable,
  FolderOpen,
  Settings,
  Sparkles,
  Wifi,
  WifiOff,
  Download,
} from 'lucide-react';
import type { PocketBaseStatus } from '../lib/pocketbaseClient';
import type { AppSettings, SchematicProject } from '../types/schematic';

interface HeaderProps {
  project: SchematicProject | null;
  projectCount: number;
  isOnline: boolean;
  pbStatus: PocketBaseStatus;
  settings: AppSettings;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
  onOpenLibrary: () => void;
  onOpenSettings: () => void;
  onToggleForceOffline: () => void;
}

export function Header({
  project,
  projectCount,
  isOnline,
  pbStatus,
  settings,
  canInstallPwa,
  onInstallPwa,
  onOpenLibrary,
  onOpenSettings,
  onToggleForceOffline,
}: HeaderProps) {
  const hasKey =
    pbStatus.hasSharedKey || settings.geminiApiKey.trim().length > 0;
  const usingGemini = isOnline && !settings.forceOffline && hasKey;
  const isSampleProject =
    !!project &&
    (/sample/i.test(project.name) || /sample/i.test(project.fileName));

  return (
    <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-800/90 bg-slate-950/95 px-3 sm:px-4 backdrop-blur">
      {/* Left: Brand + Active File */}
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-amber-500/20 to-cyan-500/20 border border-amber-500/40 text-amber-400">
          <Cable className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-bold tracking-tight text-slate-100 text-sm sm:text-base">
              WireTrace
            </span>
            {project && (
              <button
                type="button"
                onClick={onOpenLibrary}
                title="Click to switch or upload schematics"
                className="hidden md:inline-flex items-center gap-1.5 rounded-md bg-slate-900 border border-slate-800 hover:border-slate-700 px-2 py-0.5 text-xs font-mono text-slate-300 cursor-pointer"
              >
                <span className="truncate max-w-[200px]">{project.name}</span>
                <span
                  className={`shrink-0 rounded px-1.5 py-0.2 text-[10px] font-bold ${
                    isSampleProject
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                      : 'bg-slate-800 text-cyan-300'
                  }`}
                >
                  {isSampleProject
                    ? `SAMPLE · ${project.pageCount}p`
                    : `${project.pageCount}p`}
                </span>
              </button>
            )}
          </div>
          <p className="truncate text-[11px] text-slate-400 hidden sm:block">
            {project
              ? `${project.fileName} · ${project.pageCount} ${
                  project.pageCount === 1 ? 'page' : 'pages'
                } · Saved offline`
              : 'PDF Schematic Terminal Finder'}
          </p>
        </div>
      </div>

      {/* Right: Engine Status & Controls */}
      <div className="flex items-center gap-1.5 sm:gap-2">
        {/* Live Engine Pill */}
        <button
          onClick={
            isOnline && hasKey ? onToggleForceOffline : onOpenSettings
          }
          title={
            usingGemini
              ? 'Online with Gemini Vision — tap to switch to offline mode'
              : !isOnline
              ? 'No internet — using local offline tracer'
              : settings.forceOffline && hasKey
              ? 'Offline mode enabled — tap to go back online with Gemini'
              : 'Add Gemini API key for Vision AI (currently using local offline tracer)'
          }
          className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
            usingGemini
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
              : 'border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
          }`}
        >
          {usingGemini ? (
            <>
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">
                {pbStatus.hasSharedKey ? 'Gemini · Synced' : 'Gemini Vision'}
              </span>
              <span className="sm:hidden">Gemini</span>
            </>
          ) : (
            <>
              <WifiOff className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">
                {!isOnline
                  ? 'Offline Fallback'
                  : settings.forceOffline
                  ? 'Offline (Tap for Online)'
                  : 'Offline Mode (No Key)'}
              </span>
              <span className="sm:hidden">Offline</span>
            </>
          )}
        </button>

        {/* Quick Online / Offline Toggle (visible on both mobile & desktop) */}
        {isOnline && hasKey && (
          <button
            onClick={onToggleForceOffline}
            title={
              settings.forceOffline
                ? 'Return to Online Gemini Vision'
                : 'Switch to Offline Mode'
            }
            aria-label={
              settings.forceOffline
                ? 'Return to Online Gemini Vision'
                : 'Switch to Offline Mode'
            }
            className={`flex items-center gap-1 rounded-lg border p-1.5 sm:px-2 text-xs transition cursor-pointer ${
              settings.forceOffline
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200 hover:border-slate-700'
            }`}
          >
            {settings.forceOffline ? (
              <WifiOff className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
            ) : (
              <Wifi className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
            )}
          </button>
        )}

        {/* PWA Install button when available */}
        {canInstallPwa && (
          <button
            onClick={onInstallPwa}
            className="hidden sm:flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1.5 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20 transition cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Install</span>
          </button>
        )}

        {/* Library */}
        <button
          onClick={onOpenLibrary}
          className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 hover:border-slate-700 transition cursor-pointer"
          title="Open Schematics Library"
        >
          <FolderOpen className="h-4 w-4 text-amber-400" />
          <span className="hidden sm:inline">Schematics</span>
          {projectCount > 0 && (
            <span className="rounded-full bg-slate-800 px-1.5 py-0.2 text-[10px] font-mono text-slate-300">
              {projectCount}
            </span>
          )}
        </button>

        {/* Settings */}
        <button
          onClick={onOpenSettings}
          className="relative flex items-center justify-center rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white transition cursor-pointer"
          title="Settings & Gemini API Key"
        >
          <Settings className="h-4 w-4" />
          {!hasKey && (
            <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-amber-400 ring-2 ring-slate-950" />
          )}
        </button>
      </div>
    </header>
  );
}
