import { Modal } from './Modal';
import { providerInfo, type ProviderId } from '../lib/ai/providers';
import type { AiRunResult } from '../lib/ai/grouping';
import type { Group } from '../lib/types';

const CONF = {
  high: { text: 'High', cls: 'bg-emerald-100 text-emerald-800' },
  medium: { text: 'Medium', cls: 'bg-sky-100 text-sky-800' },
  low: { text: 'Low — check', cls: 'bg-amber-100 text-amber-800' },
};

/** Shown after AI grouping: what was made, what needs checking, and what may be missing. */
export default function AiSummary({
  result,
  groups,
  info,
  onOpenGroup,
  onAcceptAll,
  onUndo,
  onRegroup,
  onClose,
}: {
  result: AiRunResult;
  groups: Group[]; // the AI groups now in the app
  info: { provider: ProviderId; model: string };
  onOpenGroup: (id: string) => void;
  onAcceptAll: () => void;
  onUndo: () => void;
  onRegroup: (hint: 'broader' | 'finer') => void;
  onClose: () => void;
}) {
  const unclassified = groups.find((g) => g.ai?.unclassified);
  const normal = groups.filter((g) => !g.ai?.unclassified);
  const low = normal.filter((g) => g.ai?.confidence === 'low');
  const placed = normal.reduce((n, g) => n + g.pageIds.length, 0);

  return (
    <Modal
      title="✨ AI grouping finished"
      onClose={onClose}
      footer={
        <>
          <button className="btn mr-auto" onClick={onUndo} title="Put the groups back as they were before AI grouping">
            ↶ Undo AI grouping
          </button>
          <button className="btn" onClick={onClose}>
            Review groups
          </button>
          <button className="btn-primary" onClick={onAcceptAll}>
            Accept all
          </button>
        </>
      }
    >
      <div className="space-y-4 text-sm" data-testid="ai-summary">
        <p className="text-slate-700">
          <strong>{normal.length} group{normal.length === 1 ? '' : 's'}</strong> with {placed} page{placed === 1 ? '' : 's'}
          {unclassified ? (
            <>
              , and <strong className="text-amber-700">{unclassified.pageIds.length} page{unclassified.pageIds.length === 1 ? '' : 's'}</strong> in “
              {unclassified.name}”
            </>
          ) : null}
          . They are marked <span className="rounded bg-violet-600 px-1 text-xs font-semibold text-white">AI</span> until you accept them; nothing is
          final until you generate the PDFs.
        </p>

        {result.people.length > 1 && (
          <p className="rounded-lg bg-sky-50 p-2 text-sky-900">
            Documents of <strong>{result.people.length} people</strong> were found ({result.people.join(', ')}); group names start with the person’s
            name.
          </p>
        )}

        {result.warnings.length > 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
            {result.warnings.includes('too-many') && <p>The AI made many very small groups.</p>}
            {result.warnings.includes('one-group') && <p>The AI put nearly everything into one group.</p>}
            <div className="mt-2 flex gap-2">
              <button className="btn py-1" onClick={() => onRegroup('broader')}>
                Regroup: fewer, broader groups
              </button>
              <button className="btn py-1" onClick={() => onRegroup('finer')}>
                Regroup: more specific groups
              </button>
            </div>
          </div>
        )}

        <ul className="divide-y rounded-lg border">
          {normal.map((g) => (
            <li key={g.id}>
              <button className="flex w-full items-center gap-3 p-2.5 text-left hover:bg-slate-50" onClick={() => onOpenGroup(g.id)}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{g.name}</span>
                  <span className="block truncate text-xs text-slate-500">{g.ai?.reason}</span>
                </span>
                <span className="shrink-0 text-xs text-slate-500">
                  {g.pageIds.length} page{g.pageIds.length === 1 ? '' : 's'}
                </span>
                {g.ai && <span className={`shrink-0 rounded px-1.5 py-0.5 text-xs font-medium ${CONF[g.ai.confidence].cls}`}>{CONF[g.ai.confidence].text}</span>}
              </button>
            </li>
          ))}
          {unclassified && (
            <li>
              <button className="flex w-full items-center gap-3 bg-amber-50 p-2.5 text-left hover:bg-amber-100" onClick={() => onOpenGroup(unclassified.id)}>
                <span className="min-w-0 flex-1 font-medium text-amber-900">{unclassified.name}</span>
                <span className="text-xs text-amber-800">
                  {unclassified.pageIds.length} page{unclassified.pageIds.length === 1 ? '' : 's'}
                </span>
              </button>
            </li>
          )}
        </ul>
        {low.length > 0 && <p className="text-amber-800">⚠ {low.length} group{low.length === 1 ? ' has' : 's have'} low confidence: please check them first.</p>}

        {result.missing.length > 0 && (
          <div className="rounded-lg border border-slate-200 p-3" data-testid="ai-missing">
            <h4 className="font-semibold text-slate-800">Possibly missing documents</h4>
            <p className="mb-2 text-xs text-slate-500">AI suggestions of documents usually found in such a file that were not seen. Please verify.</p>
            <ul className="space-y-1">
              {result.missing.map((m) => (
                <li key={m} className="flex items-center gap-2">
                  <span className="text-red-600">✗</span> {m}
                </li>
              ))}
            </ul>
          </div>
        )}

        <p className="text-xs text-slate-500">
          {providerInfo(info.provider).name} · {info.model}
          {result.inputTokens ? ` · ${(result.inputTokens + result.outputTokens).toLocaleString('en-US')} tokens used` : ''}
          {result.imagesSent ? ` · ${result.imagesSent} image${result.imagesSent === 1 ? '' : 's'} sent` : ''}
          {result.textOnly ? ' · this model does not accept images, so hard-to-read pages were described by their text only' : ''}
        </p>
      </div>
    </Modal>
  );
}
