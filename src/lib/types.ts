export type Rotation = 0 | 90 | 180 | 270;

/** One uploaded file, normalised to PDF bytes (images are converted on upload). */
export interface Source {
  id: string;
  name: string;
  bytes: Uint8Array;
  pageCount: number;
}

/** One page in the shared page pool. Groups reference pages by id. */
export interface PageItem {
  id: string;
  sourceId: string;
  sourceName: string;
  pageIndex: number; // zero-based index inside its source PDF
  rotation: Rotation; // extra rotation applied by the user
  thumb?: string; // object URL of the rendered thumbnail
  thumbError?: boolean; // rendering failed
  aspect: number; // height / width, for placeholder sizing
  autoRotated?: boolean; // turned upright automatically after reading its text
  userRotated?: boolean; // rotated by hand, so automatic rotation leaves it alone
}

/** What reading a page's text found (saved, so a reload does not read it again). */
export interface PageAnalysis {
  v: 1;
  lang: string; // OCR languages used, e.g. "eng" or "eng+urd"
  text: string; // recognised text (trimmed)
  conf: number; // OCR confidence 0-100
  words: number; // words of 3+ letters
  common: number; // common English words found, a sign the text was read correctly
  rotation: Rotation; // clockwise turn that makes the page upright (0 if already upright)
  mean: number; // average brightness 0-255
  ink: number; // share of dark pixels
  blank: boolean;
  dark: boolean;
  hard: boolean; // little readable text: handwriting, poor scan, photo or non-English
}

/** Size limit: 'default' follows the global limit, null means no limit, number is MB. */
export type LimitSetting = 'default' | null | number;

export interface Group {
  id: string;
  name: string;
  pageIds: string[];
  limit: LimitSetting;
  /** Present when the group was made by AI grouping. */
  ai?: GroupAiInfo;
}

export interface GroupAiInfo {
  draft: boolean; // not yet accepted by the user
  edited: boolean; // changed by the user since the AI made it (kept when AI grouping runs again)
  confidence: 'high' | 'medium' | 'low';
  reason: string;
  documents: { title: string; pageIds: string[] }[];
  certificate?: CertInfo; // validity read from the certificate (FRC, PMDC)
  superseded?: { pageId: string; reason: string }[]; // older certificates left out of this group
  unclassified?: boolean; // the "Unclassified — check manually" group
  reasons?: Record<string, string>; // why each unclassified page could not be placed
}

export type ResultStatus = 'ok' | 'compressed' | 'over-limit' | 'error';

export interface GroupResult {
  groupId: string;
  fileName: string;
  blob?: Blob;
  originalSize: number;
  finalSize: number;
  limitBytes: number | null;
  status: ResultStatus;
  message?: string;
}

/** Validity read by the AI from a certificate (dates as YYYY-MM-DD, null when not readable). */
export interface CertInfo {
  validUntil: string | null;
  issueDate: string | null;
  evidence: string; // the date text as printed
  pageId?: string;
}
