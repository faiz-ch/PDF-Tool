/*
 * AI grouping: sends a short summary of every page (the first lines of its OCR text, plus a small
 * image of pages that could not be read) and receives the groups as JSON. The reply is checked and
 * repaired so that every page ends up in exactly one group, or in "Unclassified — check manually".
 */
import { AiError, send, type Part, type ProviderId } from './providers';
import type { GroupingLevel } from './settings';
import type { GroupRules } from './rules';
import type { CertInfo } from '../types';

export const UNCLASSIFIED = 'Unclassified — check manually';
const BATCH_SIZE = 100; // pages per request; larger uploads are sent in parts
const SINGLE_REQUEST_MAX = 120;
const MAX_IMAGES_PER_REQUEST = 20;
const HEAD_CHARS = 600; // titles and headings sit at the top of a page
const TAIL_CHARS = 150; // the end shows signatures and "page 2 of 3"
const IMAGE_TOKENS: Record<ProviderId, number> = { gemini: 260, claude: 780, openai: 800, xai: 800, meta: 800 };
export const CONFIRM_ABOVE_TOKENS = 150_000; // roughly US $0.05 on light models

export interface AiPage {
  n: number; // number used in the request (1..N, in page order)
  id: string;
  label: string; // as shown in the app, e.g. "Page 12"
  fileName: string;
  text: string; // OCR text
  hard: boolean; // little readable text
  flags: string[]; // e.g. "possible duplicate of page 8"
}

export interface AiGroupDraft {
  name: string;
  pageIds: string[];
  confidence: 'high' | 'medium' | 'low';
  reason: string;
  documents: { title: string; pageIds: string[] }[];
  certificate?: CertInfo; // for groups whose rule checks validity (FRC, PMDC)
}

export interface AiRunResult {
  groups: AiGroupDraft[];
  unclassified: { pageId: string; reason: string }[];
  excluded: { pageId: string; topic: string }[]; // not-needed topics, left out of all groups
  superseded: { pageId: string; group: string; reason: string }[]; // older certificates, left out
  people: string[];
  missing: string[];
  warnings: string[];
  inputTokens: number;
  outputTokens: number;
  imagesSent: number;
  textOnly: boolean; // the model refused images; hard pages were described by text only
  requests: number;
}

export type RegroupHint = 'broader' | 'finer' | null;

export interface RunOptions {
  provider: ProviderId;
  key: string;
  model: string;
  level: GroupingLevel;
  sendImages: boolean;
  existingGroups: string[]; // names the AI may reuse when grouping only some pages
  hint: RegroupHint;
  rules: GroupRules | null; // HR group rules, when switched on
  getImage: (page: AiPage) => Promise<{ mime: string; base64: string }>;
  onStatus: (text: string) => void;
  signal: AbortSignal;
}

/* ---------- Request ---------- */

function rulesText(r: GroupRules) {
  const lines = r.groups.map((g) => {
    const marks = [g.latestOnly ? 'keep only latest' : '', g.checkValidity ? 'check validity' : ''].filter(Boolean);
    const per = g.perDesignation
      ? ` One group PER DESIGNATION, named "${g.name} - <Designation>" (for example "${g.name} - Associate Professor" and "${g.name} - Assistant Professor").`
      : '';
    return `- "${g.name}"${marks.length ? ` [${marks.join(', ')}]` : ''}: ${g.description}${per}`;
  });
  return `Use THESE GROUPS whenever pages match them, copying the names exactly:
${lines.join('\n')}
${
  r.allowOther
    ? '- Documents that fit none of these groups: create suitable additional groups with clear names.'
    : '- Documents that fit none of these groups: put their pages in "unclassified".'
}
${
  r.excluded.length
    ? `NOT NEEDED: never make groups for these topics; list their pages in "excluded" with the topic: ${r.excluded.map((e) => `"${e}"`).join(', ')}.`
    : ''
}
Groups marked [keep only latest]: if there are several certificates of that kind, put ONLY the most recent one (latest issue or validity date) in the group, and list the pages of the older ones in "superseded".
Groups marked [check validity]: give that group a "certificate" object: "valid_until" and "issue_date" as YYYY-MM-DD read from the certificate in the group (dates in Pakistan are usually written day/month/year, so 05-03-2027 is 5 March 2027), "page" (its page number), and "evidence" (the date text exactly as printed). Use null for a date that cannot be read. Never guess a date.
Keep these two different: a PMDC registration certificate (licence with registration number and validity) is NOT a PMDC eligibility / recognition of experience letter.`;
}

