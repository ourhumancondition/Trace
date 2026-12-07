import PocketBase from 'pocketbase';
import { normalizeTag } from './offlineTracer';
import type {
  JobMetadata,
  SchematicProject,
  WireConnection,
} from '../types/schematic';

export const POCKETBASE_URL =
  (import.meta.env.VITE_POCKETBASE_URL as string | undefined) ||
  'https://wiretrace.pockethost.io';

export const pb = new PocketBase(POCKETBASE_URL);
pb.autoCancellation(false);

export interface PbAppSettingsRecord {
  id: string;
  key: string;
  gemini_api_key: string;
  gemini_model: string;
}

export interface PbSchematicRecord {
  id: string;
  client_id: string;
  name: string;
  file_name: string;
  file_size: number;
  page_count: number;
  pdf_file: string;
  job_number?: string;
  customer?: string;
  project_name?: string;
  model?: string;
  voltage?: string;
  is_scanned?: boolean;
  is_eplan?: boolean;
  ai_indexed_at?: number;
  created?: string;
  updated?: string;
}

export interface PbWireTraceRecord {
  id: string;
  schematic_id: string;
  dedupe_key: string;
  source: string;
  destination: string;
  wire_tag?: string;
  wire_spec?: string;
  signal_name?: string;
  description?: string;
  enclosure_path?: string;
  hops?: string[];
  pages?: number[];
  sheet_refs?: string[];
  zone?: string;
  notes?: string;
  confidence?: 'high' | 'medium' | 'low';
  origin?: WireConnection['origin'];
  question?: string;
  searched_term?: string;
  model_used?: string;
}

export interface PocketBaseStatus {
  reachable: boolean;
  collectionsReady: boolean;
  missingCollections: string[];
  hasSharedKey: boolean;
  sharedApiKey: string;
  sharedModel: string;
  traceRowCount: number;
  url: string;
}

export const OFFLINE_PB_STATUS: PocketBaseStatus = {
  reachable: false,
  collectionsReady: false,
  missingCollections: [],
  hasSharedKey: false,
  sharedApiKey: '',
  sharedModel: 'gemini-3.5-flash-lite',
  traceRowCount: 0,
  url: POCKETBASE_URL,
};

export function buildTraceDedupeKey(
  schematicId: string,
  conn: Pick<WireConnection, 'source' | 'destination' | 'wireTag'>
): string {
  return `${schematicId}::${normalizeTag(conn.source)}::${normalizeTag(
    conn.destination
  )}::${normalizeTag(conn.wireTag || '')}`.slice(0, 250);
}

/**
 * Checks PocketBase connectivity, verifies the 3 tables exist, and loads shared app_settings!
 */
export async function checkPocketBaseAndLoadSettings(): Promise<PocketBaseStatus> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return OFFLINE_PB_STATUS;
  }

  try {
    const health = await pb.health.check();
    if (health.code !== 200) return OFFLINE_PB_STATUS;
  } catch {
    return OFFLINE_PB_STATUS;
  }

  const missing: string[] = [];
  let sharedApiKey = '';
  let sharedModel = 'gemini-3.5-flash-lite';
  let traceRowCount = 0;

  // 1. Check app_settings
  try {
    const res = await pb.collection('app_settings').getList<PbAppSettingsRecord>(1, 1, {
      filter: 'key="default"',
    });
    const rec = res.items[0];
    if (rec) {
      sharedApiKey = (rec.gemini_api_key || '').trim();
      sharedModel = (rec.gemini_model || '').trim() || 'gemini-3.5-flash-lite';
    }
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 404) missing.push('app_settings');
  }

  // 2. Check schematics
  try {
    await pb.collection('schematics').getList(1, 1);
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 404) missing.push('schematics');
  }

  // 3. Check wire_traces
  try {
    const tRes = await pb.collection('wire_traces').getList(1, 1);
    traceRowCount = tRes.totalItems || 0;
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 404) missing.push('wire_traces');
  }

  return {
    reachable: true,
    collectionsReady: missing.length === 0,
    missingCollections: missing,
    hasSharedKey: sharedApiKey.length > 0,
    sharedApiKey,
    sharedModel,
    traceRowCount,
    url: POCKETBASE_URL,
  };
}

/**
 * Saves the Gemini API key & default model into PocketBase `app_settings` for EVERYONE!
 */
