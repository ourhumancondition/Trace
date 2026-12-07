export interface TextItemBox {
  id: string;
  text: string;
  page: number; // 1-based PDF page number
  // Normalized 0..1 coordinates in top-left origin space (matches canvas rendering)
  x: number;
  y: number;
  w: number;
  h: number;
  // Raw PDF coordinates in points
  pdfX: number;
  pdfY: number;
  pdfW: number;
  pdfH: number;
  orientation: 'horizontal' | 'vertical';
  source: 'pdf' | 'ocr';
}

export interface VectorSegment {
  page: number;
  // Normalized 0..1 coordinates (top-left origin)
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PageIndex {
  page: number;
  width: number;
  height: number;
  textItems: TextItemBox[];
  segments: VectorSegment[];
  hasNativeText: boolean;
  ocrCompleted: boolean;
}

export interface HighlightBox {
  page: number;
  x: number; // 0..1
  y: number; // 0..1
  w: number; // 0..1
  h: number; // 0..1
  label?: string;
  kind: 'source' | 'destination' | 'wire' | 'intermediate';
}

export interface JobMetadata {
  jobNumber?: string; // e.g. Quotation Reference Number "231221-1-RS63"
  customer?: string; // e.g. "KALMARK"
  projectName?: string; // e.g. "SCREENING LINE"
  model?: string; // e.g. "APDP-2500"
  voltage?: string; // e.g. "480V / 60 Hz"
  notes?: string;
}

export type EplanPageKind =
  | 'cover'
  | 'toc'
  | 'remote-terminal'
  | 'plc-io'
  | 'schematic'
  | 'part-list'
  | 'terminal-overview'
  | 'pneumatic-or-layout';

export interface EplanPageMeta {
  pdfPage: number;
  higherFunction: string; // e.g. "=ELECTRICAL"
  mountingLocation: string; // e.g. "+MAIN ENCLOSURE", "+TANGENTIAL TAPING-1", "+RIGID"
  logicalPage: string; // e.g. "26", "18.a", "4.a", "1"
  description: string; // e.g. "Tangential Taping-1 Remote Terminal"
  kind: EplanPageKind;
}

export interface EplanPartEntry {
  deviceTag: string; // e.g. "-17A1", "-1S2"
  orderNumber?: string;
  manufacturer?: string;
  assemblingPlace?: string;
  explanation?: string;
  pdfPage: number;
}

/**
 * Deterministic offline EPLAN wire/terminal hop extracted from
 * Remote Terminal columns, Field Box columns, PLC I/O rows, or Interruption Points.
 */
export interface EplanWireHop {
  id: string;
  pdfPage: number;
  mountingLocation: string;
  logicalPage: string;
  column: number; // EPLAN column 0..9
  wireNumber?: string; // e.g. "17-2", "23-12", "1-21", "24VDC"
  signalName?: string; // e.g. "I4.3", "LID_OP_SW_TT-1", "BR_VALVE_TT-1"
  description?: string; // e.g. "TANGENTIAL TAPING-1 LID OPEN SWITCH"
  localTerminal?: string; // e.g. "+MAIN ENCLOSURE-26X1:2" or "+TANGENTIAL TAPING-1-1X1:2"
  localDevice?: string; // e.g. "-1S2:2" or "-17A1:3"
  panelTarget?: string; // e.g. "-17A1:3" or "+MAIN ENCLOSURE-26X1:2"
  panelTargetRef?: string; // e.g. "17.2" or "+MAIN ENCLOSURE/26.2"
  panelTargetPdfPage?: number;
  fieldTarget?: string; // e.g. "+TANGENTIAL TAPING-1-1X1:2"
  fieldTargetRef?: string; // e.g. "+TANGENTIAL TAPING-1/1.1"
  fieldTargetPdfPage?: number;
  boxes: HighlightBox[];
}

export interface EplanIndex {
  detected: boolean;
  pages: EplanPageMeta[];
  locations: string[]; // ordered unique mounting locations
  hops: EplanWireHop[];
  parts: Record<string, EplanPartEntry>;
}

export interface WireConnection {
  id: string;
  source: string;
  destination: string;
  wireTag?: string;
  wireSpec?: string; // color / gauge / signal type
  signalName?: string;
  description?: string;
  enclosurePath?: string; // e.g. "+TANGENTIAL TAPING-1 -> +MAIN ENCLOSURE"
  hops: string[];
  pages: number[]; // PDF page numbers
  sheetRefs?: string[]; // EPLAN logical refs e.g. "+MAIN ENCLOSURE/26.2"
  zone?: string;
  notes?: string;
  confidence: 'high' | 'medium' | 'low';
  origin: 'gemini' | 'offline-eplan' | 'offline-vector' | 'offline-rung' | 'offline-cache';
}

export interface TraceAnswer {
  id: string;
  question: string;
  searchedTerm: string;
  timestamp: number;
  engine: 'gemini' | 'offline';
  fallbackReason?: string;
  summary: string;
  connections: WireConnection[];
  highlights: HighlightBox[];
  citedPages: number[];
  modelUsed?: string;
}

export interface CloudStatus {
  cloudEnabled: boolean;
  hasBlobStorage: boolean;
  hasSharedKey: boolean;
  keySource: 'env' | 'shared' | 'none';
  geminiModel: string;
}

export interface SchematicProject {
  id: string;
  name: string;
  fileName: string;
  fileSize: number;
  pageCount: number;
  uploadedAt: number;
  lastOpenedAt: number;
  job?: JobMetadata;
  eplan?: EplanIndex;
  pages: PageIndex[];
  cachedConnections: WireConnection[];
  chatHistory: TraceAnswer[];
  isScannedPdf: boolean;
  aiIndexedAt?: number;
  /** True when synced to PocketBase for everyone */
  isShared?: boolean;
  /** Direct PocketBase file download URL when remoteOnly is true */
  remotePdfUrl?: string;
  /** True when the PDF binary is not yet cached locally in IndexedDB (tap to download & cache offline) */
  remoteOnly?: boolean;
}

export interface AppSettings {
  geminiApiKey: string;
  geminiModel: string;
  forceOffline: boolean;
  autoCacheAiResults: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  geminiApiKey: '',
  geminiModel: 'gemini-3.5-flash-lite',
  forceOffline: false,
  autoCacheAiResults: true,
};
