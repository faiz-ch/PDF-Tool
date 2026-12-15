import { formatBytes } from '../lib/pdf';
import { resolveLimitBytes } from '../lib/generate';
import type { Group } from '../lib/types';

/**
 * Compact strip of groups above the pages: name, page count and size only.
 * Clicking a group opens its window for all details and changes (rename, preview, reorder,
 * add or remove pages, size limit, delete).
 */
export default function GroupsBar({
  groups,
  estimates,
  defaultLimitMb,
  selectedCount,
  onOpen,
  onAddSelected,
  onGenerate,
}: {
  groups: Group[];
  estimates: Record<string, { size: number }>;
  defaultLimitMb: number | null;
  selectedCount: number;
  onOpen: (groupId: string) => void;
  onAddSelected: (group: Group) => void;
  onGenerate: () => void;
}) {
  const ready = groups.filter((g) => g.pageIds.length > 0).length;
  const empty = groups.length - ready;

  return (
    <div className="flex shrink-0 items-center gap-2 border-b bg-white px-3 py-2 sm:px-5" data-testid="groups-bar">
      <div className="hidden shrink-0 text-sm sm:block">
        <div className="font-semibold text-slate-800">Groups ({groups.length})</div>
        {empty > 0 && <div className="text-[11px] text-amber-700">{empty} empty, skipped</div>}
      </div>

      <div className="flex min-w-0 flex-1 gap-2 overflow-x-auto py-0.5 [scrollbar-width:thin]">
        {groups.length === 0 && (
          <div className="flex items-center px-2 text-sm text-slate-400">
            <span className="sm:hidden">No groups yet</span>
            <span className="hidden sm:inline">Select pages, then “Create group”. Groups appear here.</span>
          </div>
        )}
        {groups.map((g) => {
          const est = estimates[g.id];
          const limit = resolveLimitBytes(g, defaultLimitMb);
          const over = est && limit != null && est.size > limit;
          const isEmpty = g.pageIds.length === 0;
          return (
            <div
              key={g.id}
              role="button"
              tabIndex={0}
              onClick={() => onOpen(g.id)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen(g.id))}
              title={`${g.name} — click for details and changes`}
              className={`group flex max-w-48 shrink-0 sm:max-w-60 cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-left shadow-sm hover:border-blue-400 hover:bg-blue-50 ${
                isEmpty ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-white'
              }`}
            >
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-slate-800">{g.name || 'Unnamed'}</div>
                <div className={`whitespace-nowrap text-[11px] ${isEmpty || over ? 'text-amber-700' : 'text-slate-500'}`}>
                  {isEmpty
                    ? 'empty'
                    : `${g.pageIds.length} page${g.pageIds.length === 1 ? '' : 's'}${est ? ` · ${formatBytes(est.size)}` : ''}${over ? ' · will compress' : ''}`}
                </div>
              </div>
              {selectedCount > 0 && (
                <button
                  className="shrink-0 rounded-md bg-blue-600 px-1.5 py-0.5 text-[11px] font-semibold text-white hover:bg-blue-700"
                  onClick={(e) => {
                    e.stopPropagation();
                    onAddSelected(g);
                  }}
                  title={`Add the ${selectedCount} selected page(s) to this group`}
                >
                  + {selectedCount}
                </button>
              )}
            </div>
          );
        })}
      </div>

      <button className="btn-primary shrink-0 py-2" disabled={ready === 0} onClick={onGenerate}>
        <span className="sm:hidden">Generate{ready ? ` (${ready})` : ''}</span>
        <span className="hidden sm:inline">
          Generate {ready || ''} PDF{ready === 1 ? '' : 's'}
        </span>
      </button>
    </div>
  );
}
