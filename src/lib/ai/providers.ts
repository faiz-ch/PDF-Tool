/*
 * AI providers. Gemini and Claude are called straight from the browser. ChatGPT (OpenAI), Grok (xAI)
 * and Meta Llama refuse calls made from web pages, so they go through this site's own relay
 * (/api/relay/<provider>/...), which forwards the request unchanged and stores nothing:
 * vercel.json rewrites on Vercel, nginx.conf in Docker, vite.config.ts during development.
 */

export type ProviderId = 'gemini' | 'claude' | 'openai' | 'xai' | 'meta';

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  keyUrl: string; // where to create a key
  keyHint: string;
  viaRelay: boolean;
  /** Words that make a model a good light default, most preferred first. */
  preferred: RegExp[];
}

export const PROVIDERS: ProviderInfo[] = [
  {
    id: 'gemini',
    name: 'Google Gemini',
    keyUrl: 'https://aistudio.google.com/apikey',
    keyHint: 'Starts with "AIza"',
    viaRelay: false,
    preferred: [/flash-lite/, /flash/],
  },
  {
    id: 'claude',
    name: 'Anthropic Claude',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    keyHint: 'Starts with "sk-ant-"',
    viaRelay: false,
    preferred: [/haiku/, /sonnet/],
  },
  {
    id: 'openai',
    name: 'OpenAI ChatGPT',
    keyUrl: 'https://platform.openai.com/api-keys',
    keyHint: 'Starts with "sk-"',
    viaRelay: true,
    preferred: [/nano/, /mini/],
  },
  {
    id: 'xai',
    name: 'xAI Grok',
    keyUrl: 'https://console.x.ai',
    keyHint: 'Starts with "xai-"',
    viaRelay: true,
    preferred: [/fast/, /mini/],
  },
  {
    id: 'meta',
    name: 'Meta Llama',
    keyUrl: 'https://llama.developer.meta.com',
    keyHint: 'Your Llama API key',
    viaRelay: true,
    preferred: [/scout/i, /maverick/i, /8b/i],
  },
];

export const providerInfo = (id: ProviderId) => PROVIDERS.find((p) => p.id === id)!;

const RELAY = `${import.meta.env.BASE_URL}api/relay/`;
const BASE: Record<ProviderId, string> = {
  gemini: 'https://generativelanguage.googleapis.com/v1beta/',
  claude: 'https://api.anthropic.com/v1/',
  openai: RELAY + 'openai/v1/',
  xai: RELAY + 'xai/v1/',
  meta: RELAY + 'meta/compat/v1/',
};

/* ---------- Errors ---------- */

export type AiErrorKind = 'key' | 'quota' | 'model' | 'network' | 'refused' | 'too-large' | 'images' | 'server' | 'bad-response' | 'cancelled';

export class AiError extends Error {
  kind: AiErrorKind;
  status?: number;
  constructor(kind: AiErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'AiError';
    this.kind = kind;
    this.status = status;
  }
}

async function errorFrom(res: Response, provider: ProviderId): Promise<AiError> {
  let detail = '';
  try {
    const body = await res.text();
    try {
      const j = JSON.parse(body);
      detail = j?.error?.message ?? j?.message ?? j?.error ?? body;
    } catch {
      detail = body;
    }
  } catch {
    /* ignore */
  }
  detail = String(detail).slice(0, 300);
  const name = providerInfo(provider).name;
  const s = res.status;
  if (s === 401 || s === 403) {
    if (provider === 'claude' && /cors|browser/i.test(detail))
      return new AiError('key', `Your Anthropic organization blocks requests from web pages. Use another provider, or ask your Anthropic admin. (${detail})`, s);
    return new AiError('key', `${name} rejected the API key. Check it, or create a new one. (${detail})`, s);
  }
  if (s === 429) return new AiError('quota', `${name} says the usage limit or quota is reached. Wait a minute and try again, or check your plan. (${detail})`, s);
  if (s === 404) return new AiError('model', `${name} could not find this model. Reload the model list and pick another. (${detail})`, s);
  if (s === 413) return new AiError('too-large', `The request was too large for ${name}. Try with "send images" switched off.`, s);
  if (s === 400 && /image|vision|multimodal|inline_data|image_url/i.test(detail))
    return new AiError('images', `This model does not accept images. (${detail})`, s);
  if (providerInfo(provider).viaRelay && (s === 502 || s === 504))
    return new AiError('network', `This site’s relay could not reach ${name}. Check the server’s internet connection, or try again.`, s);
  if (s >= 500) return new AiError('server', `${name} had a temporary problem (${s}). Try again shortly.`, s);
  return new AiError('server', `${name} refused the request (${s}): ${detail}`, s);
}

