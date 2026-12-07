import { fuzzyWordMatchScore } from './fuzzyMatch';
import type {
  EplanIndex,
  EplanPageKind,
  EplanPageMeta,
  EplanPartEntry,
  EplanWireHop,
  HighlightBox,
  JobMetadata,
  PageIndex,
  TextItemBox,
  WireConnection,
} from '../types/schematic';

// ============================================================================
// EPLAN Electric P8 / IEC 81346 Pattern Library
// Tailored for multi-enclosure industrial machinery schematics:
//   =FUNCTION +MOUNTING LOCATION -DEVICE:PIN
//   Wire numbers (e.g. 17-2, 23-12, 1-21, 38-1, 24VDC, 0VDC, SF24V, SF0V)
//   Interruption points (+MAIN ENCLOSURE/26.2, +MAIN ENCLOSURE-26X1:2, 17.2, -17A1:3)
//   Vertical Remote Terminal columns (-26X1 .. -39X1) & Field Box strips (-1X1 .. -18X1)
//   Horizontal PLC I/O rows (-15A1, -17A1, -18A1, -18A2, -19A1, -6K1..3, -7K1, -8K1..3)
// ============================================================================

const STRIP_TAG_RE = /^-\d{1,3}X\d{1,2}$/i;
const TERMINAL_PIN_RE = /^(\d{1,2}|PE|SH|N|L[123]|24VDC|0VDC|SF24V|SF0V)$/i;
const WIRE_NUMBER_RE =
  /^(\d{1,2}-\d{1,3}[A-Z]?|24VDC|0VDC|SF24V|SF0V|PE|L[123]|N)$/i;
const TARGET_DEVICE_PIN_RE =
  /^(\+[A-Z0-9 _-]+)?-[A-Z0-9?]+:[A-Z0-9./_+-]+(?::[A-Z0-9./_+-]+)?$/i;
const DEVICE_TAG_RE =
  /^-\d{1,3}(DRV|ENC|PWR|SFR|SWC|COLLECTOR|THM|BR|DL|AS|SW|ST|RA|RB|QN|M|F|Q|K|R|S|Y|H|P|A|U)\d{0,2}$/i;
const PLC_MODULE_RE = /^-\d{1,2}(A[12]|K[1-3])$/i;
const SHEET_COL_RE =
  /^(?:(\+[A-Z0-9 _-]+)\/)?(\d{1,3}(?:\.[a-z])?)\.(\d)$/i;
const PLC_IO_ADDR_RE = /^(I|Q|PIW|PQW)\d{1,2}(?:\.\d)?$/i;

const WIRE_COLOR_RE = /^(BK|BN|BU|GN|GY|PK|RD|WH|YE|OG|VT|TQ|GNYE|SH)$/i;

function norm(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Preserves hyphens in wire numbers so "16-4" NEVER collides with "1-64"!
 */
function normWire(s: string): string {
  return s.trim().toUpperCase().replace(/\s+/g, '');
}

/**
 * Qualifies a device/terminal reference with its mounting location per IEC 81346:
 * e.g. "-6X1:8" inside "+RIGID" becomes "+RIGID-6X1:8" (never collides with "+MAIN ENCLOSURE-6X1:8"!).
 * References that already start with "+" keep their explicit enclosure prefix.
 */
function qualifyTarget(ref: string | undefined, location: string): string | undefined {
  if (!ref) return undefined;
  const trimmed = ref.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('+')) return trimmed.toUpperCase();
  if (trimmed.startsWith('-') && location) {
    return `${cleanLocation(location)}${trimmed.toUpperCase()}`;
  }
  return trimmed.toUpperCase();
}

function centerOf(b: TextItemBox): [number, number] {
  return [b.x + b.w / 2, b.y + b.h / 2];
}

function toHighlight(
  item: TextItemBox,
  kind: HighlightBox['kind']
): HighlightBox {
  return {
    page: item.page,
    x: item.x,
    y: item.y,
    w: item.w,
    h: item.h,
    label: item.text,
    kind,
  };
}

function cleanLocation(loc: string): string {
  const t = loc.trim().replace(/\s+/g, ' ').toUpperCase();
  if (!t) return '';
  return t.startsWith('+') ? t : `+${t}`;
}

/**
 * Extracts Cover Sheet Job Metadata from Page 1 (KALMARK / EPLAN Cover Page layout)
 */
export function extractCoverJobMetadata(pages: PageIndex[]): JobMetadata | undefined {
  const page1 = pages[0];
  if (!page1) return undefined;

  const findValueRightOf = (labelPattern: RegExp): string | undefined => {
    const label = page1.textItems.find(
      (t) => t.y < 0.88 && labelPattern.test(t.text)
    );
    if (!label) return undefined;
    const [, ly] = centerOf(label);
    const rightItems = page1.textItems
      .filter((t) => {
        if (t.id === label.id || t.y >= 0.88) return false;
        const [, ty] = centerOf(t);
        return Math.abs(ty - ly) < 0.025 && t.x > label.x + label.w - 0.02;
      })
      .sort((a, b) => a.x - b.x);
    const val = rightItems.map((r) => r.text).join(' ').trim();
    return val || undefined;
  };

  const customer = findValueRightOf(/^Customer$/i);
  const projectName = findValueRightOf(/^Project\s*Name$/i);
  const jobNumber = findValueRightOf(/Quotation\s*Reference\s*Number|Job\s*Number|Project\s*Number/i);
  const model = findValueRightOf(/^Model$/i);
  const voltage = findValueRightOf(/^Voltage$/i);
  const freq = findValueRightOf(/^Frequency$/i);

  if (!customer && !projectName && !jobNumber) return undefined;

  return {
    customer,
    projectName,
    jobNumber,
    model,
    voltage: voltage && freq ? `${voltage} / ${freq}` : voltage || freq,
  };
}

/**
 * Parses Table of Contents pages AND every page's EPLAN bottom title block
 * to build an exact map between (Mounting Location, Logical Page Name) <-> PDF Page Number.
 */