function systemPrompt(level: GroupingLevel, hint: RegroupHint, rules: GroupRules | null = null) {
  const shape = rules
    ? `{"people": ["Full Name"], "groups": [{"name": "Group Name", "pages": [1, 2], "confidence": "high", "reason": "...", "documents": [{"title": "Document title", "pages": [1, 2]}], "certificate": {"valid_until": "2027-03-05", "issue_date": "2022-03-06", "page": 2, "evidence": "Valid upto 05-03-2027"}}], "unclassified": [{"page": 3, "reason": "..."}], "excluded": [{"page": 9, "topic": "Research papers"}], "superseded": [{"page": 4, "group": "PMDC", "reason": "Older certificate"}]}
("certificate" only for groups marked [check validity].)`
    : `{"people": ["Full Name"], "groups": [{"name": "Group Name", "pages": [1, 2], "confidence": "high", "reason": "...", "documents": [{"title": "Document title", "pages": [1, 2]}]}], "unclassified": [{"page": 3, "reason": "..."}], "missing_documents": ["..."]}`;
  return `You organise scanned documents (often personnel / HR files) into groups. Each group becomes one PDF.

You receive every page with its number, the text read from it by OCR (OCR text can contain errors), notes such as "text: poor", and for some hard-to-read pages a small image.

Work in two steps:
1. Find document boundaries: which consecutive pages form one document (a letter, a certificate, a CV, a form, a card, a contract...). A document's pages are usually consecutive; continuation pages often have no title.
2. Form groups from those documents.
${
  level === 'type'
    ? '   Group by DOCUMENT TYPE: all documents of the same kind go in one group (for example all experience certificates together, all degrees and transcripts together, all appointment letters together).'
    : '   Group EACH DOCUMENT SEPARATELY: every document is its own group, even when several are of the same kind.'
}
${hint === 'broader' ? '   The user asked for FEWER, BROADER groups: merge related kinds of documents.\n' : ''}${
    hint === 'finer' ? '   The user asked for MORE, MORE SPECIFIC groups: split broad groups into specific kinds of documents.\n' : ''
  }
${rules ? rulesText(rules) + '\n' : ''}
Rules:
- ${rules ? 'For documents outside the groups listed above, decide' : 'Decide'} the number of groups and their names from the content.${rules ? '' : ' There is no fixed list.'}
- Names: short, clear English titles in Title Case, at most 6 words, usable as file names, e.g. "Experience Certificates", "CNIC", "Curriculum Vitae". No page numbers or dates in names.
- If the pages belong to two or more different people, start each group name with the person's name, e.g. "Ali Khan - CV".
- Never split one document across groups. Keep pages in their original order.
- Every page number must appear exactly once: in one group, or in "unclassified" if you cannot tell what it is (blank pages, unreadable pages, unrelated pages)${rules ? ', or in "excluded" or "superseded" as described above' : ''}.
- A page marked "possible duplicate" usually belongs in the same group as the page it duplicates.
- Ignore scanner watermarks such as "Scanned with CamScanner", stamps and signatures when deciding.
- confidence: "high" when clear, "medium" when likely, "low" when guessing.
- reason: one short sentence (max 20 words) saying why these pages belong together.
${
  rules
    ? ''
    : '- missing_documents: documents usually found in this kind of file that you did NOT find (for example a degree, CNIC, domicile, experience letter). Empty list if this is not a personnel file or nothing obvious is missing. At most 10.\n'
}
Reply with JSON only, exactly in this shape:
${shape}`;
}

export function snippet(text: string) {
  const t = text
    // Scanner-app watermarks, e.g. "Scanned with\n& CamScanner"
    .replace(/(?:s?canned\s+with\s*)?(?:\S{0,2}\s*)?\bcam\s?scanner\b/gi, ' ')
    .replace(/\bs?canned\s+with\b/gi, ' ')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  if (t.length <= HEAD_CHARS + TAIL_CHARS + 20) return t;
  return `${t.slice(0, HEAD_CHARS)} … ${t.slice(-TAIL_CHARS)}`;
}

function pageBlock(p: AiPage) {
  const notes = [p.text.trim() ? (p.hard ? 'text: poor' : 'text: good') : 'text: none', ...p.flags];
  return `### Page ${p.n} (file "${p.fileName}", ${p.label}) [${notes.join('; ')}]\n${snippet(p.text) || '(no text could be read)'}`;
}

function batches(pages: AiPage[]): AiPage[][] {
  if (pages.length <= SINGLE_REQUEST_MAX) return [pages];
  const out: AiPage[][] = [];
  for (let i = 0; i < pages.length; i += BATCH_SIZE) out.push(pages.slice(i, i + BATCH_SIZE));
  return out;
}

