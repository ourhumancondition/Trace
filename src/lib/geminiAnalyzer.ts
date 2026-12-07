import { runEplanOfflineQuery } from './eplanParser';
import type { LoadedPdf } from './pdfEngine';
import {
  renderCropAroundBoxBase64,
  renderPageToImageBase64,
} from './pdfEngine';
import {
  extractQueryTerms,
  findMatchingTextItems,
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
  },
  required: ['searchedTerm', 'summary', 'connections'],
};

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
    const { primary, tokens } = extractQueryTerms(question);

    // Run deterministic EPLAN IEC-81346 router first — pinpoints the exact 2-5 pages even in a 144-page schematic!
    const eplanPreTrace = project.eplan?.detected
      ? runEplanOfflineQuery(project.eplan, primary, tokens)
      : null;

    const localMatches = findMatchingTextItems(project.pages, tokens);

    // Determine candidate pages to inspect (prioritize EPLAN-stitched multi-sheet pages!)
    const candidatePageSet = new Set<number>();
    if (eplanPreTrace) {
      for (const p of eplanPreTrace.citedPages.slice(0, 6)) {
        candidatePageSet.add(p);
      }
    }
    for (const m of localMatches.slice(0, 12)) {
      // Skip TOC/part-list/terminal-overview unless nothing else matched
      const pMeta = project.eplan?.pages.find((pg) => pg.pdfPage === m.item.page);
      if (
        pMeta &&
        (pMeta.kind === 'toc' || pMeta.kind === 'terminal-overview') &&
        candidatePageSet.size > 0
      ) {
        continue;
      }
      candidatePageSet.add(m.item.page);
    }

    // Also include all pages if schematic is compact (<= 6 pages) so multi-sheet jumps are never missed
    if (project.pageCount <= 6) {
      for (let p = 1; p <= project.pageCount; p++) candidatePageSet.add(p);
    } else if (candidatePageSet.size === 0) {
      for (let p = 1; p <= Math.min(6, project.pageCount); p++) {
        candidatePageSet.add(p);
      }
    }

    const candidatePages = Array.from(candidatePageSet)
      .sort((a, b) => a - b)
      .slice(0, 6);

    const parts: GeminiPart[] = [];

    const eplanContextBlock = project.eplan?.detected
      ? `\nEPLAN / IEC 81346 SCHEMATIC STRUCTURE DETECTED:
- Pages use =HigherFunction +MountingLocation (e.g. +MAIN ENCLOSURE, +TANGENTIAL TAPING-1, +RIGID, +RIGID LOADER-1) and logical sheet.column references (e.g. +MAIN ENCLOSURE/26.2 or 17.2 or 18.a.7).
- IMPORTANT: Logical sheet numbers (e.g. "26.2") are NOT the same as 1-based PDF page numbers! Always report 1-based PDF page numbers in the JSON "pages" array, and put EPLAN refs (like "+MAIN ENCLOSURE/26.2") in "zone" / "notes".
- Candidate PDF Page Mapping:
${candidatePages
  .map((pNum) => {
    const pm = project.eplan?.pages.find((pg) => pg.pdfPage === pNum);
    return pm
      ? `  * PDF Page ${pNum} = ${pm.higherFunction} ${pm.mountingLocation} / Sheet ${pm.logicalPage} (${pm.description})`
      : `  * PDF Page ${pNum}`;
  })
  .join('\n')}${
          eplanPreTrace && eplanPreTrace.connections.length > 0
            ? `\n- Local EPLAN topology pre-trace hints (verify visually against the drawings below!):\n${eplanPreTrace.connections
                .slice(0, 4)
                .map(
                  (c) =>
                    `  * ${c.source} --[Wire ${c.wireTag || '?'}]--> ${c.destination} (PDF Pages: ${c.pages.join(', ')})`
                )
                .join('\n')}`
            : ''
        }\n`
      : '';

    const systemPrompt = `You are an expert industrial machinery electrical & controls technician analyzing an EPLAN / IEC-81346 PDF wiring schematic.
The user is standing at a machine or control panel and asking:
"${question}"
${eplanContextBlock}
TASK:
1. Locate the known device, signal, wire number (e.g. "17-2", "23-12"), pin, or terminal strip ("-26X1:2", "+RIGID-1X1:48") the user is asking about ("${primary}").
2. Visually follow the exact wire line(s), vertical rotated wire numbers, terminal strips (-26X1, -1X1, etc.), and EPLAN interruption points (red arrows pointing to +MAIN ENCLOSURE/26.2, -17A1:3, etc.) across sheets to find what is on the OTHER END to terminate to the panel, PLC module, relay, drive, or remote field box.
3. If a wire passes through a terminal strip between enclosures (e.g. Field Device -1S2 -> +TANGENTIAL TAPING-1-1X1:2 -> Wire 17-2 -> +MAIN ENCLOSURE-26X1:2 -> PLC -17A1:3 I4.3), list BOTH the immediate terminal strip termination AND the final destination clearly in "destination" and list every hop in "hops".
4. If multiple terminals/wires belong to that device (e.g. +, -, Shield, NO/NC contacts, Encoder pins 1..8), list each distinct termination as its own entry in "connections".
5. Be exact with enclosure prefixes (+MAIN ENCLOSURE, +RIGID, etc.), terminal strip:pin numbers (-26X1:2), wire numbers (17-2), signal names (I4.3), and 1-based PDF page numbers. Never fabricate a terminal label you cannot read.
6. In "highlightTerms", include exact short text labels visible on those PDF pages (source, wire number, intermediate terminal, destination) so the UI highlights them directly on the PDF.`;

    parts.push({ text: systemPrompt });

    // Keep serverless proxy payload well below Vercel's 4.5MB limit (~2.4MB raw PDF max when proxied);
    // for larger PDFs or multi-sheet EPLAN books, render crisp high-res JPEGs of only candidate pages!
    const maxNativeBytes = shouldUseProxy ? 2.2 * 1024 * 1024 : 8 * 1024 * 1024;
    const useNativePdf =
      project.pageCount <= 10 && pdfData.byteLength <= maxNativeBytes;
    if (useNativePdf) {
      parts.push({
        inline_data: {
          mime_type: 'application/pdf',
          data: arrayBufferToBase64(pdfData),
        },
      });
    } else {
      const pageLimit = shouldUseProxy ? 4 : 6;
      const targetDim = shouldUseProxy ? 1650 : 2200;
      for (const pNum of candidatePages.slice(0, pageLimit)) {
        const pm = project.eplan?.pages.find((pg) => pg.pdfPage === pNum);
        onStatus?.(
          `Rendering PDF Pg ${pNum}${pm ? ` (${pm.mountingLocation} / ${pm.logicalPage})` : ''} for Gemini Vision…`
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
    for (const m of localMatches.slice(0, 2)) {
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

    // Include extracted vector text layout hint to double-check tiny characters
    const textHint = buildCompactTextHint(project, candidatePages);
    if (textHint) {
      parts.push({
        text: `Reference OCR/PDF text extracted from candidate pages (use to verify exact spellings of small labels):\n${textHint}`,
      });
    }

    onStatus?.(`Tracing schematic with ${settings.geminiModel}…`);

    const parsed = await callGeminiJson<GeminiTracePayload>({
      useSharedProxy: shouldUseProxy,
      apiKey: settings.geminiApiKey,
      model: settings.geminiModel,
      parts,
      schema: TRACE_RESPONSE_SCHEMA,
    });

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
