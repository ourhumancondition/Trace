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
              <span className="hidden md:inline-block truncate max-w-[260px] rounded-md bg-slate-900 border border-slate-800 px-2 py-0.5 text-xs font-mono text-slate-300">
                {project.name} · {project.pageCount}p
              </span>
            )}
          </div>
          <p className="truncate text-[11px] text-slate-400 hidden sm:block">
            {project
              ? `${project.fileName} · Saved offline`
              : 'PDF Schematic Terminal Finder'}
          </p>
        </div>
      </div>

      {/* Right: Engine Status & Controls */}
      <div className="flex items-center gap-1.5 sm:gap-2">
        {/* Live Engine Pill */}
        <button
          onClick={usingGemini ? onToggleForceOffline : onOpenSettings}
          title={
            usingGemini
              ? 'Online with Gemini Vision — click to switch to offline mode'
              : !isOnline
              ? 'No internet — using local offline tracer'
              : settings.forceOffline
              ? 'Offline mode forced — click to configure'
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
                  ? 'Offline (Manual)'
                  : 'Offline Mode (No Key)'}
              </span>
              <span className="sm:hidden">Offline</span>
            </>
          )}
        </button>

        {/* Quick Force-Offline Toggle */}
        {isOnline && hasKey && (
          <button
            onClick={onToggleForceOffline}
            title={
              settings.forceOffline
                ? 'Return to Online Gemini Vision'
                : 'Test Offline Fallback Mode'
            }
            className={`hidden md:flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs transition cursor-pointer ${
              settings.forceOffline
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200 hover:border-slate-700'
            }`}
          >
            {settings.forceOffline ? (
              <WifiOff className="h-3.5 w-3.5" />
            ) : (
              <Wifi className="h-3.5 w-3.5" />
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
