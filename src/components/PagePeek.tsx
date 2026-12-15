import { useState } from 'react';
import { nextRotation } from '../lib/pdf';
import type { PageItem, Source } from '../lib/types';
import { PageImage, SelectionControls, useNotice, usePageImage, usePreviewKeys, type PreviewSelection } from './PageView';

const GAP = 6; // small, so the mouse can move from the page onto the preview easily
const MARGIN = 8;
const HEADER_H = 40;
const FOOTER_H = 104; // room for the controls to wrap onto two lines
const MIN_W = 430;
const MAX_W = 620;

/**
 * Hover preview: opens beside a page when the mouse rests on it and works like the preview window
 * (select, create group, add to group, rotate, previous / next, Space and arrow keys).
 * Closing rules live in App: it stays while the mouse is on it, and once anything is selected
 * or it has been used, it stays until closed with ✕ or Esc.
 */
export default function PagePeek({
  list,
  index,
  sources,
  anchor,
  selection,
  label,
  sticky,
  onIndex,
  onClose,
  onExpand,
  onRotate,
  onInteract,
  onNamingChange,
  onMouseEnter,
  onMouseLeave,
}: {
  list: PageItem[];
  index: number;
  sources: Map<string, Source>;
  anchor: DOMRect;
  selection: PreviewSelection;
  label: (p: PageItem) => string;
  sticky: boolean;
  onIndex: (i: number) => void;
  onClose: () => void;
  onExpand: () => void;
  onRotate: (pageId: string, r: PageItem['rotation']) => void;
  onInteract: () => void;
  onNamingChange: (naming: boolean) => void;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}) {
  const page = list[index];
  const { url, error } = usePageImage(page, sources, list, index);
  const [naming, setNamingState] = useState<string | null>(null);
  const [notice, setNotice] = useNotice();
  const setNaming = (v: string | null) => {
    setNamingState(v);
    onNamingChange(v !== null);
  };
  usePreviewKeys(true, page, index, list.length, onIndex, (id) => {
    onInteract();
    selection.onToggle(id);
  });

  if (!page) return null;

  // Size and place it beside the page it belongs to, as large as the screen allows.
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const h = Math.min(vh - 2 * MARGIN, 820);
  const imgH = h - HEADER_H - FOOTER_H;
  const sideways = page.rotation % 180 !== 0;
  const aspect = sideways ? 1 / page.aspect : page.aspect;
  const spaceRight = vw - anchor.right - GAP - MARGIN;
  const spaceLeft = anchor.left - GAP - MARGIN;
  const wanted = Math.min(MAX_W, Math.max(MIN_W, imgH / aspect + 24));
  const w = Math.min(wanted, vw - 2 * MARGIN);
  const left =
    spaceRight >= w ? anchor.right + GAP : spaceLeft >= w ? anchor.left - GAP - w : Math.max(MARGIN, Math.min(vw - w - MARGIN, anchor.left));
  const top = Math.min(Math.max(MARGIN, anchor.top + anchor.height / 2 - h / 2), vh - h - MARGIN);

  const groupNames = selection.groups.filter((g) => g.pageIds.includes(page.id)).map((g) => g.name);

  return (
    <div
      data-testid="hover-preview"
      data-sticky={sticky ? 'true' : 'false'}
      className="fixed z-[45] flex flex-col overflow-hidden rounded-xl border border-slate-300 bg-white shadow-2xl"
      style={{ left, top, width: w, height: h }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onPointerDown={onInteract}
    >
      <div className="flex items-center gap-2 border-b px-3" style={{ height: HEADER_H }}>
        <div className="min-w-0 flex-1 truncate text-sm font-semibold">
          {label(page)}
          <span className="ml-2 font-normal text-slate-500">
            ({index + 1} of {list.length})
          </span>
        </div>
        {sticky && <span className="text-[11px] text-slate-400">Esc to close</span>}
        <button className="rounded-md px-2 py-1 text-slate-500 hover:bg-slate-100" onClick={onExpand} title="Open the full preview window" aria-label="Expand">
          ⤢
        </button>
        <button className="rounded-md px-2 py-1 text-slate-500 hover:bg-slate-100" onClick={onClose} title="Close" aria-label="Close preview">
          ✕
        </button>
      </div>

      <div className="min-h-0 flex-1">
        <PageImage
          page={page}
          url={url}
          error={error}
          selected={selection.selectedIds.has(page.id)}
          groupNames={groupNames}
          notice={notice}
          onToggle={() => {
            onInteract();
            selection.onToggle(page.id);
          }}
          maxSideways={{ h: `${w - 24}px`, w: `${imgH}px` }}
        />
      </div>

      <div className="flex flex-wrap content-center items-center gap-2 border-t px-3 py-2" style={{ minHeight: FOOTER_H }}>
        <SelectionControls page={page} selection={selection} onNotice={setNotice} naming={naming} setNaming={setNaming} compact />
        <div className="ml-auto flex gap-1.5">
          <button className="btn px-2" onClick={() => onRotate(page.id, nextRotation(page.rotation))} title="Rotate" aria-label="Rotate">
            ↻
          </button>
          <button disabled={index === 0} onClick={() => onIndex(index - 1)} className="btn px-2" aria-label="Previous page">
            ←
          </button>
          <button disabled={index === list.length - 1} onClick={() => onIndex(index + 1)} className="btn px-2" aria-label="Next page">
            →
          </button>
        </div>
      </div>
    </div>
  );
}
