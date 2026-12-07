import type { LoadedPdf } from './pdfEngine';
import {
  renderCropAroundBoxBase64,
  renderPageToImageBase64,
} from './pdfEngine';
import {
  extractQueryTerms,
  findMatchingTextItems,
  rankCandidatePagesForQuery,
  runOfflineTrace,
} from './offlineTracer';
import type {
  AppSettings,
  HighlightBox,
  SchematicProject,
  TraceAnswer,
  WireConnection,
} from '../types/schematic';

interface GeminiPart {
  text?: string;
  inline_data?: {
    mime_type: string;
    data: string;
  };
}

interface GeminiTracePayload {
  searchedTerm: string;
  summary: string;
  connections: Array<{
    source: string;
    destination: string;
    wireTag?: string;
    wireSpec?: string;
    hops: string[];
    pages: number[];
    zone?: string;
    notes?: string;
    confidence: 'high' | 'medium' | 'low';
  }>;
  highlightTerms?: Array<{
    text: string;
    kind: 'source' | 'destination' | 'wire' | 'intermediate';
    page?: number;
  }>;
  neededPages?: number[];
}

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const FALLBACK_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-3.1-flash-lite',
];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractCleanApiError(status: number, errBody: string): string {
  try {
    const parsed = JSON.parse(errBody);
    const msg = parsed?.error?.message;
    if (typeof msg === 'string' && msg.trim()) {
      return `Gemini API HTTP ${status}: ${msg.trim()}`;
    }
  } catch {
    // fall through
  }
  return `Gemini API HTTP ${status}${errBody ? `: ${errBody.slice(0, 180)}` : ''}`;
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function buildCompactTextHint(
  project: SchematicProject,
  pageNums: number[]
): string {
  const sections: string[] = [];
  for (const pNum of pageNums) {
    const page = project.pages.find((p) => p.page === pNum);
    if (!page || page.textItems.length === 0) continue;

    // Group items by approximate row to preserve ladder/table layout
    const sorted = [...page.textItems].sort((a, b) => {
      if (Math.abs(a.y - b.y) < 0.015) return a.x - b.x;
      return a.y - b.y;
    });

    const lines: string[] = [];
    let currentY = -1;
    let currentLine: string[] = [];

    for (const item of sorted.slice(0, 260)) {
      if (currentY < 0 || Math.abs(item.y - currentY) > 0.016) {
        if (currentLine.length > 0) lines.push(currentLine.join(' | '));
        currentY = item.y;
        currentLine = [item.text];
      } else {
        currentLine.push(item.text);
      }
    }
    if (currentLine.length > 0) lines.push(currentLine.join(' | '));

    sections.push(`--- PAGE ${pNum} EXTRACTED LABELS ---\n${lines.join('\n')}`);
  }
  return sections.join('\n\n');
}

function resolveHighlightsFromTerms(
  project: SchematicProject,
  terms: Array<{
    text: string;
    kind: 'source' | 'destination' | 'wire' | 'intermediate';
    page?: number;
  }>
): HighlightBox[] {
  const boxes: HighlightBox[] = [];
  const seen = new Set<string>();

  for (const entry of terms) {
    if (!entry.text || entry.text.trim().length < 2) continue;
    const candidatePages = entry.page
      ? project.pages.filter((p) => p.page === entry.page)
      : project.pages;

    const matches = findMatchingTextItems(candidatePages, [entry.text]);
    for (const { item } of matches.slice(0, 3)) {
      const key = `${item.page}:${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      boxes.push({
        page: item.page,
        x: item.x,
        y: item.y,
        w: item.w,
        h: item.h,
        label: item.text,
        kind: entry.kind,
      });
    }
  }
  return boxes;
}

async function callGeminiJsonSingle<T>(options: {
  useSharedProxy: boolean;
  apiKey: string;
  model: string;
  parts: GeminiPart[];
  schema: Record<string, unknown>;
  timeoutMs: number;
}): Promise<T> {
  const { useSharedProxy, apiKey, model, parts, schema, timeoutMs } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let response: Response;

    if (useSharedProxy) {
      response = await fetch('/api/gemini', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          parts,
          responseSchema: schema,
          temperature: 0.1,
        }),
      });
    } else {
      const url = `${GEMINI_API_BASE}/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;

      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json',
            responseSchema: schema,
          },
        }),
      });
    }

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      const err = new Error(extractCleanApiError(response.status, errBody)) as Error & {
        httpStatus?: number;
      };
      err.httpStatus = response.status;
      throw err;
    }

    const data = await response.json();
    const rawText: string | undefined =
      data?.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!rawText) {
      throw new Error('Gemini returned an empty response.');
    }

    return JSON.parse(rawText) as T;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Calls Gemini JSON API with automatic exponential backoff on transient 503/429 overload
 * and automatic fallback to secondary Gemini models if the primary model stays overloaded.
 */