const imagePages = (batch: AiPage[], sendImages: boolean) => (sendImages ? batch.filter((p) => p.hard).slice(0, MAX_IMAGES_PER_REQUEST) : []);

/** Approximate size of the request, shown before sending. */
export function estimate(pages: AiPage[], opts: { provider: ProviderId; sendImages: boolean; existingGroups: string[]; rules?: GroupRules | null }) {
  let chars = 0;
  let images = 0;
  for (const b of batches(pages)) {
    chars += systemPrompt('type', null, opts.rules ?? null).length + 400 + opts.existingGroups.join(', ').length;
    chars += b.map(pageBlock).join('\n\n').length;
    images += imagePages(b, opts.sendImages).length;
  }
  const inputTokens = Math.round(chars / 3.5) + images * IMAGE_TOKENS[opts.provider];
  const outputTokens = 300 + pages.length * 25;
  return { inputTokens, outputTokens, images, requests: batches(pages).length, hardPages: pages.filter((p) => p.hard).length };
}

/* ---------- Reply ---------- */

interface RawReply {
  people?: unknown;
  groups?: { name?: unknown; pages?: unknown; confidence?: unknown; reason?: unknown; documents?: unknown; certificate?: unknown }[];
  unclassified?: unknown;
  missing_documents?: unknown;
  excluded?: unknown;
  superseded?: unknown;
}

export function parseReply(text: string): RawReply {
  let t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new AiError('bad-response', 'The AI reply was not in the expected format.');
  t = t.slice(a, b + 1);
  let j: unknown;
  try {
    j = JSON.parse(t);
  } catch {
    throw new AiError('bad-response', 'The AI reply was cut off or not valid.');
  }
  if (!j || typeof j !== 'object' || !Array.isArray((j as RawReply).groups))
    throw new AiError('bad-response', 'The AI reply did not contain any groups.');
  return j as RawReply;
}

const CONF_RANK = { high: 3, medium: 2, low: 1 } as const;