function parseEplanPages(pages: PageIndex[]): {
  detected: boolean;
  pageMetas: EplanPageMeta[];
  locations: string[];
} {
  const tocMap = new Map<
    number,
    {
      higherFunction: string;
      mountingLocation: string;
      logicalPage: string;
      description: string;
    }
  >();

  let currentFunc = '=ELECTRICAL';
  let currentLoc = '';
  let tocRowCount = 0;

  // 1. Scan Table of Contents pages
  for (const page of pages) {
    const hasTocTitle = page.textItems.some((t) =>
      /Table of Contents/i.test(t.text)
    );
    if (!hasTocTitle) continue;

    // Sort body items top-to-bottom
    const body = page.textItems
      .filter((t) => t.y > 0.08 && t.y < 0.91)
      .sort((a, b) => a.y - b.y || a.x - b.x);

    // Group into horizontal rows
    const rows: TextItemBox[][] = [];
    for (const item of body) {
      const cy = item.y + item.h / 2;
      const row = rows.find((r) => Math.abs(r[0].y + r[0].h / 2 - cy) < 0.014);
      if (row) row.push(item);
      else rows.push([item]);
    }

    for (const row of rows) {
      row.sort((a, b) => a.x - b.x);
      const lineText = row.map((r) => r.text).join(' ').trim();

      // Section header line: "=ELECTRICAL +MAIN ENCLOSURE"
      const secMatch = lineText.match(/(=[A-Z0-9&_ -]+?)(?:\s+(\+[A-Z0-9 _-]+))?$/i);
      if (lineText.startsWith('=') && secMatch) {
        currentFunc = secMatch[1].trim().toUpperCase();
        currentLoc = secMatch[2] ? cleanLocation(secMatch[2]) : '';
        continue;
      }

      // TOC table row: Page Name (x ~ 0.24..0.29), Page Number (x ~ 0.29..0.34), Description (x > 0.33)
      const nameItem = row.find((r) => r.x >= 0.22 && r.x <= 0.29);
      const numItem = row.find(
        (r) => r.x > 0.28 && r.x <= 0.35 && /^\d{1,3}$/.test(r.text.trim())
      );
      const descItems = row.filter((r) => r.x > 0.32 && r.id !== numItem?.id);

      if (nameItem && numItem && descItems.length > 0) {
        const pdfNum = parseInt(numItem.text.trim(), 10);
        if (pdfNum >= 1 && pdfNum <= pages.length) {
          tocMap.set(pdfNum, {
            higherFunction: currentFunc,
            mountingLocation: currentLoc || '+GENERAL',
            logicalPage: nameItem.text.trim(),
            description: descItems.map((d) => d.text).join(' ').trim(),
          });
          tocRowCount++;
        }
      }
    }
  }

  // 2. Supplement / verify from every page's bottom title block (y >= 0.93)
  let titleBlockHits = 0;
  const pageMetas: EplanPageMeta[] = [];

  for (const page of pages) {
    const tb = page.textItems.filter((t) => t.y >= 0.93);
    const hasEplanColHeader =
      page.textItems.filter(
        (t) => t.y < 0.03 && /^[0-9]$/.test(t.text.trim())
      ).length >= 5;

    if (hasEplanColHeader) titleBlockHits++;

    const tocEntry = tocMap.get(page.page);

    // Bottom-right box (x >= 0.84, y >= 0.935) holds =FUNCTION, +LOCATION, Page Name
    const brItems = tb
      .filter((t) => t.x >= 0.83)
      .sort((a, b) => a.y - b.y || a.x - b.x);
    let tbFunc = '';
    let tbLoc = '';
    let tbLogical = '';

    for (const item of brItems) {
      const txt = item.text.trim();
      if (txt.startsWith('=') && txt.length > 1) {
        tbFunc = txt.replace(/^=\s*/, '=').toUpperCase();
      } else if (txt.startsWith('+') && txt.length > 1) {
        tbLoc = cleanLocation(txt.replace(/^\+\s*/, '+'));
      } else if (
        item.x >= 0.96 &&
        item.y >= 0.96 &&
        item.y <= 0.985 &&
        /^\d{1,3}(\.[a-z])?$/i.test(txt)
      ) {
        tbLogical = txt;
      }
    }

    // Center-right title block (x 0.53..0.83, y 0.94..0.985) holds Page Description
    const descCandidate = tb
      .filter((t) => t.x >= 0.53 && t.x <= 0.83 && t.y >= 0.94 && t.y <= 0.985)
      .sort((a, b) => a.x - b.x)
      .map((t) => t.text)
      .join(' ')
      .trim();

    const higherFunction = tocEntry?.higherFunction || tbFunc || '=ELECTRICAL';
    const mountingLocation =
      tocEntry?.mountingLocation || tbLoc || (page.page === 1 ? '+COVER' : '+GENERAL');
    const logicalPage = tocEntry?.logicalPage || tbLogical || String(page.page);
    const description = tocEntry?.description || descCandidate || `Page ${page.page}`;

    const kind = classifyEplanPageKind(page, description, higherFunction, mountingLocation);

    pageMetas.push({
      pdfPage: page.page,
      higherFunction,
      mountingLocation,
      logicalPage,
      description,
      kind,
    });
  }

  const locations = Array.from(
    new Set(
      pageMetas
        .map((m) => m.mountingLocation)
        .filter((l) => l && l !== '+COVER' && l !== '+GENERAL')
    )
  );

  const detected =
    tocRowCount >= 3 ||
    titleBlockHits >= Math.max(2, Math.floor(pages.length * 0.4));

  return { detected, pageMetas, locations };
}

function classifyEplanPageKind(
  page: PageIndex,
  description: string,
  higherFunction: string,
  mountingLocation: string
): EplanPageKind {
  const d = description.toLowerCase();
  if (page.page === 1 || d === 'information' || d === 'sub information' || d === 'second information') {
    return 'cover';
  }
  if (d.includes('contents') || page.textItems.some((t) => /Table of Contents/i.test(t.text))) {
    return 'toc';
  }
  if (d.includes('part list') || page.textItems.some((t) => /Summary Part List/i.test(t.text))) {
    return 'part-list';
  }
  if (
    d.includes('terminal strip overview') ||
    page.textItems.some((t) => /Connection Terminal Strip Overview/i.test(t.text))
  ) {
    return 'terminal-overview';
  }
  if (
    d.includes('pneumatic') ||
    d.includes('ethernet-ip diagram') ||
    higherFunction.includes('SCHEME') ||
    mountingLocation.includes('SCHEME') ||
    mountingLocation.includes('REPORT')
  ) {
    return 'pneumatic-or-layout';
  }
  if (d.includes('remote terminal')) {
    return 'remote-terminal';
  }
  if (
    /\b(cpu|di module|do module|ao module|hsc module)\b/i.test(d)
  ) {
    return 'plc-io';
  }
  return 'schematic';
}

/**
 * Resolves an EPLAN cross-reference like "+MAIN ENCLOSURE/26.2" or "17.2" or "18.a.7"
 * into the exact 1-based PDF page number!
 */
export function resolveEplanSheetRef(
  ref: string,
  currentLocation: string,
  pageMetas: EplanPageMeta[]
): { pdfPage?: number; location: string; logicalPage: string; col?: number } | null {
  const cleaned = ref.trim().replace(/^\/+/, '');
  const m = cleaned.match(SHEET_COL_RE);
  if (!m) return null;

  const targetLoc = m[1] ? cleanLocation(m[1]) : cleanLocation(currentLocation);
  const logicalPage = m[2].toLowerCase();
  const col = parseInt(m[3], 10);

  const exact = pageMetas.find(
    (p) =>
      cleanLocation(p.mountingLocation) === targetLoc &&
      p.logicalPage.toLowerCase() === logicalPage &&
      p.kind !== 'toc' &&
      p.kind !== 'part-list' &&
      p.kind !== 'terminal-overview'
  );

  if (exact) {
    return { pdfPage: exact.pdfPage, location: exact.mountingLocation, logicalPage: exact.logicalPage, col };
  }

  // Fallback: match by normalized location prefix
  const locNorm = norm(targetLoc);
  const fuzzy = pageMetas.find(
    (p) =>
      norm(p.mountingLocation) === locNorm &&
      p.logicalPage.toLowerCase() === logicalPage &&
      p.kind !== 'toc'
  );
  if (fuzzy) {
    return { pdfPage: fuzzy.pdfPage, location: fuzzy.mountingLocation, logicalPage: fuzzy.logicalPage, col };
  }

  return { location: targetLoc, logicalPage, col };
}

/**
 * Parses Summary Part List pages (Pages 134-137) so device tags get rich manufacturer/part metadata.
 */