async function callGeminiJson<T>(options: {
  useSharedProxy: boolean;
  apiKey: string;
  model: string;
  parts: GeminiPart[];
  schema: Record<string, unknown>;
  timeoutMs?: number;
  onStatus?: (status: string) => void;
  onModelUsed?: (model: string) => void;
}): Promise<T> {
  const {
    useSharedProxy,
    apiKey,
    model,
    parts,
    schema,
    timeoutMs = 45000,
    onStatus,
    onModelUsed,
  } = options;

  const modelsToTry = Array.from(
    new Set([model.trim(), ...FALLBACK_MODELS.filter((m) => m !== model.trim())])
  );

  let lastError: Error | null = null;

  for (let mIdx = 0; mIdx < modelsToTry.length; mIdx++) {
    const activeModel = modelsToTry[mIdx];
    const maxAttempts = mIdx === 0 ? 3 : 2;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        if (mIdx > 0 && attempt === 1) {
          onStatus?.(
            `${modelsToTry[mIdx - 1]} is busy — trying ${activeModel}…`
          );
        }
        const result = await callGeminiJsonSingle<T>({
          useSharedProxy,
          apiKey,
          model: activeModel,
          parts,
          schema,
          timeoutMs,
        });
        onModelUsed?.(activeModel);
        return result;
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        const status = (error as Error & { httpStatus?: number }).httpStatus;
        lastError = error;

        // Invalid API key / auth error -> do not waste time retrying other models
        if (status === 400 || status === 401 || status === 403) {
          throw error;
        }

        // Model not found (404) -> jump immediately to next fallback model
        if (status === 404) {
          break;
        }

        const isTransient =
          (typeof status === 'number' && isRetryableHttpStatus(status)) ||
          error.name === 'AbortError';

        if (!isTransient) {
          throw error;
        }

        if (attempt < maxAttempts) {
          const waitSec = attempt === 1 ? 2 : 4;
          onStatus?.(
            `${activeModel} high demand (${status || 'timeout'}) — retrying in ${waitSec}s…`
          );
          await sleep(waitSec * 1000);
        }
      }
    }
  }

  throw lastError || new Error('Gemini API is temporarily unavailable. Please try again shortly.');
}

const TRACE_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    searchedTerm: { type: 'STRING' },
    summary: { type: 'STRING' },
    connections: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          source: { type: 'STRING' },
          destination: { type: 'STRING' },
          wireTag: { type: 'STRING' },
          wireSpec: { type: 'STRING' },
          hops: { type: 'ARRAY', items: { type: 'STRING' } },
          pages: { type: 'ARRAY', items: { type: 'INTEGER' } },
          zone: { type: 'STRING' },
          notes: { type: 'STRING' },
          confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
        },
        required: ['source', 'destination', 'hops', 'pages', 'confidence'],
      },
    },
    highlightTerms: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          text: { type: 'STRING' },
          kind: {
            type: 'STRING',
            enum: ['source', 'destination', 'wire', 'intermediate'],
          },
          page: { type: 'INTEGER' },
        },
        required: ['text', 'kind'],
      },
    },
    neededPages: {
      type: 'ARRAY',
      items: { type: 'INTEGER' },
    },
  },
  required: ['searchedTerm', 'summary', 'connections'],
};

