import { DEFAULT_GEMINI_MODEL, readSharedConfig } from './_blob.js';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      model?: string;
      parts?: unknown[];
      responseSchema?: Record<string, unknown>;
      temperature?: number;
    };

    const cfg = await readSharedConfig();
    const apiKey = cfg.geminiApiKey;

    if (!apiKey) {
      return Response.json(
        {
          error:
            'No shared Gemini API key has been configured yet. Open Settings and save a shared Gemini API key once for everyone.',
        },
        { status: 400 }
      );
    }

    const model = (body.model || cfg.geminiModel || DEFAULT_GEMINI_MODEL).trim();
    if (!Array.isArray(body.parts) || body.parts.length === 0) {
      return Response.json({ error: 'Missing Gemini request parts.' }, { status: 400 });
    }

    const url = `${GEMINI_API_BASE}/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const upstream = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: body.parts }],
        generationConfig: {
          temperature: typeof body.temperature === 'number' ? body.temperature : 0.1,
          responseMimeType: 'application/json',
          ...(body.responseSchema ? { responseSchema: body.responseSchema } : {}),
        },
      }),
    });

    const text = await upstream.text();
    if (!upstream.ok) {
      console.error(`Gemini upstream error (${upstream.status}):`, text.slice(0, 300));
      return Response.json(
        { error: `Gemini API HTTP ${upstream.status}: ${text.slice(0, 200)}` },
        { status: upstream.status }
      );
    }

    return new Response(text, {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('POST /api/gemini error:', err);
    return Response.json(
      { error: err instanceof Error ? err.message : 'Shared Gemini proxy failed.' },
      { status: 500 }
    );
  }
}