function parsePartListPages(
  pages: PageIndex[],
  pageMetas: EplanPageMeta[]
): Record<string, EplanPartEntry> {
  const parts: Record<string, EplanPartEntry> = {};

  for (const meta of pageMetas) {
    if (meta.kind !== 'part-list') continue;
    const page = pages[meta.pdfPage - 1];
    if (!page) continue;

    // Device Tag column sits at x ~ 0.80..0.96
    const body = page.textItems.filter((t) => t.y > 0.11 && t.y < 0.92);
    const tagItems = body.filter(
      (t) => t.x >= 0.79 && t.x <= 0.96 && /^-[A-Z0-9]/i.test(t.text.trim())
    );

    for (const tagItem of tagItems) {
      const ty = tagItem.y + tagItem.h / 2;
      const rowItems = body.filter(
        (t) => Math.abs(t.y + t.h / 2 - ty) < 0.035 && t.x < 0.79
      );
      const orderNumber = rowItems
        .filter((t) => t.x < 0.12)
        .map((t) => t.text)
        .join(' ')
        .trim();
      const manufacturer = rowItems
        .filter((t) => t.x >= 0.12 && t.x < 0.18)
        .map((t) => t.text)
        .join(' ')
        .trim();
      const assemblingPlace = rowItems
        .filter((t) => t.x >= 0.2 && t.x < 0.31)
        .map((t) => t.text)
        .join(' ')
        .trim();
      const explanation = rowItems
        .filter((t) => t.x >= 0.31 && t.x < 0.79)
        .map((t) => t.text)
        .join(' ')
        .trim();

      // Split multi-tag cells like "-1DRV1;-4DRV1;-5DRV1" or "-9K1...-9K10"
      const rawTags = tagItem.text.split(/[;,\s]+/).filter(Boolean);
      for (const rawTag of rawTags) {
        const rangeMatch = rawTag.match(/^(-\d+[A-Z]+)(\d+)\.{2,3}-\d+[A-Z]+(\d+)$/i);
        if (rangeMatch) {
          const prefix = rangeMatch[1].toUpperCase();
          const start = parseInt(rangeMatch[2], 10);
          const end = parseInt(rangeMatch[3], 10);
          for (let n = start; n <= Math.min(end, start + 40); n++) {
            const dt = `${prefix}${n}`;
            parts[dt] = {
              deviceTag: dt,
              orderNumber: orderNumber || undefined,
              manufacturer: manufacturer || undefined,
              assemblingPlace: assemblingPlace || undefined,
              explanation: explanation || undefined,
              pdfPage: page.page,
            };
          }
        } else if (/^-[A-Z0-9]+$/i.test(rawTag)) {
          const dt = rawTag.toUpperCase();
          parts[dt] = {
            deviceTag: dt,
            orderNumber: orderNumber || undefined,
            manufacturer: manufacturer || undefined,
            assemblingPlace: assemblingPlace || undefined,
            explanation: explanation || undefined,
            pdfPage: page.page,
          };
        }
      }
    }
  }

  return parts;
}

/**
 * Extracts vertical-column terminal connections from EPLAN Remote Terminal & Field Box pages.
 * Handles strips like -26X1, -27X1, -28X1, -1X1, -3X1, -4X1, -15X1, -24X1, etc.
 */
