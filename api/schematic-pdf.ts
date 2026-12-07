import { blobGetSmart, hasBlobConfigured } from './_blob.js';

export async function GET(request: Request) {
  try {
    if (!hasBlobConfigured()) {
      return Response.json(
        { error: 'Shared cloud storage is not configured.' },
        { status: 503 }
      );
    }

    const url = new URL(request.url);
    const id = (url.searchParams.get('id') || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!id) {
      return Response.json({ error: 'Missing schematic id.' }, { status: 400 });
    }

    const res = await blobGetSmart(`schematics/${id}/file.pdf`);
    if (!res || res.statusCode !== 200 || !res.stream) {
      return Response.json({ error: 'Shared schematic PDF not found.' }, { status: 404 });
    }

    return new Response(res.stream, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Cache-Control': 'private, max-age=3600',
      },
    });
  } catch (err) {
    console.error('GET /api/schematic-pdf error:', err);
    return Response.json(
      { error: 'Failed to stream shared PDF.' },
      { status: 500 }
    );
  }
}
