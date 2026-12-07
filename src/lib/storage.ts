import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type SchematicProject,
} from '../types/schematic';

interface WireTraceDB extends DBSchema {
  projects: {
    key: string;
    value: SchematicProject;
    indexes: { 'by-last-opened': number };
  };
  pdfFiles: {
    key: string;
    value: {
      id: string;
      data: ArrayBuffer;
    };
  };
}

const DB_NAME = 'wiretrace-db';
const DB_VERSION = 1;
const SETTINGS_KEY = 'wiretrace-settings-v2';
const LEGACY_SETTINGS_KEY = 'wiretrace-settings-v1';

let dbPromise: Promise<IDBPDatabase<WireTraceDB>> | null = null;

function getDb(): Promise<IDBPDatabase<WireTraceDB>> {
  if (!dbPromise) {
    dbPromise = openDB<WireTraceDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        const projectStore = db.createObjectStore('projects', {
          keyPath: 'id',
        });
        projectStore.createIndex('by-last-opened', 'lastOpenedAt');
        db.createObjectStore('pdfFiles', { keyPath: 'id' });
      },
    });
  }
  return dbPromise;
}

export async function saveProject(
  project: SchematicProject,
  pdfData?: ArrayBuffer
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['projects', 'pdfFiles'], 'readwrite');
  await tx.objectStore('projects').put(project);
  if (pdfData) {
    // Store a clean copy so detached buffers never break IndexedDB
    await tx.objectStore('pdfFiles').put({
      id: project.id,
      data: pdfData.slice(0),
    });
  }
  await tx.done;
}

export async function listProjects(): Promise<SchematicProject[]> {
  const db = await getDb();
  const all = await db.getAllFromIndex('projects', 'by-last-opened');
  return all.reverse();
}

export async function getProject(id: string): Promise<SchematicProject | undefined> {
  const db = await getDb();
  return db.get('projects', id);
}

export async function getProjectPdf(id: string): Promise<ArrayBuffer | undefined> {
  const db = await getDb();
  const record = await db.get('pdfFiles', id);
  return record?.data ? record.data.slice(0) : undefined;
}

export async function deleteProject(id: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['projects', 'pdfFiles'], 'readwrite');
  await tx.objectStore('projects').delete(id);
  await tx.objectStore('pdfFiles').delete(id);
  await tx.done;
}

export function loadSettings(): AppSettings {
  const envKey = (import.meta.env.VITE_GEMINI_API_KEY as string | undefined) || '';
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        geminiApiKey: parsed.geminiApiKey || envKey,
        geminiModel: parsed.geminiModel || DEFAULT_SETTINGS.geminiModel,
      };
    }

    // Migrate API key & toggles from v1 while upgrading default model to gemini-3.5-flash-lite
    const legacyRaw = localStorage.getItem(LEGACY_SETTINGS_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw) as Partial<AppSettings>;
      const migrated: AppSettings = {
        ...DEFAULT_SETTINGS,
        geminiApiKey: legacy.geminiApiKey || envKey,
        forceOffline: legacy.forceOffline ?? DEFAULT_SETTINGS.forceOffline,
        autoCacheAiResults:
          legacy.autoCacheAiResults ?? DEFAULT_SETTINGS.autoCacheAiResults,
        geminiModel: DEFAULT_SETTINGS.geminiModel,
      };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(migrated));
      return migrated;
    }

    return { ...DEFAULT_SETTINGS, geminiApiKey: envKey };
  } catch {
    return { ...DEFAULT_SETTINGS, geminiApiKey: envKey };
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}
