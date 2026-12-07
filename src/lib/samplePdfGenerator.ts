/**
 * Generates an authentic 5-page EPLAN Electric P8 / IEC 81346 industrial machinery
 * wiring schematic PDF (including 90-degree rotated vertical wire numbers & interruption points,
 * Table of Contents, DI Module, Main Enclosure Remote Terminal -26X1, and Remote Field Box -1X1)
 * matching the exact layout & dynamics of multi-enclosure EPLAN installation books!
 */

function esc(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

interface PageBuilder {
  ops: string[];
  line: (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    width?: number,
    rgb?: [number, number, number]
  ) => void;
  rect: (
    x: number,
    y: number,
    w: number,
    h: number,
    strokeRgb?: [number, number, number],
    fillRgb?: [number, number, number]
  ) => void;
  text: (
    x: number,
    y: number,
    str: string,
    size?: number,
    bold?: boolean,
    rgb?: [number, number, number]
  ) => void;
  vtext: (
    x: number,
    y: number,
    str: string,
    size?: number,
    bold?: boolean,
    rgb?: [number, number, number]
  ) => void;
  circle: (cx: number, cy: number, r: number) => void;
}

function createPage(): PageBuilder {
  const ops: string[] = [];

  const line = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    width = 1.0,
    rgb: [number, number, number] = [0.82, 0.12, 0.12]
  ) => {
    ops.push(
      `q ${rgb[0]} ${rgb[1]} ${rgb[2]} RG ${width.toFixed(2)} w ${x1.toFixed(1)} ${y1.toFixed(1)} m ${x2.toFixed(1)} ${y2.toFixed(1)} l S Q`
    );
  };

  const rect = (
    x: number,
    y: number,
    w: number,
    h: number,
    strokeRgb: [number, number, number] = [0.15, 0.2, 0.3],
    fillRgb?: [number, number, number]
  ) => {
    if (fillRgb) {
      ops.push(
        `q ${fillRgb[0]} ${fillRgb[1]} ${fillRgb[2]} rg ${strokeRgb[0]} ${strokeRgb[1]} ${strokeRgb[2]} RG 0.9 w ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re B Q`
      );
    } else {
      ops.push(
        `q ${strokeRgb[0]} ${strokeRgb[1]} ${strokeRgb[2]} RG 0.9 w ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re S Q`
      );
    }
  };

  const text = (
    x: number,
    y: number,
    str: string,
    size = 8,
    bold = false,
    rgb: [number, number, number] = [0.06, 0.08, 0.14]
  ) => {
    const font = bold ? '/F2' : '/F1';
    ops.push(
      `BT ${font} ${size} Tf ${rgb[0]} ${rgb[1]} ${rgb[2]} rg 1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} Tm (${esc(str)}) Tj ET`
    );
  };

  // Vertical text rotated 90 degrees CCW (exact EPLAN convention for vertical wire numbers & interruption labels)
  const vtext = (
    x: number,
    y: number,
    str: string,
    size = 7.5,
    bold = false,
    rgb: [number, number, number] = [0.06, 0.08, 0.14]
  ) => {
    const font = bold ? '/F2' : '/F1';
    ops.push(
      `BT ${font} ${size} Tf ${rgb[0]} ${rgb[1]} ${rgb[2]} rg 0 1 -1 0 ${x.toFixed(1)} ${y.toFixed(1)} Tm (${esc(str)}) Tj ET`
    );
  };

  const circle = (cx: number, cy: number, r: number) => {
    const k = r * 0.5522847;
    ops.push(
      `q 0.12 0.25 0.65 RG 1 1 1 rg 0.9 w ` +
        `${(cx + r).toFixed(1)} ${cy.toFixed(1)} m ` +
        `${(cx + r).toFixed(1)} ${(cy + k).toFixed(1)} ${(cx + k).toFixed(1)} ${(cy + r).toFixed(1)} ${cx.toFixed(1)} ${(cy + r).toFixed(1)} c ` +
        `${(cx - k).toFixed(1)} ${(cy + r).toFixed(1)} ${(cx - r).toFixed(1)} ${(cy + k).toFixed(1)} ${(cx - r).toFixed(1)} ${cy.toFixed(1)} c ` +
        `${(cx - r).toFixed(1)} ${(cy - k).toFixed(1)} ${(cx - k).toFixed(1)} ${(cy - r).toFixed(1)} ${cx.toFixed(1)} ${(cy - r).toFixed(1)} c ` +
        `${(cx + k).toFixed(1)} ${(cy - r).toFixed(1)} ${(cx + r).toFixed(1)} ${(cy - k).toFixed(1)} ${(cx + r).toFixed(1)} ${cy.toFixed(1)} c B Q`
    );
  };

  return { ops, line, rect, text, vtext, circle };
}

