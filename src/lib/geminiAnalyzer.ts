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

async function callGeminiJson<T>(
  options: {
    useSharedProxy: boolean;
    apiKey: string;
    model: string;
    parts: GeminiPart[];
    schema: Record<string, unknown>;
    timeoutMs?: number;
  }
): Promise<T> {
  const { useSharedProxy, apiKey, model, parts, schema, timeoutMs = 45000 } = options;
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
      throw new Error(
        `Gemini API HTTP ${response.status}${
          errBody ? `: ${errBody.slice(0, 180)}` : ''
        }`
      );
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
      });
    };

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
      modelUsed: settings.geminiModel,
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
 * Extracts the complete wire/termination schedule from the schematic with Gemini
 * and caches it locally in IndexedDB so offline field lookups have AI-grade accuracy!
 */
export async function preIndexSchematicWithGemini(params: {
  project: SchematicProject;
  pdfDoc: LoadedPdf;
  pdfData: ArrayBuffer;
  settings: AppSettings;
  useSharedKey?: boolean;
  onStatus?: (status: string) => void;
}): Promise<WireConnection[]> {
  const {
    project,
    pdfDoc,
    pdfData,
    settings,
    useSharedKey = false,
    onStatus,
  } = params;

  const hasLocalKey = settings.geminiApiKey.trim().length > 0;
  const shouldUseProxy = useSharedKey && !hasLocalKey;

  if (!useSharedKey && !hasLocalKey) {
    throw new Error('Please add a Gemini API key in Settings first.');
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Connect to the internet to pre-index with Gemini.');
  }

  onStatus?.('Sending schematic to Gemini to build offline termination cache…');

  const parts: GeminiPart[] = [
    {
      text: `Extract a complete, accurate wire & terminal termination table from this electrical/control schematic for offline field lookup.
For every wire run / signal / device connection across all pages, record:
- source: field device / pin / terminal on one end
- destination: panel terminal block and/or PLC / relay / starter / power destination on the other end (follow cross-sheet references when visible!)
- wireTag: exact wire number or tag (e.g. W-101, 402)
- wireSpec: color, gauge, or signal type if shown
- hops: ordered list of every node along the wire
- pages: page numbers involved
- notes: any shield/jumper/voltage notes
Be thorough and accurate.`,
    },
  ];

  const maxNativeBytes = shouldUseProxy ? 2.2 * 1024 * 1024 : 8 * 1024 * 1024;
  if (project.pageCount <= 10 && pdfData.byteLength <= maxNativeBytes) {
    parts.push({
      inline_data: {
        mime_type: 'application/pdf',
        data: arrayBufferToBase64(pdfData),
      },
    });
  } else {
    const pageLimit = shouldUseProxy ? 6 : 10;
    const targetDim = shouldUseProxy ? 1500 : 1800;
    // Prioritize EPLAN Remote Terminal & PLC I/O pages for huge multi-sheet books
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

    for (let i = 0; i < prioritized.length; i++) {
      const p = prioritized[i];
      const pm = project.eplan?.pages.find((pg) => pg.pdfPage === p);
      onStatus?.(`Rendering page ${p} (${i + 1}/${prioritized.length})…`);
      const img = await renderPageToImageBase64(pdfDoc, p, targetDim, 'image/jpeg');
      parts.push({
        text: `PDF Page ${p}${
          pm ? ` [${pm.mountingLocation} / Sheet ${pm.logicalPage}: ${pm.description}]` : ''
        }:`,
      });
      parts.push({ inline_data: { mime_type: img.mimeType, data: img.base64 } });
    }
  }

  const parsed = await callGeminiJson<{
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
  }>({
    useSharedProxy: shouldUseProxy,
    apiKey: settings.geminiApiKey,
    model: settings.geminiModel,
    parts,
    schema: FULL_INDEX_SCHEMA,
    timeoutMs: 60000,
  });

  return (parsed.connections || []).map((c, idx) => ({
    id: `ai-idx-${Date.now()}-${idx}`,
    source: c.source,
    destination: c.destination,
    wireTag: c.wireTag || undefined,
    wireSpec: c.wireSpec || undefined,
    hops: c.hops?.length ? c.hops : [c.source, c.destination],
    pages: c.pages?.length ? c.pages : [1],
    zone: c.zone || undefined,
    notes: c.notes || undefined,
    confidence: c.confidence || 'high',
    origin: 'gemini',
  }));
}