export async function savePocketBaseSettings(params: {
  geminiApiKey?: string;
  geminiModel: string;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const existing = await pb
      .collection('app_settings')
      .getList<PbAppSettingsRecord>(1, 1, { filter: 'key="default"' });

    const payload: Record<string, unknown> = {
      key: 'default',
      gemini_model: params.geminiModel.trim() || 'gemini-3.5-flash-lite',
    };
    if (typeof params.geminiApiKey === 'string' && params.geminiApiKey.trim()) {
      payload.gemini_api_key = params.geminiApiKey.trim();
    }

    if (existing.items[0]) {
      await pb.collection('app_settings').update(existing.items[0].id, payload);
    } else {
      await pb.collection('app_settings').create(payload);
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to save settings to PocketBase.',
    };
  }
}

/**
 * Uploads a PDF schematic + metadata into PocketBase `schematics` table for everyone.
 */
export async function upsertPocketBaseSchematic(
  project: SchematicProject,
  pdfData?: ArrayBuffer
): Promise<PbSchematicRecord | null> {
  const existing = await pb
    .collection('schematics')
    .getList<PbSchematicRecord>(1, 1, {
      filter: `client_id="${project.id.replace(/"/g, '')}"`,
    });

  const form = new FormData();
  form.append('client_id', project.id);
  form.append('name', project.name);
  form.append('file_name', project.fileName);
  form.append('file_size', String(project.fileSize));
  form.append('page_count', String(project.pageCount));
  form.append('job_number', project.job?.jobNumber || '');
  form.append('customer', project.job?.customer || '');
  form.append('project_name', project.job?.projectName || '');
  form.append('model', project.job?.model || '');
  form.append('voltage', project.job?.voltage || '');
  form.append('is_scanned', String(Boolean(project.isScannedPdf)));
  form.append('is_eplan', String(Boolean(project.eplan?.detected)));
  form.append('ai_indexed_at', String(project.aiIndexedAt || 0));

  if (pdfData) {
    const file = new File([pdfData], project.fileName || `${project.id}.pdf`, {
      type: 'application/pdf',
    });
    form.append('pdf_file', file);
  }

  if (existing.items[0]) {
    return pb
      .collection('schematics')
      .update<PbSchematicRecord>(existing.items[0].id, form);
  }
  return pb.collection('schematics').create<PbSchematicRecord>(form);
}

/**
 * Writes AI-discovered or extracted wire connections into the PocketBase `wire_traces` table
 * so every device syncs them down and can search them offline!
 */
export async function saveWireTracesToPocketBase(params: {
  schematicId: string;
  connections: WireConnection[];
  question?: string;
  searchedTerm?: string;
  modelUsed?: string;
}): Promise<number> {
  const { schematicId, connections, question, searchedTerm, modelUsed } = params;
  if (connections.length === 0) return 0;

  let savedCount = 0;

  // Fetch existing dedupe keys for this schematic once to avoid redundant round trips
  const existingRows = await pb
    .collection('wire_traces')
    .getFullList<PbWireTraceRecord>({
      filter: `schematic_id="${schematicId.replace(/"/g, '')}"`,
      fields: 'id,dedupe_key,origin',
    });
  const byDedupe = new Map(existingRows.map((r) => [r.dedupe_key, r]));

  for (const conn of connections) {
    const dedupeKey = buildTraceDedupeKey(schematicId, conn);
    const existing = byDedupe.get(dedupeKey);

    // Don't overwrite a high-fidelity Gemini row with a lower-fidelity local scan
    if (existing && existing.origin === 'gemini' && conn.origin !== 'gemini') {
      continue;
    }

    const payload = {
      schematic_id: schematicId,
      dedupe_key: dedupeKey,
      source: conn.source.slice(0, 250),
      destination: conn.destination.slice(0, 250),
      wire_tag: (conn.wireTag || '').slice(0, 64),
      wire_spec: (conn.wireSpec || '').slice(0, 128),
      signal_name: (conn.signalName || '').slice(0, 128),
      description: (conn.description || '').slice(0, 500),
      enclosure_path: (conn.enclosurePath || '').slice(0, 250),
      hops: conn.hops || [],
      pages: conn.pages || [],
      sheet_refs: conn.sheetRefs || [],
      zone: (conn.zone || '').slice(0, 128),
      notes: (conn.notes || '').slice(0, 990),
      confidence: conn.confidence || 'medium',
      origin: conn.origin || 'gemini',
      question: (question || '').slice(0, 500),
      searched_term: (searchedTerm || '').slice(0, 128),
      model_used: (modelUsed || '').slice(0, 64),
    };

    try {
      if (existing) {
        await pb.collection('wire_traces').update(existing.id, payload);
      } else {
        const created = await pb
          .collection('wire_traces')
          .create<PbWireTraceRecord>(payload);
        byDedupe.set(dedupeKey, created);
      }
      savedCount++;
    } catch (err) {
      console.warn('Skipping wire_traces upsert error:', err);
    }
  }

  return savedCount;
}

