import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from './Modal';
import { AiError, PROVIDERS, listModels, pickDefaultModel, providerInfo, type ModelInfo, type ProviderId } from '../lib/ai/providers';
import { CONFIRM_ABOVE_TOKENS, estimate, runGrouping, type AiPage, type AiRunResult, type RegroupHint } from '../lib/ai/grouping';
import { forgetKey, loadKey, loadSettings, maskKey, saveKey, saveSettings, type AiSettings } from '../lib/ai/settings';
import { loadRules, saveRules, type GroupRules } from '../lib/ai/rules';
import GroupRulesDialog from './GroupRulesDialog';

export type AiMode = 'ungrouped' | 'redo' | 'all';

export interface AiPlan {
  pages: AiPage[];
  existingGroups: string[];
}

const ACK = 'pdf-grouper.ai-privacy-ack';

function readAck(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(ACK) ?? '{}');
  } catch {
    return {};
  }
}

/**
 * AI Grouping window: provider, key and model; what to group and how; size of the request and
 * what is sent; then progress. The result is handed to onDone; nothing changes before that.
 */
export default function AiDialog({
  readStatus,
  modes,
  defaultMode,
  plan,
  hint,
  getImage,
  onDone,
  onClose,
}: {
  readStatus: { done: number; total: number; running: boolean; onRead: () => void };
  modes: { id: AiMode; label: string; help: string }[];
  defaultMode: AiMode;
  plan: (mode: AiMode) => AiPlan;
  hint: RegroupHint;
  getImage: (page: AiPage) => Promise<{ mime: string; base64: string }>;
  onDone: (r: AiRunResult, mode: AiMode, info: { provider: ProviderId; model: string; rules: GroupRules | null }) => void;
  onClose: () => void;
}) {
  const [settings, setSettings] = useState<AiSettings>(loadSettings);
  const provider = settings.provider;
  const info = providerInfo(provider);
  const [key, setKey] = useState(() => loadKey(settings.provider));
  const [showKey, setShowKey] = useState(false);
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [mode, setMode] = useState<AiMode>(defaultMode);
  const [ack, setAck] = useState(() => !!readAck()[provider]);
  const [bigOk, setBigOk] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const [rules, setRules] = useState<GroupRules>(loadRules);
  const [editRules, setEditRules] = useState(false);
  const activeRules = rules.enabled ? rules : null;

  const update = (patch: Partial<AiSettings>) =>
    setSettings((s) => {
      const n = { ...s, ...patch };
      saveSettings(n);
      return n;
    });

  // Switching provider: load its saved key and reset its model list.
  useEffect(() => {
    setKey(loadKey(provider));
    setModels(null);
    setModelsError(null);
    setAck(!!readAck()[provider]);
  }, [provider]);

  // Load the model list once a key is entered (this also checks the key).
  useEffect(() => {
    if (key.trim().length < 12) return;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setLoadingModels(true);
      setModelsError(null);
      try {
        const list = await listModels(provider, key.trim(), ctrl.signal);
        setModels(list);
        const current = settings.models[provider];
        if (!current || !list.some((m) => m.id === current)) {
          const pick = pickDefaultModel(provider, list);
          if (pick) update({ models: { ...settings.models, [provider]: pick } });
        }
        if (!list.length) setModelsError('No suitable models were found for this key.');
      } catch (e) {
        if ((e as AiError).kind !== 'cancelled') {
          setModels(null);
          setModelsError((e as Error).message);
        }
      } finally {
        setLoadingModels(false);
      }
    }, 500);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, key]);

  const model = settings.models[provider] ?? '';
  const p = useMemo(() => plan(mode), [plan, mode]);
  const est = useMemo(
    () => estimate(p.pages, { provider, sendImages: settings.sendImages, existingGroups: p.existingGroups, rules: activeRules }),
    [p, provider, settings.sendImages, activeRules],
  );
  const big = est.inputTokens > CONFIRM_ABOVE_TOKENS;
  const readingDone = readStatus.done >= readStatus.total;
  const keyOk = models !== null && !modelsError;
  const canStart = readingDone && keyOk && !!model && p.pages.length > 0 && ack && (!big || bigOk) && !running;

  const start = async () => {
    saveKey(provider, key.trim(), settings.remember);
    setError(null);
    setRunning('Starting…');
    abort.current = new AbortController();
    try {
      const r = await runGrouping(p.pages, {
        provider,
        key: key.trim(),
        model,
        level: settings.level,
        sendImages: settings.sendImages,
        existingGroups: p.existingGroups,
        hint,
        rules: activeRules,
        getImage,
        onStatus: setRunning,
        signal: abort.current.signal,
      });
      onDone(r, mode, { provider, model, rules: activeRules });
    } catch (e) {
      const err = e as AiError;
      if (err.kind !== 'cancelled') setError(err.message || String(e));
      setRunning(null);
    }
  };

  const fmt = (n: number) => n.toLocaleString('en-US');

  return (
    <Modal
      title={
        <span>
          ✨ AI Grouping
          {hint && (
            <span className="ml-2 rounded bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-800">
              Regroup: {hint === 'broader' ? 'fewer, broader groups' : 'more, specific groups'}
            </span>
          )}
        </span>
      }
      onClose={() => {
        abort.current?.abort();
        onClose();
      }}
      footer={
        running ? (
          <button className="btn" onClick={() => abort.current?.abort()}>
            Cancel
          </button>
        ) : (
          <>
            <button className="btn mr-auto" onClick={onClose}>
              Close
            </button>
            <button className="btn-primary" disabled={!canStart} onClick={start} data-testid="ai-start">
              Group {p.pages.length} page{p.pages.length === 1 ? '' : 's'} with AI
            </button>
          </>
        )
      }
    >
      {running ? (
        <div className="flex flex-col items-center gap-4 py-10 text-center" data-testid="ai-running">
          <div className="h-10 w-10 animate-spin rounded-full border-4 border-violet-200 border-t-violet-600" />
          <div className="font-medium text-slate-700">{running}</div>
          <div className="text-sm text-slate-500">
            {info.name} · {model}. This usually takes 10–60 seconds. Nothing changes until the AI's answer has been checked.
          </div>
        </div>
      ) : (
        <div className="space-y-5 text-sm">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800" role="alert" data-testid="ai-error">
              <strong>AI grouping did not complete.</strong> {error} Your groups were not changed.
            </div>
          )}

          {!readingDone && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
              The page check has read {readStatus.done} of {readStatus.total} pages. AI grouping uses that text, so it can start
              when reading is finished.{' '}
              {!readStatus.running && (
                <button className="btn ml-1 py-0.5" onClick={readStatus.onRead}>
                  Read pages now
                </button>
              )}
            </div>
          )}

          {/* 1. Provider */}
          <section>
            <h3 className="mb-2 font-semibold text-slate-800">1. AI provider</h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {PROVIDERS.map((pr) => (
                <label
                  key={pr.id}
                  className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 ${
                    provider === pr.id ? 'border-violet-500 bg-violet-50 ring-1 ring-violet-400' : 'border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <input type="radio" name="provider" className="mt-0.5 accent-violet-700" checked={provider === pr.id} onChange={() => update({ provider: pr.id })} />
                  <span>
                    <span className="font-medium">{pr.name}</span>
                    {pr.id === 'gemini' && <span className="ml-1 text-xs text-violet-700">(default)</span>}
                    <span className="block text-xs text-slate-500">{pr.viaRelay ? 'Through this site’s relay' : 'Direct from this browser'}</span>
                  </span>
                </label>
              ))}
            </div>
          </section>

          {/* 2. Key and model */}
          <section>
            <h3 className="mb-2 font-semibold text-slate-800">2. API key and model</h3>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type={showKey ? 'text' : 'password'}
                className="input min-w-0 flex-1 font-mono"
                placeholder={`${info.name} API key · ${info.keyHint}`}
                value={key}
                onChange={(e) => setKey(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                aria-label="API key"
              />
              <button className="btn" onClick={() => setShowKey((v) => !v)}>
                {showKey ? 'Hide' : 'Show'}
              </button>
              <a className="text-sm text-blue-700 underline" href={info.keyUrl} target="_blank" rel="noreferrer">
                Get a key ↗
              </a>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
              <label className="flex cursor-pointer items-center gap-2">
                <input type="checkbox" className="h-4 w-4 accent-violet-700" checked={settings.remember} onChange={(e) => update({ remember: e.target.checked })} />
                Remember on this device
              </label>
              <span className="text-xs text-slate-500">
                {settings.remember ? 'Kept until you remove it. Do not tick on a shared computer.' : 'Kept only until this tab is closed.'}
              </span>
              {loadKey(provider) && (
                <button
                  className="text-xs text-red-600 underline"
                  onClick={() => {
                    forgetKey(provider);
                    setKey('');
                    setModels(null);
                  }}
                >
                  Remove saved key ({maskKey(loadKey(provider))})
                </button>
              )}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-slate-600">Model:</span>
              {loadingModels ? (
                <span className="animate-pulse text-slate-500">Checking key and loading models…</span>
              ) : models && models.length ? (
                <>
                  <select className="input py-1" value={model} onChange={(e) => update({ models: { ...settings.models, [provider]: e.target.value } })} aria-label="Model">
                    {models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label === m.id ? m.id : `${m.label} (${m.id})`}
                      </option>
                    ))}
                  </select>
                  <span className="text-xs text-emerald-700">✓ Key works</span>
                </>
              ) : (
                <span className="text-slate-400">Enter a key to load the models.</span>
              )}
            </div>
            {modelsError && <div className="mt-2 text-red-700" data-testid="ai-key-error">⚠ {modelsError}</div>}
          </section>

          {/* 3. Options */}
          <section>
            <h3 className="mb-2 font-semibold text-slate-800">3. What and how</h3>
            <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-violet-200 bg-violet-50 p-2.5" data-testid="rules-box">
              <label className="flex cursor-pointer items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-violet-700"
                  checked={rules.enabled}
                  onChange={(e) => {
                    const n = { ...rules, enabled: e.target.checked };
                    setRules(n);
                    saveRules(n);
                  }}
                />
                Use HR group rules
              </label>
              <span className="text-xs text-slate-600">
                {rules.enabled
                  ? `${rules.groups.length} groups (${rules.groups
                      .slice(0, 4)
                      .map((g) => g.name)
                      .join(', ')}${rules.groups.length > 4 ? '…' : ''})${rules.excluded.length ? `; not needed: ${rules.excluded.length} topics` : ''}`
                  : 'Off: the AI decides all groups freely.'}
              </span>
              <button className="ml-auto text-sm font-medium text-violet-800 underline" onClick={() => setEditRules(true)}>
                Edit rules
              </button>
            </div>
            {modes.length > 1 && (
              <div className="mb-3 space-y-1.5">
                {modes.map((m) => (
                  <label key={m.id} className="flex cursor-pointer items-start gap-2">
                    <input type="radio" name="mode" className="mt-0.5 accent-violet-700" checked={mode === m.id} onChange={() => setMode(m.id)} />
                    <span>
                      {m.label}
                      <span className="block text-xs text-slate-500">{m.help}</span>
                    </span>
                  </label>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              <label className="flex cursor-pointer items-center gap-2">
                <input type="radio" name="level" className="accent-violet-700" checked={settings.level === 'type'} onChange={() => update({ level: 'type' })} />
                One group per document type <span className="text-xs text-slate-500">(e.g. all experience letters together)</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input type="radio" name="level" className="accent-violet-700" checked={settings.level === 'document'} onChange={() => update({ level: 'document' })} />
                One group per document
              </label>
            </div>
            <label className="mt-2 flex cursor-pointer items-center gap-2">
              <input type="checkbox" className="h-4 w-4 accent-violet-700" checked={settings.sendImages} onChange={(e) => update({ sendImages: e.target.checked })} />
              Send small images of hard-to-read pages ({est.hardPages}) so the AI can see them
            </label>
          </section>

          {/* 4. What is sent */}
          <section className="rounded-lg border border-slate-200 bg-slate-50 p-3" data-testid="ai-estimate">
            <h3 className="mb-1 font-semibold text-slate-800">4. What will be sent</h3>
            <p className="text-slate-700">
              {p.pages.length} page{p.pages.length === 1 ? '' : 's'}: the first lines of text read from each page
              {est.images ? `, plus ${est.images} small image${est.images === 1 ? '' : 's'} of hard-to-read pages` : ''}. About{' '}
              <strong>{fmt(est.inputTokens + est.outputTokens)} tokens</strong>
              {est.requests > 1 ? ` in ${est.requests} parts` : ''}; on light models this usually costs well under one US cent.
            </p>
            {p.pages.length === 0 && <p className="mt-1 text-amber-800">There are no pages to group with this choice.</p>}
            {big && (
              <label className="mt-2 flex cursor-pointer items-center gap-2 text-amber-900">
                <input type="checkbox" className="h-4 w-4" checked={bigOk} onChange={(e) => setBigOk(e.target.checked)} />
                This is a large request. I accept the cost.
              </label>
            )}
            <div className="mt-2 space-y-1 text-xs text-slate-600">
              <p>
                The text goes to {info.name}
                {info.viaRelay ? ', through this website’s relay, which forwards it and stores nothing' : ' directly from this browser'}. Files themselves are never uploaded.
              </p>
              {provider === 'gemini' && (
                <p className="text-amber-800">
                  With a <strong>free-tier</strong> Gemini key, Google may use what is sent to improve its products and people may read
                  it. For personal documents (CNIC, addresses, phone numbers) use a key from a <strong>paid</strong> Google project.
                </p>
              )}
            </div>
            <label className="mt-2 flex cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 accent-violet-700"
                checked={ack}
                onChange={(e) => {
                  setAck(e.target.checked);
                  try {
                    localStorage.setItem(ACK, JSON.stringify({ ...readAck(), [provider]: e.target.checked }));
                  } catch {
                    /* ignore */
                  }
                }}
                data-testid="ai-ack"
              />
              I understand that this page text is sent to {info.name}.
            </label>
          </section>
        </div>
      )}
      {editRules && (
        <GroupRulesDialog
          rules={rules}
          onSave={(n) => {
            setRules(n);
            setEditRules(false);
          }}
          onClose={() => setEditRules(false)}
        />
      )}
    </Modal>
  );
}