function drawEplanFrame(
  p: PageBuilder,
  opts: {
    pdfPage: number;
    totalPages: number;
    higherFunction: string;
    mountingLocation: string;
    logicalPage: string;
    description: string;
  }
) {
  // Top column ruler 0..9 (Landscape Letter 792 x 612)
  p.rect(0, 600, 792, 12, [0.25, 0.25, 0.25]);
  for (let c = 0; c < 10; c++) {
    const cx = c * 79.2;
    if (c > 0) p.line(cx, 600, cx, 612, 0.6, [0.3, 0.3, 0.3]);
    p.text(cx + 37, 603, String(c), 6.5, false, [0.15, 0.15, 0.15]);
  }

  // Bottom EPLAN Title Block (y = 0..38)
  p.rect(0, 0, 792, 36, [0.1, 0.1, 0.1]);
  p.line(95, 0, 95, 36, 0.7, [0.15, 0.15, 0.15]);
  p.line(430, 0, 430, 36, 0.7, [0.15, 0.15, 0.15]);
  p.line(670, 0, 670, 36, 0.7, [0.15, 0.15, 0.15]);
  p.line(670, 26, 792, 26, 0.6, [0.2, 0.2, 0.2]);
  p.line(670, 16, 792, 16, 0.6, [0.2, 0.2, 0.2]);

  p.text(10, 20, 'Creation Time:', 7, false);
  p.text(10, 8, '9/10/2025', 7, false);
  p.text(105, 22, 'KALMARK INTEGRATED SYSTEMS LTD', 8, true);
  p.text(105, 8, 'SCREENING LINE', 7.5, false);

  p.text(440, 20, opts.description, 10, true, [0.05, 0.08, 0.16]);

  p.text(676, 28, opts.higherFunction, 6.5, true);
  p.text(676, 18, opts.mountingLocation, 6.5, true);
  p.text(676, 5, '231221-1-RS63', 8, true);
  p.text(764, 10, opts.logicalPage, 6.5, true);
  p.text(760, 2, `${opts.pdfPage} / ${opts.totalPages}`, 6, false);
}

function buildCoverPage(total: number): string {
  const p = createPage();
  drawEplanFrame(p, {
    pdfPage: 1,
    totalPages: total,
    higherFunction: '=ELECTRICAL',
    mountingLocation: '+COVER',
    logicalPage: '1',
    description: 'Information',
  });

  p.text(40, 520, 'KALMARK INTEGRATED SYSTEMS LTD', 20, true, [0.1, 0.18, 0.45]);
  p.rect(36, 150, 720, 310, [0.15, 0.2, 0.3]);

  const rows: Array<[string, string, number]> = [
    ['Customer', 'KALMARK', 415],
    ['Project Name', 'SCREENING LINE', 385],
    ['Quotation Reference Number', '231221-1-RS63', 355],
    ['Project Type', 'ELECTRICAL PROJECT', 325],
    ['Model', 'APDP-2500', 270],
    ['Voltage', '480V', 245],
    ['Frequency', '60 Hz', 220],
  ];

  for (const [k, v, y] of rows) {
    p.text(58, y, k, 12, false, [0.15, 0.18, 0.25]);
    p.text(290, y, v, 12, true, [0.05, 0.08, 0.16]);
  }
  return p.ops.join('\n');
}

function buildTocPage(total: number): string {
  const p = createPage();
  drawEplanFrame(p, {
    pdfPage: 2,
    totalPages: total,
    higherFunction: '=ELECTRICAL',
    mountingLocation: '+COVER',
    logicalPage: '2',
    description: 'Contents',
  });

  p.text(28, 560, 'Table of Contents', 16, true);
  p.rect(24, 90, 744, 455, [0.2, 0.2, 0.2]);
  p.text(36, 524, 'Higher Level Function & Mounting Location', 8.5, true);
  p.text(196, 524, 'Page Name', 8.5, true);
  p.text(244, 524, 'Page Number', 8.5, true);
  p.text(302, 524, 'Page Description', 8.5, true);
  p.line(24, 514, 768, 514, 0.9, [0.2, 0.2, 0.2]);

  // Section 1: +MAIN ENCLOSURE
  p.text(36, 488, '=ELECTRICAL +MAIN ENCLOSURE', 9, true);
  p.text(204, 464, '17', 8.5, false);
  p.text(252, 464, '3', 8.5, false);
  p.text(302, 464, 'DI Module', 8.5, false);
  p.line(190, 454, 768, 454, 0.5, [0.6, 0.6, 0.6]);

  p.text(204, 438, '26', 8.5, false);
  p.text(252, 438, '4', 8.5, false);
  p.text(302, 438, 'Tangential Taping-1 Remote Terminal', 8.5, false);
  p.line(24, 424, 768, 424, 0.8, [0.2, 0.2, 0.2]);

  // Section 2: +TANGENTIAL TAPING-1
  p.text(36, 400, '=ELECTRICAL +TANGENTIAL TAPING-1', 9, true);
  p.text(204, 376, '1', 8.5, false);
  p.text(252, 376, '5', 8.5, false);
  p.text(302, 376, 'Control', 8.5, false);

  return p.ops.join('\n');
}

