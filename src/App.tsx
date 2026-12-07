import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Cable,
  Database,
  FileText,
  FlaskConical,
  Loader2,
  MessageSquareText,
  Sparkles,
  Upload,
  WifiOff,
} from 'lucide-react';
import { Header } from './components/Header';
import { LibraryDrawer } from './components/LibraryDrawer';
import { PdfViewer } from './components/PdfViewer';
import { QueryPanel } from './components/QueryPanel';
import { SettingsModal } from './components/SettingsModal';
import { WireIndexPanel } from './components/WireIndexPanel';
import {
  deleteSharedSchematic,
  downloadSharedSchematicPdf,
  fetchCloudStatus,
  fetchSharedSchematics,
  OFFLINE_CLOUD_STATUS,
  saveSharedCloudConfig,
  saveSharedSchematicMeta,
  uploadSharedSchematicPdf,
  type SharedSchematicSummary,
} from './lib/cloudApi';
import {
  buildEplanIndex,
  buildEplanWireSchedule,
  extractCoverJobMetadata,
} from './lib/eplanParser';
import {
  preIndexSchematicWithGemini,
  traceSchematicQuestion,
} from './lib/geminiAnalyzer';
import { runOfflineOcrOnPages } from './lib/ocrEngine';
import {
  buildInitialOfflineWireIndex,
  findMatchingTextItems,
  normalizeTag,
} from './lib/offlineTracer';
import {
  indexPdfDocument,
  loadPdfDocument,
  type LoadedPdf,
} from './lib/pdfEngine';
import { generateSampleSchematicPdf } from './lib/samplePdfGenerator';
import {
  deleteProject,
  getProjectPdf,
  listProjects,
  loadSettings,
  saveProject,
  saveSettings,
} from './lib/storage';
import type {
  AppSettings,
  CloudStatus,
  HighlightBox,
  SchematicProject,
  WireConnection,
} from './types/schematic';