export interface SyncedPocketBaseBundle {
  schematics: Array<{
    record: PbSchematicRecord;
    job?: JobMetadata;
    pdfUrl: string;
    traces: WireConnection[];
  }>;
  totalTraceRows: number;
}

/**
 * Pulls ALL shared schematics AND the entire `wire_traces` table from PocketBase
 * so every device caches them locally in IndexedDB for instant offline field lookup!
 */
export async function fetchAllFromPocketBase(): Promise<SyncedPocketBaseBundle> {
  const [schematicRecords, traceRecords] = await Promise.all([
    pb.collection('schematics').getFullList<PbSchematicRecord>({
      sort: '-created',
    }),
    pb.collection('wire_traces').getFullList<PbWireTraceRecord>({
      sort: '-updated',
    }),
  ]);

  const tracesBySchematic = new Map<string, WireConnection[]>();
  for (const row of traceRecords) {
    const conn: WireConnection = {
      id: `pb-${row.id}`,
      source: row.source,
      destination: row.destination,
      wireTag: row.wire_tag || undefined,
      wireSpec: row.wire_spec || undefined,
      signalName: row.signal_name || undefined,
      description: row.description || undefined,
      enclosurePath: row.enclosure_path || undefined,
      hops: Array.isArray(row.hops) ? row.hops : [row.source, row.destination],
      pages: Array.isArray(row.pages) ? row.pages : [1],
      sheetRefs: Array.isArray(row.sheet_refs) ? row.sheet_refs : undefined,
      zone: row.zone || undefined,
      notes:
        row.notes ||
        (row.question ? `Synced from AI search: "${row.question}"` : undefined),
      confidence: row.confidence || 'high',
      origin: row.origin || 'gemini',
    };
    const arr = tracesBySchematic.get(row.schematic_id) || [];
    arr.push(conn);
    tracesBySchematic.set(row.schematic_id, arr);
  }

  const schematics = schematicRecords.map((rec) => {
    const job: JobMetadata | undefined =
      rec.job_number || rec.customer || rec.project_name || rec.model || rec.voltage
        ? {
            jobNumber: rec.job_number || undefined,
            customer: rec.customer || undefined,
            projectName: rec.project_name || undefined,
            model: rec.model || undefined,
            voltage: rec.voltage || undefined,
          }
        : undefined;

    const pdfUrl = rec.pdf_file ? pb.files.getURL(rec, rec.pdf_file) : '';
    return {
      record: rec,
      job,
      pdfUrl,
      traces: tracesBySchematic.get(rec.client_id) || [],
    };
  });

  return { schematics, totalTraceRows: traceRecords.length };
}

export async function downloadPocketBasePdf(pdfUrl: string): Promise<ArrayBuffer> {
  const res = await fetch(pdfUrl, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Failed to download PDF from PocketBase (HTTP ${res.status})`);
  }
  return res.arrayBuffer();
}

export async function deletePocketBaseWireTrace(
  schematicId: string,
  conn: Pick<WireConnection, 'id' | 'source' | 'destination' | 'wireTag'>
): Promise<void> {
  // If id is already a PocketBase record id ("pb-<id>"), delete directly
  if (conn.id.startsWith('pb-')) {
    const pbId = conn.id.slice(3);
    try {
      await pb.collection('wire_traces').delete(pbId);
      return;
    } catch {
      // fall through to dedupe_key lookup
    }
  }
  const dedupeKey = buildTraceDedupeKey(schematicId, conn).replace(/"/g, '');
  const existing = await pb
    .collection('wire_traces')
    .getList(1, 5, { filter: `dedupe_key="${dedupeKey}"` });
  for (const row of existing.items) {
    await pb.collection('wire_traces').delete(row.id);
  }
}

export async function deletePocketBaseSchematic(clientId: string): Promise<void> {
  // Delete schematic row
  const sch = await pb.collection('schematics').getList<PbSchematicRecord>(1, 1, {
    filter: `client_id="${clientId.replace(/"/g, '')}"`,
  });
  if (sch.items[0]) {
    await pb.collection('schematics').delete(sch.items[0].id);
  }
  // Delete all associated wire_traces rows
  const traces = await pb.collection('wire_traces').getFullList({
    filter: `schematic_id="${clientId.replace(/"/g, '')}"`,
    fields: 'id',
  });
  for (const t of traces) {
    await pb.collection('wire_traces').delete(t.id);
  }
}
