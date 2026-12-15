import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Thumb, { IconButton } from './components/Thumb';
import { PreviewModal, type PreviewSelection } from './components/Modal';
import SidePreview from './components/SidePreview';
import GroupsBar from './components/GroupsBar';
import { usePreviewKeys } from './components/PageView';
import AnalysisBar, { FlagIcons, type FlagKind, type PageFlags } from './components/AnalysisBar';
import { CancelledOcr, findDuplicates, ocr, type OcrState } from './lib/ocr';
import AiDialog, { type AiMode, type AiPlan } from './components/AiDialog';
import AiSummary from './components/AiSummary';
import { UNCLASSIFIED, type AiPage, type AiRunResult, type RegroupHint } from './lib/ai/grouping';
import type { ProviderId } from './lib/ai/providers';
import { loadRules, missingRequired, validity, validityText, type GroupRules } from './lib/ai/rules';
import GroupEditor from './components/GroupEditor';
import LimitSelect from './components/LimitSelect';
import ResultsModal from './components/ResultsModal';
import { buildPdf, fileToSource, forgetEditDoc, isSupported, nextRotation, uid } from './lib/pdf';
import { PRIORITY, isCancelled, previews, renderer, type RenderJob } from './lib/renderer';
import { fileNamesFor, generateGroup } from './lib/generate';
import type { Group, GroupResult, LimitSetting, PageAnalysis, PageItem, Source } from './lib/types';
import {
  EXPIRY_DAYS,
  acquireTabLock,
  checkStorage,
  clearAll,
  hasRoomFor,
  isQuotaError,
  loadSession,
  clearAnalyses,
  pruneFiles,
  saveAnalyses,
  saveFile,
  saveState,
  saveThumbs,
  thumbKey,
  timeAgo,
  type StoreStatus,
} from './lib/store';

const THUMB_WIDTH = 260;
const HOVER_DELAY_MS = 250; // mouse must rest this long on a page before the side preview shows it
const PANEL_SETTING = 'pdf-grouper.preview-panel';
const AUTO_ANALYSE_SETTING = 'pdf-grouper.auto-read';
const URDU_SETTING = 'pdf-grouper.read-urdu';
const WIDE_MIN_PX = 1024; // narrower screens use the 🔍 button and the preview window instead

function readSetting(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeSetting(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* settings are a convenience only */
  }
}