function buildDiModulePage(total: number): string {
  const p = createPage();
  drawEplanFrame(p, {
    pdfPage: 3,
    totalPages: total,
    higherFunction: '=ELECTRICAL',
    mountingLocation: '+MAIN ENCLOSURE',
    logicalPage: '17',
    description: 'DI Module',
  });

  // Central PLC module -17A1
  p.rect(342, 180, 108, 360, [0.65, 0.2, 0.65]);
  p.text(312, 526, '-17A1', 9, true, [0.1, 0.15, 0.45]);
  p.text(358, 522, 'Rockwell', 11, true, [0.75, 0.1, 0.12]);
  p.text(354, 508, 'Automation', 10, true, [0.75, 0.1, 0.12]);
  p.text(352, 492, '1769-IQ32', 8.5, true, [0.1, 0.2, 0.55]);

  // Left side rows (x < 0.48)
  const leftRows = [
    { y: 455, ref: '-26X1:2 26.2 I4.3', wire: '17-2', desc: 'TANGENTIAL TAPING-1 LID OPEN SWITCH', pin: '3', addr: 'I4.3' },
    { y: 395, ref: '-26X1:8 26.6 I4.7', wire: '17-4', desc: 'TANGENTIAL TAPING-1 TAPE BROKEN SWITCH', pin: '7', addr: 'I4.7' },
  ];

  for (const r of leftRows) {
    p.line(180, r.y, 348, r.y, 1.1, [0.85, 0.1, 0.1]);
    p.circle(348, r.y, 3);
    p.text(112, r.y - 3, r.ref, 7.5, true, [0.1, 0.18, 0.65]);
    p.text(204, r.y + 4, r.wire, 7.5, true, [0.1, 0.1, 0.1]);
    p.text(244, r.y + 4, r.desc, 6.2, false, [0.3, 0.3, 0.3]);
    p.text(335, r.y + 2, r.pin, 7.5, true, [0.1, 0.1, 0.6]);
    p.text(356, r.y - 3, r.addr, 7.5, true, [0.1, 0.1, 0.55]);
  }

  // Right side rows (x > 0.50)
  const rightRows = [
    { y: 455, ref: 'I4.4 26.3 -26X1:3', wire: '17-19', desc: 'TANGENTIAL TAPING-1 LID CLOSE SWITCH', pin: '4', addr: 'I4.4' },
    { y: 395, ref: 'I4.6 26.5 -26X1:7', wire: '17-20', desc: 'TANGENTIAL TAPING-1 PRESSURE SWITCH', pin: '6', addr: 'I4.6' },
  ];

  for (const r of rightRows) {
    p.line(444, r.y, 622, r.y, 1.1, [0.85, 0.1, 0.1]);
    p.circle(444, r.y, 3);
    p.text(420, r.y - 3, r.addr, 7.5, true, [0.1, 0.1, 0.55]);
    p.text(448, r.y + 2, r.pin, 7.5, true, [0.1, 0.1, 0.6]);
    p.text(462, r.y + 4, r.desc, 6.2, false, [0.3, 0.3, 0.3]);
    p.text(578, r.y + 4, r.wire, 7.5, true, [0.1, 0.1, 0.1]);
    p.text(628, r.y - 3, r.ref, 7.5, true, [0.1, 0.18, 0.65]);
  }

  return p.ops.join('\n');
}