type MobileTab = 'ask' | 'schematic' | 'index';
type DesktopRightTab = 'ask' | 'index';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function mergeWireConnections(
  existing: WireConnection[],
  incoming: WireConnection[]
): WireConnection[] {
  const map = new Map<string, WireConnection>();
  for (const c of existing) {
    const key = `${normalizeTag(c.source)}::${normalizeTag(c.destination)}`;
    map.set(key, c);
  }
  // Incoming (typically Gemini) overwrites local baseline with higher accuracy
  for (const c of incoming) {
    const key = `${normalizeTag(c.source)}::${normalizeTag(c.destination)}`;
    map.set(key, c);
  }
  return Array.from(map.values());
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [cloudStatus, setCloudStatus] = useState<CloudStatus>(OFFLINE_CLOUD_STATUS);
  const [isSyncingCloud, setIsSyncingCloud] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [installPrompt, setInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);

  const [projects, setProjects] = useState<SchematicProject[]>([]);
  const [activeProject, setActiveProject] = useState<SchematicProject | null>(
    null
  );
  const [activePdfDoc, setActivePdfDoc] = useState<LoadedPdf | null>(null);
  const activePdfBytesRef = useRef<ArrayBuffer | null>(null);

  const [currentPage, setCurrentPage] = useState(1);
  const [highlights, setHighlights] = useState<HighlightBox[]>([]);

  const [mobileTab, setMobileTab] = useState<MobileTab>('ask');
  const [desktopRightTab, setDesktopRightTab] =
    useState<DesktopRightTab>('ask');

  const [libraryOpen, setLibraryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [isUploading, setIsUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState('');
  const [isTracing, setIsTracing] = useState(false);
  const [traceStatus, setTraceStatus] = useState('');
  const [ocrProgress, setOcrProgress] = useState<{
    status: string;
    progress: number;
  } | null>(null);
  const [isPreIndexing, setIsPreIndexing] = useState(false);
  const [preIndexStatus, setPreIndexStatus] = useState('');

  const welcomeFileInputRef = useRef<HTMLInputElement>(null);

  // Track online/offline status live
  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);

    const handleInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handleInstall);

    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('beforeinstallprompt', handleInstall);
    };
  }, []);

  const openProjectById = useCallback(async (project: SchematicProject) => {
    try {
      let pdfBytes = await getProjectPdf(project.id);

      // If this is a shared schematic not yet downloaded to this device, fetch & cache it locally for offline use!
      if (!pdfBytes && project.isShared) {
        setIsUploading(true);
        setUploadStatus(`Downloading "${project.name}" from shared library…`);
        try {
          pdfBytes = await downloadSharedSchematicPdf(project.id);
          const pdfDoc = await loadPdfDocument(pdfBytes);
          const { pages, isScannedPdf } = await indexPdfDocument(
            pdfDoc,
            (cur, tot) => setUploadStatus(`Caching offline page ${cur} of ${tot}…`)
          );
          const job = project.job || extractCoverJobMetadata(pages);
          const eplan = buildEplanIndex(pages);
          const baseline = eplan.detected
            ? buildEplanWireSchedule(eplan)
            : buildInitialOfflineWireIndex(pages);
          const mergedConnections = mergeWireConnections(
            baseline,
            project.cachedConnections || []
          );

          const hydrated: SchematicProject = {
            ...project,
            pages,
            job,
            eplan,
            cachedConnections: mergedConnections,
            isScannedPdf,
            remoteOnly: false,
            lastOpenedAt: Date.now(),
          };

          activePdfBytesRef.current = pdfBytes.slice(0);
          setActivePdfDoc(pdfDoc);
          setActiveProject(hydrated);
          setProjects((prev) => {
            const rest = prev.filter((p) => p.id !== hydrated.id);
            return [hydrated, ...rest];
          });
          setCurrentPage(1);
          setHighlights([]);
          await saveProject(hydrated, pdfBytes);
          return;
        } finally {
          setIsUploading(false);
          setUploadStatus('');
        }
      }

      if (!pdfBytes) {
        console.warn('PDF bytes missing for project:', project.id);
        return;
      }
      const pdfDoc = await loadPdfDocument(pdfBytes);
      activePdfBytesRef.current = pdfBytes;
      setActivePdfDoc(pdfDoc);

      const touched: SchematicProject = {
        ...project,
        remoteOnly: false,
        lastOpenedAt: Date.now(),
      };
      setActiveProject(touched);
      setCurrentPage(1);
      setHighlights(touched.chatHistory[0]?.highlights || []);
      await saveProject(touched);
    } catch (err) {
      console.error('Failed to open saved schematic:', err);
      alert(
        `Could not open schematic: ${
          err instanceof Error ? err.message : 'Check internet connection'
        }`
      );
    }
  }, []);

  const syncWithCloud = useCallback(
    async (localList: SchematicProject[], autoOpenFirst = false) => {
      setIsSyncingCloud(true);
      try {
        const status = await fetchCloudStatus();
        setCloudStatus(status);

        if (status.cloudEnabled && status.geminiModel) {
          setSettings((prev) => {
            if (prev.geminiModel === status.geminiModel) return prev;
            const synced = { ...prev, geminiModel: status.geminiModel };
            saveSettings(synced);
            return synced;
          });
        }

        if (!status.hasBlobStorage) return;

        const remoteList: SharedSchematicSummary[] = await fetchSharedSchematics();
        if (remoteList.length === 0) return;

        const localById = new Map(localList.map((p) => [p.id, p]));
        const merged: SchematicProject[] = [];

        // Include all remote shared schematics first (merging with local IndexedDB cache when present)
        for (const r of remoteList) {
          const local = localById.get(r.id);
          if (local) {
            localById.delete(r.id);
            const combinedConns = mergeWireConnections(
              local.cachedConnections,
              r.cachedConnections || []
            );
            merged.push({
              ...local,
              cachedConnections: combinedConns,
              aiIndexedAt: r.aiIndexedAt || local.aiIndexedAt,
              isShared: true,
              remoteOnly: false,
            });
          } else {
            merged.push({
              id: r.id,
              name: r.name,
              fileName: r.fileName,
              fileSize: r.fileSize,
              pageCount: r.pageCount,
              uploadedAt: r.uploadedAt,
              lastOpenedAt: r.lastOpenedAt || r.uploadedAt,
              job: r.job,
              pages: [],
              cachedConnections: r.cachedConnections || [],
              chatHistory: [],
              isScannedPdf: r.isScannedPdf,
              aiIndexedAt: r.aiIndexedAt,
              isShared: true,
              remoteOnly: true,
            });
          }
        }

        // Keep any purely local schematics (e.g. uploaded while offline)
        for (const leftover of localById.values()) {
          merged.push(leftover);
        }

        merged.sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0));
        setProjects(merged);

        if (autoOpenFirst && localList.length === 0 && merged.length > 0) {
          await openProjectById(merged[0]);
        }
      } finally {
        setIsSyncingCloud(false);
      }
    },
    [openProjectById]
  );

  // Load saved library from IndexedDB on boot, then sync shared cloud library if online
  useEffect(() => {
    const boot = async () => {
      const saved = await listProjects();
      setProjects(saved);
      if (saved.length > 0) {
        await openProjectById(saved[0]);
      }
      await syncWithCloud(saved, true);
    };
    void boot();
  }, [openProjectById, syncWithCloud]);

  const persistProject = useCallback(
    async (updated: SchematicProject, pdfData?: ArrayBuffer) => {
      setActiveProject(updated);
      setProjects((prev) => {
        const filtered = prev.filter((p) => p.id !== updated.id);
        return [updated, ...filtered];
      });
      await saveProject(updated, pdfData);
    },
    []
  );

  const ingestPdfBuffer = async (
    buffer: ArrayBuffer,
    fileName: string,
    displayName?: string,
    syncToSharedCloud = true
  ) => {
    setIsUploading(true);
    setUploadStatus('Reading PDF schematic…');
    try {
      const pdfDoc = await loadPdfDocument(buffer);
      const { pages, isScannedPdf } = await indexPdfDocument(
        pdfDoc,
        (cur, tot) => setUploadStatus(`Indexing page ${cur} of ${tot}…`)
      );

      setUploadStatus('Parsing EPLAN / IEC-81346 topology & wire tables…');
      const job = extractCoverJobMetadata(pages);
      const eplan = buildEplanIndex(pages);

      const baselineConnections = eplan.detected
        ? buildEplanWireSchedule(eplan)
        : buildInitialOfflineWireIndex(pages);

      const cleanName =
        displayName ||
        (job?.projectName
          ? `${job.projectName}${job.jobNumber ? ` (${job.jobNumber})` : ''}`
          : fileName.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' '));

      let newProject: SchematicProject = {
        id: `sch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: cleanName,
        fileName,
        fileSize: buffer.byteLength,
        pageCount: pdfDoc.numPages,
        uploadedAt: Date.now(),
        lastOpenedAt: Date.now(),
        job,
        eplan,
        pages,
        cachedConnections: baselineConnections,
        chatHistory: [],
        isScannedPdf,
        isShared: false,
        remoteOnly: false,
      };

      activePdfBytesRef.current = buffer.slice(0);
      setActivePdfDoc(pdfDoc);
      setCurrentPage(1);
      setHighlights([]);
      await persistProject(newProject, buffer);

      // Upload PDF + metadata to shared cloud storage so everyone visiting the URL sees it!
      if (syncToSharedCloud && isOnline && cloudStatus.hasBlobStorage) {
        setUploadStatus('Syncing PDF to shared library for everyone…');
        try {
          await uploadSharedSchematicPdf(newProject.id, buffer);
          newProject = { ...newProject, isShared: true };
          await saveSharedSchematicMeta(newProject);
          await persistProject(newProject);
        } catch (cloudErr) {
          console.warn('Shared cloud upload failed (kept locally):', cloudErr);
        }
      }

      setLibraryOpen(false);
    } catch (err) {
      console.error('Failed to ingest PDF:', err);
      alert(
        `Could not open PDF: ${
          err instanceof Error ? err.message : 'Invalid PDF file'
        }`
      );
    } finally {
      setIsUploading(false);
      setUploadStatus('');
    }
  };

  const handleUploadFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        void ingestPdfBuffer(reader.result, file.name, undefined, true);
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const handleLoadSample = () => {
    const sampleBuf = generateSampleSchematicPdf();
    void ingestPdfBuffer(
      sampleBuf,
      'Screening-Line-EPLAN-Sample.pdf',
      'SCREENING LINE (231221-1-RS63 Sample)',
      false
    );
  };

  const handleDeleteProject = async (id: string) => {
    const target = projects.find((p) => p.id === id);
    await deleteProject(id);
    if (target?.isShared && isOnline && cloudStatus.hasBlobStorage) {
      void deleteSharedSchematic(id).catch((err) =>
        console.warn('Failed to delete shared schematic:', err)
      );
    }
    const remaining = projects.filter((p) => p.id !== id);
    setProjects(remaining);
    if (activeProject?.id === id) {
      if (remaining.length > 0) {
        await openProjectById(remaining[0]);
      } else {
        setActiveProject(null);
        setActivePdfDoc(null);
        activePdfBytesRef.current = null;
        setHighlights([]);
      }
    }
  };

  const handleAskQuestion = async (question: string) => {
    if (!activeProject || !activePdfDoc || !activePdfBytesRef.current) return;

    setIsTracing(true);
    setTraceStatus('Starting schematic trace…');

    try {
      const answer = await traceSchematicQuestion({
        project: activeProject,
        pdfDoc: activePdfDoc,
        pdfData: activePdfBytesRef.current,
        question,
        settings,
        useSharedKey: cloudStatus.hasSharedKey,
        onStatus: setTraceStatus,
      });

      let updatedConnections = activeProject.cachedConnections;
      let connectionsChanged = false;
      if (
        settings.autoCacheAiResults &&
        answer.engine === 'gemini' &&
        answer.connections.length > 0
      ) {
        updatedConnections = mergeWireConnections(
          activeProject.cachedConnections,
          answer.connections
        );
        connectionsChanged = true;
      }

      const updated: SchematicProject = {
        ...activeProject,
        cachedConnections: updatedConnections,
        chatHistory: [answer, ...activeProject.chatHistory].slice(0, 40),
        lastOpenedAt: Date.now(),
      };

      await persistProject(updated);

      if (connectionsChanged && updated.isShared && isOnline && cloudStatus.hasBlobStorage) {
        void saveSharedSchematicMeta(updated).catch(() => undefined);
      }

      if (answer.highlights.length > 0) {
        setHighlights(answer.highlights);
        if (answer.citedPages.length > 0) {
          setCurrentPage(answer.citedPages[0]);
        }
      }
    } finally {
      setIsTracing(false);
      setTraceStatus('');
    }
  };

  const handleRunOcr = async () => {
    if (!activeProject || !activePdfDoc || ocrProgress) return;
    setOcrProgress({ status: 'Starting offline OCR…', progress: 0.05 });
    try {
      const updatedPages = await runOfflineOcrOnPages(
        activePdfDoc,
        activeProject.pages,
        undefined,
        (status, progress) => setOcrProgress({ status, progress })
      );
      const refreshedBaseline = mergeWireConnections(
        activeProject.cachedConnections,
        buildInitialOfflineWireIndex(updatedPages)
      );
      const updated: SchematicProject = {
        ...activeProject,
        pages: updatedPages,
        cachedConnections: refreshedBaseline,
      };
      await persistProject(updated);
    } catch (err) {
      console.error('Offline OCR failed:', err);
      alert(
        `Offline OCR failed: ${
          err instanceof Error ? err.message : 'Unknown error'
        }`
      );
    } finally {
      setOcrProgress(null);
    }
  };

  const handlePreIndexWithGemini = async () => {
    if (!activeProject || !activePdfDoc || !activePdfBytesRef.current) return;
    setIsPreIndexing(true);
    setPreIndexStatus('Analyzing schematic with Gemini…');
    try {
      const extracted = await preIndexSchematicWithGemini({
        project: activeProject,
        pdfDoc: activePdfDoc,
        pdfData: activePdfBytesRef.current,
        settings,
        useSharedKey: cloudStatus.hasSharedKey,
        onStatus: setPreIndexStatus,
      });

      const merged = mergeWireConnections(
        activeProject.cachedConnections,
        extracted
      );
      const updated: SchematicProject = {
        ...activeProject,
        cachedConnections: merged,
        aiIndexedAt: Date.now(),
      };
      await persistProject(updated);

      if (updated.isShared && isOnline && cloudStatus.hasBlobStorage) {
        void saveSharedSchematicMeta(updated).catch(() => undefined);
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gemini pre-indexing failed.');
    } finally {
      setIsPreIndexing(false);
      setPreIndexStatus('');
    }
  };

  const handleJumpToPage = (page: number, boxes: HighlightBox[]) => {
    setCurrentPage(page);
    setHighlights(boxes);
    setMobileTab('schematic');
  };

  const handleSelectConnectionFromIndex = (conn: WireConnection) => {
    if (!activeProject) return;
    const boxes: HighlightBox[] = [];

    const srcMatches = findMatchingTextItems(activeProject.pages, [conn.source]);
    for (const m of srcMatches.slice(0, 2)) {
      boxes.push({
        page: m.item.page,
        x: m.item.x,
        y: m.item.y,
        w: m.item.w,
        h: m.item.h,
        label: m.item.text,
        kind: 'source',
      });
    }

    if (conn.wireTag) {
      const wireMatches = findMatchingTextItems(activeProject.pages, [
        conn.wireTag,
      ]);
      for (const m of wireMatches.slice(0, 2)) {
        boxes.push({
          page: m.item.page,
          x: m.item.x,
          y: m.item.y,
          w: m.item.w,
          h: m.item.h,
          label: m.item.text,
          kind: 'wire',
        });
      }
    }

    const destToken =
      conn.destination.split('->').pop()?.trim() || conn.destination;
    const dstMatches = findMatchingTextItems(activeProject.pages, [
      destToken,
      conn.destination,
    ]);
    for (const m of dstMatches.slice(0, 2)) {
      boxes.push({
        page: m.item.page,
        x: m.item.x,
        y: m.item.y,
        w: m.item.w,
        h: m.item.h,
        label: m.item.text,
        kind: 'destination',
      });
    }

    const targetPage = conn.pages[0] || boxes[0]?.page || 1;
    handleJumpToPage(targetPage, boxes);
  };

  const handleSaveSettings = (next: AppSettings) => {
    setSettings(next);
    saveSettings(next);
  };

  const handleSaveSharedConfig = async (params: {
    geminiApiKey?: string;
    geminiModel: string;
    clearKey?: boolean;
  }) => {
    const res = await saveSharedCloudConfig(params);
    if (res.ok) {
      setCloudStatus((prev) => ({
        ...prev,
        hasSharedKey: res.hasSharedKey,
        geminiModel: res.geminiModel,
      }));
    }
    return { ok: res.ok, error: res.error };
  };

  const handleToggleForceOffline = () => {
    const next = { ...settings, forceOffline: !settings.forceOffline };
    handleSaveSettings(next);
  };

  const handleInstallPwa = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  };

  const handleClearHistory = async () => {
    if (!activeProject) return;
    const updated: SchematicProject = {
      ...activeProject,
      chatHistory: [],
    };
    setHighlights([]);
    await persistProject(updated);
  };

  return (
    <div className="flex h-full flex-col bg-[#0b1120] text-slate-100">
      <Header
        project={activeProject}
        projectCount={projects.length}
        isOnline={isOnline}
        cloudStatus={cloudStatus}
        settings={settings}
        canInstallPwa={!!installPrompt}
        onInstallPwa={() => void handleInstallPwa()}
        onOpenLibrary={() => setLibraryOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onToggleForceOffline={handleToggleForceOffline}
      />

      {/* Main Content */}
      {!activeProject ? (
        <main className="blueprint-grid flex flex-1 flex-col items-center justify-center overflow-y-auto p-5">
          <div className="w-full max-w-xl rounded-3xl border border-slate-800/90 bg-slate-950/90 p-6 sm:p-8 shadow-2xl">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-500/40 bg-gradient-to-br from-amber-500/20 to-cyan-500/20 text-amber-400">
                <Cable className="h-6 w-6" />
              </div>
              <div>
                <h1 className="text-xl font-bold tracking-tight text-white">
                  WireTrace Schematic Finder
                </h1>
                <p className="text-xs text-slate-400">
                  Mac Desktop &amp; Android Field App · Gemini Vision + Offline Fallback
                </p>
              </div>
            </div>

            <p className="mt-4 text-sm leading-relaxed text-slate-300">
              Upload any PDF wiring schematic and ask{' '}
              <span className="font-mono text-amber-300">
                &ldquo;What terminal do I connect FT-201 to?&rdquo;
              </span>{' '}
              — WireTrace searches the known end and pinpoints the exact panel
              terminal, wire tag, and page on the other end.
            </p>

            {/* Upload Dropzone */}
            <input
              ref={welcomeFileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleUploadFile(f);
                e.target.value = '';
              }}
            />

            <div
              onClick={() => !isUploading && welcomeFileInputRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const f = e.dataTransfer.files?.[0];
                if (f) handleUploadFile(f);
              }}
              className="mt-5 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-700 bg-slate-900/70 p-7 text-center hover:border-amber-500/60 hover:bg-slate-900 transition cursor-pointer"
            >
              {isUploading ? (
                <>
                  <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
                  <p className="mt-2.5 text-sm font-medium text-amber-200">
                    {uploadStatus || 'Indexing PDF…'}
                  </p>
                </>
              ) : (
                <>
                  <Upload className="h-8 w-8 text-amber-400" />
                  <p className="mt-2.5 text-sm font-semibold text-white">
                    Upload a PDF Schematic
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    Tap to choose a file or drop a multi-page wiring diagram here
                  </p>
                </>
              )}
            </div>

            <button
              onClick={handleLoadSample}
              disabled={isUploading}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-cyan-500/35 bg-cyan-500/10 py-3 text-sm font-semibold text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50 transition cursor-pointer"
            >
              <FlaskConical className="h-4 w-4" />
              <span>Try Sample EPLAN Multi-Enclosure Schematic (5 Pages)</span>
            </button>

            {/* Mode 2 + Mode 3 Feature Cards */}
            <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-950/20 p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-300">
                  <Sparkles className="h-3.5 w-3.5" />
                  Online: Gemini Vision AI
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                  Visually traces wires, terminal strips, and multi-sheet cross
                  references at high resolution.
                </p>
              </div>
              <div className="rounded-xl border border-amber-500/25 bg-amber-950/20 p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-bold text-amber-300">
                  <WifiOff className="h-3.5 w-3.5" />
                  Offline: Automatic Fallback
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                  No signal? Automatically traces local PDF vector lines, ladder
                  rungs, OCR text, and cached wire tables.
                </p>
              </div>
            </div>
          </div>
        </main>
      ) : (
        <main className="flex flex-1 min-h-0 flex-col lg:flex-row overflow-hidden">
          {/* Desktop Left / Mobile 'schematic' Tab: Interactive PDF Viewer */}
          <section
            className={`${
              mobileTab === 'schematic' ? 'flex' : 'hidden'
            } lg:flex flex-1 lg:flex-[1.35] min-w-0 min-h-0 flex-col border-r border-slate-800/80`}
          >
            <PdfViewer
              project={activeProject}
              pdfDoc={activePdfDoc}
              currentPage={currentPage}
              onPageChange={setCurrentPage}
              highlights={highlights}
              ocrProgress={ocrProgress}
              onRunOcr={() => void handleRunOcr()}
            />
          </section>

          {/* Desktop Right / Mobile 'ask' or 'index' Tab: Trace Assistant + Wire Schedule */}
          <section
            className={`${
              mobileTab === 'ask' || mobileTab === 'index' ? 'flex' : 'hidden'
            } lg:flex flex-1 lg:max-w-[500px] xl:max-w-[540px] min-w-0 min-h-0 flex-col`}
          >
            {/* Desktop Tab Switcher */}
            <div className="hidden lg:flex border-b border-slate-800/90 bg-slate-950 px-3 pt-2 gap-1">
              <button
                onClick={() => setDesktopRightTab('ask')}
                className={`flex items-center gap-1.5 rounded-t-lg px-3.5 py-2 text-xs font-semibold border-b-2 transition cursor-pointer ${
                  desktopRightTab === 'ask'
                    ? 'border-amber-400 text-amber-300 bg-slate-900/60'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <MessageSquareText className="h-3.5 w-3.5" />
                Trace &amp; Ask
              </button>
              <button
                onClick={() => setDesktopRightTab('index')}
                className={`flex items-center gap-1.5 rounded-t-lg px-3.5 py-2 text-xs font-semibold border-b-2 transition cursor-pointer ${
                  desktopRightTab === 'index'
                    ? 'border-cyan-400 text-cyan-300 bg-slate-900/60'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <Database className="h-3.5 w-3.5" />
                Wire Schedule ({activeProject.cachedConnections.length})
              </button>
            </div>

            {/* Panel Content */}
            <div className="flex-1 min-h-0">
              {/* Show Ask Panel if desktop='ask' OR mobile='ask' */}
              <div
                className={`h-full ${
                  mobileTab === 'ask' ? 'block' : 'hidden'
                } ${desktopRightTab === 'ask' ? 'lg:block' : 'lg:hidden'}`}
              >
                <QueryPanel
                  project={activeProject}
                  isTracing={isTracing}
                  statusMessage={traceStatus}
                  onAskQuestion={(q) => void handleAskQuestion(q)}
                  onJumpToPage={handleJumpToPage}
                  onClearHistory={() => void handleClearHistory()}
                />
              </div>

              {/* Show Wire Index Panel if desktop='index' OR mobile='index' */}
              <div
                className={`h-full ${
                  mobileTab === 'index' ? 'block' : 'hidden'
                } ${desktopRightTab === 'index' ? 'lg:block' : 'lg:hidden'}`}
              >
                <WireIndexPanel
                  project={activeProject}
                  isOnline={isOnline}
                  hasApiKey={
                    cloudStatus.hasSharedKey ||
                    settings.geminiApiKey.trim().length > 0
                  }
                  isPreIndexing={isPreIndexing}
                  preIndexStatus={preIndexStatus}
                  onPreIndexWithGemini={() => void handlePreIndexWithGemini()}
                  onSelectConnection={handleSelectConnectionFromIndex}
                />
              </div>
            </div>
          </section>
        </main>
      )}

      {/* Mobile Bottom Navigation Bar (Android Field UX) */}
      {activeProject && (
        <nav className="flex lg:hidden shrink-0 items-center justify-around border-t border-slate-800 bg-slate-950/95 px-2 py-1.5 pb-[max(0.4rem,env(safe-area-inset-bottom))]">
          <button
            onClick={() => setMobileTab('ask')}
            className={`flex flex-1 flex-col items-center gap-0.5 rounded-xl py-1.5 text-[11px] font-semibold transition cursor-pointer ${
              mobileTab === 'ask' ? 'text-amber-400 bg-amber-500/10' : 'text-slate-400'
            }`}
          >
            <MessageSquareText className="h-5 w-5" />
            <span>Ask / Trace</span>
          </button>
          <button
            onClick={() => setMobileTab('schematic')}
            className={`relative flex flex-1 flex-col items-center gap-0.5 rounded-xl py-1.5 text-[11px] font-semibold transition cursor-pointer ${
              mobileTab === 'schematic'
                ? 'text-cyan-400 bg-cyan-500/10'
                : 'text-slate-400'
            }`}
          >
            <FileText className="h-5 w-5" />
            <span>Schematic</span>
            {highlights.length > 0 && (
              <span className="absolute right-6 top-1.5 h-2 w-2 rounded-full bg-emerald-400" />
            )}
          </button>
          <button
            onClick={() => setMobileTab('index')}
            className={`flex flex-1 flex-col items-center gap-0.5 rounded-xl py-1.5 text-[11px] font-semibold transition cursor-pointer ${
              mobileTab === 'index'
                ? 'text-emerald-400 bg-emerald-500/10'
                : 'text-slate-400'
            }`}
          >
            <Database className="h-5 w-5" />
            <span>Wire List</span>
          </button>
        </nav>
      )}

      {/* Drawers & Modals */}
      <LibraryDrawer
        open={libraryOpen}
        projects={projects}
        activeProjectId={activeProject?.id || null}
        cloudStatus={cloudStatus}
        isUploading={isUploading}
        uploadStatus={uploadStatus}
        isSyncingCloud={isSyncingCloud}
        onClose={() => setLibraryOpen(false)}
        onUploadFile={handleUploadFile}
        onLoadSample={handleLoadSample}
        onRefreshCloud={() => void syncWithCloud(projects, false)}
        onSelectProject={(id) => {
          const found = projects.find((p) => p.id === id);
          if (found) void openProjectById(found);
        }}
        onDeleteProject={(id) => void handleDeleteProject(id)}
      />

      <SettingsModal
        open={settingsOpen}
        settings={settings}
        cloudStatus={cloudStatus}
        onSaveLocal={handleSaveSettings}
        onSaveShared={handleSaveSharedConfig}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