async function request(provider: ProviderId, url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal });
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw new AiError('cancelled', 'Cancelled.');
    const relay = providerInfo(provider).viaRelay;
    throw new AiError(
      'network',
      relay
        ? 'Could not reach the AI through this site’s relay. Check the internet connection; if this keeps happening, the relay may not be set up on this server.'
        : 'Could not reach the AI service. Check the internet connection.',
    );
  }
  if (!res.ok) throw await errorFrom(res, provider);
  return res;
}

function headers(provider: ProviderId, key: string): Record<string, string> {
  switch (provider) {
    case 'gemini':
      return { 'x-goog-api-key': key, 'content-type': 'application/json' };
    case 'claude':
      return {
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
        'content-type': 'application/json',
      };
    default:
      return { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
  }
}

/* ---------- Models ---------- */

export interface ModelInfo {
  id: string;
  label: string;
}

const NOT_TEXT = /embed|tts|audio|speech|transcri|realtime|image-gen|imagen|imagine|veo|video|live|dall-e|whisper|moderation|search|babbage|davinci|robotics|computer-use|native-audio|aqa/i;

/** Lists the provider's text models; doubles as a check that the key works. */
export async function listModels(provider: ProviderId, key: string, signal?: AbortSignal): Promise<ModelInfo[]> {
  const h = headers(provider, key);
  delete h['content-type'];
  let models: ModelInfo[] = [];
  if (provider === 'gemini') {
    const res = await request(provider, `${BASE.gemini}models?pageSize=1000`, { headers: h }, signal);
    const j = await res.json();
    models = (j.models ?? [])
      .filter((m: { name: string; supportedGenerationMethods?: string[] }) => m.supportedGenerationMethods?.includes('generateContent') && /gemini/i.test(m.name))
      .map((m: { name: string; displayName?: string }) => ({ id: m.name.replace(/^models\//, ''), label: m.displayName || m.name }));
  } else if (provider === 'claude') {
    const res = await request(provider, `${BASE.claude}models?limit=1000`, { headers: h }, signal);
    const j = await res.json();
    models = (j.data ?? []).map((m: { id: string; display_name?: string }) => ({ id: m.id, label: m.display_name || m.id }));
  } else {
    const res = await request(provider, `${BASE[provider]}models`, { headers: h }, signal);
    const j = await res.json();
    models = (j.data ?? []).map((m: { id: string }) => ({ id: m.id, label: m.id }));
    if (provider === 'openai') models = models.filter((m) => /^(gpt|o\d|chatgpt)/i.test(m.id));
    if (provider === 'xai') models = models.filter((m) => /grok/i.test(m.id));
  }
  models = models.filter((m) => !NOT_TEXT.test(m.id));
  // Newest first: compare the numbers in the name (e.g. 3.5 > 2.5).
  const ver = (id: string) => (id.match(/\d+(\.\d+)?/g) ?? []).map(Number);
  models.sort((a, b) => {
    const va = ver(a.id);
    const vb = ver(b.id);
    for (let i = 0; i < Math.max(va.length, vb.length); i++) if ((va[i] ?? 0) !== (vb[i] ?? 0)) return (vb[i] ?? 0) - (va[i] ?? 0);
    return a.id.localeCompare(b.id);
  });
  return models;
}

/** The default: the newest light model (e.g. Gemini Flash-Lite), preferring stable over preview. */
export function pickDefaultModel(provider: ProviderId, models: ModelInfo[]): string | undefined {
  const stable = (m: ModelInfo) => !/preview|exp|beta|alpha/i.test(m.id);
  for (const re of providerInfo(provider).preferred) {
    const hits = models.filter((m) => re.test(m.id));
    const pick = hits.find(stable) ?? hits[0];
    if (pick) return pick.id;
  }
  return (models.find(stable) ?? models[0])?.id;
}

/* ---------- Sending ---------- */

export type Part = { type: 'text'; text: string } | { type: 'image'; mime: string; base64: string };

export interface AiReply {
  text: string;
  inputTokens?: number;
  outputTokens?: number;
}

const MAX_OUTPUT = 8192;

/** Sends one request with instructions and content; asks for a JSON reply. */
export async function send(
  provider: ProviderId,
  key: string,
  model: string,
  system: string,
  parts: Part[],
  signal?: AbortSignal,
): Promise<AiReply> {
  const h = headers(provider, key);

  if (provider === 'gemini') {
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [
        {
          role: 'user',
          parts: parts.map((p) => (p.type === 'text' ? { text: p.text } : { inlineData: { mimeType: p.mime, data: p.base64 } })),
        },
      ],
      generationConfig: { responseMimeType: 'application/json', maxOutputTokens: MAX_OUTPUT },
    };
    const res = await request(provider, `${BASE.gemini}models/${encodeURIComponent(model)}:generateContent`, { method: 'POST', headers: h, body: JSON.stringify(body) }, signal);
    const j = await res.json();
    const block = j.promptFeedback?.blockReason;
    if (block) throw new AiError('refused', `Gemini declined to process these pages (${block}). Try another provider, or group them manually.`);
    const cand = j.candidates?.[0];
    if (cand?.finishReason && /SAFETY|PROHIBITED|BLOCKLIST|SPII|RECITATION/.test(cand.finishReason))
      throw new AiError('refused', `Gemini declined to answer (${cand.finishReason}). Try another provider, or group them manually.`);
    const text = (cand?.content?.parts ?? []).map((p: { text?: string; thought?: boolean }) => (p.thought ? '' : p.text ?? '')).join('');
    return { text, inputTokens: j.usageMetadata?.promptTokenCount, outputTokens: j.usageMetadata?.candidatesTokenCount };
  }

  if (provider === 'claude') {
    const body = {
      model,
      max_tokens: MAX_OUTPUT,
      system,
      messages: [
        {
          role: 'user',
          content: parts.map((p) =>
            p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image', source: { type: 'base64', media_type: p.mime, data: p.base64 } },
          ),
        },
      ],
    };
    const res = await request(provider, `${BASE.claude}messages`, { method: 'POST', headers: h, body: JSON.stringify(body) }, signal);
    const j = await res.json();
    if (j.stop_reason === 'refusal') throw new AiError('refused', 'Claude declined to process these pages. Try another provider, or group them manually.');
    const text = (j.content ?? []).map((c: { type: string; text?: string }) => (c.type === 'text' ? c.text : '')).join('');
    return { text, inputTokens: j.usage?.input_tokens, outputTokens: j.usage?.output_tokens };
  }

  // OpenAI-compatible: OpenAI, xAI, Meta Llama (through the relay)
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: system },
      {
        role: 'user',
        content: parts.map((p) => (p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: `data:${p.mime};base64,${p.base64}` } })),
      },
    ],
  };
  if (provider === 'openai') body.max_completion_tokens = MAX_OUTPUT;
  else body.max_tokens = MAX_OUTPUT;
  if (provider !== 'meta') body.response_format = { type: 'json_object' };
  const res = await request(provider, `${BASE[provider]}chat/completions`, { method: 'POST', headers: h, body: JSON.stringify(body) }, signal);
  const j = await res.json();
  const choice = j.choices?.[0];
  if (choice?.message?.refusal) throw new AiError('refused', `${providerInfo(provider).name} declined: ${choice.message.refusal}`);
  // Meta's compatibility layer may return content as text or as parts.
  const content = choice?.message?.content;
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((c: { text?: string }) => c.text ?? '').join('') : '';
  return { text, inputTokens: j.usage?.prompt_tokens, outputTokens: j.usage?.completion_tokens };
}