function parseTerminalStripColumns(
  page: PageIndex,
  meta: EplanPageMeta,
  allMetas: EplanPageMeta[]
): EplanWireHop[] {
  const hops: EplanWireHop[] = [];
  const body = page.textItems.filter((t) => t.y > 0.04 && t.y < 0.92);

  // Find terminal strip tags (e.g. "-26X1", "-1X1", "-32X2")
  const stripItems = body.filter((t) => {
    const firstTok = t.text.trim().split(/\s+/)[0];
    return STRIP_TAG_RE.test(firstTok) && t.orientation === 'horizontal';
  });

  if (stripItems.length === 0) return hops;

  // Group strips by horizontal band (y) so multiple strips on the same row (e.g. -32X1 and -32X2) work cleanly
  const stripRows: TextItemBox[][] = [];
  for (const s of stripItems) {
    const [, sy] = centerOf(s);
    const row = stripRows.find((r) => Math.abs(centerOf(r[0])[1] - sy) < 0.025);
    if (row) row.push(s);
    else stripRows.push([s]);
  }

  for (const stripsOnRow of stripRows) {
    stripsOnRow.sort((a, b) => a.x - b.x);
    const rowY = centerOf(stripsOnRow[0])[1];

    // Collect every terminal pin number along this horizontal band
    const pinItems = body
      .filter((t) => {
        if (t.orientation !== 'horizontal') return false;
        const [, ty] = centerOf(t);
        if (Math.abs(ty - rowY) > 0.022) return false;
        if (stripsOnRow.some((s) => s.id === t.id)) return false;

        // Could be a standalone pin number ("2", "14", "PE") or merged strip+pin ("-26X1 1")
        const txt = t.text.trim();
        return TERMINAL_PIN_RE.test(txt) || /^\d{1,2}\s+(24VDC|0VDC|SF24V|SF0V)$/i.test(txt);
      })
      .sort((a, b) => a.x - b.x);

    // Also handle case where "-26X1 1" got merged into one box
    const expandedPins: Array<{ strip: string; pin: string; x: number; y: number; box: TextItemBox }> = [];

    for (const s of stripsOnRow) {
      const parts = s.text.trim().split(/\s+/);
      const stripName = parts[0].toUpperCase();
      if (parts.length >= 2 && TERMINAL_PIN_RE.test(parts[1])) {
        expandedPins.push({
          strip: stripName,
          pin: parts[1].toUpperCase(),
          x: s.x + s.w * 0.85,
          y: rowY,
          box: s,
        });
      }
    }

    for (const pinItem of pinItems) {
      const [px, py] = centerOf(pinItem);
      // Assign pin to the nearest strip tag to its left on this row
      let ownerStrip = stripsOnRow[0];
      for (const s of stripsOnRow) {
        if (s.x <= px + 0.015) ownerStrip = s;
      }
      const stripName = ownerStrip.text.trim().split(/\s+/)[0].toUpperCase();
      const pinLabel = pinItem.text.trim().split(/\s+/)[0].toUpperCase();

      // Avoid duplicate pin at same x
      if (
        expandedPins.some(
          (ep) => ep.strip === stripName && ep.pin === pinLabel && Math.abs(ep.x - px) < 0.02
        )
      ) {
        continue;
      }
      expandedPins.push({ strip: stripName, pin: pinLabel, x: px, y: py, box: pinItem });
    }

    // For each terminal pin, inspect the vertical column above & below!
    for (const tp of expandedPins) {
      // Adaptive column width: slightly under half the distance to the closest neighboring pin (clamped 0.008..0.028)
      // Tight floor (0.008) prevents adjacent pins on dense encoder strips (-2X2, -6X1) from cross-bleeding!
      let minNeighborDx = 0.06;
      for (const other of expandedPins) {
        if (other === tp) continue;
        const dx = Math.abs(other.x - tp.x);
        if (dx > 0.005 && dx < minNeighborDx) minNeighborDx = dx;
      }
      const colTol = Math.max(0.008, Math.min(0.028, minNeighborDx * 0.44));

      const colItems = body.filter((item) => {
        if (item.id === tp.box.id) return false;
        // Skip top 3-phase power rail jumpers (L1/L2/L3/PE) so they never pollute drive/encoder columns below
        if (item.y < 0.16 && /(-1Q1|-13F2|-13PWR2|-4F1|-4PWR1|-PE)/i.test(item.text)) {
          return false;
        }
        const [ix] = centerOf(item);
        return Math.abs(ix - tp.x) <= colTol;
      });

      const above = colItems.filter((i) => centerOf(i)[1] < tp.y - 0.012);
      const below = colItems.filter((i) => centerOf(i)[1] > tp.y + 0.012);

      // Extract wire numbers (prefer non-power specific wire numbers like "17-2" over "24VDC")
      const allWireItems = colItems.filter((i) => {
        const txt = i.text.trim();
        return WIRE_NUMBER_RE.test(txt) && txt !== tp.pin;
      });
      const specificWire = allWireItems.find((w) => /^\d{1,2}-\d{1,3}[A-Z]?$/i.test(w.text.trim()));
      const wireItem = specificWire || allWireItems[0];

      // Extract interruption targets, sheet refs, signals, and local devices from above & below
      const parseSide = (sideItems: TextItemBox[]) => {
        let target: TextItemBox | undefined;
        let sheetRef: TextItemBox | undefined;
        let signal: TextItemBox | undefined;
        let device: TextItemBox | undefined;

        for (const item of sideItems) {
          const txt = item.text.trim();
          if (WIRE_NUMBER_RE.test(txt)) continue;

          if (TARGET_DEVICE_PIN_RE.test(txt) && !target) {
            target = item;
          } else if (SHEET_COL_RE.test(txt) && !sheetRef) {
            sheetRef = item;
          } else if (DEVICE_TAG_RE.test(txt) && !device) {
            device = item;
          } else if (
            !signal &&
            txt.length >= 2 &&
            txt.length <= 42 &&
            !WIRE_COLOR_RE.test(txt) &&
            !/^\d{1,2}$/.test(txt) &&
            !/^(24V|0V|VCC|NO|NC|COM|PE|SH)$/i.test(txt) &&
            (PLC_IO_ADDR_RE.test(txt) ||
              /^[A-Z0-9_+-]{3,}$/.test(txt) ||
              /^\+[A-Z0-9 _-]+-[A-Z0-9_]+$/i.test(txt))
          ) {
            signal = item;
          }
        }
        return { target, sheetRef, signal, device };
      };

      const topInfo = parseSide(above);
      const botInfo = parseSide(below);

      // Also check slightly wider for local device tag & description above/below
      // (e.g. "-1S2 LIMIT SWITCH" sits slightly left of its wire; multi-pin encoders like "-2ENC1" or "-6ENC1" sit above a group of 4-8 pins!)
      let nearbyDevice = topInfo.device || botInfo.device;
      let nearbyDesc = '';
      let devicePinLabel = '';
      if (!nearbyDevice && meta.kind !== 'remote-terminal') {
        const devCandidates = body
          .filter((item) => {
            const [ix, iy] = centerOf(item);
            const dx = tp.x - ix; // EPLAN places device text just left of the vertical wire (or centered above multi-pin boxes)
            const dy = Math.abs(iy - tp.y);
            const isWideMultiPinDevice = /^-\d{1,3}(ENC|DRV|COLLECTOR|DL|AS)\d*$/i.test(
              item.text.trim()
            );
            const minDx = isWideMultiPinDevice ? -0.14 : -0.045;
            const maxDx = isWideMultiPinDevice ? 0.22 : 0.11;
            const maxDy = isWideMultiPinDevice ? 0.42 : 0.36;
            return (
              dx >= minDx &&
              dx <= maxDx &&
              dy > 0.04 &&
              dy < maxDy &&
              DEVICE_TAG_RE.test(item.text.trim())
            );
          })
          .sort(
            (a, b) =>
              Math.hypot(centerOf(a)[0] - tp.x, centerOf(a)[1] - tp.y) -
              Math.hypot(centerOf(b)[0] - tp.x, centerOf(b)[1] - tp.y)
          );
        nearbyDevice = devCandidates[0];
      }

      // Check for an encoder/device pin label directly above the terminal pin (e.g. VCC, 0V, A, A', B, B', 0, 0', Z, SH)
      const pinSigItem = above.find((a) =>
        /^(VCC|0V|SH|A|A'|B|B'|Z|Z'|0|0'|NO|NC|COM|X1|X2|U1|V1|W1)$/i.test(a.text.trim())
      );
      if (pinSigItem) {
        devicePinLabel = pinSigItem.text.trim();
      }

      if (nearbyDevice) {
        const [dx, dy] = centerOf(nearbyDevice);
        const descLines = body
          .filter((t) => {
            if (t.id === nearbyDevice!.id || t.orientation !== 'horizontal') return false;
            const [tx, ty] = centerOf(t);
            return (
              Math.abs(tx - dx) < 0.075 &&
              ty >= dy - 0.08 &&
              ty < dy + 0.12 &&
              /[A-Z]{3,}/i.test(t.text) &&
              !STRIP_TAG_RE.test(t.text.trim())
            );
          })
          .sort((a, b) => a.y - b.y);
        nearbyDesc = descLines
          .slice(0, 5)
          .map((d) => d.text.trim())
          .join(' ');
      }

      // Skip totally empty pins with no wire, no target, no signal, no device
      if (
        !wireItem &&
        !topInfo.target &&
        !botInfo.target &&
        !topInfo.signal &&
        !botInfo.signal &&
        !nearbyDevice
      ) {
        continue;
      }

      const fullLocalTerminal = `${meta.mountingLocation}${tp.strip}:${tp.pin}`;

      // Classify panel-side vs field-side targets
      const topTargetTxt = topInfo.target?.text.trim();
      const botTargetTxt = botInfo.target?.text.trim();
      const topRefTxt = topInfo.sheetRef?.text.trim();
      const botRefTxt = botInfo.sheetRef?.text.trim();

      const topResolved = topRefTxt
        ? resolveEplanSheetRef(topRefTxt, meta.mountingLocation, allMetas)
        : null;
      const botResolved = botRefTxt
        ? resolveEplanSheetRef(botRefTxt, meta.mountingLocation, allMetas)
        : null;

      // Determine panelTarget vs fieldTarget cleanly
      let panelTarget = topTargetTxt;
      let panelTargetRef = topRefTxt;
      let panelTargetPdfPage = topResolved?.pdfPage;
      let fieldTarget = botTargetTxt;
      let fieldTargetRef = botRefTxt;
      let fieldTargetPdfPage = botResolved?.pdfPage;

      // On field box pages (e.g. +TANGENTIAL TAPING-1), the bottom interruption points BACK to +MAIN ENCLOSURE!
      if (
        botTargetTxt?.toUpperCase().includes('+MAIN ENCLOSURE') &&
        !topTargetTxt?.toUpperCase().includes('+MAIN ENCLOSURE')
      ) {
        panelTarget = botTargetTxt;
        panelTargetRef = botRefTxt;
        panelTargetPdfPage = botResolved?.pdfPage;
        fieldTarget = topTargetTxt;
        fieldTargetRef = topRefTxt;
        fieldTargetPdfPage = topResolved?.pdfPage;
      }

      const boxes: HighlightBox[] = [toHighlight(tp.box, 'destination')];
      if (wireItem) boxes.push(toHighlight(wireItem, 'wire'));
      if (topInfo.target) boxes.push(toHighlight(topInfo.target, 'intermediate'));
      if (botInfo.target) boxes.push(toHighlight(botInfo.target, 'intermediate'));
      if (nearbyDevice) boxes.push(toHighlight(nearbyDevice, 'source'));

      const signalName =
        [topInfo.signal?.text.trim(), botInfo.signal?.text.trim()]
          .filter(Boolean)
          .join(' / ') || undefined;

      const eplanCol = Math.min(9, Math.max(0, Math.floor(tp.x * 10)));

      const localDeviceLabel = nearbyDevice
        ? devicePinLabel
          ? `${nearbyDevice.text.trim()}:${devicePinLabel}`
          : nearbyDevice.text.trim()
        : undefined;

      hops.push({
        id: `ep-p${page.page}-${tp.strip}-${tp.pin}`,
        pdfPage: page.page,
        mountingLocation: meta.mountingLocation,
        logicalPage: meta.logicalPage,
        column: eplanCol,
        wireNumber: wireItem?.text.trim(),
        signalName,
        description: nearbyDesc || undefined,
        localTerminal: fullLocalTerminal,
        localDevice: localDeviceLabel,
        panelTarget,
        panelTargetRef,
        panelTargetPdfPage,
        fieldTarget,
        fieldTargetRef,
        fieldTargetPdfPage,
        boxes,
      });
    }
  }

  return hops;
}

