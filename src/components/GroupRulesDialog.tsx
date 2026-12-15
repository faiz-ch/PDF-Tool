import { useRef, useState } from 'react';
import { Modal } from './Modal';
import { DEFAULT_RULES, normaliseRules, saveRules, type GroupRule, type GroupRules } from '../lib/ai/rules';
import { downloadBlob } from '../lib/generate';

/**
 * Editing the HR group rules: the list of groups (name, what belongs in it, required, latest
 * certificate only, validity check, one group per designation), not-needed topics, and the expiry
 * warning period. Export / Import share the same rules with other computers.
 */
export default function GroupRulesDialog({ rules, onSave, onClose }: { rules: GroupRules; onSave: (r: GroupRules) => void; onClose: () => void }) {
  const [r, setR] = useState<GroupRules>(() => structuredClone(rules));
  const [excludedText, setExcludedText] = useState(rules.excluded.join('\n'));
  const [message, setMessage] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const setGroup = (i: number, patch: Partial<GroupRule>) =>
    setR((cur) => ({ ...cur, groups: cur.groups.map((g, j) => (j === i ? { ...g, ...patch } : g)) }));
  const move = (i: number, d: -1 | 1) =>
    setR((cur) => {
      const gs = [...cur.groups];
      const j = i + d;
      if (j < 0 || j >= gs.length) return cur;
      [gs[i], gs[j]] = [gs[j], gs[i]];
      return { ...cur, groups: gs };
    });

  const current = (): GroupRules =>
    normaliseRules({ ...r, excluded: excludedText.split('\n').map((x) => x.trim()).filter(Boolean) });

  const names = r.groups.map((g) => g.name.trim().toLowerCase());
  const duplicate = names.find((n, i) => n && names.indexOf(n) !== i);
  const emptyName = r.groups.some((g) => !g.name.trim());

  return (
    <Modal
      wide
      title="Group rules for AI grouping"
      onClose={onClose}
      footer={
        <>
          <button
            className="btn mr-auto"
            onClick={() => {
              if (!confirm('Replace these rules with the default HR rules?')) return;
              setR(structuredClone(DEFAULT_RULES));
              setExcludedText(DEFAULT_RULES.excluded.join('\n'));
            }}
          >
            Reset to defaults
          </button>
          <button className="btn" onClick={() => downloadBlob(new Blob([JSON.stringify(current(), null, 2)], { type: 'application/json' }), 'PDF Grouper rules.json')}>
            Export
          </button>
          <button className="btn" onClick={() => fileRef.current?.click()}>
            Import
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              try {
                const imported = normaliseRules(JSON.parse(await f.text()));
                setR(imported);
                setExcludedText(imported.excluded.join('\n'));
                setMessage(`Imported ${imported.groups.length} groups from “${f.name}”. Click Save to keep them.`);
              } catch (err) {
                setMessage(`Could not import: ${(err as Error).message}`);
              }
            }}
          />
          <button
            className="btn-primary"
            disabled={!!duplicate || emptyName}
            onClick={() => {
              const saved = current();
              saveRules(saved);
              onSave(saved);
            }}
          >
            Save rules
          </button>
        </>
      }
    >
      <div className="space-y-4 text-sm" data-testid="rules-dialog">
        <p className="text-slate-600">
          The AI uses these groups and names whenever pages match. Documents that fit none of them get their own groups (if allowed below). Rules are saved
          on this computer; use Export / Import to use the same rules on other computers.
        </p>
        {message && <div className="rounded-lg bg-blue-50 p-2 text-blue-900">{message}</div>}
        {duplicate && <div className="rounded-lg bg-red-50 p-2 text-red-800">Two groups have the same name: “{duplicate}”.</div>}
        {emptyName && <div className="rounded-lg bg-red-50 p-2 text-red-800">Every group needs a name.</div>}

        <div className="space-y-2">
          {r.groups.map((g, i) => (
            <div key={g.id} className="rounded-lg border border-slate-200 p-3" data-testid="rule-row">
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-6 text-right text-xs text-slate-400">{i + 1}.</span>
                <input
                  className="input min-w-0 flex-1 font-semibold"
                  value={g.name}
                  onChange={(e) => setGroup(i, { name: e.target.value })}
                  aria-label="Group name"
                  placeholder="Group name"
                />
                <button className="btn px-2 py-1" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up">
                  ↑
                </button>
                <button className="btn px-2 py-1" onClick={() => move(i, 1)} disabled={i === r.groups.length - 1} aria-label="Move down">
                  ↓
                </button>
                <button
                  className="btn-danger px-2 py-1"
                  onClick={() => setR((cur) => ({ ...cur, groups: cur.groups.filter((_, j) => j !== i) }))}
                  aria-label={`Remove ${g.name}`}
                >
                  ✕
                </button>
              </div>
              <textarea
                className="input mt-2 w-full text-xs"
                rows={2}
                value={g.description}
                onChange={(e) => setGroup(i, { description: e.target.value })}
                placeholder="What belongs in this group, in plain words (helps the AI tell similar documents apart)"
                aria-label="What belongs in this group"
              />
              <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-700">
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={g.required} onChange={(e) => setGroup(i, { required: e.target.checked })} /> Required (report if missing)
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={!!g.perDesignation} onChange={(e) => setGroup(i, { perDesignation: e.target.checked })} /> One group per
                  designation
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={!!g.latestOnly} onChange={(e) => setGroup(i, { latestOnly: e.target.checked })} /> Keep only the latest
                  certificate
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={!!g.checkValidity} onChange={(e) => setGroup(i, { checkValidity: e.target.checked })} /> Check validity
                  date
                </label>
              </div>
            </div>
          ))}
          <button
            className="btn"
            onClick={() =>
              setR((cur) => ({
                ...cur,
                groups: [...cur.groups, { id: `rule-${Date.now().toString(36)}`, name: '', description: '', required: false }],
              }))
            }
          >
            + Add group
          </button>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="font-semibold text-slate-800">Not needed (one topic per line)</span>
            <span className="block text-xs text-slate-500">Pages on these topics are left out of all groups and listed in the AI summary.</span>
            <textarea className="input mt-1 w-full" rows={4} value={excludedText} onChange={(e) => setExcludedText(e.target.value)} aria-label="Not needed topics" />
          </label>
          <div className="space-y-3">
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-0.5" checked={r.allowOther} onChange={(e) => setR({ ...r, allowOther: e.target.checked })} />
              <span>
                Allow other groups
                <span className="block text-xs text-slate-500">Documents not in the list get their own groups. If off, they go to “Unclassified”.</span>
              </span>
            </label>
            <label className="block">
              <span>Warn before a certificate expires (days)</span>
              <input
                type="number"
                min={1}
                max={365}
                className="input mt-1 w-24"
                value={r.expiryWarnDays}
                onChange={(e) => setR({ ...r, expiryWarnDays: Number(e.target.value) || 90 })}
                aria-label="Warning days"
              />
            </label>
          </div>
        </div>
      </div>
    </Modal>
  );
}
