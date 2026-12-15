import { useEffect, useState } from 'react';
import { PRIORITY, isCancelled, previews } from '../lib/renderer';
import type { PageItem, Source } from '../lib/types';

const GAP = 14;
const MARGIN = 8;

/**
 * Large preview shown beside a page while the mouse rests on it.
 * It never takes the mouse (pointer-events: none), so clicking and selecting work as usual.
 * The page appears at once from its thumbnail and sharpens when the full-size page is drawn.
 * Full-size pages are shared with the preview window, so opening it afterwards is instant.
 */
export default function HoverPreview({
  page,
  source,
  rect,
  label,
  groupNames,
  selected,
}: {
  page: PageItem;
  source: Source;
  rect: DOMRect;
  label: string;
  groupNames: string[];
  selected: boolean;
}) {
  const [url, setUrl] = useState<string | null>(() => previews.cached(source, page.pageIndex));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    setUrl(previews.cached(source, page.pageIndex));
    setFailed(false);
    previews.focus(source, page.pageIndex);
    previews
      .get(source, page.pageIndex, PRIORITY.PREVIEW)
      .then((u) => current && setUrl(u))
      .catch((e) => current && !isCancelled(e) && setFailed(true));
    return () => {
      current = false;
      previews.release(source, page.pageIndex);
    };
  }, [source, page.pageIndex]);

  // Size: as large as fits, keeping the page's proportions (swapped when rotated sideways).
  const sideways = page.rotation % 180 !== 0;
  const aspect = sideways ? 1 / page.aspect : page.aspect;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const spaceRight = vw - rect.right - GAP - MARGIN;
  const spaceLeft = rect.left - GAP - MARGIN;
  const maxW = Math.min(520, Math.max(spaceRight, spaceLeft, 240));
  const barH = 30;
  let w = maxW;
  let h = w * aspect + barH;
  const maxH = vh - 2 * MARGIN;
  if (h > maxH) {
    h = maxH;
    w = (h - barH) / aspect;
  }
  const left =
    spaceRight >= w ? rect.right + GAP : spaceLeft >= w ? rect.left - GAP - w : Math.max(MARGIN, (vw - w) / 2);
  const top = Math.min(Math.max(MARGIN, rect.top + rect.height / 2 - h / 2), vh - h - MARGIN);
  const imgBox = { w, h: h - barH };

  const src = url ?? page.thumb;
  return (
    <div
      className="pointer-events-none fixed z-[45] overflow-hidden rounded-xl border border-slate-300 bg-white shadow-2xl"
      style={{ left, top, width: w, height: h }}
      role="presentation"
      data-testid="hover-preview"
    >
      <div className="flex items-center justify-center bg-slate-100" style={{ height: imgBox.h }}>
        {src ? (
          <img
            src={src}
            alt=""
            data-sharp={url ? 'true' : 'false'}
            decoding="async"
            className={url ? '' : 'blur-[1px]'}
            style={{
              transform: `rotate(${page.rotation}deg)`,
              // Before rotation the image box is the page's own shape.
              width: sideways ? imgBox.h : imgBox.w,
              height: sideways ? imgBox.w : imgBox.h,
              objectFit: 'contain',
            }}
          />
        ) : (
          <span className="text-sm text-slate-500">{failed ? 'Preview unavailable' : 'Rendering…'}</span>
        )}
      </div>
      <div className="flex h-[30px] items-center gap-2 border-t px-2.5 text-xs text-slate-600">
        <span className="truncate font-medium">{label}</span>
        {selected && <span className="rounded bg-blue-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">Selected</span>}
        {groupNames.length > 0 && (
          <span className="ml-auto truncate text-emerald-700" title={groupNames.join(', ')}>
            In: {groupNames.join(', ')}
          </span>
        )}
        {!url && src && !failed && <span className="ml-auto shrink-0 text-slate-400">sharpening…</span>}
      </div>
    </div>
  );
}