export default function App() {
  const [sources, setSources] = useState<Source[]>([]);
  const [pool, setPool] = useState<PageItem[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [defaultLimit, setDefaultLimit] = useState<LimitSetting>(3);
  const [naming, setNaming] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ list: PageItem[]; index: number } | null>(null);
  const [estimates, setEstimates] = useState<Record<string, { key: string; size: number }>>({});
  const [loading, setLoading] = useState(0);
  const [errors, setErrors] = useState<string[]>([]);
  const [results, setResults] = useState<GroupResult[] | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; current?: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [rangeMode, setRangeMode] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const mainRef = useRef<HTMLElement>(null);

  // Autosave
  const [storeStatus, setStoreStatus] = useState<StoreStatus>({ kind: 'starting' });
  const [restoring, setRestoring] = useState(true);
  const [restored, setRestored] = useState<{ at: number; pages: number; groups: number; missing: number } | null>(null);
  const canSave = useRef(false); // true once saved work is loaded and this tab owns the session
  const savedFiles = useRef(new Set<string>());
  const unsavableFiles = useRef(new Set<string>());
  const savedThumbs = useRef(new Set<string>());
  const thumbQueue = useRef<{ key: string; blob: Blob }[]>([]);
  const thumbTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Hover preview (mouse only; touch screens keep the 🔍 button)
  const canHover = useMemo(() => window.matchMedia?.('(hover: hover) and (pointer: fine)').matches ?? false, []);
  const [wide, setWide] = useState(() => window.innerWidth >= WIDE_MIN_PX);
  const [panelHidden, setPanelHidden] = useState(() => readSetting(PANEL_SETTING) === 'hidden');
  const [sideId, setSideId] = useState<string | null>(null); // page shown in the side preview
  const [sideLocked, setSideLocked] = useState(false);
  const [sideNaming, setSideNaming] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Page check (OCR): text, orientation, blank / dark / hard-to-read pages, possible duplicates
  const [analyses, setAnalyses] = useState<Record<string, PageAnalysis>>({});
  const [ocrState, setOcrState] = useState<OcrState>(ocr.state);
  const [ocrFailed, setOcrFailed] = useState<Set<string>>(new Set());
  const [autoAnalyse, setAutoAnalyse] = useState(() => readSetting(AUTO_ANALYSE_SETTING) !== 'off');
  const [urdu, setUrdu] = useState(() => readSetting(URDU_SETTING) === 'on');
  const [analyseRequested, setAnalyseRequested] = useState(false);
  const [flagFilter, setFlagFilter] = useState<FlagKind | null>(null);

  // AI grouping
  const [aiOpen, setAiOpen] = useState<{ hint: RegroupHint } | null>(null);
  const [aiSummary, setAiSummary] = useState<{
    result: AiRunResult;
    info: { provider: ProviderId; model: string; rules: GroupRules | null };
    groupIds: string[];
    snapshot: Group[];
    missing: string[];
  } | null>(null);
  const ocrQueued = useRef(new Set<string>());
  const analysisSaveQueue = useRef<{ key: string; analysis: PageAnalysis }[]>([]);
  const analysisSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sourceMap = useMemo(() => new Map(sources.map((s) => [s.id, s])), [sources]);
  const pageMap = useMemo(() => new Map(pool.map((p) => [p.id, p])), [pool]);
  const defaultLimitMb = defaultLimit === 'default' ? 3 : defaultLimit;
  const defaultLimitLabel = defaultLimitMb == null ? 'no limit' : `${defaultLimitMb} MB`;
  const multiSource = sources.length > 1;

  const pageLabel = useCallback(
    (p: PageItem) => {
      if (!multiSource) return `Page ${p.pageIndex + 1}`;
      const short = p.sourceName.replace(/\.[^.]+$/, '');
      return `${short.length > 14 ? short.slice(0, 13) + '…' : short} · p${p.pageIndex + 1}`;
    },
    [multiSource],
  );

  /* ---------- Upload ---------- */

  const addFiles = useCallback(async (files: File[]) => {
    const ok = files.filter(isSupported);
    const rejected = files.filter((f) => !isSupported(f)).map((f) => `"${f.name}" is not a PDF or image.`);
    if (rejected.length) setErrors((e) => [...e, ...rejected]);
    for (const file of ok) {
      setLoading((n) => n + 1);
      try {
        const src = await fileToSource(file);
        const info = await renderer.open(src);
        if (info.encrypted) {
          renderer.close(src.id);
          throw new Error(`"${file.name}" is password-protected. Please remove the password first.`);
        }
        src.pageCount = info.pageCount;
        const items: PageItem[] = Array.from({ length: src.pageCount }, (_, i) => ({
          id: uid(),
          sourceId: src.id,
          sourceName: src.name,
          pageIndex: i,
          rotation: 0,
          aspect: info.aspects[i] ?? 1.414,
        }));
        setSources((s) => [...s, src]);
        setPool((p) => [...p, ...items]);
      } catch (e) {
        setErrors((errs) => [...errs, (e as Error).message]);
      } finally {
        setLoading((n) => n - 1);
      }
    }
  }, []);

  /* ---------- Thumbnails: background rendering, pages on screen first ---------- */

  const jobs = useRef(new Map<string, RenderJob>());
  const visible = useRef(new Set<string>());
  const observer = useRef<IntersectionObserver | null>(null);
  const observed = useRef(new Map<string, HTMLElement>());
  const thumbRefs = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const finished = useRef(new Map<string, { thumb?: string; aspect?: number; thumbError?: boolean }>());
  const flushScheduled = useRef(false);

  // Finished thumbnails are applied together once per frame, instead of redrawing the list per page.
  const flushThumbs = useCallback(() => {
    flushScheduled.current = false;
    const done = new Map(finished.current);
    finished.current.clear();
    if (done.size === 0) return;
    setPool((ps) => {
      const live = new Set(ps.map((x) => x.id));
      done.forEach((d, id) => !live.has(id) && d.thumb && URL.revokeObjectURL(d.thumb));
      return ps.map((x) => (done.has(x.id) ? { ...x, ...done.get(x.id) } : x));
    });
  }, []);

  const flushThumbSaves = useCallback(() => {
    thumbTimer.current = null;
    const batch = thumbQueue.current.splice(0);
    if (!canSave.current || batch.length === 0) return;
    saveThumbs(batch)
      .then(() => batch.forEach((b) => savedThumbs.current.add(b.key)))
      .catch(() => {
        /* thumbnails are re-drawn after a reload if they could not be kept */
      });
  }, []);

  /** Keeps a drawn thumbnail, so it appears instantly after a reload. */
  const keepThumb = useCallback(
    (key: string, url: string) => {
      if (!canSave.current || savedThumbs.current.has(key)) return;
      fetch(url)
        .then((r) => r.blob())
        .then((blob) => {
          thumbQueue.current.push({ key, blob });
          if (!thumbTimer.current) thumbTimer.current = setTimeout(flushThumbSaves, 1000);
        })
        .catch(() => {});
    },
    [flushThumbSaves],
  );

  const finish = useCallback(
    (id: string, d: { thumb?: string; aspect?: number; thumbError?: boolean }) => {
      finished.current.set(id, d);
      if (!flushScheduled.current) {
        flushScheduled.current = true;
        requestAnimationFrame(flushThumbs);
      }
    },
    [flushThumbs],
  );

  // Watches which thumbnails are on screen (plus a margin) and moves them to the front of the queue.
  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.pageId;
          if (!id) continue;
          if (e.isIntersecting) visible.current.add(id);
          else visible.current.delete(id);
          jobs.current.get(id)?.setPriority(e.isIntersecting ? PRIORITY.VISIBLE : PRIORITY.BACKGROUND);
        }
      },
      { root: mainRef.current, rootMargin: '200px 0px' },
    );
    observer.current = io;
    observed.current.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  /** Stable ref callback per page, so React does not re-attach observers on every update. */
  const thumbRef = useCallback((id: string) => {
    let fn = thumbRefs.current.get(id);
    if (!fn) {
      fn = (el: HTMLElement | null) => {
        const prev = observed.current.get(id);
        if (prev && prev !== el) {
          observer.current?.unobserve(prev);
          observed.current.delete(id);
        }
        if (el) {
          observed.current.set(id, el);
          observer.current?.observe(el);
        }
      };
      thumbRefs.current.set(id, fn);
    }
    return fn;
  }, []);

  // Every page without a thumbnail is queued once; on-screen pages are promoted by the observer.
  useEffect(() => {
    for (const p of pool) {
      if (p.thumb || p.thumbError || jobs.current.has(p.id)) continue;
      const src = sourceMap.get(p.sourceId);
      if (!src) continue;
      const job = renderer.request(
        src,
        p.pageIndex,
        THUMB_WIDTH,
        visible.current.has(p.id) ? PRIORITY.VISIBLE : PRIORITY.BACKGROUND,
      );
      jobs.current.set(p.id, job);
      job.promise
        .then(({ url, aspect }) => {
          finish(p.id, { thumb: url, aspect });
          keepThumb(thumbKey(p.sourceId, p.pageIndex), url);
        })
        .catch((err) => {
          if (isCancelled(err)) return;
          console.error('Thumbnail render failed', err);
          finish(p.id, { thumbError: true });
          setRenderError(String((err as Error).message || err));
        });
    }
  }, [pool, sourceMap, finish, keepThumb]);

  /* ---------- Selection ---------- */

  const onPageClick = (index: number, e: React.MouseEvent) => {
    const id = pool[index].id;
    // "Select range" mode (for touch screens): first tap marks the start, second tap selects everything between.
    const rangeEnd = e.shiftKey || (rangeMode && anchor !== null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (rangeEnd && anchor !== null) {
        const [a, b] = anchor < index ? [anchor, index] : [index, anchor];
        for (let i = a; i <= b; i++) next.add(pool[i].id);
      } else if (rangeMode) next.add(id);
      else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    if (rangeMode && anchor !== null) {
      setRangeMode(false);
      setAnchor(index);
    } else if (!e.shiftKey) setAnchor(index);
  };

  const startRange = () => {
    setRangeMode(true);
    setAnchor(null);
  };

  const selectAll = () => setSelected(new Set(pool.map((p) => p.id)));

  const selectedInOrder = () => pool.filter((p) => selected.has(p.id)).map((p) => p.id);

  const clearSelection = () => {
    setSelected(new Set());
    setAnchor(null);
    setRangeMode(false);
  };

  const togglePage = useCallback(
    (id: string) =>
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    [],
  );

  /* ---------- Groups ---------- */

  const startGroup = () => setNaming(`Group ${groups.length + 1}`);

  /** Creates a group from the selected pages (in page order); returns how many pages it holds. */
  const createGroupFrom = (rawName: string) => {
    const name = rawName.trim();
    const ids = selectedInOrder();
    if (!name || ids.length === 0) return 0;
    setGroups((g) => [...g, { id: uid(), name, pageIds: ids, limit: 'default' }]);
    clearSelection();
    return ids.length;
  };

  const createGroup = () => {
    if (createGroupFrom(naming ?? '')) setNaming(null);
  };

  // Changing an AI group marks it "edited", so running AI grouping again keeps it.
  const updateGroup = (g: Group) =>
    setGroups((gs) =>
      gs.map((x) => {
        if (x.id !== g.id) return x;
        const changed = x.name !== g.name || x.limit !== g.limit || x.pageIds.join() !== g.pageIds.join();
        return changed && g.ai && !g.ai.edited ? { ...g, ai: { ...g.ai, edited: true } } : g;
      }),
    );
  const deleteGroup = (id: string) => {
    setGroups((gs) => gs.filter((g) => g.id !== id));
    if (editingId === id) setEditingId(null);
  };

  /** Appends the selected pages a group does not already hold; returns how many were added. */
  const addSelectedTo = (g: Group) => {
    const existing = new Set(g.pageIds);
    const add = selectedInOrder().filter((id) => !existing.has(id));
    updateGroup({ ...g, pageIds: [...g.pageIds, ...add] });
    clearSelection();
    return add.length;
  };

  // A page turned by hand is left alone by automatic rotation.
  const rotatePage = (pageId: string, rotation: PageItem['rotation']) =>
    setPool((ps) => ps.map((p) => (p.id === pageId ? { ...p, rotation, userRotated: true, autoRotated: false } : p)));

  const groupCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const g of groups) for (const id of g.pageIds) m.set(id, (m.get(id) ?? 0) + 1);
    return m;
  }, [groups]);

  /* ---------- Size estimates (lossless build, debounced) ---------- */

  useEffect(() => {
    const t = setTimeout(async () => {
      for (const g of groups) {
        const key = g.pageIds.map((id) => `${id}:${pageMap.get(id)?.rotation ?? 0}`).join(',');
        if (estimates[g.id]?.key === key) continue;
        if (g.pageIds.length === 0) {
          setEstimates((e) => ({ ...e, [g.id]: { key, size: 0 } }));
          continue;
        }
        try {
          const bytes = await buildPdf(g.pageIds, pageMap, sourceMap);
          setEstimates((e) => ({ ...e, [g.id]: { key, size: bytes.byteLength } }));
        } catch {
          /* estimate is best-effort */
        }
      }
    }, 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, pageMap, sourceMap]);

  /* ---------- Generate ---------- */

  const generate = async () => {
    const todo = groups.filter((g) => g.pageIds.length > 0);
    if (todo.length === 0) return;
    const names = fileNamesFor(todo);
    const out: GroupResult[] = [];
    setResults([]);
    setProgress({ done: 0, total: todo.length });
    for (let i = 0; i < todo.length; i++) {
      const g = todo[i];
      const r = await generateGroup(g, names.get(g.id)!, pageMap, sourceMap, defaultLimitMb, (step) =>
        setProgress({ done: i, total: todo.length, current: `${step} “${g.name}”` }),
      );
      out.push(r);
      setResults([...out]);
      setProgress({ done: i + 1, total: todo.length });
    }
  };

  const startOver = () => {
    if (!confirm('Remove all files and groups and start again?')) return;
    pool.forEach((p) => p.thumb?.startsWith('blob:') && URL.revokeObjectURL(p.thumb));
    jobs.current.forEach((j) => j.cancel());
    jobs.current.clear();
    ocr.cancel();
    ocrQueued.current.clear();
    analysisSaveQueue.current = [];
    setAnalyses({});
    setOcrFailed(new Set());
    setFlagFilter(null);
    setAnalyseRequested(false);
    visible.current.clear();
    previews.clear();
    sources.forEach((s) => {
      renderer.close(s.id);
      forgetEditDoc(s.id);
    });
    setSources([]);
    setPool([]);
    setGroups([]);
    setEstimates({});
    setErrors([]);
    setRestored(null);
    clearSelection();
    savedFiles.current.clear();
    unsavableFiles.current.clear();
    savedThumbs.current.clear();
    thumbQueue.current = [];
    if (canSave.current)
      clearAll()
        .then(() => setStoreStatus({ kind: 'saved', at: Date.now() }))
        .catch(() => {});
  };

  /* ---------- Autosave: restore on start ---------- */

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!(await acquireTabLock())) {
          setStoreStatus({ kind: 'other-tab' });
          return;
        }
        const problem = await checkStorage();
        if (problem) {
          setStoreStatus({ kind: 'unavailable', message: problem });
          return;
        }
        const r = await loadSession();
        if (cancelled) return;
        if (r && r.state.pages.length > 0) {
          const opened: Source[] = [];
          let missing = r.missingFiles;
          for (const src of r.sources) {
            try {
              const info = await renderer.open(src);
              src.pageCount = info.pageCount;
              opened.push(src);
            } catch {
              missing++;
            }
          }
          const live = new Set(opened.map((x) => x.id));
          const pages: PageItem[] = r.state.pages
            .filter((p) => live.has(p.sourceId))
            .map((p) => {
              const blob = r.thumbs.get(thumbKey(p.sourceId, p.pageIndex));
              return { ...p, thumb: blob ? URL.createObjectURL(blob) : undefined };
            });
          const pageIds = new Set(pages.map((p) => p.id));
          const restoredGroups = r.state.groups.map((g) => ({ ...g, pageIds: g.pageIds.filter((id) => pageIds.has(id)) }));
          opened.forEach((x) => savedFiles.current.add(x.id));
          r.thumbs.forEach((_, k) => savedThumbs.current.add(k));
          const lang = readSetting(URDU_SETTING) === 'on' ? 'eng+urd' : 'eng';
          const restoredAnalyses: Record<string, PageAnalysis> = {};
          r.analyses.forEach((a, k) => a.lang === lang && (restoredAnalyses[k] = a));
          setAnalyses((cur) => ({ ...restoredAnalyses, ...cur }));
          // Newly added files (if any were dropped in while restoring) stay after the restored ones.
          setSources((cur) => [...opened, ...cur]);
          setPool((cur) => [...pages, ...cur]);
          setGroups((cur) => [...restoredGroups, ...cur]);
          setDefaultLimit(r.state.defaultLimit);
          setRestored({ at: r.state.savedAt, pages: pages.length, groups: restoredGroups.length, missing });
          pruneFiles(live).catch(() => {});
        } else {
          await clearAll().catch(() => {});
        }
        canSave.current = true;
        setStoreStatus({ kind: 'saved', at: Date.now() });
      } catch (e) {
        setStoreStatus({ kind: 'unavailable', message: String((e as Error)?.message || e) });
      } finally {
        if (!cancelled) setRestoring(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /* ---------- Autosave: save after every change (debounced) ---------- */

  useEffect(() => {
    if (restoring || !canSave.current) return;
    const t = setTimeout(async () => {
      setStoreStatus((st) => (st.kind === 'partial' ? st : { kind: 'saving' }));
      let partial: string | null = null;
      for (const src of sources) {
        if (savedFiles.current.has(src.id) || unsavableFiles.current.has(src.id)) continue;
        try {
          if (!(await hasRoomFor(src.bytes.byteLength))) throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
          await saveFile(src);
          savedFiles.current.add(src.id);
        } catch (e) {
          unsavableFiles.current.add(src.id);
          partial = isQuotaError(e)
            ? `Browser storage is full: “${src.name}” will not be restored after a reload.`
            : `“${src.name}” could not be saved and will not be restored after a reload.`;
        }
      }
      try {
        await saveState({
          version: 1,
          savedAt: Date.now(),
          pages: pool
            .filter((p) => savedFiles.current.has(p.sourceId))
            .map(({ thumb: _t, thumbError: _e, ...rest }) => rest),
          groups,
          defaultLimit,
        });
        if (partial) setStoreStatus({ kind: 'partial', message: partial });
        else setStoreStatus((st) => (st.kind === 'partial' ? st : { kind: 'saved', at: Date.now() }));
      } catch (e) {
        setStoreStatus({
          kind: 'partial',
          message: isQuotaError(e) ? 'Browser storage is full: recent changes are not saved.' : 'Recent changes could not be saved.',
        });
      }
    }, 600);
    return () => clearTimeout(t);
  }, [restoring, sources, pool, groups, defaultLimit]);

  /* ---------- Side preview (mouse, wide screens) ---------- */
  // Shows the page the mouse last rested on; passing over pages quickly does not change it.

  useEffect(() => {
    const onResize = () => setWide(window.innerWidth >= WIDE_MIN_PX);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const panelPossible = canHover && wide;
  const sidePanelOn = panelPossible && !panelHidden;
  const sideIndex = sideId ? pool.findIndex((p) => p.id === sideId) : -1;
  const sideFrozen = sideLocked || sideNaming;
  const frozenRef = useRef(sideFrozen);
  frozenRef.current = sideFrozen;

  const startHover = useCallback(
    (id: string) => {
      if (!sidePanelOn || frozenRef.current) return;
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
      hoverTimer.current = setTimeout(() => setSideId(id), HOVER_DELAY_MS);
    },
    [sidePanelOn],
  );

  const endHover = useCallback(() => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }, []);

  const setPanel = (hidden: boolean) => {
    setPanelHidden(hidden);
    writeSetting(PANEL_SETTING, hidden ? 'hidden' : 'shown');
  };

  // Space selects the page in the side preview, arrow keys move it (not while a window is open).
  usePreviewKeys(
    sidePanelOn && sideIndex >= 0 && !preview && !editingId && !results && !aiOpen && !aiSummary,
    sideIndex >= 0 ? pool[sideIndex] : undefined,
    sideIndex,
    pool.length,
    (i) => pool[i] && setSideId(pool[i].id),
    togglePage,
  );

  /* ---------- Page check (OCR) ---------- */

  useEffect(() => ocr.onState(setOcrState), []);
  useEffect(() => {
    ocr.setLanguage(urdu ? 'eng+urd' : 'eng');
  }, [urdu]);

  const flushAnalysisSaves = useCallback(() => {
    analysisSaveTimer.current = null;
    const batch = analysisSaveQueue.current.splice(0);
    if (canSave.current && batch.length) saveAnalyses(batch).catch(() => {});
  }, []);

  const onAnalysed = useCallback(
    (key: string, a: PageAnalysis) => {
      setAnalyses((cur) => ({ ...cur, [key]: a }));
      analysisSaveQueue.current.push({ key, analysis: a });
      if (!analysisSaveTimer.current) analysisSaveTimer.current = setTimeout(flushAnalysisSaves, 1500);
      // Turn sideways pages upright, unless the user has already turned the page by hand.
      if (a.rotation !== 0)
        setPool((ps) =>
          ps.map((p) =>
            thumbKey(p.sourceId, p.pageIndex) === key && !p.userRotated && p.rotation === 0
              ? { ...p, rotation: a.rotation, autoRotated: true }
              : p,
          ),
        );
    },
    [flushAnalysisSaves],
  );

  // Queue every page that has not been read yet (automatically, or after "Read text").
  useEffect(() => {
    if (restoring || !(autoAnalyse || analyseRequested)) return;
    for (const p of pool) {
      const key = thumbKey(p.sourceId, p.pageIndex);
      if (analyses[key] || ocrQueued.current.has(key) || ocrFailed.has(key)) continue;
      const src = sourceMap.get(p.sourceId);
      if (!src) continue;
      ocrQueued.current.add(key);
      ocr
        .analyse(key, src, p.pageIndex)
        .then((a) => onAnalysed(key, a))
        .catch((e) => {
          if (e instanceof CancelledOcr) return;
          console.error('Page check failed', e);
          setOcrFailed((f) => new Set(f).add(key));
        })
        .finally(() => ocrQueued.current.delete(key));
    }
  }, [pool, sourceMap, analyses, ocrFailed, restoring, autoAnalyse, analyseRequested, onAnalysed]);

  const changeUrdu = (on: boolean) => {
    setUrdu(on);
    writeSetting(URDU_SETTING, on ? 'on' : 'off');
    ocr.cancel();
    ocrQueued.current.clear();
    setAnalyses({});
    setOcrFailed(new Set());
    if (canSave.current) clearAnalyses().catch(() => {});
  };

  const changeAutoAnalyse = (on: boolean) => {
    setAutoAnalyse(on);
    writeSetting(AUTO_ANALYSE_SETTING, on ? 'on' : 'off');
    if (!on && !analyseRequested) {
      ocr.cancel();
      ocrQueued.current.clear();
    }
  };

  const analysisOf = useCallback((p: PageItem) => analyses[thumbKey(p.sourceId, p.pageIndex)], [analyses]);

  // Possible duplicates: pages whose words largely match.
  const duplicateSets = useMemo(
    () => findDuplicates(pool.map((p) => ({ id: p.id, text: analysisOf(p)?.text ?? '' }))),
    [pool, analysisOf],
  );

  const pageFlags = useMemo(() => {
    const m = new Map<string, PageFlags>();
    for (const p of pool) {
      const a = analysisOf(p);
      m.set(p.id, { rotated: p.autoRotated, blank: a?.blank, dark: a?.dark, hard: a?.hard });
    }
    for (const set of duplicateSets)
      for (const id of set) {
        const others = set.filter((x) => x !== id).map((x) => {
          const q = pageMap.get(x);
          return q ? pageLabel(q) : '';
        });
        m.set(id, { ...m.get(id), duplicateOf: others });
      }
    return m;
  }, [pool, analysisOf, duplicateSets, pageMap, pageLabel]);

  const flagCounts = useMemo(() => {
    const c: Record<FlagKind, number> = { rotated: 0, duplicate: 0, blank: 0, dark: 0, hard: 0 };
    pageFlags.forEach((f) => {
      if (f.rotated) c.rotated++;
      if (f.duplicateOf?.length) c.duplicate++;
      if (f.blank) c.blank++;
      if (f.dark) c.dark++;
      if (f.hard) c.hard++;
    });
    return c;
  }, [pageFlags]);

  const matchesFilter = (id: string) => {
    if (!flagFilter) return true;
    const f = pageFlags.get(id);
    if (!f) return false;
    return flagFilter === 'duplicate' ? !!f.duplicateOf?.length : !!f[flagFilter];
  };

  const analysedCount = pool.filter((p) => analysisOf(p)).length;
  const failedCount = pool.filter((p) => ocrFailed.has(thumbKey(p.sourceId, p.pageIndex))).length;

  /* ---------- AI grouping ---------- */


  const grouped = useMemo(() => new Set(groups.flatMap((g) => g.pageIds)), [groups]);
  const ungroupedCount = pool.filter((p) => !grouped.has(p.id)).length;
  const hasUneditedDrafts = groups.some((g) => g.ai?.draft && !g.ai.edited);

  const aiModes = useMemo(() => {
    const m: { id: AiMode; label: string; help: string }[] = [];
    if (groups.length && ungroupedCount)
      m.push({
        id: 'ungrouped',
        label: `Group only the ${ungroupedCount} page${ungroupedCount === 1 ? '' : 's'} not in any group yet`,
        help: 'Keeps all current groups; the AI may add pages to them.',
      });
    if (hasUneditedDrafts)
      m.push({ id: 'redo', label: 'Redo the AI groups', help: 'Replaces AI draft groups you have not changed; keeps your own groups and the ones you changed.' });
    m.push({ id: 'all', label: groups.length ? 'Start again with all pages' : 'Group all pages', help: groups.length ? 'Replaces all current groups.' : '' });
    return m;
  }, [groups.length, ungroupedCount, hasUneditedDrafts]);

  const aiDefaultMode = (hint: RegroupHint): AiMode =>
    hint && hasUneditedDrafts ? 'redo' : aiModes[0].id;

  /** Groups that stay, and the pages to send, for each choice. */
  const keptGroups = useCallback(
    (mode: AiMode) => (mode === 'all' ? [] : mode === 'redo' ? groups.filter((g) => !(g.ai?.draft && !g.ai.edited)) : groups),
    [groups],
  );

  const aiPlan = useCallback(
    (mode: AiMode): AiPlan => {
      const keep = keptGroups(mode);
      const inKept = new Set(keep.flatMap((g) => g.pageIds));
      const chosen = pool.filter((p) => !inKept.has(p.id));
      const n = new Map(chosen.map((p, i) => [p.id, i + 1]));
      const dupOf = new Map<string, string[]>();
      for (const set of duplicateSets) for (const id of set) dupOf.set(id, set.filter((x) => x !== id));
      const pages: AiPage[] = chosen.map((p, i) => {
        const a = analysisOf(p);
        const flags: string[] = [];
        const dups = (dupOf.get(p.id) ?? []).map((x) => n.get(x)).filter(Boolean);
        if (dups.length) flags.push(`possible duplicate of page ${dups.join(', ')}`);
        if (a?.blank) flags.push('blank page');
        if (a?.dark) flags.push('very dark scan');
        return {
          n: i + 1,
          id: p.id,
          label: pageLabel(p),
          fileName: p.sourceName,
          text: a?.text ?? '',
          hard: !a || a.hard || a.dark || (!a.blank && a.words < 3),
          flags,
        };
      });
      return { pages, existingGroups: keep.filter((g) => !g.ai?.unclassified).map((g) => g.name) };
    },
    [keptGroups, pool, duplicateSets, analysisOf, pageLabel],
  );

  /** Small upright image of a page, for pages the OCR could not read. */
  const aiImage = useCallback(
    async (page: AiPage) => {
      const p = pageMap.get(page.id)!;
      const src = sourceMap.get(p.sourceId)!;
      const { url } = await renderer.request(src, p.pageIndex, 640, PRIORITY.BACKGROUND, 0.7).promise;
      let blob = await (await fetch(url)).blob();
      URL.revokeObjectURL(url);
      if (p.rotation) {
        const bmp = await createImageBitmap(blob);
        const side = p.rotation % 180 !== 0;
        const c = document.createElement('canvas');
        c.width = side ? bmp.height : bmp.width;
        c.height = side ? bmp.width : bmp.height;
        const ctx = c.getContext('2d')!;
        ctx.translate(c.width / 2, c.height / 2);
        ctx.rotate((p.rotation * Math.PI) / 180);
        ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
        bmp.close();
        blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('image'))), 'image/jpeg', 0.7));
      }
      const base64 = await new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(',')[1] ?? '');
        r.onerror = () => rej(r.error);
        r.readAsDataURL(blob);
      });
      return { mime: 'image/jpeg', base64 };
    },
    [pageMap, sourceMap],
  );

  const applyAi = (r: AiRunResult, mode: AiMode, info: { provider: ProviderId; model: string; rules: GroupRules | null }) => {
    const snapshot = groups;
    const keep = keptGroups(mode).map((g) => ({ ...g, pageIds: [...g.pageIds] }));
    const created: Group[] = [];
    const touched = new Set<string>();
    for (const d of r.groups) {
      const same = keep.find((g) => !g.ai?.unclassified && g.name.toLowerCase() === d.name.toLowerCase());
      if (same) {
        same.pageIds = [...same.pageIds, ...d.pageIds.filter((id) => !same.pageIds.includes(id))];
        touched.add(same.id);
        if (d.certificate) same.ai = same.ai ? { ...same.ai, certificate: d.certificate } : same.ai;
      } else
        created.push({
          id: uid(),
          name: d.name,
          pageIds: d.pageIds,
          limit: 'default',
          ai: {
            draft: true,
            edited: false,
            confidence: d.confidence,
            reason: d.reason,
            documents: d.documents,
            certificate: d.certificate,
            superseded: r.superseded
              .filter((x) => x.group.toLowerCase() === d.name.toLowerCase())
              .map((x) => ({ pageId: x.pageId, reason: x.reason })),
          },
        });
    }
    if (r.unclassified.length) {
      const reasons = Object.fromEntries(r.unclassified.map((u) => [u.pageId, u.reason]));
      const ids = r.unclassified.map((u) => u.pageId);
      const old = keep.find((g) => g.ai?.unclassified);
      if (old) {
        old.pageIds = [...old.pageIds, ...ids.filter((id) => !old.pageIds.includes(id))];
        old.ai = { ...old.ai!, reasons: { ...old.ai!.reasons, ...reasons } };
        touched.add(old.id);
      } else
        created.push({
          id: uid(),
          name: UNCLASSIFIED,
          pageIds: ids,
          limit: 'default',
          ai: { draft: true, edited: false, confidence: 'low', reason: '', documents: [], unclassified: true, reasons },
        });
    }
    // New groups follow the existing ones, in page order (the unclassified group last).
    const next = [...keep, ...created.filter((g) => !g.ai?.unclassified), ...created.filter((g) => g.ai?.unclassified)];
    setGroups(next);
    setAiOpen(null);
    // With HR rules, "missing" means required groups not found; otherwise the AI's own suggestions.
    const missing = info.rules ? missingRequired(next.map((g) => g.name), info.rules) : r.missing;
    setAiSummary({ result: r, info, groupIds: [...created.map((g) => g.id), ...touched], snapshot, missing });
  };

  const warnDays = loadRules().expiryWarnDays;

  /** Expired or soon-expiring certificates (FRC, PMDC), shown as a notice under the groups bar. */
  const certAlerts = groups
    .filter((g) => g.ai?.certificate)
    .map((g) => ({ g, v: validity(g.ai!.certificate!.validUntil, warnDays) }))
    .filter(({ v }) => v.status !== 'valid');

  const acceptAllAi = () => setGroups((gs) => gs.map((g) => (g.ai?.draft ? { ...g, ai: { ...g.ai, draft: false } } : g)));
  const deleteAiDrafts = () => setGroups((gs) => gs.filter((g) => !g.ai?.draft));

  const previewSelection: PreviewSelection = {
    selectedIds: selected,
    groups,
    onToggle: togglePage,
    onClear: clearSelection,
    onCreateGroup: createGroupFrom,
    onAddToGroup: (groupId) => {
      const g = groups.find((x) => x.id === groupId);
      return g ? addSelectedTo(g) : 0;
    },
    suggestName: () => `Group ${groups.length + 1}`,
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // With the hover preview open, Esc closes it and keeps the selection.
      if (e.key === 'Escape' && !preview && !editingId && !naming && !aiOpen && !aiSummary) clearSelection();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [preview, editingId, naming, aiOpen, aiSummary]);

  const editing = groups.find((g) => g.id === editingId) ?? null;

  /* ---------- Render ---------- */

  return (
    <div
      className="flex h-[100dvh] flex-col"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <input
        ref={fileInput}
        type="file"
        multiple
        accept="application/pdf,.pdf,image/*"
        className="hidden"
        onChange={(e) => {
          addFiles(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />

      {/* Header */}
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-white px-3 py-2.5 shadow-sm sm:px-5 sm:py-3">
        <div className="mr-auto sm:mr-2">
          <h1 className="text-lg font-bold text-slate-900">PDF Grouper</h1>
          <p className="hidden text-xs text-slate-500 sm:block">Files are processed on this computer and never uploaded.</p>
        </div>
        <div className="flex w-full gap-2 sm:w-auto">
          <button className="btn-primary flex-1 sm:flex-none" onClick={() => fileInput.current?.click()}>
            + Add <span className="hidden sm:inline">PDFs / images</span>
            <span className="sm:hidden">files</span>
          </button>
          {pool.length > 0 && (
            <button className="btn" onClick={startOver}>
              Start over
            </button>
          )}
        </div>
        <SaveBadge status={storeStatus} />
        <div className="flex w-full items-center gap-2 sm:ml-auto sm:w-auto">
          <span className="text-sm font-medium text-slate-600">
            <span className="hidden lg:inline">Default size limit:</span>
            <span className="lg:hidden">Size limit:</span>
          </span>
          <LimitSelect value={defaultLimit} onChange={setDefaultLimit} />
        </div>
      </header>

      {restored && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900 sm:px-5">
          <span className="flex-1">
            <strong>Your previous work was restored</strong> (saved {timeAgo(restored.at)}): {restored.pages} page
            {restored.pages === 1 ? '' : 's'}, {restored.groups} group{restored.groups === 1 ? '' : 's'}. Saved work is kept on this
            computer only, for {EXPIRY_DAYS} days.
            {restored.missing > 0 && ` ${restored.missing} file(s) could not be restored and must be added again.`}
          </span>
          <button className="btn py-1" onClick={startOver}>
            Start over
          </button>
          <button className="text-blue-700 hover:text-blue-900" onClick={() => setRestored(null)}>
            Dismiss
          </button>
        </div>
      )}

      {(storeStatus.kind === 'other-tab' || storeStatus.kind === 'unavailable' || storeStatus.kind === 'partial') && (
        <div className="border-b border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 sm:px-5">
          {storeStatus.kind === 'other-tab' && (
            <>
              <strong>The tool is already open in another tab.</strong> Work in this tab is not saved; use the other tab, or close it
              and reload this one.
            </>
          )}
          {storeStatus.kind === 'unavailable' && (
            <>
              <strong>Autosave is not available in this window</strong> (for example a private or incognito window). Your work
              will be lost if the page is reloaded or closed.
            </>
          )}
          {storeStatus.kind === 'partial' && <strong>{storeStatus.message}</strong>}
        </div>
      )}

      {renderError && (
        <div className="flex items-start gap-3 border-b border-amber-200 bg-amber-50 px-3 py-2 sm:px-5 text-sm text-amber-800">
          <div className="flex-1">
            <strong>Page previews could not be drawn.</strong> Grouping and generating PDFs still work. Try reloading the page
            (Ctrl + F5). Technical detail: {renderError}
          </div>
          <button onClick={() => setRenderError(null)} className="text-amber-600 hover:text-amber-900">
            Dismiss
          </button>
        </div>
      )}

      {errors.length > 0 && (
        <div className="flex items-start gap-3 border-b border-red-200 bg-red-50 px-3 py-2 sm:px-5 text-sm text-red-700">
          <ul className="flex-1 list-inside list-disc">
            {errors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
          <button onClick={() => setErrors([])} className="text-red-500 hover:text-red-800">
            Dismiss
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
        <GroupsBar
          groups={groups}
          estimates={estimates}
          defaultLimitMb={defaultLimitMb}
          selectedCount={selected.size}
          onOpen={setEditingId}
          onAddSelected={addSelectedTo}
          onGenerate={generate}
          aiAvailable={pool.length > 0 && !restoring}
          onAiGroup={() => setAiOpen({ hint: null })}
          onAcceptAi={acceptAllAi}
          onDeleteAi={deleteAiDrafts}
          warnDays={warnDays}
        />
        {certAlerts.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900 sm:px-5" data-testid="cert-alerts">
            <strong>Certificate check:</strong>
            {certAlerts.map(({ g, v }) => (
              <button key={g.id} className="text-left hover:underline" onClick={() => setEditingId(g.id)}>
                {v.status === 'expired' ? '⛔' : v.status === 'expiring' ? '⚠' : '?'} <strong>{g.name}</strong>: {validityText(v)}
              </button>
            ))}
          </div>
        )}
        {/* Page pool */}
        <main ref={mainRef} className="relative min-w-0 flex-1 overflow-y-auto p-3 sm:p-5">
          {pool.length === 0 && restoring ? (
            <div className="flex h-full items-center justify-center text-slate-500">
              <span className="animate-pulse">Checking for saved work…</span>
            </div>
          ) : pool.length === 0 && loading === 0 ? (
            <button
              onClick={() => fileInput.current?.click()}
              className="flex h-full w-full flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 bg-white text-slate-500 hover:border-blue-400 hover:text-blue-600"
            >
              <span className="text-5xl">📄</span>
              <span className="mt-3 px-4 text-lg font-semibold">
                <span className="hidden sm:inline">Drop PDFs or images here, or click to choose</span>
                <span className="sm:hidden">Tap to choose PDFs or images</span>
              </span>
              <span className="mt-1 px-4 text-sm">PDF, JPG, PNG and other image formats · multiple files allowed</span>
            </button>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-slate-600">
                <span className="mr-1">
                  {pool.length} page{pool.length === 1 ? '' : 's'} · {sources.length} file{sources.length === 1 ? '' : 's'}
                </span>
                {loading > 0 && <span className="animate-pulse text-blue-600">Loading {loading} file(s)…</span>}
                <div className="flex gap-2">
                  <button
                    className={`btn py-1 ${rangeMode ? 'border-blue-500 bg-blue-50 text-blue-800' : ''}`}
                    onClick={() => (rangeMode ? setRangeMode(false) : startRange())}
                    title="Tap the first page, then the last page"
                  >
                    {rangeMode ? 'Cancel range' : 'Select range'}
                  </button>
                  <button className="btn py-1" onClick={selectAll}>
                    Select all
                  </button>
                </div>
                <span className="ml-auto hidden text-slate-400 lg:inline">
                  Click to select · Shift-click for a range · Esc to clear
                </span>
                {rangeMode && (
                  <div className="w-full rounded-lg bg-blue-50 px-3 py-2 text-blue-800">
                    {anchor === null ? 'Tap the FIRST page of the range.' : 'Now tap the LAST page of the range.'}
                  </div>
                )}
              </div>
              <AnalysisBar
                state={ocrState}
                done={analysedCount}
                total={pool.length}
                failed={failedCount}
                counts={flagCounts}
                filter={flagFilter}
                onFilter={setFlagFilter}
                autoAnalyse={autoAnalyse}
                onAutoAnalyse={changeAutoAnalyse}
                urdu={urdu}
                onUrdu={changeUrdu}
                onStart={() => {
                  setAnalyseRequested(true);
                  ocr.resume();
                }}
                onPause={() => ocr.pause()}
                onResume={() => ocr.resume()}
                onRetry={() => {
                  setOcrFailed(new Set());
                  ocr.retry();
                }}
              />
              <div className="grid grid-cols-2 gap-2 pb-28 sm:grid-cols-[repeat(auto-fill,minmax(140px,1fr))] sm:gap-3">
                {pool.map((p, i) => {
                  if (!matchesFilter(p.id)) return null;
                  const count = groupCount.get(p.id) ?? 0;
                  return (
                    <Thumb
                      key={p.id}
                      page={p}
                      cardRef={thumbRef(p.id)}
                      label={pageLabel(p)}
                      selected={selected.has(p.id)}
                      onClick={(e) => onPageClick(i, e)}
                      onHoverStart={sidePanelOn ? () => startHover(p.id) : undefined}
                      onHoverEnd={sidePanelOn ? endHover : undefined}
                      overlay={<FlagIcons flags={pageFlags.get(p.id)} />}
                      badge={
                        count > 0 && (
                          <span
                            className="rounded-full bg-emerald-600 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                            title={`In ${count} group${count > 1 ? 's' : ''}`}
                          >
                            {count} grp
                          </span>
                        )
                      }
                      actions={
                        <>
                          {!sidePanelOn && (
                            <IconButton title="Preview" onClick={() => setPreview({ list: pool, index: i })}>
                              🔍
                            </IconButton>
                          )}
                          <IconButton title="Rotate" onClick={() => rotatePage(p.id, nextRotation(p.rotation))}>
                            ↻
                          </IconButton>
                        </>
                      }
                    />
                  );
                })}
              </div>
            </>
          )}

          {/* Selection bar */}
          {selected.size > 0 && (
            <div className="sticky bottom-3 z-20 mx-auto flex w-full flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-slate-900 px-4 py-3 text-white shadow-2xl sm:bottom-4 sm:w-fit">
              <span className="font-semibold">{selected.size} selected</span>
              {naming === null ? (
                <>
                  <button className="btn-primary bg-blue-600" onClick={startGroup}>
                    Create group
                  </button>
                  <button className="text-sm text-slate-300 hover:text-white" onClick={clearSelection}>
                    Clear
                  </button>
                </>
              ) : (
                <form
                  className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-nowrap"
                  onSubmit={(e) => {
                    e.preventDefault();
                    createGroup();
                  }}
                >
                  <input
                    autoFocus
                    onFocus={(e) => e.target.select()}
                    className="input min-w-0 flex-1 text-slate-900 sm:w-56 sm:flex-none"
                    value={naming}
                    onChange={(e) => setNaming(e.target.value)}
                    onKeyDown={(e) => e.key === 'Escape' && setNaming(null)}
                    placeholder="Group name"
                  />
                  <button type="submit" className="btn-primary bg-blue-600" disabled={!naming.trim()}>
                    Save group
                  </button>
                  <button type="button" className="text-sm text-slate-300 hover:text-white" onClick={() => setNaming(null)}>
                    Cancel
                  </button>
                </form>
              )}
            </div>
          )}

          {dragOver && (
            <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-blue-600/15 text-2xl font-semibold text-blue-800">
              Drop files to add them
            </div>
          )}
        </main>

        </div>

        {sidePanelOn ? (
          <SidePreview
            list={pool}
            index={sideIndex}
            sources={sourceMap}
            selection={previewSelection}
            label={pageLabel}
            locked={sideLocked}
            onLock={setSideLocked}
            onIndex={(i) => pool[i] && setSideId(pool[i].id)}
            onExpand={() => sideIndex >= 0 && setPreview({ list: pool, index: sideIndex })}
            onRotate={rotatePage}
            onCollapse={() => setPanel(true)}
            onNamingChange={setSideNaming}
            analysis={sideIndex >= 0 ? analysisOf(pool[sideIndex]) : undefined}
            flags={sideIndex >= 0 ? pageFlags.get(pool[sideIndex].id) : undefined}
            analysing={ocrState.kind === 'running' || ocrState.kind === 'loading'}
          />
        ) : (
          panelPossible && (
            <button
              className="flex w-9 shrink-0 flex-col items-center gap-2 border-l bg-white pt-4 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              onClick={() => setPanel(false)}
              title="Show the preview panel"
              aria-label="Show preview"
            >
              ⇤<span className="[writing-mode:vertical-rl]">Preview</span>
            </button>
          )
        )}
      </div>

      {editing && (
        <GroupEditor
          group={editing}
          pool={pool}
          pages={pageMap}
          defaultLimitLabel={defaultLimitLabel}
          pageLabel={pageLabel}
          onChange={updateGroup}
          onRotate={rotatePage}
          onPreview={(list, index) => setPreview({ list, index })}
          onDelete={() => deleteGroup(editing.id)}
          onClose={() => !preview && setEditingId(null)}
        />
      )}

      {preview && (
        <PreviewModal
          list={preview.list.map((p) => pageMap.get(p.id) ?? p)}
          index={preview.index}
          sources={sourceMap}
          onIndex={(index) => setPreview((pv) => pv && { ...pv, index })}
          onClose={() => setPreview(null)}
          selection={previewSelection}
        />
      )}

      {aiOpen && (
        <AiDialog
          readStatus={{
            done: analysedCount + failedCount,
            total: pool.length,
            running: ocrState.kind === 'running' || ocrState.kind === 'loading',
            onRead: () => {
              setAnalyseRequested(true);
              ocr.resume();
            },
          }}
          modes={aiModes}
          defaultMode={aiDefaultMode(aiOpen.hint)}
          plan={aiPlan}
          hint={aiOpen.hint}
          getImage={aiImage}
          onDone={applyAi}
          onClose={() => setAiOpen(null)}
        />
      )}

      {aiSummary && !editing && (
        <AiSummary
          result={aiSummary.result}
          info={aiSummary.info}
          missing={aiSummary.missing}
          warnDays={warnDays}
          pageLabelOf={(id) => {
            const pg = pageMap.get(id);
            return pg ? pageLabel(pg) : '';
          }}
          groups={groups.filter((g) => aiSummary.groupIds.includes(g.id))}
          onOpenGroup={(id) => setEditingId(id)}
          onAcceptAll={() => {
            acceptAllAi();
            setAiSummary(null);
          }}
          onUndo={() => {
            setGroups(aiSummary.snapshot);
            setAiSummary(null);
          }}
          onRegroup={(hint) => {
            setAiSummary(null);
            setAiOpen({ hint });
          }}
          onClose={() => setAiSummary(null)}
        />
      )}

      {results && (
        <ResultsModal
          results={results}
          progress={progress}
          onClose={() => {
            setResults(null);
            setProgress(null);
          }}
        />
      )}
    </div>
  );
}

/** Small autosave indicator in the header. */
function SaveBadge({ status }: { status: StoreStatus }) {
  const map: Record<StoreStatus['kind'], { text: string; cls: string; title: string }> = {
    starting: { text: 'Loading…', cls: 'text-slate-400', title: 'Checking for saved work' },
    saving: { text: 'Saving…', cls: 'text-slate-500', title: 'Saving your work on this computer' },
    saved: { text: '✓ Saved', cls: 'text-emerald-700', title: `Work is saved on this computer for ${EXPIRY_DAYS} days` },
    partial: { text: '⚠ Partly saved', cls: 'text-amber-700', title: 'Some files could not be saved' },
    'other-tab': { text: '⚠ Not saving', cls: 'text-amber-700', title: 'Open in another tab' },
    unavailable: { text: '⚠ Autosave off', cls: 'text-amber-700', title: 'This window cannot save work' },
  };
  const m = map[status.kind];
  return (
    <span className={`text-xs font-medium ${m.cls}`} title={m.title} data-testid="save-status">
      {m.text}
    </span>
  );
}
