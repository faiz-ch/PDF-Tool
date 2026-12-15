/*
 * Page analysis: reads the text of each page with Tesseract OCR, entirely in the browser.
 * Nothing is uploaded; the OCR engine and language files are served by this app itself.
 *
 * For each page it finds:
 *   - the text (used later by AI grouping, and shown under "Text" in the preview)
 *   - whether the page is sideways or upside down (by reading it in each direction and keeping
 *     the direction where real English words appear)
 *   - blank and very dark pages, and pages with little readable text (handwriting, poor scans)
 * Possible duplicates are found afterwards by comparing the words of all pages (findDuplicates).
 */
import { OEM, createWorker, type Worker as TesseractWorker } from 'tesseract.js';
import { OCR_BASE } from './ocr-paths';
import { PRIORITY, renderer } from './renderer';
import type { PageAnalysis, Rotation, Source } from './types';

const OCR_WIDTH = 1240; // pixels across the page: about 150 dpi for A4, enough for typed documents
const PAGE_TIMEOUT_MS = 120_000;
const MAX_TEXT = 6000;

// Thresholds measured on real scanned HR files.
const UPRIGHT_MIN_COMMON = 4; // this many common words means the page is upright
const BLANK_MAX_INK = 0.0015;
const DARK_MAX_MEAN = 140;
const HARD_MAX_CONF = 45;
export const DUPLICATE_MIN_SIMILARITY = 0.4; // copies of one page score 0.41-0.62 on real scans; different documents on the same letterhead stay below 0.3
const DUPLICATE_MIN_WORDS = 15;

const COMMON = new Set(
  (
    'the and of to in for is that with this on as by at from be are was were has have had not or an it its ' +
    'will shall may can all any our your their his her she he they we you date name dear sir madam subject ' +
    'department college university hospital medical school office principal certificate certify certified ' +
    'experience letter appointment employee service services post salary designation professor assistant ' +
    'associate lecturer registrar director manager human resource council board degree examination result ' +
    'marks total session year years month months day period working worked joined joining applicant ' +
    'application address contact phone mobile email father husband national identity card number no ' +
    'issued issue valid validity birth place signature regards sincerely please kindly following under ' +
    'per above below which who whom been being also into upon than then there here such each other only'
  ).split(' '),
);

const words = (t: string) => t.toLowerCase().match(/[a-z]{3,}/g) ?? [];
const commonCount = (t: string) => words(t).filter((w) => COMMON.has(w)).length;

export type OcrState =
  | { kind: 'idle' }
  | { kind: 'loading' } // downloading the engine (first time only)
  | { kind: 'running' }
  | { kind: 'paused' }
  | { kind: 'error'; message: string };

interface Task {
  key: string;
  source: Source;
  pageIndex: number;
  resolve: (a: PageAnalysis) => void;
  reject: (e: Error) => void;
}

export class CancelledOcr extends Error {
  name = 'CancelledOcr';
}

/* ---------- Image helpers ---------- */

function canvas(w: number, h: number) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

async function toBlob(c: OffscreenCanvas | HTMLCanvasElement): Promise<Blob> {
  if ('convertToBlob' in c) return c.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Image conversion failed'))), 'image/jpeg', 0.92));
}

