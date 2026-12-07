import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { hasBlobConfigured } from './_blob.js';

export async function POST(request: Request) {
  try {
    if (!hasBlobConfigured()) {
      return Response.json(
        { error: 'Shared cloud storage (Vercel Blob) is not configured.' },
        { status: 503 }
      );
    }

    const body = (await request.json()) as HandleUploadBody;

    const jsonResponse = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        if (!pathname.startsWith('schematics/') || !pathname.endsWith('.pdf')) {
          throw new Error('Only schematic PDF uploads are allowed.');
        }
        return {
          allowedContentTypes: ['application/pdf'],
          addRandomSuffix: false,
          allowOverwrite: true,
          maximumSizeInBytes: 150 * 1024 * 1024, // Up to 150MB multi-hundred-page schematics
        };
      },
      onUploadCompleted: async () => {
        // Metadata is saved by POST /api/schematics right after upload finishes
      },
    });

    return Response.json(jsonResponse);
  } catch (err) {
    console.error('POST /api/upload-blob error:', err);
    return Response.json(
      { error: err instanceof Error ? err.message : 'Upload token generation failed.' },
      { status: 400 }
    );
  }
}
