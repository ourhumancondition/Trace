import {
  blobPutSmart,
  blobReadJson,
  deleteBlobsByPrefix,
  hasBlobConfigured,
  listBlobsByPrefix,
} from './_blob.js';

interface SharedSchematicMeta {
  id: string;
  name: string;
  fileName: string;
  fileSize: number;
  pageCount: number;
  uploadedAt: number;
  lastOpenedAt: number;
  job?: Record<string, unknown>;
  cachedConnections: unknown[];
  isScannedPdf: boolean;
  aiIndexedAt?: number;
  pdfPath: string;
}

function sanitizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '');
}

export async function GET() {
  try {
    if (!hasBlobConfigured()) {
      return Response.json({ schematics: [], hasBlobStorage: false });
    }

    const blobs = await listBlobsByPrefix('schematics/');
    const metaBlobs = blobs.filter((b) => b.pathname.endsWith('/meta.json'));

    const loaded = await Promise.all(
      metaBlobs.map(async (b) => {
        const meta = await blobReadJson<SharedSchematicMeta>(b.pathname);
        return meta;
      })
    );

    const schematics = loaded
      .filter((m): m is SharedSchematicMeta => Boolean(m && m.id))
      .sort((a, b) => (b.uploadedAt || 0) - (a.uploadedAt || 0));

    return Response.json({ schematics, hasBlobStorage: true });
  } catch (err) {
    console.error('GET /api/schematics error:', err);
    return Response.json(
      { error: 'Failed to load shared schematics.' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    if (!hasBlobConfigured()) {
      return Response.json(
        { error: 'Shared cloud storage (Vercel Blob) is not configured.' },
        { status: 503 }
      );
    }

    const body = (await request.json()) as SharedSchematicMeta;
    const id = sanitizeId(body.id || '');
    if (!id) {
      return Response.json({ error: 'Invalid schematic id.' }, { status: 400 });
    }

    const metaPath = `schematics/${id}/meta.json`;
    const payload: SharedSchematicMeta = {
      id,
      name: body.name,
      fileName: body.fileName,
      fileSize: body.fileSize,
      pageCount: body.pageCount,
      uploadedAt: body.uploadedAt || Date.now(),
      lastOpenedAt: body.lastOpenedAt || Date.now(),
      job: body.job,
      cachedConnections: Array.isArray(body.cachedConnections)
        ? body.cachedConnections.slice(0, 1500)
        : [],
      isScannedPdf: Boolean(body.isScannedPdf),
      aiIndexedAt: body.aiIndexedAt,
      pdfPath: body.pdfPath || `schematics/${id}/file.pdf`,
    };

    await blobPutSmart(metaPath, JSON.stringify(payload), 'application/json');

    return Response.json({ ok: true, id });
  } catch (err) {
    console.error('POST /api/schematics error:', err);
    return Response.json(
      { error: err instanceof Error ? err.message : 'Failed to save schematic metadata.' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    if (!hasBlobConfigured()) {
      return Response.json({ ok: true });
    }

    const url = new URL(request.url);
    const id = sanitizeId(url.searchParams.get('id') || '');
    if (!id) {
      return Response.json({ error: 'Missing schematic id.' }, { status: 400 });
    }

    await deleteBlobsByPrefix(`schematics/${id}/`);
    return Response.json({ ok: true, deleted: id });
  } catch (err) {
    console.error('DELETE /api/schematics error:', err);
    return Response.json(
      { error: 'Failed to delete shared schematic.' },
      { status: 500 }
    );
  }
}