export function cleanName(raw: unknown, fallback: string) {
  const s = String(raw ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return fallback;
  return s.length > 60 ? s.slice(0, 57).trimEnd() + '…' : s;
}

const isoDate = (v: unknown) => {
  const s = String(v ?? '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};

const pageOf = (u: unknown) => Number(typeof u === 'object' && u ? (u as { page?: unknown }).page : u);

const toNumbers = (v: unknown): number[] =>
  Array.isArray(v) ? v.map((x) => Number(typeof x === 'object' && x ? (x as { page?: unknown }).page : x)).filter((x) => Number.isInteger(x)) : [];

/**
 * Turns the AI reply into clean groups: unknown page numbers are ignored, a page claimed by two
 * groups stays only in the more confident one, groups with the same name are merged, empty groups
 * are dropped, and every page not placed goes to "Unclassified — check manually".
 */
export function repair(raw: RawReply, batch: AiPage[]) {
  const byN = new Map(batch.map((p) => [p.n, p]));
  const owner = new Map<number, { gi: number; rank: number }>();
  const groups = (raw.groups ?? []).map((g, gi) => {
    const confidence = (['high', 'medium', 'low'].includes(String(g.confidence)) ? g.confidence : 'medium') as AiGroupDraft['confidence'];
    const pages = [...new Set(toNumbers(g.pages))].filter((n) => byN.has(n));
    const rank = CONF_RANK[confidence];
    for (const n of pages) {
      const cur = owner.get(n);
      if (!cur || rank > cur.rank) owner.set(n, { gi, rank });
    }
    const docs = Array.isArray(g.documents) ? (g.documents as { title?: unknown; pages?: unknown }[]) : [];
    const c = g.certificate && typeof g.certificate === 'object' ? (g.certificate as Record<string, unknown>) : null;
    const certificate: CertInfo | undefined = c
      ? {
          validUntil: isoDate(c.valid_until),
          issueDate: isoDate(c.issue_date),
          evidence: String(c.evidence ?? '').slice(0, 120),
          pageId: byN.get(pageOf(c))?.id,
        }
      : undefined;
    return {
      name: cleanName(g.name, `Group ${gi + 1}`),
      pages,
      confidence,
      reason: String(g.reason ?? '').slice(0, 200),
      documents: docs.map((d) => ({ title: cleanName(d.title, 'Document'), pages: toNumbers(d.pages).filter((n) => byN.has(n)) })),
      certificate,
    };
  });

  // Unclassified reasons given by the AI
  const reasons = new Map<number, string>();
  if (Array.isArray(raw.unclassified))
    for (const u of raw.unclassified as unknown[]) {
      const n = Number(typeof u === 'object' && u ? (u as { page?: unknown }).page : u);
      if (byN.has(n)) reasons.set(n, String((u as { reason?: unknown })?.reason ?? '').slice(0, 200));
    }

  // Keep each page only in its owning group; merge same-name groups.
  const merged = new Map<string, AiGroupDraft & { order: number }>();
  groups.forEach((g, gi) => {
    const mine = g.pages.filter((n) => owner.get(n)?.gi === gi); // a page listed in a group stays there, even if also listed as unclassified
    if (!mine.length) return;
    const key = g.name.toLowerCase();
    if (key === UNCLASSIFIED.toLowerCase() || key === 'unclassified') {
      mine.forEach((n) => !reasons.has(n) && reasons.set(n, g.reason || 'Not identified'));
      return;
    }
    const ids = mine.map((n) => byN.get(n)!.id);
    const docs = g.documents.map((d) => ({ title: d.title, pageIds: d.pages.filter((n) => mine.includes(n)).map((n) => byN.get(n)!.id) })).filter((d) => d.pageIds.length);
    const prev = merged.get(key);
    if (prev) {
      prev.pageIds.push(...ids);
      prev.documents.push(...docs);
      if (CONF_RANK[g.confidence] < CONF_RANK[prev.confidence]) prev.confidence = g.confidence;
      if (g.certificate && (!prev.certificate || (g.certificate.validUntil ?? '') > (prev.certificate.validUntil ?? ''))) prev.certificate = g.certificate;
    } else
      merged.set(key, {
        name: g.name,
        pageIds: ids,
        confidence: g.confidence,
        reason: g.reason,
        documents: docs,
        certificate: g.certificate,
        order: Math.min(...mine),
      });
  });

  // Pages in original order inside each group; groups ordered by their first page.
  const pos = new Map(batch.map((p, i) => [p.id, i]));
  const out = [...merged.values()]
    .sort((a, b) => a.order - b.order)
    .map(({ order: _o, ...g }) => ({ ...g, pageIds: [...new Set(g.pageIds)].sort((a, b) => pos.get(a)! - pos.get(b)!) }));

  // A page listed in a group stays there; otherwise "excluded" (not needed), then "superseded"
  // (older certificate), then unclassified.
  const placed = new Set(out.flatMap((g) => g.pageIds));
  const excluded: { pageId: string; topic: string }[] = [];
  const superseded: { pageId: string; group: string; reason: string }[] = [];
  const taken = new Set(placed);
  if (Array.isArray(raw.excluded))
    for (const e of raw.excluded as unknown[]) {
      const p = byN.get(pageOf(e));
      if (!p || taken.has(p.id)) continue;
      taken.add(p.id);
      excluded.push({ pageId: p.id, topic: String((e as { topic?: unknown })?.topic ?? 'Not needed').slice(0, 80) });
    }
  if (Array.isArray(raw.superseded))
    for (const e of raw.superseded as unknown[]) {
      const p = byN.get(pageOf(e));
      if (!p || taken.has(p.id)) continue;
      taken.add(p.id);
      const o = (e ?? {}) as { group?: unknown; reason?: unknown };
      superseded.push({ pageId: p.id, group: cleanName(o.group, 'Certificate'), reason: String(o.reason ?? 'Older certificate').slice(0, 150) });
    }
  const unclassified = batch
    .filter((p) => !taken.has(p.id))
    .map((p) => ({ pageId: p.id, reason: reasons.get(p.n) || (owner.has(p.n) ? 'Not identified' : 'Not placed by the AI') }));

  const strings = (v: unknown, max: number) =>
    Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()).filter(Boolean))].slice(0, max).map((x) => x.slice(0, 100)) : [];

  return { groups: out, unclassified, excluded, superseded, people: strings(raw.people, 20), missing: strings(raw.missing_documents, 10) };
}

/* ---------- Run ---------- */

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      rej(new AiError('cancelled', 'Cancelled.'));
    });
  });