/**
 * Extracts horizontal PLC I/O rows (CPU, DI Module, DO Module, AO Module, HSC Module).
 * E.g. Page 25: "-26X1:2 26.2 I4.3" --- "17-2" --- "TANGENTIAL TAPING-1 LID OPEN SWITCH" --- "-17A1:3"
 */
function parsePlcIoPage(
  page: PageIndex,
  meta: EplanPageMeta,
  allMetas: EplanPageMeta[]
): EplanWireHop[] {
  const hops: EplanWireHop[] = [];
  const body = page.textItems.filter(
    (t) => t.y > 0.04 && t.y < 0.91 && t.orientation === 'horizontal'
  );

  // Identify PLC module tags on the page (e.g. -15A1, -17A1, -18A1, -18A2, -19A1, -6K1..3)
  const moduleItems = body
    .filter((t) => PLC_MODULE_RE.test(t.text.trim()))
    .sort((a, b) => a.y - b.y);

  if (moduleItems.length === 0) return hops;

  // Group body items into tight horizontal rows on LEFT half (x < 0.49) and RIGHT half (x >= 0.49)
  const extractHalf = (sideItems: TextItemBox[], isLeft: boolean) => {
    const rows: TextItemBox[][] = [];
    const sorted = [...sideItems].sort((a, b) => a.y - b.y || a.x - b.x);
    for (const item of sorted) {
      const cy = item.y + item.h / 2;
      const row = rows.find((r) => Math.abs(r[0].y + r[0].h / 2 - cy) < 0.017);
      if (row) row.push(item);
      else rows.push([item]);
    }

    for (const row of rows) {
      row.sort((a, b) => a.x - b.x);
      const rowY = row[0].y + row[0].h / 2;

      // Find nearest module above this row
      let ownerMod = moduleItems[0];
      for (const m of moduleItems) {
        if (m.y <= rowY + 0.04) ownerMod = m;
      }
      const modTag = ownerMod.text.trim().toUpperCase();

      // Find target interruption (e.g. "-26X1:2 26.2 I4.3" or separate items)
      let targetStr: string | undefined;
      let refStr: string | undefined;
      let ioAddr: string | undefined;
      let wireNum: string | undefined;
      let pinNum: string | undefined;
      const descParts: string[] = [];
      const rowBoxes: HighlightBox[] = [];

      for (const item of row) {
        const txt = item.text.trim();
        const tokens = txt.split(/\s+/);

        for (const tok of tokens) {
          if (TARGET_DEVICE_PIN_RE.test(tok) && !targetStr) {
            targetStr = tok;
            rowBoxes.push(toHighlight(item, 'intermediate'));
          } else if (SHEET_COL_RE.test(tok) && !refStr) {
            refStr = tok;
          } else if (PLC_IO_ADDR_RE.test(tok) && !ioAddr) {
            ioAddr = tok.toUpperCase();
            rowBoxes.push(toHighlight(item, 'source'));
          } else if (/^\d{1,2}-\d{1,3}[A-Z]?$/i.test(tok) && !wireNum) {
            wireNum = tok;
            rowBoxes.push(toHighlight(item, 'wire'));
          }
        }

        // Terminal pin number sits closest to the PLC module boundary (x ~ 0.41..0.46 on left, 0.52..0.58 on right)
        if (
          /^\d{1,2}$/.test(txt) &&
          ((isLeft && item.x >= 0.4 && item.x <= 0.48) ||
            (!isLeft && item.x >= 0.5 && item.x <= 0.58))
        ) {
          pinNum = txt;
          rowBoxes.push(toHighlight(item, 'destination'));
        } else if (
          /[A-Z]{4,}/.test(txt) &&
          !TARGET_DEVICE_PIN_RE.test(txt) &&
          !PLC_MODULE_RE.test(txt) &&
          !/^(In|Out|DC COM|Rockwell|Automation|Module)/i.test(txt)
        ) {
          descParts.push(txt);
        }
      }

      if (!targetStr && !wireNum) continue;
      if (!ioAddr && !pinNum) continue;

      const plcTerminal = pinNum
        ? `${meta.mountingLocation}${modTag}:${pinNum}${ioAddr ? ` (${ioAddr})` : ''}`
        : `${meta.mountingLocation}${modTag}${ioAddr ? ` (${ioAddr})` : ''}`;

      const resolved = refStr
        ? resolveEplanSheetRef(refStr, meta.mountingLocation, allMetas)
        : null;

      hops.push({
        id: `ep-plc-p${page.page}-${modTag}-${pinNum || ioAddr || hops.length}`,
        pdfPage: page.page,
        mountingLocation: meta.mountingLocation,
        logicalPage: meta.logicalPage,
        column: isLeft ? 2 : 7,
        wireNumber: wireNum,
        signalName: ioAddr,
        description: descParts.join(' ').trim() || undefined,
        localTerminal: plcTerminal,
        localDevice: modTag,
        panelTarget: targetStr,
        panelTargetRef: refStr,
        panelTargetPdfPage: resolved?.pdfPage,
        boxes: rowBoxes,
      });
    }
  };

  extractHalf(
    body.filter((t) => centerOf(t)[0] < 0.495),
    true
  );
  extractHalf(
    body.filter((t) => centerOf(t)[0] >= 0.495),
    false
  );

  return hops;
}

/**
 * Extracts general interruption-point connections on Drives, Contactors, Safety Relays, and Power pages
 * (e.g. Page 15 "+RIGID-1X1:48" <-> "-7X2:1" <-> Wire "7-8", Page 9 "-1DRV1" <-> "IP1" <-> "-14SWC1:X1")
 */
function parseInterruptionPointsOnPage(
  page: PageIndex,
  meta: EplanPageMeta,
  allMetas: EplanPageMeta[],
  existingHops: EplanWireHop[]
): EplanWireHop[] {
  const hops: EplanWireHop[] = [];
  const body = page.textItems.filter((t) => t.y > 0.04 && t.y < 0.91);

  const alreadyCoveredTargets = new Set(
    existingHops
      .flatMap((h) => [h.panelTarget, h.fieldTarget])
      .filter(Boolean)
      .map((s) => norm(s!))
  );

  const targetItems = body.filter((t) => {
    const txt = t.text.trim();
    if (!TARGET_DEVICE_PIN_RE.test(txt)) return false;
    // Skip repeated 3-phase power rail L1/L2/L3 jumpers at very top (y < 0.16)
    if (t.y < 0.16 && /(-1Q1|-13F2|-13PWR2|-4F1|-4PWR1|-PE)/i.test(txt)) {
      return false;
    }
    return !alreadyCoveredTargets.has(norm(txt));
  });

  for (const tItem of targetItems) {
    const [tx, ty] = centerOf(tItem);
    const targetTxt = tItem.text.trim();

    // Look in a tight local neighborhood for the accompanying sheet ref, signal name, and wire number
    const nearby = body.filter((item) => {
      if (item.id === tItem.id) return false;
      const [ix, iy] = centerOf(item);
      return Math.abs(ix - tx) < 0.055 && Math.abs(iy - ty) < 0.09;
    });

    const refItem = nearby.find((n) => SHEET_COL_RE.test(n.text.trim()));
    const signalItem = nearby.find(
      (n) =>
        n.id !== refItem?.id &&
        !TARGET_DEVICE_PIN_RE.test(n.text.trim()) &&
        !WIRE_NUMBER_RE.test(n.text.trim()) &&
        /^[+A-Z0-9_-]{2,36}$/i.test(n.text.trim())
    );

    // Look along the same vertical column for a wire number & local device/terminal
    const colNearby = body.filter((item) => {
      if (item.id === tItem.id) return false;
      const [ix, iy] = centerOf(item);
      return Math.abs(ix - tx) < 0.032 && Math.abs(iy - ty) < 0.32;
    });
    const wireItem = colNearby.find((n) => /^\d{1,2}-\d{1,3}[A-Z]?$/i.test(n.text.trim()));
    const deviceItem = colNearby.find((n) => DEVICE_TAG_RE.test(n.text.trim()));

    const resolved = refItem
      ? resolveEplanSheetRef(refItem.text.trim(), meta.mountingLocation, allMetas)
      : null;

    const boxes: HighlightBox[] = [toHighlight(tItem, 'destination')];
    if (wireItem) boxes.push(toHighlight(wireItem, 'wire'));
    if (signalItem) boxes.push(toHighlight(signalItem, 'source'));
    if (deviceItem) boxes.push(toHighlight(deviceItem, 'intermediate'));

    hops.push({
      id: `ep-int-p${page.page}-${norm(targetTxt)}-${hops.length}`,
      pdfPage: page.page,
      mountingLocation: meta.mountingLocation,
      logicalPage: meta.logicalPage,
      column: Math.min(9, Math.max(0, Math.floor(tx * 10))),
      wireNumber: wireItem?.text.trim(),
      signalName: signalItem?.text.trim(),
      localDevice: deviceItem?.text.trim() || `${meta.mountingLocation}/${meta.logicalPage}`,
      panelTarget: targetTxt,
      panelTargetRef: refItem?.text.trim(),
      panelTargetPdfPage: resolved?.pdfPage,
      boxes,
    });
  }

  return hops;
}

