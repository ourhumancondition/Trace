import { upload } from '@vercel/blob/client';
import type {
  CloudStatus,
  JobMetadata,
  SchematicProject,
  WireConnection,
} from '../types/schematic';

export interface SharedSchematicSummary {
  id: string;
  name: string;
  fileName: string;
  fileSize: number;
  pageCount: number;
  uploadedAt: number;
  lastOpenedAt: number;
  job?: JobMetadata;
  cachedConnections: WireConnection[];
  isScannedPdf: boolean;
  aiIndexedAt?: number;
  pdfPath: string;
}

export const OFFLINE_CLOUD_STATUS: CloudStatus = {
  cloudEnabled: false,
  hasBlobStorage: false,
  hasSharedKey: false,
  keySource: 'none',
  geminiModel: 'gemini-3.5-flash-lite',
};

function apiUrl(path: string): string {
  // Always target root-relative /api/... (Vercel serves /api/* at origin root)
  return path.startsWith('/') ? path : `/${path}`;
}

export async function fetchCloudStatus(): Promise<CloudStatus> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return OFFLINE_CLOUD_STATUS;
  }
  try {
    const res = await fetch(apiUrl('/api/config'), { cache: 'no-store' });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) {
      return OFFLINE_CLOUD_STATUS;
    }
    const data = (await res.json()) as Partial<CloudStatus>;
    if (!data.cloudEnabled) return OFFLINE_CLOUD_STATUS;
    return {
      cloudEnabled: true,
      hasBlobStorage: Boolean(data.hasBlobStorage),
      hasSharedKey: Boolean(data.hasSharedKey),
      keySource: data.keySource || 'none',
      geminiModel: data.geminiModel || 'gemini-3.5-flash-lite',
    };
  } catch {
    return OFFLINE_CLOUD_STATUS;
  }
}

export async function saveSharedCloudConfig(params: {
  geminiApiKey?: string;
  geminiModel?: string;
  clearKey?: boolean;
}): Promise<{
  ok: boolean;
  hasSharedKey: boolean;
  geminiModel: string;
  error?: string;
}> {
  const res = await fetch(apiUrl('/api/config'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      ok: false,
      hasSharedKey: false,
      geminiModel: params.geminiModel || 'gemini-3.5-flash-lite',
      error: data.error || `HTTP ${res.status}`,
    };
  }
  return {
    ok: true,
    hasSharedKey: Boolean(data.hasSharedKey),
    geminiModel: data.geminiModel || 'gemini-3.5-flash-lite',
  };
}

export async function fetchSharedSchematics(): Promise<SharedSchematicSummary[]> {
  try {
    const res = await fetch(apiUrl('/api/schematics'), { cache: 'no-store' });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) return [];
    const data = (await res.json()) as { schematics?: SharedSchematicSummary[] };
    return Array.isArray(data.schematics) ? data.schematics : [];
  } catch {
    return [];
  }
}

export async function uploadSharedSchematicPdf(
  projectId: string,
  pdfData: ArrayBuffer
): Promise<string> {
  const pathname = `schematics/${projectId}/file.pdf`;
  const file = new Blob([pdfData], { type: 'application/pdf' });

  // Try private Blob store first (recommended for proprietary customer schematics),
  // automatically falling back to public if the connected Vercel Blob store is public.
  try {
    await upload(pathname, file, {
      access: 'private',
      handleUploadUrl: apiUrl('/api/upload-blob'),
    });
    return pathname;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/public|private|access/i.test(msg)) {
      await upload(pathname, file, {
        access: 'public',
        handleUploadUrl: apiUrl('/api/upload-blob'),
      });
      return pathname;
    }
    throw err;
  }
}

export async function saveSharedSchematicMeta(
  project: SchematicProject
): Promise<void> {
  const res = await fetch(apiUrl('/api/schematics'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: project.id,
      name: project.name,
      fileName: project.fileName,
      fileSize: project.fileSize,
      pageCount: project.pageCount,
      uploadedAt: project.uploadedAt,
      lastOpenedAt: project.lastOpenedAt,
      job: project.job,
      cachedConnections: project.cachedConnections,
      isScannedPdf: project.isScannedPdf,
      aiIndexedAt: project.aiIndexedAt,
      pdfPath: `schematics/${project.id}/file.pdf`,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Failed to save shared metadata (${res.status})`);
  }
}

export async function downloadSharedSchematicPdf(
  projectId: string
): Promise<ArrayBuffer> {
  const res = await fetch(
    apiUrl(`/api/schematic-pdf?id=${encodeURIComponent(projectId)}`),
    { cache: 'no-store' }
  );
  if (!res.ok) {
    throw new Error(`Could not download shared schematic (HTTP ${res.status})`);
  }
  return res.arrayBuffer();
}

export async function deleteSharedSchematic(projectId: string): Promise<void> {
  await fetch(apiUrl(`/api/schematics?id=${encodeURIComponent(projectId)}`), {
    method: 'DELETE',
  });
}
