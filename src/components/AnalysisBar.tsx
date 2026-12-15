import { useEffect, useRef, useState } from 'react';
import type { OcrState } from '../lib/ocr';

export type FlagKind = 'rotated' | 'duplicate' | 'blank' | 'dark' | 'hard';

export interface PageFlags {
  rotated?: boolean;
  duplicateOf?: string[]; // labels of the other pages in its duplicate set
  blank?: boolean;
  dark?: boolean;
  hard?: boolean;
}

export const FLAG_INFO: Record<FlagKind, { icon: string; label: string; help: string; cls: string }> = {
  rotated: {
    icon: '↻',
    label: 'turned upright',
    help: 'Sideways or upside down; turned upright automatically',
    cls: 'bg-sky-600',
  },
  duplicate: {
    icon: '⧉',
    label: 'possible duplicates',
    help: 'Its text largely matches another page: the same document scanned twice, or another copy',
    cls: 'bg-violet-600',
  },
  blank: { icon: '▢', label: 'blank', help: 'Blank page', cls: 'bg-slate-500' },
  dark: { icon: '◐', label: 'very dark', help: 'Very dark scan, hard to read', cls: 'bg-slate-800' },
  hard: {
    icon: '✎',
    label: 'hard to read',
    help: 'Little readable text: handwriting, a poor scan, a photo, or not in English',
    cls: 'bg-amber-600',
  },
};

export const flagKinds = (f: PageFlags | undefined): FlagKind[] => {
  if (!f) return [];
  const out: FlagKind[] = [];
  if (f.rotated) out.push('rotated');
  if (f.duplicateOf?.length) out.push('duplicate');
  if (f.blank) out.push('blank');
  if (f.dark) out.push('dark');
  if (f.hard) out.push('hard');
  return out;
};

export function flagText(k: FlagKind, f: PageFlags) {
  if (k === 'duplicate' && f.duplicateOf?.length) return `Possible duplicate of ${f.duplicateOf.join(', ')}`;
  return FLAG_INFO[k].help;
}

/** Small icons in the corner of a page card. */
export function FlagIcons({ flags }: { flags?: PageFlags }) {
  const kinds = flagKinds(flags);
  if (!kinds.length || !flags) return null;
  return (
    <div className="pointer-events-auto absolute bottom-8 left-1.5 flex gap-1" data-testid="page-flags">
      {kinds.map((k) => (
        <span
          key={k}
          title={flagText(k, flags)}
          className={`flex h-5 min-w-5 items-center justify-center rounded px-1 text-[11px] font-bold text-white shadow ${FLAG_INFO[k].cls}`}
        >
          {FLAG_INFO[k].icon}
        </span>
      ))}
    </div>
  );
}

/**
 * Progress of reading the pages' text, and counts of what was found. Each count filters the
 * page list to those pages; clicking it again shows all pages.
 */
export default function AnalysisBar({
  state,
  done,
  total,
  failed,
  counts,
  filter,
  onFilter,
  autoAnalyse,
  onAutoAnalyse,
  urdu,
  onUrdu,
  onStart,
  onPause,
  onResume,
  onRetry,
}: {
  state: OcrState;
  done: number;
  total: number;
  failed: number;
  counts: Record<FlagKind, number>;
  filter: FlagKind | null;
  onFilter: (f: FlagKind | null) => void;
  autoAnalyse: boolean;
  onAutoAnalyse: (v: boolean) => void;
  urdu: boolean;
  onUrdu: (v: boolean) => void;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onRetry: () => void;
}) {
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => !menuRef.current?.contains(e.target as Node) && setMenu(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menu]);

  if (total === 0) return null;
  const remaining = total - done - failed;
  const finished = remaining <= 0;
  const pct = total ? Math.round(((done + failed) / total) * 100) : 0;

  let status: React.ReactNode;
  if (state.kind === 'error')
    status = (
      <span className="text-red-700">
        ⚠ {state.message}{' '}
        <button className="underline" onClick={onRetry}>
          Try again
        </button>
      </span>
    );
  else if (finished)
    status = (
      <span className="text-emerald-700">
        ✓ Text read on {done} page{done === 1 ? '' : 's'}
        {failed > 0 && <span className="text-amber-700"> · {failed} could not be read</span>}
      </span>
    );
  else if (state.kind === 'paused')
    status = (
      <span className="text-slate-600">
        Paused at {done} of {total}{' '}
        <button className="btn ml-1 py-0.5" onClick={onResume}>
          ▶ Resume
        </button>
      </span>
    );
  else if (!autoAnalyse && state.kind === 'idle' && done === 0)
    status = (
      <button className="btn py-0.5" onClick={onStart}>
        Read text of {total} pages
      </button>
    );
  else if (state.kind === 'idle' && !autoAnalyse)
    status = (
      <button className="btn py-0.5" onClick={onStart}>
        Read remaining {remaining} pages
      </button>
    );
  else
    status = (
      <span className="flex items-center gap-2 text-blue-800">
        <span className="animate-pulse">{state.kind === 'loading' ? 'Starting text reader…' : `Reading text… ${done} of ${total}`}</span>
        <span className="h-1.5 w-24 overflow-hidden rounded-full bg-blue-100">
          <span className="block h-full bg-blue-600 transition-all" style={{ width: `${pct}%` }} />
        </span>
        <button className="btn py-0.5" onClick={onPause} title="Pause reading">
          ⏸ Pause
        </button>
      </span>
    );

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm" data-testid="analysis-bar">
      <span className="font-medium text-slate-700">Page check:</span>
      {status}
      <div className="flex flex-wrap gap-1.5">
        {(Object.keys(FLAG_INFO) as FlagKind[]).map((k) =>
          counts[k] ? (
            <button
              key={k}
              onClick={() => onFilter(filter === k ? null : k)}
              title={`${FLAG_INFO[k].help}. Click to show only these pages.`}
              className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${
                filter === k ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span className={`flex h-4 min-w-4 items-center justify-center rounded px-0.5 text-[10px] text-white ${FLAG_INFO[k].cls}`}>
                {FLAG_INFO[k].icon}
              </span>
              {counts[k]} {FLAG_INFO[k].label}
            </button>
          ) : null,
        )}
      </div>
      {filter && (
        <button className="text-xs font-medium text-blue-700 underline" onClick={() => onFilter(null)}>
          Show all pages
        </button>
      )}
      <div className="relative ml-auto" ref={menuRef}>
        <button className="rounded-md px-2 py-0.5 text-slate-500 hover:bg-slate-100" onClick={() => setMenu((m) => !m)} aria-label="Page check settings" title="Settings">
          ⚙
        </button>
        {menu && (
          <div className="absolute right-0 top-8 z-30 w-72 space-y-3 rounded-lg border bg-white p-3 text-sm shadow-xl">
            <label className="flex cursor-pointer items-start gap-2">
              <input type="checkbox" className="mt-0.5 h-4 w-4 accent-blue-700" checked={autoAnalyse} onChange={(e) => onAutoAnalyse(e.target.checked)} />
              <span>
                Read pages automatically after adding them
                <span className="block text-xs text-slate-500">Text is read on this computer; nothing is uploaded.</span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2">
              <input type="checkbox" className="mt-0.5 h-4 w-4 accent-blue-700" checked={urdu} onChange={(e) => onUrdu(e.target.checked)} />
              <span>
                Also read Urdu
                <span className="block text-xs text-slate-500">Slower. Changing this reads all pages again.</span>
              </span>
            </label>
          </div>
        )}
      </div>
    </div>
  );
}
