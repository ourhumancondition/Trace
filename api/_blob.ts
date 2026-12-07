import { del, get, list, put } from '@vercel/blob';

export type BlobAccess = 'private' | 'public';

export interface SharedServerConfig {
  geminiApiKey?: string;
  geminiModel?: string;
  updatedAt?: number;
}

export const CONFIG_BLOB_PATH = '_config/wiretrace-settings.json';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export function hasBlobConfigured(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
}

export function getPreferredAccess(): BlobAccess {
  return process.env.BLOB_ACCESS === 'public' ? 'public' : 'private';
}

function oppositeAccess(access: BlobAccess): BlobAccess {
  return access === 'private' ? 'public' : 'private';
}

function isAccessMismatchError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    /public store|private store|access must be|cannot use.*access/i.test(msg)
  );
}

export async function blobPutSmart(
  pathname: string,
  body: string | ArrayBuffer | Blob | ReadableStream,
  contentType: string
) {
  const first = getPreferredAccess();
  try {
    return await put(pathname, body, {
      access: first,
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType,
    });
  } catch (err) {
    if (isAccessMismatchError(err)) {
      return await put(pathname, body, {
        access: oppositeAccess(first),
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType,
      });
    }
    throw err;
  }
}

export async function blobGetSmart(pathname: string) {
  const first = getPreferredAccess();
  try {
    return await get(pathname, { access: first, useCache: false });
  } catch (err) {
    if (isAccessMismatchError(err)) {
      return await get(pathname, { access: oppositeAccess(first), useCache: false });
    }
    throw err;
  }
}

export async function blobReadJson<T>(pathname: string): Promise<T | null> {
  if (!hasBlobConfigured()) return null;
  try {
    const res = await blobGetSmart(pathname);
    if (!res || res.statusCode !== 200 || !res.stream) return null;
    const text = await new Response(res.stream).text();
    return JSON.parse(text) as T;
  } catch (err) {
    console.error(`Failed to read JSON blob ${pathname}:`, err);
    return null;
  }
}

export async function readSharedConfig(): Promise<SharedServerConfig> {
  const envKey = process.env.GEMINI_API_KEY?.trim() || '';
  const envModel = process.env.GEMINI_MODEL?.trim() || '';

  const stored = await blobReadJson<SharedServerConfig>(CONFIG_BLOB_PATH);

  return {
    geminiApiKey: stored?.geminiApiKey?.trim() || envKey || undefined,
    geminiModel: stored?.geminiModel?.trim() || envModel || DEFAULT_GEMINI_MODEL,
    updatedAt: stored?.updatedAt,
  };
}

export async function writeSharedConfig(
  update: Partial<SharedServerConfig>
): Promise<SharedServerConfig> {
  const existing = (await blobReadJson<SharedServerConfig>(CONFIG_BLOB_PATH)) || {};
  const next: SharedServerConfig = {
    ...existing,
    ...update,
    updatedAt: Date.now(),
  };
  await blobPutSmart(CONFIG_BLOB_PATH, JSON.stringify(next), 'application/json');
  return next;
}

export async function listBlobsByPrefix(prefix: string) {
  if (!hasBlobConfigured()) return [];
  const { blobs } = await list({ prefix, limit: 500 });
  return blobs;
}

export async function deleteBlobsByPrefix(prefix: string) {
  if (!hasBlobConfigured()) return;
  const blobs = await listBlobsByPrefix(prefix);
  if (blobs.length > 0) {
    await del(blobs.map((b) => b.url));
  }
}
