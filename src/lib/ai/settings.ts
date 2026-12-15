/*
 * AI settings on this device. API keys are kept only if the user ticks "Remember on this device";
 * otherwise only until the browser tab is closed. Keys are sent only to the chosen provider
 * (directly, or through this site's relay for ChatGPT, Grok and Meta).
 */
import type { ProviderId } from './providers';

const SETTINGS = 'pdf-grouper.ai-settings';
const KEYS = 'pdf-grouper.ai-keys';

export type GroupingLevel = 'type' | 'document';

export interface AiSettings {
  provider: ProviderId;
  models: Partial<Record<ProviderId, string>>;
  level: GroupingLevel;
  sendImages: boolean;
  remember: boolean;
}

const DEFAULTS: AiSettings = { provider: 'gemini', models: {}, level: 'type', sendImages: true, remember: false };

function read(store: Storage | undefined, key: string) {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}
function write(store: Storage | undefined, key: string, value: string | null) {
  try {
    if (value === null) store?.removeItem(key);
    else store?.setItem(key, value);
  } catch {
    /* storage may be blocked; settings then last for this visit only */
  }
}
const local = () => (typeof localStorage !== 'undefined' ? localStorage : undefined);
const session = () => (typeof sessionStorage !== 'undefined' ? sessionStorage : undefined);

export function loadSettings(): AiSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(read(local(), SETTINGS) ?? '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: AiSettings) {
  write(local(), SETTINGS, JSON.stringify(s));
}

type KeyMap = Partial<Record<ProviderId, string>>;
const parse = (v: string | null): KeyMap => {
  try {
    return JSON.parse(v ?? '{}');
  } catch {
    return {};
  }
};

export function loadKey(provider: ProviderId): string {
  return parse(read(local(), KEYS))[provider] ?? parse(read(session(), KEYS))[provider] ?? '';
}

/** Saves a key on this device (remember) or for this tab only; the other copy is removed. */
export function saveKey(provider: ProviderId, key: string, remember: boolean) {
  const lk = parse(read(local(), KEYS));
  const sk = parse(read(session(), KEYS));
  delete lk[provider];
  delete sk[provider];
  if (key) (remember ? lk : sk)[provider] = key;
  write(local(), KEYS, Object.keys(lk).length ? JSON.stringify(lk) : null);
  write(session(), KEYS, Object.keys(sk).length ? JSON.stringify(sk) : null);
}

export function forgetKey(provider: ProviderId) {
  saveKey(provider, '', false);
}

export const maskKey = (k: string) => (k.length <= 10 ? '••••' : `${k.slice(0, 4)}••••${k.slice(-4)}`);
