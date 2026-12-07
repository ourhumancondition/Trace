import { runEplanOfflineQuery } from './eplanParser';
import type {
  HighlightBox,
  PageIndex,
  SchematicProject,
  TextItemBox,
  TraceAnswer,
  VectorSegment,
  WireConnection,
} from '../types/schematic';

const STOP_WORDS = new Set([
  'what',
  'which',
  'where',
  'when',
  'how',
  'who',
  'does',
  'do',
  'did',
  'is',
  'are',
  'was',
  'be',
  'to',
  'from',
  'on',
  'in',
  'at',
  'of',
  'for',
  'by',
  'the',
  'a',
  'an',
  'i',
  'we',
  'you',
  'my',
  'me',
  'it',
  'this',
  'that',
  'terminal',
  'terminals',
  'connect',
  'connected',
  'connects',
  'terminate',
  'terminates',
  'terminated',
  'termination',
  'land',
  'lands',
  'go',
  'goes',
  'going',
  'wire',
  'wires',
  'wired',
  'cable',
  'lead',
  'leads',
  'panel',
  'other',
  'end',
  'side',
  'schematic',
  'drawing',
  'diagram',
  'sheet',
  'page',
  'pin',
  'pins',
  'block',
  'strip',
  'find',
  'trace',
  'search',
  'look',
  'up',
  'show',
  'tell',
  'check',
  'into',
  'onto',
  'with',
  'and',
  'or',
  'should',
  'can',
  'need',
  'get',
]);

// Patterns recognizing electrical terminals, panel I/O, wire numbers, and devices (including IEC 81346 / EPLAN)
const TERMINAL_REGEX =
  /\b(TB\d*[-:/]?\d+[A-Z]?|TS\d*[-:/]?\d+|[-+]?\d{0,3}X\d+[-:/]?\d*|TERM\s*\d+|PLC|I\d+\.\d+|Q\d+\.\d+|PIW\d+|PQW\d+|I:\d+[/.]\d+|O:\d+[/.]\d+|AI[-:/]?\d+[:/]?\d*|AO[-:/]?\d+[:/]?\d*|DI[-:/]?\d+[:/]?\d*|DO[-:/]?\d+[:/]?\d*|SLOT\s*\d+|CH\s*\d+|J\d+[-:/]?\d*|P\d+[-:/]?\d+|CN\d+[-:/]?\d+|-\d{1,2}(A|K|R|Q|F|DRV|SFR|SWC)\d+(:[A-Z0-9./]+)?|K\d+[-:/]?\d*|CR\d+[-:/]?\d*|CB\d+|FU\d+|VFD|24VDC\d*|0VDC\d*|SF24V|SF0V|120VAC|COM|GND|PE|L[123]|NEU)\b/i;

const TERMINAL_BLOCK_ONLY =
  /(TB\d*[-:/]?\d+[A-Z]?|TS\d*[-:/]?\d+|-\d{1,3}X\d+(?::\d+)?|X\d+[-:/]\d+|J\d+[-:/]\d+)/i;

