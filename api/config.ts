import {
  DEFAULT_GEMINI_MODEL,
  hasBlobConfigured,
  readSharedConfig,
  writeSharedConfig,
} from './_blob.js';

export async function GET() {
  try {
    const blobReady = hasBlobConfigured();
    const cfg = await readSharedConfig();
    const envKey = Boolean(process.env.GEMINI_API_KEY?.trim());

    return Response.json({
      cloudEnabled: true,
      hasBlobStorage: blobReady,
      hasSharedKey: Boolean(cfg.geminiApiKey),
      keySource: cfg.geminiApiKey ? (envKey && !blobReady ? 'env' : 'shared') : 'none',
      geminiModel: cfg.geminiModel || DEFAULT_GEMINI_MODEL,
      updatedAt: cfg.updatedAt || null,
    });
  } catch (err) {
    console.error('GET /api/config error:', err);
    return Response.json(
      { error: 'Failed to load shared configuration.' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    if (!hasBlobConfigured()) {
      return Response.json(
        {
          error:
            'Shared cloud storage (Vercel Blob) is not connected yet. Connect a Blob store in Vercel Storage settings to save keys & PDFs for everyone.',
        },
        { status: 503 }
      );
    }

    const body = (await request.json()) as {
      geminiApiKey?: string;
      geminiModel?: string;
      clearKey?: boolean;
    };

    const patch: { geminiApiKey?: string; geminiModel?: string } = {};
    if (body.clearKey) {
      patch.geminiApiKey = '';
    } else if (typeof body.geminiApiKey === 'string' && body.geminiApiKey.trim()) {
      patch.geminiApiKey = body.geminiApiKey.trim();
    }
    if (typeof body.geminiModel === 'string' && body.geminiModel.trim()) {
      patch.geminiModel = body.geminiModel.trim();
    }

    const saved = await writeSharedConfig(patch);

    return Response.json({
      ok: true,
      hasSharedKey: Boolean(saved.geminiApiKey || process.env.GEMINI_API_KEY?.trim()),
      geminiModel: saved.geminiModel || DEFAULT_GEMINI_MODEL,
      updatedAt: saved.updatedAt,
    });
  } catch (err) {
    console.error('POST /api/config error:', err);
    return Response.json(
      { error: err instanceof Error ? err.message : 'Failed to save shared config.' },
      { status: 500 }
    );
  }
}
