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
import {
  checkPocketBaseAndLoadSettings,
  deletePocketBaseSchematic,
  deletePocketBaseWireTrace,
  downloadPocketBasePdf,
  fetchAllFromPocketBase,
  OFFLINE_PB_STATUS,
  savePocketBaseSettings,
  saveWireTracesToPocketBase,
  upsertPocketBaseSchematic,
  type PocketBaseStatus,
} from './lib/pocketbaseClient';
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
  const [pbStatus, setPbStatus] = useState<PocketBaseStatus>(OFFLINE_PB_STATUS);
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

      // If this is a PocketBase shared schematic not yet cached on this device, download & index it for offline use!
      if (!pdfBytes && project.isShared && project.remotePdfUrl) {
        setIsUploading(true);
        setUploadStatus(`Downloading "${project.name}" from PocketBase…`);
        try {
          pdfBytes = await downloadPocketBasePdf(project.remotePdfUrl);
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

  const syncWithPocketBase = useCallback(
    async (localList: SchematicProject[], autoOpenFirst = false) => {
      setIsSyncingCloud(true);
      try {
        const status = await checkPocketBaseAndLoadSettings();
        setPbStatus(status);

        // Apply shared API key & model from PocketBase so everyone gets it automatically
        if (status.collectionsReady && (status.sharedApiKey || status.sharedModel)) {
          setSettings((prev) => {
            const nextKey = status.sharedApiKey || prev.geminiApiKey;
            const nextModel = status.sharedModel || prev.geminiModel;
            if (prev.geminiApiKey === nextKey && prev.geminiModel === nextModel) {
              return prev;
            }
            const synced = {
              ...prev,
              geminiApiKey: nextKey,
              geminiModel: nextModel,
            };
            saveSettings(synced);
            return synced;
          });
        }

        if (!status.collectionsReady) return;

        const { schematics: remoteSchematics, totalTraceRows } =
          await fetchAllFromPocketBase();
        setPbStatus((prev) => ({ ...prev, traceRowCount: totalTraceRows }));

        if (remoteSchematics.length === 0) return;

        const localById = new Map(localList.map((p) => [p.id, p]));
        const merged: SchematicProject[] = [];

        for (const r of remoteSchematics) {
          const rec = r.record;
          const local = localById.get(rec.client_id);
          if (local) {
            localById.delete(rec.client_id);
            const combinedConns = mergeWireConnections(
              local.cachedConnections,
              r.traces
            );
            const updatedLocal: SchematicProject = {
              ...local,
              cachedConnections: combinedConns,
              aiIndexedAt: rec.ai_indexed_at || local.aiIndexedAt,
              isShared: true,
              remotePdfUrl: r.pdfUrl || local.remotePdfUrl,
              remoteOnly: false,
            };
            // Persist synced wire_traces from PocketBase straight into IndexedDB for offline field use!
            await saveProject(updatedLocal);
            merged.push(updatedLocal);
          } else {
            merged.push({
              id: rec.client_id,
              name: rec.name,
              fileName: rec.file_name || `${rec.name}.pdf`,
              fileSize: rec.file_size || 0,
              pageCount: rec.page_count || 1,
              uploadedAt: rec.created ? Date.parse(rec.created) : Date.now(),
              lastOpenedAt: rec.updated ? Date.parse(rec.updated) : Date.now(),
              job: r.job,
              pages: [],
              cachedConnections: r.traces,
              chatHistory: [],
              isScannedPdf: Boolean(rec.is_scanned),
              aiIndexedAt: rec.ai_indexed_at || undefined,
              isShared: true,
              remotePdfUrl: r.pdfUrl,
              remoteOnly: true,
            });
          }
        }

        for (const leftover of localById.values()) {
          merged.push(leftover);
        }

        merged.sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0));
        setProjects(merged);

        // Keep activeProject's cachedConnections refreshed with newly synced PocketBase wire_traces
        setActiveProject((cur) => {
          if (!cur) return cur;
          const refreshed = merged.find((m) => m.id === cur.id);
          return refreshed ? { ...cur, cachedConnections: refreshed.cachedConnections, isShared: refreshed.isShared } : cur;
        });

        if (autoOpenFirst && localList.length === 0 && merged.length > 0) {
          await openProjectById(merged[0]);
        }
      } catch (err) {
        console.warn('PocketBase sync warning:', err);
      } finally {
        setIsSyncingCloud(false);
      }
    },
    [openProjectById]
  );

  // Load saved library from IndexedDB on boot, then sync PocketBase (app_settings, schematics, wire_traces)
  useEffect(() => {
    const boot = async () => {
      const saved = await listProjects();
      setProjects(saved);
      if (saved.length > 0) {
        await openProjectById(saved[0]);
      }
      await syncWithPocketBase(saved, true);
    };
    void boot();
  }, [openProjectById, syncWithPocketBase]);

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

      // Upload PDF + metadata + initial wire table to PocketBase so everyone sees it & syncs offline!
      if (syncToSharedCloud && isOnline && pbStatus.collectionsReady) {
        setUploadStatus('Uploading PDF & wire table to PocketBase…');
        try {
          await upsertPocketBaseSchematic(newProject, buffer);
          newProject = { ...newProject, isShared: true };
          await persistProject(newProject);
          if (newProject.cachedConnections.length > 0) {
            void saveWireTracesToPocketBase({
              schematicId: newProject.id,
              connections: newProject.cachedConnections.slice(0, 250),
            })
              .then((n) => {
                if (n > 0) {
                  setPbStatus((prev) => ({
                    ...prev,
                    traceRowCount: prev.traceRowCount + n,
                  }));
                }
              })
              .catch(() => undefined);
          }
        } catch (pbErr) {
          console.warn('PocketBase upload failed (kept locally):', pbErr);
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
      'Demo-Sample-5p.pdf',
      'DEMO SAMPLE (5-Page Mini Schematic)',
      false
    );
  };

  const handleDeleteProject = async (id: string) => {
    const target = projects.find((p) => p.id === id);
    await deleteProject(id);
    if (target?.isShared && isOnline && pbStatus.collectionsReady) {
      void deletePocketBaseSchematic(id).catch((err) =>
        console.warn('Failed to delete PocketBase schematic:', err)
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
        useSharedKey: false,
        onStatus: setTraceStatus,
      });

      let updatedConnections = activeProject.cachedConnections;
      if (
        settings.autoCacheAiResults &&
        answer.engine === 'gemini' &&
        answer.connections.length > 0
      ) {
        updatedConnections = mergeWireConnections(
          activeProject.cachedConnections,
          answer.connections
        );
      }

      const updated: SchematicProject = {
        ...activeProject,
        cachedConnections: updatedConnections,
        chatHistory: [answer, ...activeProject.chatHistory].slice(0, 40),
        lastOpenedAt: Date.now(),
      };

      await persistProject(updated);

      // Write every AI search discovery into PocketBase `wire_traces` table so all devices sync & use offline!
      if (
        settings.autoCacheAiResults &&
        answer.engine === 'gemini' &&
        answer.connections.length > 0 &&
        isOnline &&
        pbStatus.collectionsReady
      ) {
        void saveWireTracesToPocketBase({
          schematicId: updated.id,
          connections: answer.connections,
          question: answer.question,
          searchedTerm: answer.searchedTerm,
          modelUsed: answer.modelUsed,
        })
          .then((n) => {
            if (n > 0) {
              setPbStatus((prev) => ({
                ...prev,
                traceRowCount: prev.traceRowCount + n,
              }));
            }
          })
          .catch((err) => console.warn('Failed to write AI trace to PocketBase:', err));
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
    let workingProject = activeProject;
    try {
      const { connections: extracted, modelUsed, partialWarning } =
        await preIndexSchematicWithGemini({
          project: activeProject,
          pdfDoc: activePdfDoc,
          pdfData: activePdfBytesRef.current,
          settings,
          useSharedKey: false,
          onStatus: setPreIndexStatus,
          onBatchComplete: async (batchConns, batchModel) => {
            // Incrementally save every completed batch locally + to PocketBase so progress is never lost!
            const merged = mergeWireConnections(
              workingProject.cachedConnections,
              batchConns
            );
            workingProject = {
              ...workingProject,
              cachedConnections: merged,
              aiIndexedAt: Date.now(),
            };
            await persistProject(workingProject);
            if (isOnline && pbStatus.collectionsReady && batchConns.length > 0) {
              void saveWireTracesToPocketBase({
                schematicId: workingProject.id,
                connections: batchConns,
                modelUsed: batchModel,
              })
                .then((saved) => {
                  if (saved > 0) {
                    setPbStatus((prev) => ({
                      ...prev,
                      traceRowCount: prev.traceRowCount + saved,
                    }));
                  }
                })
                .catch((err) =>
                  console.warn('PocketBase batch sync warning:', err)
                );
            }
          },
        });

      const merged = mergeWireConnections(
        workingProject.cachedConnections,
        extracted
      );
      const updated: SchematicProject = {
        ...workingProject,
        cachedConnections: merged,
        aiIndexedAt: Date.now(),
      };
      await persistProject(updated);

      if (isOnline && pbStatus.collectionsReady && updated.isShared) {
        setPreIndexStatus(`Syncing (${modelUsed}) metadata to PocketBase…`);
        try {
          await upsertPocketBaseSchematic(updated);
        } catch (err) {
          console.warn('PocketBase pre-index metadata sync failed:', err);
        }
      }

      if (partialWarning) {
        alert(partialWarning);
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

  const handleSaveToPocketBase = async (params: {
    geminiApiKey?: string;
    geminiModel: string;
  }) => {
    const res = await savePocketBaseSettings(params);
    if (res.ok) {
      setPbStatus((prev) => ({
        ...prev,
        hasSharedKey: Boolean(params.geminiApiKey || prev.hasSharedKey),
        sharedApiKey: params.geminiApiKey || prev.sharedApiKey,
        sharedModel: params.geminiModel,
      }));
    }
    return res;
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

  const handleDeleteAnswer = async (answerId: string) => {
    if (!activeProject) return;
    const remaining = activeProject.chatHistory.filter((a) => a.id !== answerId);
    const updated: SchematicProject = {
      ...activeProject,
      chatHistory: remaining,
    };
    setHighlights(remaining[0]?.highlights || []);
    await persistProject(updated);
  };

  const handleDeleteConnection = async (conn: WireConnection) => {
    if (!activeProject) return;
    const remaining = activeProject.cachedConnections.filter(
      (c) => c.id !== conn.id
    );
    const updated: SchematicProject = {
      ...activeProject,
      cachedConnections: remaining,
    };
    await persistProject(updated);

    if (isOnline && pbStatus.collectionsReady) {
      void deletePocketBaseWireTrace(activeProject.id, conn)
        .then(() => {
          setPbStatus((prev) => ({
            ...prev,
            traceRowCount: Math.max(0, prev.traceRowCount - 1),
          }));
        })
        .catch(() => undefined);
    }
  };

  return (
    <div className="flex h-full flex-col bg-[#0b1120] text-slate-100">
      <Header
        project={activeProject}
        projectCount={projects.length}
        isOnline={isOnline}
        pbStatus={pbStatus}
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
                  onDeleteAnswer={(id) => void handleDeleteAnswer(id)}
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
                    pbStatus.hasSharedKey ||
                    settings.geminiApiKey.trim().length > 0
                  }
                  isPreIndexing={isPreIndexing}
                  preIndexStatus={preIndexStatus}
                  onPreIndexWithGemini={() => void handlePreIndexWithGemini()}
                  onSelectConnection={handleSelectConnectionFromIndex}
                  onDeleteConnection={(c) => void handleDeleteConnection(c)}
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
        pbStatus={pbStatus}
        isUploading={isUploading}
        uploadStatus={uploadStatus}
        isSyncingCloud={isSyncingCloud}
        onClose={() => setLibraryOpen(false)}
        onUploadFile={handleUploadFile}
        onLoadSample={handleLoadSample}
        onRefreshCloud={() => void syncWithPocketBase(projects, false)}
        onSelectProject={(id) => {
          const found = projects.find((p) => p.id === id);
          if (found) void openProjectById(found);
        }}
        onDeleteProject={(id) => void handleDeleteProject(id)}
      />

      <SettingsModal
        open={settingsOpen}
        settings={settings}
        pbStatus={pbStatus}
        onSaveLocal={handleSaveSettings}
        onSaveToPocketBase={handleSaveToPocketBase}
        onRefreshPocketBase={() => syncWithPocketBase(projects, false)}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