const WIRE_TAG_REGEX =
  /\b(\d{1,2}-\d{1,3}[A-Z]?|W[-#]?\d{2,5}[A-Z]?|#\d{2,5}[A-Z]?|\d{3,4}[A-Z]?)\b/i;

const WIRE_SPEC_REGEX =
  /\b(RED|BLK|BLU|WHT|GRN|YEL|ORN|BRN|VIO|GRY|BLU-WHT|WHT-BLU|BLK-WHT|RED-BLK|14AWG|16AWG|18AWG|20AWG|22AWG|4-20MA|SHIELD|SHLD)\b/i;

export function normalizeTag(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Extracts the core searchable schematic identifier(s) from a natural-language question
 * like "What terminal do I connect FT-201 to?" -> "FT-201"
 */
export function extractQueryTerms(question: string): {
  primary: string;
  tokens: string[];
} {
  // Preserve electrical punctuation (-, +, :, /, ., _) while stripping sentence punctuation
  const cleaned = question
    .replace(/[?!,;()"'`]/g, ' ')
    .replace(/\.(?=\s|$)/g, ' ')
    .trim();
  if (!cleaned) return { primary: '', tokens: [] };

  // Check if user quoted something explicitly
  const quoted = question.match(/["'`]([^"'`]+)["'`]/);
  if (quoted && quoted[1].trim().length >= 2) {
    const q = quoted[1].trim();
    return { primary: q, tokens: [q] };
  }

  const rawWords = cleaned.split(/\s+/).filter(Boolean);
  const candidates = rawWords.filter((w) => {
    const lower = w.toLowerCase();
    if (STOP_WORDS.has(lower)) return false;
    return w.length >= 2 || /\d/.test(w);
  });

  if (candidates.length === 0) {
    return { primary: cleaned, tokens: rawWords };
  }

  // Prefer tokens that look like EPLAN / equipment / wire / terminal designators (e.g. 17-2, -26X1:2, +RIGID-1X1:48, I4.3, FT-201)
  const scored = candidates.map((tok) => {
    let score = 0;
    if (/^\d{1,2}-\d{1,3}[A-Z]?$/i.test(tok)) score += 9; // EPLAN wire number like "17-2"
    if (/[:/]/.test(tok)) score += 7; // Terminal pin like "-26X1:2" or "+RIGID/3.8"
    if (/^[+-]/.test(tok)) score += 5; // IEC 81346 prefix "-17A1", "+MAIN"
    if (/\d/.test(tok)) score += 4;
    if (/[-._]/.test(tok)) score += 3;
    if (/^[A-Z0-9\-:/+.]+$/.test(tok)) score += 2;
    if (tok.length >= 3) score += 1;
    return { tok, score };
  });
  scored.sort((a, b) => b.score - a.score);

  const primary =
    scored[0].score >= 5 ? scored[0].tok : candidates.join(' ');
  const tokens = Array.from(new Set([primary, ...scored.map((s) => s.tok)]));

  return { primary, tokens };
}

export function scoreTextMatch(itemText: string, query: string): number {
  const t = itemText.trim().toUpperCase();
  const q = query.trim().toUpperCase();
  if (!q || !t) return 0;

  if (t === q) return 100;
  const nt = normalizeTag(t);
  const nq = normalizeTag(q);
  if (!nq || !nt) return 0;
  if (nt === nq) return 95;

  // Word-boundary match
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`(^|[^A-Z0-9])${escaped}($|[^A-Z0-9])`).test(t)) return 88;
  if (t.includes(q)) return 75;
  if (nq.length >= 3 && nt.includes(nq)) return 65;

  // Reverse containment for short labels inside multi-word query
  if (nt.length >= 3 && nq.includes(nt)) return 45;

  return 0;
}

export function findMatchingTextItems(
  pages: PageIndex[],
  terms: string[]
): Array<{ item: TextItemBox; score: number }> {
  const results: Array<{ item: TextItemBox; score: number }> = [];
  for (const page of pages) {
    for (const item of page.textItems) {
      let best = 0;
      for (const term of terms) {
        const s = scoreTextMatch(item.text, term);
        if (s > best) best = s;
      }
      if (best >= 60) {
        results.push({ item, score: best });
      }
    }
  }
  results.sort((a, b) => b.score - a.score || a.item.page - b.item.page);
  return results;
}

function pointToSegmentDist(
  px: number,
  py: number,
  s: VectorSegment
): number {
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(px - s.x1, py - s.y1);
  let t = ((px - s.x1) * dx + (py - s.y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const projX = s.x1 + t * dx;
  const projY = s.y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

function boxCenter(b: TextItemBox): [number, number] {
  return [b.x + b.w / 2, b.y + b.h / 2];
}

function distBoxToSegment(b: TextItemBox, s: VectorSegment): number {
  const points: Array<[number, number]> = [
    [b.x, b.y + b.h / 2],
    [b.x + b.w, b.y + b.h / 2],
    [b.x + b.w / 2, b.y],
    [b.x + b.w / 2, b.y + b.h],
    [b.x + b.w / 2, b.y + b.h / 2],
  ];
  let best = Infinity;
  for (const [px, py] of points) {
    const d = pointToSegmentDist(px, py, s);
    if (d < best) best = d;
  }
  return best;
}

function segmentsConnected(a: VectorSegment, b: VectorSegment, tol = 0.011): boolean {
  // Endpoint-to-endpoint or endpoint-to-span (T-junction)
  if (Math.hypot(a.x1 - b.x1, a.y1 - b.y1) <= tol) return true;
  if (Math.hypot(a.x1 - b.x2, a.y1 - b.y2) <= tol) return true;
  if (Math.hypot(a.x2 - b.x1, a.y2 - b.y1) <= tol) return true;
  if (Math.hypot(a.x2 - b.x2, a.y2 - b.y2) <= tol) return true;

  if (pointToSegmentDist(a.x1, a.y1, b) <= tol * 0.7) return true;
  if (pointToSegmentDist(a.x2, a.y2, b) <= tol * 0.7) return true;
  if (pointToSegmentDist(b.x1, b.y1, a) <= tol * 0.7) return true;
  if (pointToSegmentDist(b.x2, b.y2, a) <= tol * 0.7) return true;

  return false;
}

function isWireLikeSegment(s: VectorSegment): boolean {
  const dx = Math.abs(s.x2 - s.x1);
  const dy = Math.abs(s.y2 - s.y1);
  // Most wiring schematics use horizontal/vertical/45-deg wire runs
  return Math.hypot(dx, dy) >= 0.006;
}

/**
 * Geometric BFS trace across PDF vector segments on a single page
 */
function traceVectorNetFromItem(
  page: PageIndex,
  sourceItem: TextItemBox
): TextItemBox[] {
  const wireSegs = page.segments.filter(isWireLikeSegment);
  if (wireSegs.length === 0) return [];

  // Find seed segments near the source label
  const seedIndices: number[] = [];
  for (let i = 0; i < wireSegs.length; i++) {
    if (distBoxToSegment(sourceItem, wireSegs[i]) <= 0.032) {
      seedIndices.push(i);
    }
  }
  if (seedIndices.length === 0) return [];

  // BFS across connected wire segments (capped to prevent flooding entire page border/grid)
  const visited = new Set<number>(seedIndices);
  const queue = [...seedIndices];
  const MAX_NET_SEGS = 45;

  while (queue.length > 0 && visited.size < MAX_NET_SEGS) {
    const curIdx = queue.shift()!;
    const curSeg = wireSegs[curIdx];
    for (let j = 0; j < wireSegs.length; j++) {
      if (visited.has(j)) continue;
      if (segmentsConnected(curSeg, wireSegs[j], 0.01)) {
        visited.add(j);
        queue.push(j);
        if (visited.size >= MAX_NET_SEGS) break;
      }
    }
  }

  // If BFS flooded too many segments (e.g. a shared border box), ignore vector trace
  if (visited.size >= MAX_NET_SEGS) return [];

  const netSegs = Array.from(visited).map((idx) => wireSegs[idx]);
  const [sx, sy] = boxCenter(sourceItem);

  const touchedLabels: Array<{ item: TextItemBox; distFromSource: number }> = [];
  for (const item of page.textItems) {
    if (item.id === sourceItem.id) continue;
    let minSegDist = Infinity;
    for (const seg of netSegs) {
      const d = distBoxToSegment(item, seg);
      if (d < minSegDist) minSegDist = d;
    }
    if (minSegDist <= 0.025) {
      const [ix, iy] = boxCenter(item);
      touchedLabels.push({
        item,
        distFromSource: Math.hypot(ix - sx, iy - sy),
      });
    }
  }

  touchedLabels.sort((a, b) => a.distFromSource - b.distFromSource);
  return touchedLabels.map((t) => t.item);
}

/**
 * Horizontal ladder-rung & tabular row alignment fallback
 * Works even on scanned/OCR PDFs or drawings where wires are raster images
 */
function traceRungAlignmentFromItem(
  page: PageIndex,
  sourceItem: TextItemBox
): TextItemBox[] {
  const [, sy] = boxCenter(sourceItem);
  const rungTol = Math.max(sourceItem.h * 1.8, 0.024);

  const sameRung = page.textItems.filter((item) => {
    if (item.id === sourceItem.id) return false;
    const [, iy] = boxCenter(item);
    return Math.abs(iy - sy) <= rungTol;
  });

  // Sort by distance from source along X
  const [sx] = boxCenter(sourceItem);
  sameRung.sort((a, b) => {
    const [ax] = boxCenter(a);
    const [bx] = boxCenter(b);
    return Math.abs(ax - sx) - Math.abs(bx - sx);
  });

  return sameRung;
}

function classifyLabels(
  sourceItem: TextItemBox,
  related: TextItemBox[]
): {
  terminals: TextItemBox[];
  wireTags: TextItemBox[];
  wireSpecs: TextItemBox[];
  others: TextItemBox[];
} {
  const terminals: TextItemBox[] = [];
  const wireTags: TextItemBox[] = [];
  const wireSpecs: TextItemBox[] = [];
  const others: TextItemBox[] = [];

  const srcNorm = normalizeTag(sourceItem.text);

  for (const item of related) {
    const txt = item.text.trim();
    if (!txt || normalizeTag(txt) === srcNorm) continue;

    // Check wire specs before terminals so "BLU-WHT 18AWG SHLD" is never misread as a terminal
    if (WIRE_SPEC_REGEX.test(txt) && !TERMINAL_BLOCK_ONLY.test(txt) && !/\bPLC\b/i.test(txt)) {
      wireSpecs.push(item);
    } else if (TERMINAL_REGEX.test(txt)) {
      terminals.push(item);
    } else if (WIRE_TAG_REGEX.test(txt)) {
      wireTags.push(item);
    } else {
      others.push(item);
    }
  }

  return { terminals, wireTags, wireSpecs, others };
}

function getGridZone(item: TextItemBox): string {
  const col = Math.min(8, Math.max(1, Math.floor(item.x * 8) + 1));
  const rowLetters = ['A', 'B', 'C', 'D', 'E', 'F'];
  const row = rowLetters[Math.min(5, Math.max(0, Math.floor(item.y * 6)))];
  return `Zone ${row}-${col}`;
}

/**
 * Full Mode 3 Offline Tracer:
 * 1. Checks cached AI/extracted connections first
 * 2. Traces PDF vector wire polylines via BFS
 * 3. Falls back to horizontal rung / terminal-table row alignment
 * 4. Follows shared wire tags & terminal labels across multiple pages!
 */
export function runOfflineTrace(
  project: SchematicProject,
  question: string,
  fallbackReason?: string
): TraceAnswer {
  const { primary, tokens } = extractQueryTerms(question);
  const connections: WireConnection[] = [];
  const highlights: HighlightBox[] = [];
  const citedPagesSet = new Set<number>();

  // 1. Check previously cached Gemini answers first (highest fidelity offline!)
  const cachedHits = project.cachedConnections.filter((conn) => {
    if (conn.origin !== 'gemini' && conn.origin !== 'offline-cache') return false;
    const hay = [
      conn.source,
      conn.destination,
      conn.wireTag || '',
      conn.wireSpec || '',
      conn.signalName || '',
      conn.description || '',
      ...conn.hops,
    ].join(' ');
    return tokens.some((tok) => scoreTextMatch(hay, tok) >= 65);
  });

  for (const hit of cachedHits.slice(0, 4)) {
    connections.push({
      ...hit,
      origin: 'offline-cache',
    });
    for (const p of hit.pages) citedPagesSet.add(p);
  }

  // 2. If this is an EPLAN / IEC-81346 industrial machinery schematic, run deterministic multi-sheet EPLAN graph trace!
  if (project.eplan?.detected && project.eplan.hops.length > 0) {
    const eplanRes = runEplanOfflineQuery(project.eplan, primary, tokens);
    for (const conn of eplanRes.connections) {
      const sig = `${normalizeTag(conn.source)}->${normalizeTag(conn.destination)}`;
      const already = connections.some(
        (c) => `${normalizeTag(c.source)}->${normalizeTag(c.destination)}` === sig
      );
      if (!already) connections.push(conn);
    }
    highlights.push(...eplanRes.highlights);
    for (const p of eplanRes.citedPages) citedPagesSet.add(p);
  }

  // 3. Search embedded PDF / OCR text across all pages (vector/rung fallback if EPLAN had no direct hit)
  const matchedItems =
    connections.length === 0
      ? findMatchingTextItems(project.pages, tokens)
      : [];
  const seenSignatures = new Set<string>(
    connections.map((c) => `${normalizeTag(c.source)}->${normalizeTag(c.destination)}`)
  );

  for (const { item: srcItem } of matchedItems.slice(0, 8)) {
    const page = project.pages.find((p) => p.page === srcItem.page);
    if (!page) continue;

    citedPagesSet.add(srcItem.page);
    highlights.push({
      page: srcItem.page,
      x: srcItem.x,
      y: srcItem.y,
      w: srcItem.w,
      h: srcItem.h,
      label: srcItem.text,
      kind: 'source',
    });

    // Try vector wire-net trace first
    const vectorRelated = traceVectorNetFromItem(page, srcItem);
    const rungRelated = traceRungAlignmentFromItem(page, srcItem);

    const usedVector = vectorRelated.length > 0;
    // Combine vector-traced items first, then rung-aligned items
    const combinedMap = new Map<string, TextItemBox>();
    for (const r of [...vectorRelated, ...rungRelated]) {
      if (!combinedMap.has(r.id)) combinedMap.set(r.id, r);
    }
    const related = Array.from(combinedMap.values());

    if (related.length === 0) continue;

    const { terminals, wireTags, wireSpecs, others } = classifyLabels(
      srcItem,
      related
    );

    // Pick destination candidates: prefer terminal/panel items farthest along the rung/net
    const destCandidates =
      terminals.length > 0
        ? terminals
        : others.filter((o) => o.text.length >= 2);

    const primaryWire = wireTags[0];
    const primarySpec = wireSpecs.map((w) => w.text).join(' / ');

    // Cross-sheet continuation! If we found a terminal block or wire tag, check other sheets
    const crossSheetHops: string[] = [];
    const crossSheetPages: number[] = [srcItem.page];
    const bridgeTags = [
      ...terminals.map((t) => t.text),
      ...wireTags.map((w) => w.text),
    ].slice(0, 3);

    for (const bridge of bridgeTags) {
      if (normalizeTag(bridge).length < 3) continue;
      for (const otherPage of project.pages) {
        if (otherPage.page === srcItem.page) continue;
        const otherHits = otherPage.textItems.filter(
          (ti) => scoreTextMatch(ti.text, bridge) >= 85
        );
        for (const oh of otherHits.slice(0, 1)) {
          const otherVec = traceVectorNetFromItem(otherPage, oh);
          const otherRung = traceRungAlignmentFromItem(otherPage, oh);
          const otherRelated = [...otherVec, ...otherRung];
          const otherClass = classifyLabels(oh, otherRelated);

          const remoteDest =
            otherClass.terminals.find(
              (t) => normalizeTag(t.text) !== normalizeTag(bridge)
            ) || otherClass.others[0];

          if (remoteDest) {
            crossSheetPages.push(otherPage.page);
            citedPagesSet.add(otherPage.page);
            crossSheetHops.push(
              `${remoteDest.text} (Page ${otherPage.page})`
            );
            highlights.push({
              page: otherPage.page,
              x: oh.x,
              y: oh.y,
              w: oh.w,
              h: oh.h,
              label: oh.text,
              kind: 'intermediate',
            });
            highlights.push({
              page: otherPage.page,
              x: remoteDest.x,
              y: remoteDest.y,
              w: remoteDest.w,
              h: remoteDest.h,
              label: remoteDest.text,
              kind: 'destination',
            });
          }
        }
      }
    }

    // Highlight wire tag & destinations on the primary page
    if (primaryWire) {
      highlights.push({
        page: srcItem.page,
        x: primaryWire.x,
        y: primaryWire.y,
        w: primaryWire.w,
        h: primaryWire.h,
        label: primaryWire.text,
        kind: 'wire',
      });
    }

    // Prefer terminal block first (e.g. TB2-14), then downstream PLC/panel destination
    const primaryTerminalBlock = terminals.find((t) =>
      TERMINAL_BLOCK_ONLY.test(t.text)
    );
    const bestLocalDest =
      primaryTerminalBlock ||
      destCandidates[destCandidates.length - 1] ||
      destCandidates[0];
    if (bestLocalDest) {
      highlights.push({
        page: srcItem.page,
        x: bestLocalDest.x,
        y: bestLocalDest.y,
        w: bestLocalDest.w,
        h: bestLocalDest.h,
        label: bestLocalDest.text,
        kind: 'destination',
      });

      const finalDestLabel =
        crossSheetHops.length > 0
          ? `${bestLocalDest.text} → ${crossSheetHops[0]}`
          : destCandidates
              .slice(0, 2)
              .map((d) => d.text)
              .join(' → ');

      const sig = `${normalizeTag(srcItem.text)}->${normalizeTag(finalDestLabel)}`;
      if (!seenSignatures.has(sig)) {
        seenSignatures.add(sig);

        const hops: string[] = [srcItem.text];
        if (primaryWire) hops.push(`Wire ${primaryWire.text}`);
        for (const d of destCandidates.slice(0, 2)) {
          if (!hops.includes(d.text)) hops.push(d.text);
        }
        for (const ch of crossSheetHops) {
          hops.push(ch);
        }

        connections.push({
          id: `off-${srcItem.id}-${Date.now()}-${connections.length}`,
          source: srcItem.text,
          destination: finalDestLabel,
          wireTag: primaryWire?.text,
          wireSpec: primarySpec || undefined,
          hops,
          pages: Array.from(new Set(crossSheetPages)),
          zone: getGridZone(srcItem),
          notes: usedVector
            ? 'Traced locally via PDF vector wire paths & rung alignment.'
            : 'Matched locally via horizontal schematic rung / row alignment. Verify visually on schematic.',
          confidence:
            usedVector && terminals.length > 0
              ? 'high'
              : terminals.length > 0
              ? 'medium'
              : 'low',
          origin: usedVector ? 'offline-vector' : 'offline-rung',
        });
      }
    }
  }

  const citedPages = Array.from(citedPagesSet).sort((a, b) => a - b);

  let summary = '';
  if (connections.length > 0) {
    const top = connections[0];
    summary = `Offline match for "${primary}": terminate to ${top.destination}${
      top.wireTag ? ` via wire ${top.wireTag}` : ''
    } (Page ${top.pages.join(', ')}).`;
  } else if (matchedItems.length > 0) {
    const pagesStr = Array.from(new Set(matchedItems.map((m) => m.item.page))).join(', ');
    summary = `Found "${primary}" on page(s) ${pagesStr}, highlighted on the schematic. Could not automatically isolate the opposite terminal offline — tap the page badge to inspect visually.`;
  } else if (project.isScannedPdf && !project.pages.some((p) => p.ocrCompleted)) {
    summary = `No embedded text found for "${primary}" because this PDF appears to be scanned. Run "Offline OCR" in the schematic toolbar so offline search can read labels without internet, or reconnect for Gemini Vision.`;
  } else {
    summary = `No offline match found for "${primary}" in this schematic. Try searching a shorter tag (e.g. device ID, wire number, or terminal prefix like "TB1").`;
  }

  return {
    id: `ans-${Date.now()}`,
    question,
    searchedTerm: primary || question,
    timestamp: Date.now(),
    engine: 'offline',
    fallbackReason,
    summary,
    connections,
    highlights,
    citedPages,
  };
}

/**
 * Automatically builds an offline baseline termination schedule from vector + rung analysis
 * when a PDF is first uploaded (works 100% offline immediately!)
 */
export function buildInitialOfflineWireIndex(
  pages: PageIndex[]
): WireConnection[] {
  const index: WireConnection[] = [];
  const seen = new Set<string>();

  for (const page of pages) {
    // Group text items by horizontal rung, skipping page header/footer titleblocks
    const rungs: TextItemBox[][] = [];
    const bodyItems = page.textItems.filter(
      (ti) => ti.y >= 0.13 && ti.y <= 0.9
    );
    const sorted = [...bodyItems].sort((a, b) => a.y - b.y || a.x - b.x);

    for (const item of sorted) {
      const cy = item.y + item.h / 2;
      const existing = rungs.find((r) => {
        const ry = r[0].y + r[0].h / 2;
        return Math.abs(cy - ry) <= Math.max(item.h * 1.4, 0.018);
      });
      if (existing) {
        existing.push(item);
      } else {
        rungs.push([item]);
      }
    }

    for (const rung of rungs) {
      if (rung.length < 2 || rung.length > 10) continue;
      rung.sort((a, b) => a.x - b.x);

      const specs = rung.filter(
        (i) =>
          WIRE_SPEC_REGEX.test(i.text) &&
          !TERMINAL_BLOCK_ONLY.test(i.text) &&
          !/\bPLC\b/i.test(i.text)
      );
      const specIds = new Set(specs.map((s) => s.id));
      const terminals = rung.filter(
        (i) => !specIds.has(i.id) && TERMINAL_REGEX.test(i.text)
      );
      const wires = rung.filter(
        (i) =>
          !specIds.has(i.id) &&
          !TERMINAL_REGEX.test(i.text) &&
          WIRE_TAG_REGEX.test(i.text)
      );
      const nonTerm = rung.filter(
        (i) =>
          !specIds.has(i.id) &&
          !TERMINAL_REGEX.test(i.text) &&
          !WIRE_TAG_REGEX.test(i.text) &&
          i.text.length >= 2 &&
          i.text.length <= 24 &&
          /\d/.test(i.text)
      );

      // Pair a field device/tag on one side with a terminal on the other, or pair two terminals
      let src: TextItemBox | undefined;
      let dst: TextItemBox | undefined;

      if (nonTerm.length >= 1 && terminals.length >= 1) {
        src = nonTerm[0];
        dst = terminals.find((t) => TERMINAL_BLOCK_ONLY.test(t.text)) || terminals[terminals.length - 1];
      } else if (terminals.length >= 2) {
        src = terminals[0];
        dst = terminals[terminals.length - 1];
      }

      if (!src || !dst) continue;
      // Require either a wire tag or a real terminal block/PLC designator to avoid caption rows
      if (
        wires.length === 0 &&
        !TERMINAL_BLOCK_ONLY.test(src.text) &&
        !TERMINAL_BLOCK_ONLY.test(dst.text)
      ) {
        continue;
      }
      const sig = `${normalizeTag(src.text)}::${normalizeTag(dst.text)}::${page.page}`;
      if (seen.has(sig)) continue;
      seen.add(sig);

      const hops = rung
        .map((r) => r.text)
        .filter((t, i, arr) => arr.indexOf(t) === i);

      index.push({
        id: `idx-${page.page}-${index.length}`,
        source: src.text,
        destination: dst.text,
        wireTag: wires[0]?.text,
        wireSpec: specs.map((s) => s.text).join(' / ') || undefined,
        hops,
        pages: [page.page],
        zone: getGridZone(src),
        confidence: wires.length > 0 ? 'medium' : 'low',
        origin: 'offline-rung',
      });
    }
  }

  return index.slice(0, 150);
}