function buildCompactSheetDirectory(project: SchematicProject): string {
  if (!project.eplan?.detected || project.pageCount <= 6) return '';
  const rows = project.eplan.pages
    .filter(
      (pg) =>
        pg.kind === 'schematic' ||
        pg.kind === 'remote-terminal' ||
        pg.kind === 'plc-io' ||
        pg.kind === 'pneumatic-or-layout'
    )
    .map(
      (pg) =>
        `  Pg ${pg.pdfPage}: ${pg.mountingLocation} / ${pg.logicalPage} — ${pg.description}`
    );
  if (rows.length === 0) return '';
  return `\nFULL SCHEMATIC SHEET DIRECTORY (${project.pageCount} total PDF pages — use these 1-based PDF page numbers if you need additional pages in "neededPages"):\n${rows.join('\n')}\n`;
}

/**
 * Primary Query Entry Point:
 * Mode 2 (Gemini Vision AI) when online + API key configured,
 * with AUTOMATIC fallback to Mode 3 (Offline Local Vector/Rung/Cache Tracer)
 * whenever offline, forced offline, missing key, or network fails!
 */
export async function traceSchematicQuestion(params: {
  project: SchematicProject;
  pdfDoc: LoadedPdf;
  pdfData: ArrayBuffer;
  question: string;
  settings: AppSettings;
  useSharedKey?: boolean;
  onStatus?: (status: string) => void;
}): Promise<TraceAnswer> {
  const {
    project,
    pdfDoc,
    pdfData,
    question,
    settings,
    useSharedKey = false,
    onStatus,
  } = params;

  // Check offline conditions immediately
  if (settings.forceOffline) {
    onStatus?.('Offline mode enabled — running local schematic tracer…');
    return runOfflineTrace(project, question, 'Offline mode is manually enabled.');
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    onStatus?.('No internet connection — falling back to offline tracer…');
    return runOfflineTrace(
      project,
      question,
      'No internet connection detected. Automatically switched to local offline engine.'
    );
  }

  const hasLocalKey = settings.geminiApiKey.trim().length > 0;
  const shouldUseProxy = useSharedKey && !hasLocalKey;

  if (!useSharedKey && !hasLocalKey) {
    onStatus?.('No Gemini API key configured — using local offline tracer…');
    return runOfflineTrace(
      project,
      question,
      'Add a Gemini API key in Settings for full Gemini Vision wire tracing. Using local offline tracer.'
    );
  }

  try {
    onStatus?.('Locating candidate pages across schematic…');
    const { primary } = extractQueryTerms(question);
    const pageLimit = shouldUseProxy ? 4 : 6;
    const {
      candidatePages: initialCandidatePages,
      topMatchItems,
      eplanPreTrace,
    } = rankCandidatePagesForQuery(project, question, pageLimit);

    const sheetDirectoryBlock = buildCompactSheetDirectory(project);
    const maxNativeBytes = shouldUseProxy ? 2.2 * 1024 * 1024 : 8 * 1024 * 1024;
    const useNativePdf =
      project.pageCount <= 10 && pdfData.byteLength <= maxNativeBytes;

    const runVisionPass = async (
      pagesToInspect: number[],
      includeCrops: boolean,
      passLabel: string
    ): Promise<GeminiTracePayload> => {
      const parts: GeminiPart[] = [];

      const eplanContextBlock = project.eplan?.detected
        ? `\nEPLAN / IEC 81346 SCHEMATIC STRUCTURE DETECTED (${project.fileName}, ${project.pageCount} total PDF pages):
- Pages use =HigherFunction +MountingLocation (e.g. +MAIN ENCLOSURE, +TANGENTIAL TAPING-1, +RIGID, +CATERPILLAR, +RIGID LOADER-1) and logical sheet.column references (e.g. +MAIN ENCLOSURE/36.8 or 16.2 or 18.a.7).
- IMPORTANT: Logical sheet numbers (e.g. "36.8") are NOT the same as 1-based PDF page numbers! Always report 1-based PDF page numbers in the JSON "pages" and "neededPages" arrays, and put EPLAN refs (like "+MAIN ENCLOSURE/36.8") in "zone" / "notes".
- Attached PDF Pages in this pass:
${pagesToInspect
  .map((pNum) => {
    const pm = project.eplan?.pages.find((pg) => pg.pdfPage === pNum);
    return pm
      ? `  * PDF Page ${pNum} = ${pm.higherFunction} ${pm.mountingLocation} / Sheet ${pm.logicalPage} (${pm.description})`
      : `  * PDF Page ${pNum}`;
  })
  .join('\n')}${
            eplanPreTrace && eplanPreTrace.connections.length > 0
              ? `\n- Local EPLAN topology pre-trace hints (verify visually against the drawings below!):\n${eplanPreTrace.connections
                  .slice(0, 6)
                  .map(
                    (c) =>
                      `  * ${c.source} --[Wire ${c.wireTag || '?'}]--> ${c.destination} (PDF Pages: ${c.pages.join(', ')})`
                  )
                  .join('\n')}`
              : ''
          }${sheetDirectoryBlock}`
        : `\nACTIVE SCHEMATIC: ${project.fileName} (${project.pageCount} total PDF pages).\n`;

      const systemPrompt = `You are an expert industrial machinery electrical & controls technician analyzing an EPLAN / IEC-81346 PDF wiring schematic.
The user is standing at a machine or control panel and asking:
"${question}"
${eplanContextBlock}
TASK:
1. Interpret shop-floor terms and minor typos intelligently (e.g. "caterpuller" = "Caterpillar", "main panel" = "+MAIN ENCLOSURE", "VFD" = "Drive/-xDRV1", "PLC" = "CPU/-15A1 or DI/DO module"). Locate the device, signal, wire number (e.g. "17-2", "16-4"), pin, or terminal strip ("-36X2:3", "+CATERPILLAR-2X2:3") the user is asking about ("${primary}").
2. Visually follow the exact wire line(s), vertical rotated wire numbers, terminal strips (-36X2, -2X2, -6X1, -6X3, -26X1, etc.), pin colors/numbers, and EPLAN interruption points (red arrows pointing to +MAIN ENCLOSURE/36.8, -15A1:8:0, etc.) across sheets to find what is on the OTHER END to terminate to the panel, PLC module, drive, relay, or remote field box.
3. If a wire passes through a terminal strip between enclosures (e.g. +CATERPILLAR -2ENC1:A -> +CATERPILLAR-2X2:3 -> Wire 16-4 -> +MAIN ENCLOSURE-36X2:3 -> PLC -15A1:8:0 I2.0), list BOTH the immediate terminal strip termination AND the final destination clearly in "destination" and list every hop in "hops".
4. If multiple terminals/wires belong to that device (e.g. Encoder VCC, 0V, A, A', B, B', 0, 0', SH, or BOTH a Drive Encoder -6ENC1 and a Meter Counter Encoder -2ENC1), list EACH distinct wire/pin termination as its own entry in "connections".
5. Be exact with enclosure prefixes (+MAIN ENCLOSURE, +CATERPILLAR, etc.), terminal strip:pin numbers (-36X2:3), wire numbers (16-4), wire colors (YE, PK, GN, RD, etc.), signal names (I2.0, CTR_MENC_CHA), and 1-based PDF page numbers. Never fabricate a terminal label you cannot read.
6. In "highlightTerms", include exact short text labels visible on those PDF pages (source, wire number, intermediate terminal, destination) so the UI highlights them directly on the PDF.
7. CRITICAL FOR MULTI-PAGE PDFs: If the Full Sheet Directory or cross-sheet arrows show that additional 1-based PDF pages (not yet attached above!) are needed to complete or find the requested wiring, list those 1-based PDF page numbers (up to 6) in "neededPages" so the app can fetch them immediately!`;

      parts.push({ text: systemPrompt });

      if (useNativePdf) {
        parts.push({
          inline_data: {
            mime_type: 'application/pdf',
            data: arrayBufferToBase64(pdfData),
          },
        });
      } else {
        const targetDim = shouldUseProxy ? 1650 : 2200;
        for (const pNum of pagesToInspect.slice(0, pageLimit)) {
          const pm = project.eplan?.pages.find((pg) => pg.pdfPage === pNum);
          onStatus?.(
            `${passLabel}Rendering PDF Pg ${pNum}${pm ? ` (${pm.mountingLocation} / ${pm.logicalPage})` : ''} for Gemini Vision…`
          );
          const rendered = await renderPageToImageBase64(pdfDoc, pNum, targetDim, 'image/jpeg');
          parts.push({
            text: `High-resolution image of PDF Page ${pNum}${
              pm ? ` [${pm.mountingLocation} / Sheet ${pm.logicalPage}: ${pm.description}]` : ''
            }:`,
          });
          parts.push({
            inline_data: {
              mime_type: rendered.mimeType,
              data: rendered.base64,
            },
          });
        }
      }

      // Add up to 2 zoomed high-res crops around top local text matches so tiny 4pt labels are unmistakable
      if (includeCrops) {
        for (const m of topMatchItems
          .filter((tm) => pagesToInspect.includes(tm.item.page))
          .slice(0, 2)) {
          const crop = await renderCropAroundBoxBase64(pdfDoc, {
            page: m.item.page,
            x: m.item.x,
            y: m.item.y,
            w: m.item.w,
            h: m.item.h,
            kind: 'source',
          });
          parts.push({
            text: `Zoomed detail crop around "${m.item.text}" on Page ${m.item.page}:`,
          });
          parts.push({
            inline_data: {
              mime_type: crop.mimeType,
              data: crop.base64,
            },
          });
        }
      }

      // Include extracted vector text layout hint to double-check tiny characters
      const textHint = buildCompactTextHint(project, pagesToInspect);
      if (textHint) {
        parts.push({
          text: `Reference OCR/PDF text extracted from attached pages (use to verify exact spellings of small labels):\n${textHint}`,
        });
      }

      onStatus?.(`${passLabel}Tracing schematic with ${settings.geminiModel}…`);

      return callGeminiJson<GeminiTracePayload>({
        useSharedProxy: shouldUseProxy,
        apiKey: settings.geminiApiKey,
        model: settings.geminiModel,
        parts,
        schema: TRACE_RESPONSE_SCHEMA,
        onStatus,
        onModelUsed: (m) => {
          actualModelUsed = m;
        },
      });
    };

    let actualModelUsed = settings.geminiModel;
    let candidatePages = initialCandidatePages;
    let parsed = await runVisionPass(candidatePages, true, '');

    // Automatic self-correcting 2nd Vision pass if Gemini spotted additional needed pages in the Sheet Directory / cross-refs!
    if (!useNativePdf && parsed.neededPages && parsed.neededPages.length > 0) {
      const unseenNeeded = Array.from(
        new Set(
          parsed.neededPages.filter(
            (p) =>
              Number.isInteger(p) &&
              p >= 1 &&
              p <= project.pageCount &&
              !candidatePages.includes(p)
          )
        )
      );

      if (unseenNeeded.length > 0 && (parsed.connections.length === 0 || unseenNeeded.length >= 1)) {
        // Prioritize the newly requested pages + any already-useful cited pages up to pageLimit
        const usefulExisting = Array.from(
          new Set((parsed.connections || []).flatMap((c) => c.pages || []))
        ).filter((p) => candidatePages.includes(p));

        const retryPages = Array.from(
          new Set([...unseenNeeded, ...usefulExisting, ...candidatePages])
        )
          .slice(0, pageLimit)
          .sort((a, b) => a - b);

        onStatus?.(
          `Following cross-sheet references to PDF page(s) ${unseenNeeded.join(', ')}…`
        );
        const secondPass = await runVisionPass(retryPages, false, 'Pass 2: ');
        if (secondPass.connections.length >= parsed.connections.length) {
          parsed = secondPass;
          candidatePages = retryPages;
        }
      }
    }

    const connections: WireConnection[] = (parsed.connections || []).map(
      (c, idx) => ({
        id: `gem-${Date.now()}-${idx}`,
        source: c.source,
        destination: c.destination,
        wireTag: c.wireTag || undefined,
        wireSpec: c.wireSpec || undefined,
        hops: c.hops?.length ? c.hops : [c.source, c.destination],
        pages: c.pages?.length ? c.pages : candidatePages.slice(0, 1),
        zone: c.zone || undefined,
        notes: c.notes || undefined,
        confidence: c.confidence || 'medium',
        origin: 'gemini',
      })
    );

    const highlightTerms = parsed.highlightTerms || [];
    // Ensure source/destination/wire tags also get highlighted even if Gemini omitted highlightTerms
    for (const c of connections) {
      highlightTerms.push({ text: c.source, kind: 'source', page: c.pages[0] });
      if (c.wireTag) {
        highlightTerms.push({ text: c.wireTag, kind: 'wire', page: c.pages[0] });
      }
      highlightTerms.push({
        text: c.destination.split('->').pop()?.trim() || c.destination,
        kind: 'destination',
        page: c.pages[c.pages.length - 1],
      });
    }

    const highlights = resolveHighlightsFromTerms(project, highlightTerms);
    const citedPages = Array.from(
      new Set([
        ...connections.flatMap((c) => c.pages),
        ...highlights.map((h) => h.page),
      ])
    ).sort((a, b) => a - b);

    return {
      id: `ans-${Date.now()}`,
      question,
      searchedTerm: parsed.searchedTerm || primary || question,
      timestamp: Date.now(),
      engine: 'gemini',
      summary: parsed.summary || 'Trace complete.',
      connections,
      highlights,
      citedPages,
      modelUsed: actualModelUsed,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network or API error';
    const isNetwork =
      msg.includes('Failed to fetch') ||
      msg.includes('NetworkError') ||
      msg.includes('AbortError') ||
      (typeof navigator !== 'undefined' && !navigator.onLine);

    const fallbackReason = isNetwork
      ? `Internet unreachable (${msg}). Automatically fell back to offline schematic engine.`
      : `Gemini request failed (${msg}). Automatically fell back to offline schematic engine.`;

    onStatus?.('Gemini unavailable — falling back to offline engine…');
    return runOfflineTrace(project, question, fallbackReason);
  }
}

const FULL_INDEX_SCHEMA = {
  type: 'OBJECT',
  properties: {
    connections: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          source: { type: 'STRING' },
          destination: { type: 'STRING' },
          wireTag: { type: 'STRING' },
          wireSpec: { type: 'STRING' },
          hops: { type: 'ARRAY', items: { type: 'STRING' } },
          pages: { type: 'ARRAY', items: { type: 'INTEGER' } },
          zone: { type: 'STRING' },
          notes: { type: 'STRING' },
          confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
        },
        required: ['source', 'destination', 'hops', 'pages', 'confidence'],
      },
    },
  },
  required: ['connections'],
};