/**
 * Master EPLAN Offline Indexer:
 * Runs automatically on PDF upload in < 1s (even on 144-page industrial schematics!)
 */
export function buildEplanIndex(pages: PageIndex[]): EplanIndex {
  const { detected, pageMetas, locations } = parseEplanPages(pages);

  if (!detected) {
    return {
      detected: false,
      pages: pageMetas,
      locations: [],
      hops: [],
      parts: {},
    };
  }

  const parts = parsePartListPages(pages, pageMetas);
  const allHops: EplanWireHop[] = [];

  for (const meta of pageMetas) {
    if (
      meta.kind === 'cover' ||
      meta.kind === 'toc' ||
      meta.kind === 'part-list' ||
      meta.kind === 'terminal-overview' ||
      meta.kind === 'pneumatic-or-layout'
    ) {
      continue;
    }

    const page = pages[meta.pdfPage - 1];
    if (!page) continue;

    if (meta.kind === 'plc-io') {
      allHops.push(...parsePlcIoPage(page, meta, pageMetas));
    } else {
      const stripHops = parseTerminalStripColumns(page, meta, pageMetas);
      allHops.push(...stripHops);
      const extraIntHops = parseInterruptionPointsOnPage(
        page,
        meta,
        pageMetas,
        stripHops
      );
      allHops.push(...extraIntHops);
    }
  }

  return {
    detected: true,
    pages: pageMetas,
    locations,
    hops: allHops,
    parts,
  };
}

/**
 * Scores how well an EplanWireHop matches the user's query tokens (wire #, terminal, signal, device, page description, or part list)
 * Supports fuzzy typo & electrical alias matching (e.g. "caterpuller encoder" -> +CATERPILLAR -2ENC1 / -6ENC1).
 */
function scoreHopMatch(
  hop: EplanWireHop,
  primary: string,
  tokens: string[],
  eplan: EplanIndex
): number {
  const pNorm = norm(primary);
  if (!pNorm) return 0;

  let best = 0;

  const isQueryWireNum = /^\d{1,2}-\d{1,3}[A-Z]?$/i.test(primary.trim());

  const checkExactOrContains = (field: string | undefined, exactPts: number, partPts: number) => {
    if (!field) return;
    const fUpper = field.toUpperCase();
    const fNorm = norm(field);
    if (fUpper === primary.toUpperCase() || (!isQueryWireNum && fNorm === pNorm)) {
      best = Math.max(best, exactPts);
      return;
    }
    // Never let a wire number like "16-4" falsely match a PLC address like "I16.4" via punctuation-stripped norm()
    if (isQueryWireNum) return;
    // Check terminal suffix match: user searches "-26X1:2" or "26X1:2" vs "+MAIN ENCLOSURE-26X1:2"
    if (pNorm.length >= 3 && fNorm.endsWith(pNorm)) {
      best = Math.max(best, exactPts - 4);
      return;
    }
    if (pNorm.length >= 3 && fNorm.includes(pNorm)) {
      best = Math.max(best, partPts);
    }
  };

  // Wire numbers must match EXACTLY (preserving hyphens so "16-4" NEVER matches "1-64" or "17-20"!)
  if (hop.wireNumber) {
    if (normWire(hop.wireNumber) === normWire(primary)) {
      best = Math.max(best, 120);
    }
  }
  checkExactOrContains(hop.localTerminal, 118, 86);
  checkExactOrContains(hop.panelTarget, 114, 84);
  checkExactOrContains(hop.fieldTarget, 114, 84);
  checkExactOrContains(hop.signalName, 110, 82);
  checkExactOrContains(hop.localDevice, 108, 80);

  // Build rich searchable text for natural-language & fuzzy multi-word matching
  const pageMeta = eplan.pages.find((p) => p.pdfPage === hop.pdfPage);
  const devBase = hop.localDevice?.split(':')[0]?.toUpperCase();
  const partInfo = devBase ? eplan.parts[devBase] : undefined;

  const combinedText = [
    hop.description || '',
    hop.signalName || '',
    hop.localDevice || '',
    hop.localTerminal || '',
    hop.panelTarget || '',
    hop.fieldTarget || '',
    hop.mountingLocation || '',
    pageMeta?.description || '',
    partInfo?.explanation || '',
  ]
    .join(' ')
    .toUpperCase();

  // Split into individual words (ignoring combined multi-word primary)
  const wordTokens = Array.from(
    new Set(
      tokens
        .flatMap((t) => (t.includes(' ') ? t.split(/\s+/) : [t]))
        .map((t) => t.trim())
        .filter((t) => norm(t).length >= 2)
    )
  );

  if (wordTokens.length > 0) {
    let matchedCount = 0;
    let totalFuzzyScore = 0;
    for (const tok of wordTokens) {
      const fScore = fuzzyWordMatchScore(combinedText, tok);
      if (fScore >= 72) {
        matchedCount++;
        totalFuzzyScore += fScore;
      } else if (norm(combinedText).includes(norm(tok)) && norm(tok).length >= 4) {
        matchedCount++;
        totalFuzzyScore += 75;
      }
    }
    const ratio = matchedCount / wordTokens.length;
    if (matchedCount >= 2 && ratio >= 0.6) {
      const avgQuality = totalFuzzyScore / matchedCount;
      best = Math.max(best, Math.round(72 + ratio * 30 + (avgQuality - 70) * 0.25));
    } else if (wordTokens.length === 1 && matchedCount === 1 && norm(wordTokens[0]).length >= 4) {
      best = Math.max(best, 74);
    }
  }

  return best;
}

/**
 * Stitches a seed EplanWireHop across ALL related sheets (Field Box <-> Remote Terminal <-> PLC I/O / Relay)
 * purely offline using EPLAN cross-references, terminal tags, and specific wire numbers!
 */