/** Brightness and share of dark pixels, measured on a small copy of the page. */
function measure(bmp: ImageBitmap) {
  const w = 260;
  const h = Math.max(1, Math.round((bmp.height / bmp.width) * w));
  const c = canvas(w, h);
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  ctx.drawImage(bmp, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  let sum = 0;
  let dark = 0;
  for (let i = 0; i < px.length; i += 4) {
    const y = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    sum += y;
    if (y < 110) dark++;
  }
  const n = px.length / 4;
  return { mean: sum / n, ink: dark / n };
}

/** The page image turned clockwise by `deg`. */
async function rotated(bmp: ImageBitmap, deg: Rotation): Promise<Blob> {
  const side = deg % 180 !== 0;
  const c = canvas(side ? bmp.height : bmp.width, side ? bmp.width : bmp.height);
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
  return toBlob(c);
}

/* ---------- Engine ---------- */

class OcrEngine {
  private workers: TesseractWorker[] = [];
  private busy = new Set<TesseractWorker>();
  private starting: Promise<void> | null = null;
  private queue: Task[] = [];
  private lang = 'eng';
  private paused = false;
  private listeners = new Set<(s: OcrState) => void>();
  state: OcrState = { kind: 'idle' };

  onState(fn: (s: OcrState) => void) {
    this.listeners.add(fn);
    fn(this.state);
    return () => void this.listeners.delete(fn);
  }

  private set(s: OcrState) {
    this.state = s;
    this.listeners.forEach((f) => f(s));
  }

  get language() {
    return this.lang;
  }

  /** "eng" or "eng+urd". Changing it restarts the engine. */
  async setLanguage(lang: string) {
    if (lang === this.lang) return;
    this.lang = lang;
    await this.stopWorkers();
  }

  private async stopWorkers() {
    const ws = this.workers;
    this.workers = [];
    this.busy.clear();
    this.starting = null;
    await Promise.all(ws.map((w) => w.terminate().catch(() => {})));
  }

  private start() {
    if (!this.starting) {
      this.set({ kind: 'loading' });
      const base = new URL(import.meta.env.BASE_URL + OCR_BASE, window.location.origin).href;
      const cores = navigator.hardwareConcurrency || 2;
      const count = cores >= 4 ? 2 : 1;
      const lang = this.lang;
      this.starting = (async () => {
        const made = await Promise.all(
          Array.from({ length: count }, () =>
            createWorker(lang.split('+'), OEM.LSTM_ONLY, {
              workerPath: base + 'worker.min.js',
              corePath: base + 'core',
              langPath: base + 'lang',
              gzip: true,
              workerBlobURL: false,
              cacheMethod: 'none', // the app's own offline cache keeps these files
            }),
          ),
        );
        if (lang !== this.lang) {
          made.forEach((w) => w.terminate());
          return;
        }
        this.workers = made;
      })();
      this.starting.then(
        () => this.set(this.paused ? { kind: 'paused' } : this.queue.length ? { kind: 'running' } : { kind: 'idle' }),
        (e) => {
          this.starting = null;
          this.set({ kind: 'error', message: `The text reader could not start: ${String((e as Error)?.message || e)}` });
        },
      );
    }
    return this.starting;
  }

  /** Queues a page; resolves with its analysis. */
  analyse(key: string, source: Source, pageIndex: number): Promise<PageAnalysis> {
    return new Promise<PageAnalysis>((resolve, reject) => {
      this.queue.push({ key, source, pageIndex, resolve, reject });
      this.pump();
    });
  }

  pause() {
    this.paused = true;
    this.set({ kind: 'paused' });
  }

  resume() {
    this.paused = false;
    if (this.state.kind === 'paused') this.set(this.queue.length || this.busy.size ? { kind: 'running' } : { kind: 'idle' });
    this.pump();
  }

  /** After an error: try starting the engine again. */
  retry() {
    if (this.state.kind !== 'error') return;
    this.set({ kind: 'idle' });
    this.pump();
  }

  get isPaused() {
    return this.paused;
  }

  /** Drops queued pages (of one file, or all). Pages being read finish normally. */
  cancel(sourceId?: string) {
    const drop = this.queue.filter((t) => !sourceId || t.source.id === sourceId);
    this.queue = this.queue.filter((t) => sourceId && t.source.id !== sourceId);
    drop.forEach((t) => t.reject(new CancelledOcr('Cancelled')));
    if (!this.queue.length && !this.busy.size && this.state.kind === 'running') this.set({ kind: 'idle' });
  }

  private async pump(): Promise<void> {
    if (this.paused || !this.queue.length) return;
    if (this.state.kind === 'error') {
      this.queue.splice(0).forEach((t) => t.reject(new Error(this.state.kind === 'error' ? this.state.message : 'OCR failed')));
      return;
    }
    try {
      await this.start();
    } catch {
      return this.pump(); // reports the error to everything queued
    }
    for (const w of this.workers) {
      if (this.paused || !this.queue.length) break;
      if (this.busy.has(w)) continue;
      const t = this.queue.shift()!;
      this.busy.add(w);
      if (this.state.kind !== 'running') this.set({ kind: 'running' });
      this.run(w, t)
        .then(t.resolve, t.reject)
        .finally(() => {
          this.busy.delete(w);
          if (!this.queue.length && !this.busy.size && !this.paused) this.set({ kind: 'idle' });
          this.pump();
        });
    }
  }

  private async run(w: TesseractWorker, t: Task): Promise<PageAnalysis> {
    const job = renderer.request(t.source, t.pageIndex, OCR_WIDTH, PRIORITY.OCR, 0.92);
    const { url } = await job.promise;
    const blob = await (await fetch(url)).blob();
    URL.revokeObjectURL(url);
    const bmp = await createImageBitmap(blob);
    try {
      const work = this.read(w, bmp, blob);
      let timer: ReturnType<typeof setTimeout>;
      const timeout = new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error('Reading this page took too long.')), PAGE_TIMEOUT_MS);
      });
      return await Promise.race([work, timeout]).finally(() => clearTimeout(timer));
    } finally {
      bmp.close();
    }
  }

  private async read(w: TesseractWorker, bmp: ImageBitmap, upright: Blob): Promise<PageAnalysis> {
    const { mean, ink } = measure(bmp);
    const r0 = (await w.recognize(upright)).data;
    let best = { rotation: 0 as Rotation, text: r0.text, conf: r0.confidence, common: commonCount(r0.text) };
    const dark = mean < DARK_MAX_MEAN;

    // Few real words: try the other three directions and keep the one that reads clearly best.
    if (best.common < UPRIGHT_MIN_COMMON && !dark && ink >= BLANK_MAX_INK) {
      const base = best.common;
      for (const deg of [270, 90, 180] as Rotation[]) {
        const r = (await w.recognize(await rotated(bmp, deg))).data;
        const c = commonCount(r.text);
        if (c > best.common) best = { rotation: deg, text: r.text, conf: r.confidence, common: c };
      }
      if (best.rotation !== 0 && !(best.common >= UPRIGHT_MIN_COMMON && best.common >= 2 * base + 2)) {
        best = { rotation: 0, text: r0.text, conf: r0.confidence, common: base };
      }
    }

    const text = best.text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_TEXT);
    const wordCount = words(text).length;
    const blank = ink < BLANK_MAX_INK && wordCount < 3;
    return {
      v: 1,
      lang: this.lang,
      text,
      conf: Math.round(best.conf),
      words: wordCount,
      common: best.common,
      rotation: best.rotation,
      mean: Math.round(mean),
      ink: Math.round(ink * 10000) / 10000,
      blank,
      dark,
      hard: !blank && (dark || best.conf < HARD_MAX_CONF || best.common < 2),
    };
  }
}