/**
 * Online Pre-Indexer:
 * Extracts the wire/termination schedule from the schematic with Gemini in small
 * resilient batches (3 pages per call, with automatic 503 retry + fallback model)
 * so large 144-page schematics never choke on a single overloaded request!
 */
export async function preIndexSchematicWithGemini(params: {
  project: SchematicProject;
  pdfDoc: LoadedPdf;
  pdfData: ArrayBuffer;
  settings: AppSettings;
  useSharedKey?: boolean;
  onStatus?: (status: string) => void;
  onBatchComplete?: (batchConnections: WireConnection[], modelUsed: string) => Promise<void> | void;
}): Promise<{ connections: WireConnection[]; modelUsed: string; partialWarning?: string }> {
  const {
    project,
    pdfDoc,
    pdfData,
    settings,
    useSharedKey = false,
    onStatus,
    onBatchComplete,
  } = params;

  const hasLocalKey = settings.geminiApiKey.trim().length > 0;
  const shouldUseProxy = useSharedKey && !hasLocalKey;

  if (!useSharedKey && !hasLocalKey) {
    throw new Error('Please add a Gemini API key in Settings first.');
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Connect to the internet to pre-index with Gemini.');
  }

  const basePrompt = `Extract a complete, accurate wire & terminal termination table from these electrical/control schematic pages for offline field lookup.
For every wire run / signal / device connection visible, record:
- source: field device / pin / terminal on one end (include +ENCLOSURE prefix when shown)
- destination: panel terminal block and/or PLC / relay / drive / power destination on the other end (follow cross-sheet references when visible!)
- wireTag: exact wire number or tag (e.g. 17-2, 16-4, W-101)
- wireSpec: color, gauge, or signal type if shown
- hops: ordered list of every node along the wire
- pages: 1-based PDF page numbers involved
- notes: any shield/jumper/voltage/device description notes
Be thorough and accurate.`;

  type IndexResponse = {
    connections: Array<{
      source: string;
      destination: string;
      wireTag?: string;
      wireSpec?: string;
      hops: string[];
      pages: number[];
      zone?: string;
      notes?: string;
      confidence: 'high' | 'medium' | 'low';
    }>;
  };

  let lastModelUsed = settings.geminiModel;
  const mapRows = (rows: IndexResponse['connections'], defaultPage: number): WireConnection[] =>
    (rows || []).map((c, idx) => ({
      id: `ai-idx-${Date.now()}-${defaultPage}-${idx}`,
      source: c.source,
      destination: c.destination,
      wireTag: c.wireTag || undefined,
      wireSpec: c.wireSpec || undefined,
      hops: c.hops?.length ? c.hops : [c.source, c.destination],
      pages: c.pages?.length ? c.pages : [defaultPage],
      zone: c.zone || undefined,
      notes: c.notes || undefined,
      confidence: c.confidence || 'high',
      origin: 'gemini',
    }));

  const maxNativeBytes = shouldUseProxy ? 2.2 * 1024 * 1024 : 8 * 1024 * 1024;
  if (project.pageCount <= 10 && pdfData.byteLength <= maxNativeBytes) {
    onStatus?.(`Pre-indexing ${project.pageCount}-page schematic with ${settings.geminiModel}…`);
    const parts: GeminiPart[] = [
      { text: basePrompt },
      {
        inline_data: {
          mime_type: 'application/pdf',
          data: arrayBufferToBase64(pdfData),
        },
      },
    ];
    const parsed = await callGeminiJson<IndexResponse>({
      useSharedProxy: shouldUseProxy,
      apiKey: settings.geminiApiKey,
      model: settings.geminiModel,
      parts,
      schema: FULL_INDEX_SCHEMA,
      timeoutMs: 60000,
      onStatus,
      onModelUsed: (m) => {
        lastModelUsed = m;
      },
    });
    const connections = mapRows(parsed.connections, 1);
    await onBatchComplete?.(connections, lastModelUsed);
    return { connections, modelUsed: lastModelUsed };
  }

  // Multi-page industrial PDF (e.g. 144 pages):
  // Process in small 3-page batches so each request stays lightweight, fast, and resilient to 503 demand spikes!
  const pageLimit = shouldUseProxy ? 9 : 12;
  const batchSize = 3;
  const targetDim = 1500;

  const prioritized = project.eplan?.detected
    ? project.eplan.pages
        .filter(
          (p) =>
            p.kind === 'remote-terminal' ||
            p.kind === 'plc-io' ||
            p.kind === 'schematic'
        )
        .sort((a, b) => {
          const rank = (k: string) =>
            k === 'remote-terminal' ? 0 : k === 'plc-io' ? 1 : 2;
          return rank(a.kind) - rank(b.kind) || a.pdfPage - b.pdfPage;
        })
        .map((p) => p.pdfPage)
        .slice(0, pageLimit)
    : Array.from(
        { length: Math.min(project.pageCount, pageLimit) },
        (_, i) => i + 1
      );

  const batches: number[][] = [];
  for (let i = 0; i < prioritized.length; i += batchSize) {
    batches.push(prioritized.slice(i, i + batchSize));
  }

  const allConnections: WireConnection[] = [];
  const failedBatchErrors: string[] = [];

  for (let bIdx = 0; bIdx < batches.length; bIdx++) {
    const batchPages = batches[bIdx];
    const batchLabel = `Batch ${bIdx + 1}/${batches.length} (Pg ${batchPages.join(', ')})`;
    const parts: GeminiPart[] = [{ text: basePrompt }];

    for (const p of batchPages) {
      const pm = project.eplan?.pages.find((pg) => pg.pdfPage === p);
      onStatus?.(`${batchLabel}: Rendering page ${p}…`);
      const img = await renderPageToImageBase64(pdfDoc, p, targetDim, 'image/jpeg');
      parts.push({
        text: `PDF Page ${p}${
          pm ? ` [${pm.mountingLocation} / Sheet ${pm.logicalPage}: ${pm.description}]` : ''
        }:`,
      });
      parts.push({ inline_data: { mime_type: img.mimeType, data: img.base64 } });
    }

    const hint = buildCompactTextHint(project, batchPages);
    if (hint) {
      parts.push({ text: `Reference PDF text on these pages:\n${hint}` });
    }

    onStatus?.(`${batchLabel}: Extracting wire table with ${lastModelUsed}…`);

    try {
      const parsed = await callGeminiJson<IndexResponse>({
        useSharedProxy: shouldUseProxy,
        apiKey: settings.geminiApiKey,
        model: lastModelUsed,
        parts,
        schema: FULL_INDEX_SCHEMA,
        timeoutMs: 60000,
        onStatus: (s) => onStatus?.(`${batchLabel}: ${s}`),
        onModelUsed: (m) => {
          lastModelUsed = m;
        },
      });
      const batchConns = mapRows(parsed.connections, batchPages[0]);
      allConnections.push(...batchConns);
      if (batchConns.length > 0) {
        await onBatchComplete?.(batchConns, lastModelUsed);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Batch failed';
      failedBatchErrors.push(`${batchLabel}: ${msg}`);
      // If auth error, stop immediately
      if (/HTTP (400|401|403)/.test(msg)) {
        throw err;
      }
    }
  }

  if (allConnections.length === 0 && failedBatchErrors.length > 0) {
    throw new Error(failedBatchErrors[0]);
  }

  return {
    connections: allConnections,
    modelUsed: lastModelUsed,
    partialWarning:
      failedBatchErrors.length > 0
        ? `Saved ${allConnections.length} wire runs, but ${failedBatchErrors.length} batch(es) skipped due to temporary Gemini demand. You can run Pre-Index again later.`
        : undefined,
  };
}
