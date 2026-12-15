import { useEffect, useState, type ReactNode } from 'react';
import { PRIORITY, isCancelled, previews } from '../lib/renderer';
import type { Group, PageItem, Source } from '../lib/types';

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 sm:p-4" onMouseDown={onClose}>
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className={`flex h-[100dvh] w-full flex-col bg-white shadow-2xl sm:h-auto sm:max-h-[92vh] sm:rounded-xl ${wide ? 'sm:max-w-6xl' : 'sm:max-w-3xl'}`}
      >
        <div className="flex items-center justify-between gap-3 border-b px-3 py-2.5 sm:px-5 sm:py-3">
          <div className="min-w-0 flex-1 font-semibold">{title}</div>
          <button onClick={onClose} className="rounded-md px-2 py-1 text-slate-500 hover:bg-slate-100" aria-label="Close">
            ✕
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-5">{children}</div>
        {footer && (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:px-5 sm:py-3">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

/** What the preview window can do with the current selection. */
export interface PreviewSelection {
  selectedIds: Set<string>;
  groups: Group[];
  onToggle: (pageId: string) => void;
  onClear: () => void;
  /** Creates a group from the selection; returns the number of pages put in it. */
  onCreateGroup: (name: string) => number;
  /** Adds the selection to a group; returns the number of pages added. */
  onAddToGroup: (groupId: string) => number;
  suggestName: () => string;
}

/**
 * Large preview of one page, with next/previous navigation through a list of pages.
 * Pages can be selected while reading them (button or Space key) and grouped from here;
 * the window stays open so the next group can be built straight away.
 */
export function PreviewModal({
  list,
  index,
  sources,
  onIndex,
  onClose,
  selection,
}: {
  list: PageItem[];
  index: number;
  sources: Map<string, Source>;
  onIndex: (i: number) => void;
  onClose: () => void;
  selection: PreviewSelection;
}) {
  const page = list[index];
  const src = page ? sources.get(page.sourceId) : undefined;
  const [url, setUrl] = useState<string | null>(() => (src && page ? previews.cached(src, page.pageIndex) : null));
  const [error, setError] = useState<string | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const { selectedIds, groups, onToggle } = selection;
  const isSelected = page ? selectedIds.has(page.id) : false;
  const count = selectedIds.size;
  const inGroups = page ? groups.filter((g) => g.pageIds.includes(page.id)).map((g) => g.name) : [];

  // Drop queued full-size renders when the preview closes; finished pages stay cached.
  useEffect(() => () => previews.cancelPending(), []);

  useEffect(() => {
    if (!page || !src) return;
    let current = true;
    setError(null);
    setUrl(previews.cached(src, page.pageIndex));
    previews.focus(src, page.pageIndex);
    previews
      .get(src, page.pageIndex, PRIORITY.PREVIEW)
      .then((u) => current && setUrl(u))
      .catch((e) => current && !isCancelled(e) && setError(String((e as Error).message || e)));
    // Fetch the neighbours ahead of time, so Next / Previous open instantly.
    for (const j of [index + 1, index - 1, index + 2]) {
      const n = list[j];
      const ns = n && sources.get(n.sourceId);
      if (ns) previews.get(ns, n.pageIndex, PRIORITY.PREFETCH);
    }
    return () => {
      current = false;
    };
  }, [page, src, index, list, sources]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 3500);
    return () => clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA') return;
      if (e.key === 'ArrowRight' && index < list.length - 1) onIndex(index + 1);
      if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1);
      if (e.key === ' ' && page) {
        e.preventDefault();
        if (t.tagName === 'BUTTON') t.blur(); // so the key does not also press a focused button
        onToggle(page.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, list.length, onIndex, onToggle, page]);

  if (!page) return null;
  const sideways = page.rotation % 180 !== 0;

  const create = () => {
    const name = (naming ?? '').trim();
    if (!name || count === 0) return;
    const n = selection.onCreateGroup(name);
    setNaming(null);
    setNotice(`Group “${name}” created with ${n} page${n === 1 ? '' : 's'}. Select pages for the next group.`);
  };

  const addTo = (groupId: string) => {
    const g = groups.find((x) => x.id === groupId);
    if (!g) return;
    const n = selection.onAddToGroup(groupId);
    setNotice(n ? `Added ${n} page${n === 1 ? '' : 's'} to “${g.name}”.` : `Those pages are already in “${g.name}”.`);
  };

  return (
    <Modal
      wide
      onClose={onClose}
      title={
        <span className="truncate">
          {page.sourceName} · page {page.pageIndex + 1}
          <span className="ml-2 text-sm font-normal text-slate-500">
            ({index + 1} of {list.length})
          </span>
        </span>
      }
      footer={
        <div className="flex w-full flex-wrap items-center gap-2">
          <button
            onClick={() => onToggle(page.id)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-semibold shadow-sm ${
              isSelected ? 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700' : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
            }`}
            aria-pressed={isSelected}
            title="Space bar"
          >
            <span
              className={`flex h-4 w-4 items-center justify-center rounded border text-[11px] ${
                isSelected ? 'border-white bg-white text-blue-700' : 'border-slate-400'
              }`}
            >
              {isSelected ? '✓' : ''}
            </span>
            {isSelected ? 'Selected' : 'Select page'}
            <kbd className="hidden rounded border border-current px-1 text-[10px] font-normal opacity-70 sm:inline">Space</kbd>
          </button>

          {count > 0 &&
            (naming === null ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-100 px-2 py-1">
                <span className="text-sm font-semibold text-slate-700">{count} selected</span>
                <button className="btn-primary py-1" onClick={() => setNaming(selection.suggestName())}>
                  Create group
                </button>
                {groups.length > 0 && (
                  <select
                    className="input max-w-44 py-1"
                    value=""
                    onChange={(e) => e.target.value && addTo(e.target.value)}
                    aria-label="Add selected pages to a group"
                  >
                    <option value="">Add to group…</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name || 'Unnamed'} ({g.pageIds.length})
                      </option>
                    ))}
                  </select>
                )}
                <button className="text-sm text-slate-500 hover:text-slate-800" onClick={selection.onClear}>
                  Clear
                </button>
              </div>
            ) : (
              <form
                className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-100 px-2 py-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  create();
                }}
              >
                <input
                  autoFocus
                  onFocus={(e) => e.target.select()}
                  className="input w-48 py-1"
                  value={naming}
                  onChange={(e) => setNaming(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setNaming(null);
                    }
                  }}
                  placeholder="Group name"
                  aria-label="New group name"
                />
                <button type="submit" className="btn-primary py-1" disabled={!naming.trim()}>
                  Save group
                </button>
                <button type="button" className="text-sm text-slate-500 hover:text-slate-800" onClick={() => setNaming(null)}>
                  Cancel
                </button>
              </form>
            ))}

          <div className="ml-auto flex gap-2">
            <button disabled={index === 0} onClick={() => onIndex(index - 1)} className="btn">
              ← <span className="hidden sm:inline">Previous</span>
            </button>
            <button disabled={index === list.length - 1} onClick={() => onIndex(index + 1)} className="btn">
              <span className="hidden sm:inline">Next</span> →
            </button>
          </div>
        </div>
      }
    >
      <div className="relative flex h-[calc(100dvh-10rem)] items-center justify-center overflow-hidden bg-slate-100 sm:h-[68vh]">
        {error && !url ? (
          <div className="max-w-lg text-center text-red-700">
            <div className="font-semibold">This page could not be displayed.</div>
            <div className="mt-1 text-sm">{error}</div>
          </div>
        ) : url || page.thumb ? (
          <div className="relative flex h-full w-full items-center justify-center">
            <img
              // Shows the thumbnail enlarged at once, then swaps to the sharp page when ready.
              src={url ?? page.thumb}
              alt="Page preview"
              data-sharp={url ? 'true' : 'false'}
              decoding="async"
              onClick={() => onToggle(page.id)}
              className={`cursor-pointer object-contain shadow-lg ${url ? '' : 'blur-[1px]'} ${
                isSelected ? 'outline outline-4 outline-offset-2 outline-blue-600' : ''
              }`}
              style={{
                transform: `rotate(${page.rotation}deg)`,
                height: url ? undefined : '100%',
                maxHeight: sideways ? 'min(68vw, 94vw)' : '100%',
                maxWidth: sideways ? '68vh' : '100%',
              }}
            />
            {!url && (
              <div className="absolute bottom-3 rounded-full bg-slate-900/75 px-3 py-1 text-xs font-medium text-white">
                Loading full quality…
              </div>
            )}
          </div>
        ) : (
          <div className="text-slate-500">Rendering…</div>
        )}
        {inGroups.length > 0 && (
          <div className="absolute left-3 top-3 max-w-[70%] truncate rounded-full bg-emerald-600 px-3 py-1 text-xs font-semibold text-white shadow">
            In group: {inGroups.join(', ')}
          </div>
        )}
        {isSelected && (
          <div className="absolute right-3 top-3 rounded-full bg-blue-600 px-3 py-1 text-xs font-semibold text-white shadow">
            ✓ Selected
          </div>
        )}
        {notice && (
          <div
            role="status"
            className="absolute inset-x-0 bottom-3 mx-auto w-fit max-w-[90%] rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white shadow-lg"
          >
            {notice}
          </div>
        )}
      </div>
    </Modal>
  );
}