function stitchHopCluster(
  seed: EplanWireHop,
  allHops: EplanWireHop[]
): EplanWireHop[] {
  const cluster = new Map<string, EplanWireHop>([[seed.id, seed]]);
  const queue: EplanWireHop[] = [seed];
  const MAX_CLUSTER = 8;

  const isSpecificWire = (w?: string) =>
    !!w && /^\d{1,2}-\d{1,3}[A-Z]?$/i.test(w.trim());

  // Strip optional PLC I/O suffix like " (I2.0)" before comparing IEC terminal tags
  const cleanTag = (s: string) => s.replace(/\s*\([^)]*\)\s*$/, '').trim();

  // Compare two IEC-81346 terminal tags WITH full enclosure & slot qualification
  // so "+RIGID-6X1:8" NEVER matches "+MAIN ENCLOSURE-6X1:8", and "-15A1:8:0" NEVER matches "-15A1:4:0"!
  const qualifiedTargetsMatch = (
    refA: string | undefined,
    locA: string,
    refB: string | undefined,
    locB: string
  ): boolean => {
    if (!refA || !refB) return false;
    const qa = qualifyTarget(cleanTag(refA), locA);
    const qb = qualifyTarget(cleanTag(refB), locB);
    if (!qa || !qb) return false;
    const na = norm(qa);
    const nb = norm(qb);
    if (na.length < 5 || nb.length < 5) return false;
    return na === nb;
  };

  while (queue.length > 0 && cluster.size < MAX_CLUSTER) {
    const cur = queue.shift()!;

    for (const candidate of allHops) {
      if (cluster.has(candidate.id)) continue;

      let linked = false;

      // 1. Direct enclosure-qualified terminal cross-reference link!
      // e.g. "+MAIN ENCLOSURE-36X2:3" <-> localTerminal "+MAIN ENCLOSURE-36X2:3"
      if (
        qualifiedTargetsMatch(cur.panelTarget, cur.mountingLocation, candidate.localTerminal, candidate.mountingLocation) ||
        qualifiedTargetsMatch(cur.fieldTarget, cur.mountingLocation, candidate.localTerminal, candidate.mountingLocation) ||
        qualifiedTargetsMatch(candidate.panelTarget, candidate.mountingLocation, cur.localTerminal, cur.mountingLocation) ||
        qualifiedTargetsMatch(candidate.fieldTarget, candidate.mountingLocation, cur.localTerminal, cur.mountingLocation)
      ) {
        linked = true;
      }

      // 2. Exact specific wire number match (preserving hyphen so "16-4" NEVER collides with "1-64"!)
      if (
        !linked &&
        isSpecificWire(cur.wireNumber) &&
        isSpecificWire(candidate.wireNumber) &&
        normWire(cur.wireNumber!) === normWire(candidate.wireNumber!)
      ) {
        // Guard against wire numbers reused in completely unrelated enclosures (e.g. +RIGID LOADER-1 vs +RIGID LOADER-2)
        const sameLoc = cur.mountingLocation === candidate.mountingLocation;
        const oneIsMain =
          cur.mountingLocation === '+MAIN ENCLOSURE' ||
          candidate.mountingLocation === '+MAIN ENCLOSURE';
        if (sameLoc || oneIsMain) {
          linked = true;
        }
      }

      // 3. Exact non-power signal name match across connected sheets (e.g. "LID_OP_SW_TT-1", "CTR_MENC_CHA", "I2.0")
      if (
        !linked &&
        cur.signalName &&
        candidate.signalName &&
        !/^(24VDC|0VDC|SF24V|SF0V|24V|0V)/i.test(cur.signalName) &&
        !/^(24VDC|0VDC|SF24V|SF0V|24V|0V)/i.test(candidate.signalName)
      ) {
        const sameLoc = cur.mountingLocation === candidate.mountingLocation;
        const oneIsMain =
          cur.mountingLocation === '+MAIN ENCLOSURE' ||
          candidate.mountingLocation === '+MAIN ENCLOSURE';
        if (sameLoc || oneIsMain) {
          const curSigs = cur.signalName
            .split('/')
            .map((s) => s.trim().toUpperCase().replace(/^\+[A-Z0-9 _-]+-/, ''));
          const candSigs = candidate.signalName
            .split('/')
            .map((s) => s.trim().toUpperCase().replace(/^\+[A-Z0-9 _-]+-/, ''));
          if (
            curSigs.some(
              (cs) =>
                (cs.length >= 4 || PLC_IO_ADDR_RE.test(cs)) &&
                !/^(24VDC|0VDC|SF24V|SF0V)/i.test(cs) &&
                candSigs.some((ts) => cs === ts)
            )
          ) {
            linked = true;
          }
        }
      }

      if (linked) {
        cluster.set(candidate.id, candidate);
        queue.push(candidate);
        if (cluster.size >= MAX_CLUSTER) break;
      }
    }
  }

  return Array.from(cluster.values());
}

/**
 * Runs deterministic EPLAN IEC-81346 Offline Multi-Sheet Tracing!
 */