export async function runGrouping(pages: AiPage[], o: RunOptions): Promise<AiRunResult> {
  const result: AiRunResult = {
    groups: [],
    unclassified: [],
    excluded: [],
    superseded: [],
    people: [],
    missing: [],
    warnings: [],
    inputTokens: 0,
    outputTokens: 0,
    imagesSent: 0,
    textOnly: false,
    requests: 0,
  };
  const parts = batches(pages);
  let imagesAllowed = o.sendImages;

  for (let bi = 0; bi < parts.length; bi++) {
    const batch = parts[bi];
    const label = parts.length > 1 ? ` (part ${bi + 1} of ${parts.length})` : '';

    // Images of hard-to-read pages, small and upright
    let images: { page: AiPage; mime: string; base64: string }[] = [];
    if (imagesAllowed) {
      const want = imagePages(batch, true);
      for (let i = 0; i < want.length; i++) {
        o.onStatus(`Preparing images of hard-to-read pages${label}… ${i + 1} of ${want.length}`);
        try {
          images.push({ page: want[i], ...(await o.getImage(want[i])) });
        } catch {
          /* that page is then described by its text only */
        }
        if (o.signal.aborted) throw new AiError('cancelled', 'Cancelled.');
      }
    }

    const context: string[] = [`Pages in this request: ${batch[0].n} to ${batch[batch.length - 1].n} (${batch.length} pages).`];
    const known = [...new Set([...o.existingGroups, ...result.groups.map((g) => g.name)])];
    if (known.length)
      context.push(
        `Groups that already exist: ${known.map((n) => `"${n}"`).join(', ')}. If a page belongs to one of these, use exactly that name; otherwise create a new group.`,
      );
    if (bi > 0) {
      const prevLast = parts[bi - 1][parts[bi - 1].length - 1];
      const prevGroup = result.groups.find((g) => g.pageIds.includes(prevLast.id));
      context.push(
        `The previous part ended with page ${prevLast.n}${prevGroup ? `, which is in group "${prevGroup.name}"` : ''}. If the first pages here continue that document, put them in the same group.`,
      );
    }

    let attempt = 0;
    let strict = false;
    for (;;) {
      attempt++;
      const content: Part[] = [{ type: 'text', text: `${context.join('\n')}\n\n${batch.map(pageBlock).join('\n\n')}${strict ? '\n\nReturn ONLY valid JSON in the required shape.' : ''}` }];
      for (const im of images) {
        content.push({ type: 'text', text: `Image of page ${im.page.n} (hard to read):` });
        content.push({ type: 'image', mime: im.mime, base64: im.base64 });
      }
      o.onStatus(`Waiting for the AI${label}…`);
      try {
        const reply = await send(o.provider, o.key, o.model, systemPrompt(o.level, o.hint, o.rules), content, o.signal);
        result.requests++;
        result.inputTokens += reply.inputTokens ?? 0;
        result.outputTokens += reply.outputTokens ?? 0;
        o.onStatus(`Checking the AI's answer${label}…`);
        const fixed = repair(parseReply(reply.text), batch);
        result.imagesSent += images.length;
        // Merge with groups from earlier parts that have the same name.
        for (const g of fixed.groups) {
          const same = result.groups.find((x) => x.name.toLowerCase() === g.name.toLowerCase());
          if (same) {
            same.pageIds.push(...g.pageIds);
            same.documents.push(...g.documents);
            if (g.certificate && (!same.certificate || (g.certificate.validUntil ?? '') > (same.certificate.validUntil ?? ''))) same.certificate = g.certificate;
          } else result.groups.push(g);
        }
        result.unclassified.push(...fixed.unclassified);
        result.excluded.push(...fixed.excluded);
        result.superseded.push(...fixed.superseded);
        result.people = [...new Set([...result.people, ...fixed.people])];
        result.missing = [...new Set([...result.missing, ...fixed.missing])].slice(0, 10);
        break;
      } catch (e) {
        const err = e as AiError;
        if (err.kind === 'cancelled' || o.signal.aborted) throw new AiError('cancelled', 'Cancelled.');
        if (err.kind === 'images' && images.length) {
          // This model does not take images: describe those pages by text only.
          images = [];
          imagesAllowed = false;
          result.textOnly = true;
          continue;
        }
        if (err.kind === 'quota' && attempt <= 2) {
          const secs = attempt === 1 ? 10 : 30;
          o.onStatus(`The AI service is busy; trying again in ${secs} seconds…`);
          await wait(secs * 1000, o.signal);
          continue;
        }
        if ((err.kind === 'server' && (err.status ?? 0) >= 500) || err.kind === 'network') {
          if (attempt <= 1) {
            await wait(3000, o.signal);
            continue;
          }
        }
        if (err.kind === 'bad-response' && attempt <= 1) {
          strict = true;
          continue;
        }
        throw err;
      }
    }
  }

  // Sanity checks shown to the user, with a "Regroup" option.
  const n = pages.length;
  const singles = result.groups.filter((g) => g.pageIds.length === 1).length;
  if (n >= 10 && result.groups.length >= Math.max(8, n * 0.6) && singles >= result.groups.length * 0.7)
    result.warnings.push('too-many');
  if (n >= 10 && result.groups.length === 1 && result.groups[0].pageIds.length >= n * 0.9) result.warnings.push('one-group');
  return result;
}