export const ocr = new OcrEngine();

/* ---------- Possible duplicates ---------- */

/**
 * Groups pages whose words largely match (the same document scanned twice, or two copies of it).
 * Pages with too little text are not compared. Returns clusters of page ids, in page order.
 */
export function findDuplicates(pages: { id: string; text: string }[]): string[][] {
  const sets = pages
    .map((p) => ({ id: p.id, set: new Set(p.text.toLowerCase().match(/[a-z]{4,}/g) ?? []) }))
    .filter((p) => p.set.size >= DUPLICATE_MIN_WORDS);
  const parent = new Map(sets.map((p) => [p.id, p.id]));
  const find = (x: string): string => (parent.get(x) === x ? x : find(parent.get(x)!));
  for (let i = 0; i < sets.length; i++) {
    for (let j = i + 1; j < sets.length; j++) {
      const a = sets[i].set;
      const b = sets[j].set;
      let inter = 0;
      const [small, big] = a.size < b.size ? [a, b] : [b, a];
      small.forEach((w) => big.has(w) && inter++);
      const sim = inter / (a.size + b.size - inter);
      if (sim >= DUPLICATE_MIN_SIMILARITY) parent.set(find(sets[j].id), find(sets[i].id));
    }
  }
  const clusters = new Map<string, string[]>();
  for (const p of sets) {
    const r = find(p.id);
    clusters.set(r, [...(clusters.get(r) ?? []), p.id]);
  }
  const order = new Map(pages.map((p, i) => [p.id, i]));
  return [...clusters.values()].filter((c) => c.length > 1).map((c) => c.sort((x, y) => order.get(x)! - order.get(y)!));
}