export function runEplanOfflineQuery(
  eplan: EplanIndex,
  primary: string,
  tokens: string[]
): {
  connections: WireConnection[];
  highlights: HighlightBox[];
  citedPages: number[];
} {
  const scored = eplan.hops
    .map((hop) => ({ hop, score: scoreHopMatch(hop, primary, tokens, eplan) }))
    .filter((s) => s.score >= 70)
    .sort((a, b) => b.score - a.score || a.hop.pdfPage - b.hop.pdfPage);

  if (scored.length === 0) {
    return { connections: [], highlights: [], citedPages: [] };
  }

  const connections: WireConnection[] = [];
  const highlights: HighlightBox[] = [];
  const citedPagesSet = new Set<number>();
  const usedHopIds = new Set<string>();

  // Diversify across enclosures/pages first (e.g. if both +CATERPILLAR -2ENC1 and +MAIN ENCLOSURE -6ENC1 match,
  // ensure both devices appear instead of 8 pins from a single strip filling all slots!)
  const pageUsageCount = new Map<number, number>();
  const orderedSeeds = [...scored].sort((a, b) => {
    const scoreDiff = b.score - a.score;
    if (Math.abs(scoreDiff) > 8) return scoreDiff;
    // Prefer hops that bridge across enclosures (panelTarget/fieldTarget pointing to another sheet)
    const aBridge = a.hop.panelTargetPdfPage || a.hop.fieldTargetPdfPage ? 1 : 0;
    const bBridge = b.hop.panelTargetPdfPage || b.hop.fieldTargetPdfPage ? 1 : 0;
    if (bBridge !== aBridge) return bBridge - aBridge;
    return a.hop.pdfPage - b.hop.pdfPage;
  });

  for (const { hop: seed } of orderedSeeds) {
    if (usedHopIds.has(seed.id)) continue;
    if (connections.length >= 8) break;
    // Limit to at most 4 pins from the same single-page strip when other matching pages exist
    const samePageUsed = pageUsageCount.get(seed.pdfPage) || 0;
    const hasOtherUnvisitedPages = orderedSeeds.some(
      (s) => !usedHopIds.has(s.hop.id) && s.hop.pdfPage !== seed.pdfPage
    );
    if (samePageUsed >= 4 && hasOtherUnvisitedPages) continue;

    const cluster = stitchHopCluster(seed, eplan.hops);
    for (const c of cluster) usedHopIds.add(c.id);
    pageUsageCount.set(seed.pdfPage, samePageUsed + 1);

    // Order cluster hops logically: Field Box -> Main Enclosure Remote Terminal -> Panel PLC/Relay
    const rankHop = (h: EplanWireHop) => {
      const pageMeta = eplan.pages.find((p) => p.pdfPage === h.pdfPage);
      if (h.mountingLocation !== '+MAIN ENCLOSURE') return 0; // Field / Machine side
      if (pageMeta?.kind === 'remote-terminal') return 1; // Panel Terminal Strip
      if (pageMeta?.kind === 'plc-io') return 2; // PLC / Controller
      return 1.5;
    };
    cluster.sort((a, b) => rankHop(a) - rankHop(b) || a.pdfPage - b.pdfPage);

    const wireTag =
      cluster.find((h) => h.wireNumber && /^\d{1,2}-\d{1,3}[A-Z]?$/i.test(h.wireNumber))
        ?.wireNumber ||
      cluster.find((h) => h.wireNumber)?.wireNumber;

    const description = cluster.find((h) => h.description)?.description;
    const signalName = Array.from(
      new Set(
        cluster
          .flatMap((h) => (h.signalName ? h.signalName.split('/').map((s) => s.trim()) : []))
          .filter(Boolean)
      )
    )
      .slice(0, 2)
      .join(' / ');

    // Build ordered unique node path from Field end -> Terminal Strip(s) -> Panel PLC/Relay end
    // Smartly deduplicates short vs full IEC tags (e.g. "-26X1:2" vs "+MAIN ENCLOSURE-26X1:2", "-17A1:3" vs "+MAIN ENCLOSURE-17A1:3 (I4.3)")
    const hopNodes: string[] = [];
    const stripSignalParen = (s: string) => s.replace(/\s*\([^)]*\)\s*$/, '').trim();
    const addNode = (label?: string) => {
      if (!label) return;
      const clean = label.trim();
      if (!clean) return;
      const cCore = norm(stripSignalParen(clean));
      if (!cCore) return;

      const existingIdx = hopNodes.findIndex((n) => {
        const nCore = norm(stripSignalParen(n));
        if (nCore === cCore) return true;
        if (nCore.length >= 4 && cCore.length >= 4) {
          return nCore.endsWith(cCore) || cCore.endsWith(nCore);
        }
        return false;
      });

      if (existingIdx >= 0) {
        // Keep the richer / more descriptive label (with enclosure prefix or I/O address) in place
        if (clean.length > hopNodes[existingIdx].length) {
          hopNodes[existingIdx] = clean;
        }
      } else {
        hopNodes.push(clean);
      }
    };

    for (const h of cluster) {
      const pm = eplan.pages.find((p) => p.pdfPage === h.pdfPage);
      if (h.localDevice && h.mountingLocation !== '+MAIN ENCLOSURE') {
        addNode(`${h.mountingLocation} ${h.localDevice}`);
      }
      if (h.fieldTarget) addNode(h.fieldTarget);
      if (pm?.kind === 'plc-io') {
        // On PLC I/O pages, panelTarget points back to the terminal strip and localTerminal is the final PLC pin
        if (h.panelTarget) addNode(h.panelTarget);
        if (h.localTerminal) addNode(h.localTerminal);
      } else {
        if (h.localTerminal) addNode(h.localTerminal);
        if (h.panelTarget) addNode(h.panelTarget);
      }
    }

    if (hopNodes.length < 2) {
      if (seed.localTerminal) addNode(seed.localTerminal);
      if (seed.panelTarget) addNode(seed.panelTarget);
      if (seed.fieldTarget) addNode(seed.fieldTarget);
    }

    // Orient Source -> Destination based on which end the user asked about!
    const pNorm = norm(primary);
    const lastMatchesQuery =
      hopNodes.length >= 2 &&
      (norm(hopNodes[hopNodes.length - 1]).includes(pNorm) ||
        norm(hopNodes[hopNodes.length - 1]).endsWith(pNorm));

    const orderedNodes = lastMatchesQuery ? [...hopNodes].reverse() : hopNodes;
    const sourceNode = orderedNodes[0] || seed.localTerminal || primary;
    const destNode =
      orderedNodes.length >= 3
        ? `${orderedNodes[orderedNodes.length - 2]} → ${orderedNodes[orderedNodes.length - 1]}`
        : orderedNodes[orderedNodes.length - 1] || seed.panelTarget || seed.fieldTarget || 'See highlighted page';

    const pagesInTrace = Array.from(
      new Set([
        ...cluster.map((h) => h.pdfPage),
        ...cluster.map((h) => h.panelTargetPdfPage).filter((n): n is number => !!n),
        ...cluster.map((h) => h.fieldTargetPdfPage).filter((n): n is number => !!n),
      ])
    ).sort((a, b) => a - b);

    const sheetRefs = cluster.map(
      (h) => `${h.mountingLocation}/${h.logicalPage}.${h.column} (Pg ${h.pdfPage})`
    );

    const enclosures = Array.from(new Set(cluster.map((h) => h.mountingLocation)));

    // Enrich with Part List details if any device tag in the cluster is in Summary Part List
    const partNotes: string[] = [];
    for (const h of cluster) {
      const dev = h.localDevice?.toUpperCase();
      if (dev && eplan.parts[dev]) {
        const pt = eplan.parts[dev];
        partNotes.push(
          `${dev}: ${[pt.manufacturer, pt.orderNumber, pt.explanation]
            .filter(Boolean)
            .join(' — ')
            .slice(0, 90)}`
        );
      }
    }

    for (const p of pagesInTrace) citedPagesSet.add(p);
    for (const h of cluster) {
      highlights.push(...h.boxes);
    }

    connections.push({
      id: `eplan-conn-${seed.id}-${connections.length}`,
      source: sourceNode,
      destination: destNode,
      wireTag,
      signalName: signalName || undefined,
      description: description || undefined,
      enclosurePath: enclosures.join(' ↔ '),
      hops: orderedNodes,
      pages: pagesInTrace,
      sheetRefs: Array.from(new Set(sheetRefs)),
      zone: `${seed.mountingLocation}/${seed.logicalPage}.${seed.column}`,
      notes:
        partNotes[0] ||
        (description
          ? `${description} · Traced offline across ${pagesInTrace.length} sheet(s) using EPLAN IEC-81346 topology.`
          : `Traced offline across ${pagesInTrace.length} sheet(s) using EPLAN IEC-81346 topology.`),
      confidence: cluster.length >= 2 || (!!wireTag && hopNodes.length >= 2) ? 'high' : 'medium',
      origin: 'offline-eplan',
    });
  }

  return {
    connections,
    highlights,
    citedPages: Array.from(citedPagesSet).sort((a, b) => a - b),
  };
}

/**
 * Converts extracted EPLAN hops into clean initial Wire Schedule entries for instant offline lookup
 */
export function buildEplanWireSchedule(eplan: EplanIndex): WireConnection[] {
  const results: WireConnection[] = [];
  const seen = new Set<string>();

  for (const hop of eplan.hops) {
    const src = hop.fieldTarget || hop.localDevice || hop.localTerminal;
    const dst = hop.panelTarget || hop.localTerminal;
    if (!src || !dst || norm(src) === norm(dst)) continue;

    const sig = `${norm(src)}::${norm(dst)}::${norm(hop.wireNumber || '')}`;
    if (seen.has(sig)) continue;
    seen.add(sig);

    const pages = Array.from(
      new Set(
        [hop.pdfPage, hop.panelTargetPdfPage, hop.fieldTargetPdfPage].filter(
          (n): n is number => !!n
        )
      )
    );

    results.push({
      id: `sched-${hop.id}`,
      source: src,
      destination:
        hop.localTerminal && norm(hop.localTerminal) !== norm(src) && norm(hop.localTerminal) !== norm(dst)
          ? `${hop.localTerminal} → ${dst}`
          : dst,
      wireTag: hop.wireNumber,
      signalName: hop.signalName,
      description: hop.description,
      enclosurePath: hop.mountingLocation,
      hops: [src, hop.localTerminal, dst].filter(
        (v, i, arr): v is string => !!v && arr.indexOf(v) === i
      ),
      pages,
      sheetRefs: [`${hop.mountingLocation}/${hop.logicalPage}.${hop.column}`],
      zone: `${hop.mountingLocation}/${hop.logicalPage}.${hop.column}`,
      confidence: hop.wireNumber ? 'high' : 'medium',
      origin: 'offline-eplan',
    });
  }

  return results;
}