function buildRemoteTerminalPage(total: number): string {
  const p = createPage();
  drawEplanFrame(p, {
    pdfPage: 4,
    totalPages: total,
    higherFunction: '=ELECTRICAL',
    mountingLocation: '+MAIN ENCLOSURE',
    logicalPage: '26',
    description: 'Tangential Taping-1 Remote Terminal',
  });

  const stripY = 340;
  p.text(142, stripY - 3, '-26X1', 8.5, true, [0.1, 0.2, 0.65]);

  const cols = [
    {
      x: 190,
      pin: '1',
      wire: '24VDC',
      topTarget: '-11X1:3',
      topRef: '11.2',
      topSig: '24VDC9',
      botSig: '+TANGENTIAL TAPING-1-24VDC_TT-1',
      botRef: '+TANGENTIAL TAPING-1/1.1',
      botTarget: '+TANGENTIAL TAPING-1-1X1:1',
    },
    {
      x: 260,
      pin: '2',
      wire: '17-2',
      topTarget: '-17A1:3',
      topRef: '17.2',
      topSig: 'I4.3',
      botSig: '+TANGENTIAL TAPING-1-LID_OP_SW_TT-1',
      botRef: '+TANGENTIAL TAPING-1/1.1',
      botTarget: '+TANGENTIAL TAPING-1-1X1:2',
    },
    {
      x: 330,
      pin: '3',
      wire: '17-19',
      topTarget: '-17A1:4',
      topRef: '17.7',
      topSig: 'I4.4',
      botSig: '+TANGENTIAL TAPING-1-LID_CL_SW_TT-1',
      botRef: '+TANGENTIAL TAPING-1/1.2',
      botTarget: '+TANGENTIAL TAPING-1-1X1:4',
    },
    {
      x: 400,
      pin: '6',
      wire: '23-2',
      topTarget: '-22R2:14',
      topRef: '23.1',
      topSig: 'BR_VALVE_TT-1',
      botSig: '+TANGENTIAL TAPING-1-BR_VALVE_TT-1',
      botRef: '+TANGENTIAL TAPING-1/1.6',
      botTarget: '+TANGENTIAL TAPING-1-1X1:10',
    },
    {
      x: 470,
      pin: '7',
      wire: '17-20',
      topTarget: '-17A1:6',
      topRef: '17.7',
      topSig: 'I4.6',
      botSig: '+TANGENTIAL TAPING-1-LOW_AIR_TT-1',
      botRef: '+TANGENTIAL TAPING-1/1.8',
      botTarget: '+TANGENTIAL TAPING-1-1X1:13',
    },
    {
      x: 540,
      pin: '8',
      wire: '17-4',
      topTarget: '-17A1:7',
      topRef: '17.2',
      topSig: 'I4.7',
      botSig: '+TANGENTIAL TAPING-1-TAPE_BRO_TT-1',
      botRef: '+TANGENTIAL TAPING-1/2.2',
      botTarget: '+TANGENTIAL TAPING-1-2X1:2',
    },
  ];

  for (const col of cols) {
    // Vertical red wire top & bottom
    p.line(col.x, 515, col.x, 195, 1.1, [0.85, 0.1, 0.1]);
    p.circle(col.x, stripY, 3.2);
    p.text(col.x + 5, stripY - 3, col.pin, 7.5, true, [0.1, 0.2, 0.65]);

    // Top panel-side interruption block
    p.text(col.x - 14, 542, col.topTarget, 6.8, false, [0.1, 0.1, 0.1]);
    p.text(col.x - 8, 532, col.topRef, 6.8, false, [0.1, 0.1, 0.1]);
    p.text(col.x - 12, 521, col.topSig, 7.5, true, [0.1, 0.2, 0.72]);

    // Vertical rotated wire numbers above & below terminal strip
    p.vtext(col.x - 3, 415, col.wire, 7, true, [0.1, 0.1, 0.1]);
    p.vtext(col.x - 3, 255, col.wire, 7, true, [0.1, 0.1, 0.1]);

    // Bottom field-side rotated interruption block
    p.vtext(col.x - 3, 72, col.botSig, 7.2, true, [0.1, 0.2, 0.72]);
    p.vtext(col.x + 6, 86, col.botRef, 6.4, false, [0.15, 0.15, 0.15]);
    p.vtext(col.x + 14, 82, col.botTarget, 6.4, false, [0.1, 0.1, 0.1]);
  }

  return p.ops.join('\n');
}

