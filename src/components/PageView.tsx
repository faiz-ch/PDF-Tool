/*
 * Building blocks shared by the preview window and the hover preview, so both look and behave
 * the same: the page image (thumbnail first, then sharp), its badges, and the selection and
 * grouping controls.
 */
import { useEffect, useState } from 'react';
import { PRIORITY, isCancelled, previews } from '../lib/renderer';
import type { Group, PageItem, Source } from '../lib/types';

/** What a preview can do with the current selection. */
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
 * Loads the full-size image of a page (shared cache), and fetches the pages either side of it
 * ahead of time so moving to the next or previous page is instant.
 */
export function usePageImage(page: PageItem | undefined, sources: Map<string, Source>, list: PageItem[], index: number) {
  const src = page ? sources.get(page.sourceId) : undefined;
  const [url, setUrl] = useState<string | null>(() => (src && page ? previews.cached(src, page.pageIndex) : null));
  const [error, setError] = useState<string | null>(null);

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
    for (const j of [index + 1, index - 1, index + 2]) {
      const n = list[j];
      const ns = n && sources.get(n.sourceId);
      if (ns) previews.get(ns, n.pageIndex, PRIORITY.PREFETCH);
    }
    return () => {
      current = false;
      previews.release(src, page.pageIndex);
    };
  }, [page?.id, src, index, list, sources]); // eslint-disable-line react-hooks/exhaustive-deps

  return { url, error };
}

/** Page image with "In group" and "Selected" badges and a short confirmation message. */
export function PageImage({
  page,
  url,
  error,
  selected,
  groupNames,
  notice,
  onToggle,
  maxSideways,
}: {
  page: PageItem;
  url: string | null;
  error: string | null;
  selected: boolean;
  groupNames: string[];
  notice: string | null;
  onToggle: () => void;
  /** Size limit for a page rotated sideways, e.g. 'min(68vw, 94vw)'. */
  maxSideways: { h: string; w: string };
}) {
  const sideways = page.rotation % 180 !== 0;
  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-slate-100">
      {error && !url ? (
        <div className="max-w-lg px-4 text-center text-red-700">
          <div className="font-semibold">This page could not be displayed.</div>
          <div className="mt-1 text-sm">{error}</div>
        </div>
      ) : url || page.thumb ? (
        <>
          <img
            // Shows the thumbnail enlarged at once, then swaps to the sharp page when ready.
            src={url ?? page.thumb}
            alt="Page preview"
            data-sharp={url ? 'true' : 'false'}
            decoding="async"
            onClick={onToggle}
            title="Click to select or unselect"
            className={`cursor-pointer object-contain shadow-lg ${url ? '' : 'blur-[1px]'} ${
              selected ? 'outline outline-4 outline-offset-2 outline-blue-600' : ''
            }`}
            style={{
              transform: `rotate(${page.rotation}deg)`,
              height: url ? undefined : '100%',
              maxHeight: sideways ? maxSideways.h : '100%',
              maxWidth: sideways ? maxSideways.w : '100%',
            }}
          />
          {!url && (
            <div className="absolute bottom-3 rounded-full bg-slate-900/75 px-3 py-1 text-xs font-medium text-white">
              Loading full quality…
            </div>
          )}
        </>
      ) : (
        <div className="text-slate-500">Rendering…</div>
      )}
      {groupNames.length > 0 && (
        <div className="absolute left-3 top-3 max-w-[65%] truncate rounded-full bg-emerald-600 px-3 py-1 text-xs font-semibold text-white shadow">
          In group: {groupNames.join(', ')}
        </div>
      )}
      {selected && (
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
  );
}

/** Confirmation message that clears itself after a few seconds. */
export function useNotice() {
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 3500);
    return () => clearTimeout(t);
  }, [notice]);
  return [notice, setNotice] as const;
}

/** "Select page" toggle plus Create group / Add to group / Clear for the current selection. */
export function SelectionControls({
  page,
  selection,
  onNotice,
  naming,
  setNaming,
  compact,
}: {
  page: PageItem;
  selection: PreviewSelection;
  onNotice: (text: string) => void;
  naming: string | null;
  setNaming: (v: string | null) => void;
  compact?: boolean;
}) {
  const { selectedIds, groups } = selection;
  const isSelected = selectedIds.has(page.id);
  const count = selectedIds.size;

  const create = () => {
    const name = (naming ?? '').trim();
    if (!name || count === 0) return;
    const n = selection.onCreateGroup(name);
    setNaming(null);
    onNotice(`Group “${name}” created with ${n} page${n === 1 ? '' : 's'}. Select pages for the next group.`);
  };

  const addTo = (groupId: string) => {
    const g = groups.find((x) => x.id === groupId);
    if (!g) return;
    const n = selection.onAddToGroup(groupId);
    onNotice(n ? `Added ${n} page${n === 1 ? '' : 's'} to “${g.name}”.` : `Those pages are already in “${g.name}”.`);
  };

  return (
    <>
      <button
        onClick={() => selection.onToggle(page.id)}
        className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-semibold shadow-sm ${
          isSelected
            ? 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700'
            : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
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
        {!compact && (
          <kbd className="hidden rounded border border-current px-1 text-[10px] font-normal opacity-70 sm:inline">Space</kbd>
        )}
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
              className="input w-44 py-1"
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
    </>
  );
}

/** Space selects the page and the arrow keys move, unless the user is typing. */
export function usePreviewKeys(
  active: boolean,
  page: PageItem | undefined,
  index: number,
  count: number,
  onIndex: (i: number) => void,
  onToggle: (id: string) => void,
) {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA') return;
      if (e.key === 'ArrowRight' && index < count - 1) onIndex(index + 1);
      if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1);
      if (e.key === ' ' && page) {
        e.preventDefault();
        if (t.tagName === 'BUTTON') t.blur(); // so the key does not also press a focused button
        onToggle(page.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, index, count, onIndex, onToggle, page]);
}
