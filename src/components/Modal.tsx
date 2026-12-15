import { useEffect, useRef, useState, type ReactNode } from 'react';
import { previews } from '../lib/renderer';
import type { PageItem, Source } from '../lib/types';
import { PageImage, SelectionControls, useNotice, usePageImage, usePreviewKeys, type PreviewSelection } from './PageView';

export type { PreviewSelection } from './PageView';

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
  const root = useRef<HTMLDivElement>(null);
  // With a window open on top of another, only the top one reacts to Esc.
  const isTop = () => {
    const all = document.querySelectorAll('[data-modal]');
    return all[all.length - 1] === root.current;
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && isTop() && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      ref={root}
      data-modal
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 sm:p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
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

/**
 * Large preview of one page, with next/previous navigation through a list of pages.
 * Pages can be selected while reading them (button, click on the page, or Space key) and grouped
 * from here; the window stays open so the next group can be built straight away.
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
  const { url, error } = usePageImage(page, sources, list, index);
  const [naming, setNaming] = useState<string | null>(null);
  const [notice, setNotice] = useNotice();

  // Drop queued full-size renders when the preview closes; finished pages stay cached.
  useEffect(() => () => previews.cancelPending(), []);
  usePreviewKeys(true, page, index, list.length, onIndex, selection.onToggle);

  if (!page) return null;
  const groupNames = selection.groups.filter((g) => g.pageIds.includes(page.id)).map((g) => g.name);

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
          <SelectionControls page={page} selection={selection} onNotice={setNotice} naming={naming} setNaming={setNaming} />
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
      <div className="h-[calc(100dvh-10rem)] sm:h-[68vh]">
        <PageImage
          page={page}
          url={url}
          error={error}
          selected={selection.selectedIds.has(page.id)}
          groupNames={groupNames}
          notice={notice}
          onToggle={() => selection.onToggle(page.id)}
          maxSideways={{ h: 'min(68vw, 94vw)', w: '68vh' }}
        />
      </div>
    </Modal>
  );
}