function buildFieldBoxPage(total: number): string {
  const p = createPage();
  drawEplanFrame(p, {
    pdfPage: 5,
    totalPages: total,
    higherFunction: '=ELECTRICAL',
    mountingLocation: '+TANGENTIAL TAPING-1',
    logicalPage: '1',
    description: 'Control',
  });

  // Dashed Field Junction Box outline
  p.rect(24, 230, 744, 120, [0.1, 0.55, 0.55]);
  p.text(32, 336, 'TANGENTIAL TAPING-1 BOX', 8, true, [0.1, 0.25, 0.68]);

  const stripY = 290;
  p.text(72, stripY - 3, '-1X1', 8.5, true, [0.1, 0.2, 0.65]);

  const fieldCols = [
    {
      x: 160,
      pin: '2',
      wire: '17-2',
      dev: '-1S2',
      desc1: 'TANGENTIAL TAPING-1',
      desc2: 'LID OPEN SWITCH',
      botSig: 'LID_OP_SW_TT-1',
      botRef: '+MAIN ENCLOSURE/26.2',
      botTarget: '+MAIN ENCLOSURE-26X1:2',
    },
    {
      x: 280,
      pin: '4',
      wire: '17-19',
      dev: '-1S3',
      desc1: 'TANGENTIAL TAPING-1',
      desc2: 'LID CLOSE SWITCH',
      botSig: 'LID_CL_SW_TT-1',
      botRef: '+MAIN ENCLOSURE/26.3',
      botTarget: '+MAIN ENCLOSURE-26X1:3',
    },
    {
      x: 420,
      pin: '10',
      wire: '23-2',
      dev: '-1Y1',
      desc1: 'TANGENTIAL TAPING-1',
      desc2: 'BRAKE VALVE',
      botSig: 'BR_VALVE_TT-1',
      botRef: '+MAIN ENCLOSURE/26.5',
      botTarget: '+MAIN ENCLOSURE-26X1:6',
    },
    {
      x: 560,
      pin: '13',
      wire: '17-20',
      dev: '-1S4',
      desc1: 'TANGENTIAL TAPING-1',
      desc2: 'PRESSURE SWITCH',
      botSig: 'LOW_AIR_TT-1',
      botRef: '+MAIN ENCLOSURE/26.5',
      botTarget: '+MAIN ENCLOSURE-26X1:7',
    },
  ];

  for (const col of fieldCols) {
    // Device symbol box above
    p.rect(col.x - 10, 420, 20, 22, [0.1, 0.2, 0.65]);
    p.text(col.x - 58, 438, col.dev, 8.5, true, [0.1, 0.2, 0.65]);
    p.text(col.x - 74, 426, col.desc1, 6.2, false, [0.2, 0.2, 0.2]);
    p.text(col.x - 68, 416, col.desc2, 6.2, false, [0.2, 0.2, 0.2]);

    // Wire from device down through terminal strip -1X1 to bottom interruption
    p.line(col.x, 420, col.x, 195, 1.1, [0.85, 0.1, 0.1]);
    p.circle(col.x, stripY, 3.2);
    p.text(col.x + 5, stripY - 3, col.pin, 7.5, true, [0.1, 0.2, 0.65]);

    p.vtext(col.x - 3, 355, col.wire, 7, true, [0.1, 0.1, 0.1]);
    p.vtext(col.x - 3, 232, col.wire, 7, true, [0.1, 0.1, 0.1]);

    // Bottom interruption pointing back to +MAIN ENCLOSURE
    p.vtext(col.x - 3, 95, col.botSig, 7.5, true, [0.1, 0.2, 0.72]);
    p.vtext(col.x + 6, 86, col.botRef, 6.5, false, [0.15, 0.15, 0.15]);
    p.vtext(col.x + 14, 82, col.botTarget, 6.5, false, [0.1, 0.1, 0.1]);
  }

  return p.ops.join('\n');
}

export function generateSampleSchematicPdf(): ArrayBuffer {
  const totalPages = 5;
  const streams = [
    buildCoverPage(totalPages),
    buildTocPage(totalPages),
    buildDiModulePage(totalPages),
    buildRemoteTerminalPage(totalPages),
    buildFieldBoxPage(totalPages),
  ];

  // Object layout:
  // 1: Catalog
  // 2: Pages
  // 3: Helvetica Regular
  // 4: Helvetica Bold
  // 5..9: Page objects
  // 10..14: Content streams
  const kidsRef = streams.map((_, i) => `${5 + i} 0 R`).join(' ');
  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    `2 0 obj\n<< /Type /Pages /Kids [${kidsRef}] /Count ${totalPages} >>\nendobj\n`,
    '3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
  ];

  for (let i = 0; i < totalPages; i++) {
    objects.push(
      `${5 + i} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 792 612] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${10 + i} 0 R >>\nendobj\n`
    );
  }

  for (let i = 0; i < totalPages; i++) {
    const st = streams[i];
    objects.push(
      `${10 + i} 0 obj\n<< /Length ${st.length} >>\nstream\n${st}\nendstream\nendobj\n`
    );
  }

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];

  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }

  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }

  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return new TextEncoder().encode(pdf).buffer;
}
