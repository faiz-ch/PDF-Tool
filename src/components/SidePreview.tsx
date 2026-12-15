import { useState } from 'react';
import { nextRotation } from '../lib/pdf';
import type { PageAnalysis, PageItem, Source } from '../lib/types';
import { FLAG_INFO, flagKinds, flagText, type PageFlags } from './AnalysisBar';
import { PageImage, SelectionControls, useNotice, usePageImage, type PreviewSelection } from './PageView';

/**
 * Preview panel docked at the right. It shows the page the mouse last rested on and keeps showing
 * it when the mouse moves away, so it never covers the pages and never closes by itself.
 * The lock keeps one page in view while the mouse moves over others.
 */
export default function SidePreview({
  list,
  index,
  sources,
  selection,
  label,
  locked,
  onLock,
  onIndex,
  onExpand,
  onRotate,
  onCollapse,
  onNamingChange,
  analysis,
  flags,
  analysing,
}: {
  list: PageItem[];
  index: number; // -1 when nothing has been pointed at yet
  sources: Map<string, Source>;
  selection: PreviewSelection;
  label: (p: PageItem) => string;
  locked: boolean;
  onLock: (v: boolean) => void;
  onIndex: (i: number) => void;
  onExpand: () => void;
  onRotate: (pageId: string, r: PageItem['rotation']) => void;
  onCollapse: () => void;
  onNamingChange: (naming: boolean) => void;
  analysis?: PageAnalysis;
  flags?: PageFlags;
  analysing?: boolean;
}) {
  const page = index >= 0 ? list[index] : undefined;
  const { url, error } = usePageImage(page, sources, list, index);
  const [naming, setNamingState] = useState<string | null>(null);
  const [notice, setNotice] = useNotice();
  const [showText, setShowText] = useState(false);
  const setNaming = (v: string | null) => {
    setNamingState(v);
    onNamingChange(v !== null);
  };

  const groupNames = page ? selection.groups.filter((g) => g.pageIds.includes(page.id)).map((g) => g.name) : [];

  return (
    <aside className="flex min-h-0 w-[clamp(360px,34vw,600px)] shrink-0 flex-col border-l bg-white" data-testid="side-preview">
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-b px-3">
        <div className="min-w-0 flex-1 truncate text-sm font-semibold">
          {page ? (
            <>
              {label(page)}
              <span className="ml-2 font-normal text-slate-500">
                ({index + 1} of {list.length})
              </span>
            </>
          ) : (
            'Preview'
          )}
        </div>
        {page && (
          <>
            <button
              className={`rounded-md px-2 py-1 text-sm ${locked ? 'bg-amber-100 text-amber-800' : 'text-slate-500 hover:bg-slate-100'}`}
              onClick={() => onLock(!locked)}
              aria-pressed={locked}
              title={locked ? 'Unlock: follow the mouse again' : 'Lock: keep this page while the mouse moves'}
            >
              {locked ? '🔒 Locked' : '🔓'}
            </button>
            <button className="rounded-md px-2 py-1 text-slate-500 hover:bg-slate-100" onClick={onExpand} title="Open the full preview window" aria-label="Expand">
              ⤢
            </button>
          </>
        )}
        <button className="rounded-md px-2 py-1 text-slate-500 hover:bg-slate-100" onClick={onCollapse} title="Hide the preview panel" aria-label="Hide preview">
          ⇥
        </button>
      </div>

      {page ? (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b bg-slate-50 px-3 py-1.5 text-xs text-slate-600" data-testid="page-info">
            {analysis ? (
              <>
                <span title="How confident the text reader is">
                  Text: {analysis.words} word{analysis.words === 1 ? '' : 's'} · {analysis.conf}% sure
                </span>
                {flags &&
                  flagKinds(flags).map((k) => (
                    <span key={k} className={`rounded px-1.5 py-0.5 font-medium text-white ${FLAG_INFO[k].cls}`} title={flagText(k, flags)}>
                      {FLAG_INFO[k].icon} {k === 'duplicate' ? `duplicate of ${flags.duplicateOf?.join(', ')}` : FLAG_INFO[k].label}
                    </span>
                  ))}
                <button className="ml-auto font-medium text-blue-700 hover:underline" onClick={() => setShowText((v) => !v)}>
                  {showText ? 'Show page' : 'Show text'}
                </button>
              </>
            ) : (
              <span className="text-slate-400">{analysing ? 'Text not read yet…' : 'Text not read'}</span>
            )}
          </div>
          <div className="min-h-0 flex-1 p-2">
            {showText && analysis ? (
              <pre className="h-full overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-3 font-sans text-xs leading-relaxed text-slate-800" data-testid="page-text">
                {analysis.text || '(no text found)'}
              </pre>
            ) : (
            <PageImage
              page={page}
              url={url}
              error={error}
              selected={selection.selectedIds.has(page.id)}
              groupNames={groupNames}
              notice={notice}
              onToggle={() => selection.onToggle(page.id)}
              maxSideways={{ h: 'calc(clamp(360px,34vw,600px) - 2rem)', w: 'calc(100dvh - 18rem)' }}
            />
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t px-3 py-2.5">
            <SelectionControls page={page} selection={selection} onNotice={setNotice} naming={naming} setNaming={setNaming} />
            <div className="ml-auto flex gap-1.5">
              <button className="btn px-2" onClick={() => onRotate(page.id, nextRotation(page.rotation))} title="Rotate" aria-label="Rotate">
                ↻
              </button>
              <button disabled={index === 0} onClick={() => onIndex(index - 1)} className="btn px-2" aria-label="Previous page" title="Previous (←)">
                ←
              </button>
              <button disabled={index === list.length - 1} onClick={() => onIndex(index + 1)} className="btn px-2" aria-label="Next page" title="Next (→)">
                →
              </button>
            </div>
          </div>
          <div className="shrink-0 border-t bg-slate-50 px-3 py-1.5 text-[11px] text-slate-500">
            Space selects this page · ← → move · click a page on the left to select it
          </div>
        </>
      ) : (
        <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-slate-400">
          {list.length ? 'Rest the mouse on a page to preview it here.' : 'Add PDFs or images, then rest the mouse on a page to preview it here.'}
        </div>
      )}
    </aside>
  );
}
