import { app, safeStorage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { loadConfigWithSource } from '@anthropic-ai/sdk/core/credentials';
import OpenAI from 'openai';
import { ApiError as GeminiApiError, GoogleGenAI } from '@google/genai';

/**
 * AI 채팅 (Claude / GPT / Gemini / Ollama). API 키는 메인 프로세스에만 두고
 * 운영체제 보안 저장소(safeStorage)로 암호화해 보관한다.
 * Ollama 는 이 컴퓨터(또는 사내 서버)에서 도는 로컬 모델이라 키 대신 서버 주소를 쓴다.
 */

export type Provider = 'claude' | 'openai' | 'gemini' | 'ollama';

export interface ChatMsg {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  id: string;
  provider: Provider;
  model: string;
  system: string;
  messages: ChatMsg[];
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** 이어질 대화라 앞부분(문서 내용)을 다시 쓸 것이다: Claude 의 프롬프트 캐시를 켠다 */
  cache?: boolean;
}

export type ChatEvent =
  | { id: string; type: 'delta'; text: string }
  | { id: string; type: 'done'; model: string; note?: string }
  /** discard: 거부된 답이라 앞서 흘러온 부분까지 버려야 한다 */
  | { id: string; type: 'error'; message: string; discard?: boolean };

/** 모델이 답하기를 거부했다 (안전 정책) */
class RefusalError extends Error {}
const REFUSED = '모델이 이 요청에 응답하지 않았습니다(안전 정책). 질문을 바꿔 다시 시도해 주세요.';

const ENV_KEYS: Record<Provider, string[]> = {
  claude: ['ANTHROPIC_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  ollama: ['OLLAMA_HOST'],
};

// ---------------- API 키 ----------------
const keyFile = () => path.join(app.getPath('userData'), 'ai-keys.json');

function readStore(): Partial<Record<Provider, string>> {
  try {
    return JSON.parse(fs.readFileSync(keyFile(), 'utf8'));
  } catch {
    return {};
  }
}

function getKey(p: Provider): string | null {
  const enc = readStore()[p];
  if (enc) {
    try {
      return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(enc, 'base64')) : null;
    } catch {
      return null;
    }
  }
  for (const name of ENV_KEYS[p]) if (process.env[name]) return process.env[name]!;
  return null;
}

export type KeyState = 'saved' | 'env' | 'login' | 'none';

/**
 * Claude: API 키 없이 '로그인한 계정'으로 쓸 수 있는가. Anthropic CLI 로 로그인해 둔 프로필(`ant auth login`)이나
 * ANTHROPIC_AUTH_TOKEN 이 있으면 SDK 가 그 로그인 정보로 요청한다 (키를 넣지 않아도 된다)
 */
let claudeLogin = false;
export async function refreshClaudeLogin(): Promise<boolean> {
  try {
    claudeLogin = !!process.env.ANTHROPIC_AUTH_TOKEN || !!(await loadConfigWithSource());
  } catch {
    claudeLogin = false;
  }
  return claudeLogin;
}

export function keyStatus(): Record<Provider, KeyState> {
  const store = readStore();
  const out = {} as Record<Provider, KeyState>;
  for (const p of ['claude', 'openai', 'gemini', 'ollama'] as Provider[]) {
    out[p] = store[p] ? 'saved' : ENV_KEYS[p].some((n) => process.env[n]) ? 'env' : p === 'claude' && claudeLogin ? 'login' : 'none';
  }
  return out;
}

/** 지금 Claude 요청이 API 키가 아니라 로그인해 둔 계정으로 나가는가 (오류 안내를 그에 맞춘다) */
let claudeViaLogin = false;

/** Claude 클라이언트: 저장한 키(또는 환경 변수의 키)가 있으면 그것으로, 없으면 로그인해 둔 계정으로 */
async function claudeClient(): Promise<Anthropic> {
  const k = getKey('claude');
  claudeViaLogin = !k && (await refreshClaudeLogin());
  if (k) return new Anthropic({ apiKey: k });
  // 키를 주지 않으면 SDK 가 로그인 정보(ANTHROPIC_AUTH_TOKEN, `ant auth login` 프로필)를 찾아 쓴다
  if (claudeViaLogin) return new Anthropic();
  throw new Error('Claude API 키가 없습니다. AI 도우미의 설정(⚙)에서 키를 넣거나, 터미널에서 `ant auth login` 으로 로그인해 두세요.');
}

export function setKey(p: Provider, key: string | null) {
  if (p === 'ollama' && key && key.trim()) key = normalizeOllamaUrl(key);
  const store = readStore();
  if (key && key.trim()) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('이 컴퓨터에서는 키를 안전하게 저장할 수 없습니다.');
    store[p] = safeStorage.encryptString(key.trim()).toString('base64');
  } else delete store[p];
  fs.mkdirSync(path.dirname(keyFile()), { recursive: true });
  fs.writeFileSync(keyFile(), JSON.stringify(store));
}

function requireKey(p: Provider): string {
  const k = getKey(p);
  if (!k) {
    const name = p === 'claude' ? 'Claude(Anthropic)' : p === 'openai' ? 'OpenAI' : 'Gemini(Google)';
    throw new Error(`${name} API 키가 없습니다. AI 도우미의 설정(⚙)에서 키를 입력하세요.`);
  }
  return k;
}

// ---------------- Ollama (로컬 모델) ----------------
export const OLLAMA_DEFAULT = 'http://localhost:11434';

/**
 * 서버 주소 정리: http(s) 만, 경로·쿼리는 버린다.
 * OLLAMA_HOST 는 서버가 듣는 주소로도 쓰여 '0.0.0.0' 이나 포트 없는 주소가 흔하다: Ollama 와 같게
 * http:// 없이 포트를 빼면 11434 로 보고, 0.0.0.0(모든 주소)은 이 컴퓨터로 읽는다
 */
function normalizeOllamaUrl(raw: string): string {
  const v = raw.trim();
  const bare = !/^[a-z]+:\/\//i.test(v);
  let u: URL;
  try {
    u = new URL(bare ? 'http://' + v : v);
  } catch {
    throw new Error('Ollama 주소가 올바르지 않습니다. http://localhost:11434 처럼 적어 주세요.');
  }
  if (bare && !u.port && !/:80(\/|$)/.test(v)) u.port = '11434';
  if (u.hostname === '0.0.0.0') u.hostname = '127.0.0.1';
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Ollama 주소는 http:// 또는 https:// 여야 합니다.');
  if (u.username || u.password) throw new Error('Ollama 주소에 사용자 이름·암호를 넣을 수 없습니다.');
  return `${u.protocol}//${u.host}`;
}

function ollamaBase(): string {
  const v = getKey('ollama');
  if (!v) return OLLAMA_DEFAULT;
  try {
    return normalizeOllamaUrl(v);
  } catch {
    return OLLAMA_DEFAULT;
  }
}

async function ollamaFetch(pathname: string, init: RequestInit & { signal?: AbortSignal } = {}): Promise<Response> {
  const base = ollamaBase();
  let res: Response;
  try {
    res = await fetch(base + pathname, init);
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e;
    throw new Error(`Ollama 서버(${base})에 연결하지 못했습니다. Ollama 를 설치하고 실행했는지 확인하세요 (ollama.com).`);
  }
  if (!res.ok) {
    let msg = '';
    try {
      msg = ((await res.json()) as any)?.error || '';
    } catch {
      /* 무시 */
    }
    if (res.status === 404 && /model/i.test(msg)) throw new Error(`모델을 찾을 수 없습니다. 터미널에서 'ollama pull 모델이름' 으로 먼저 받으세요. (${msg})`);
    throw new Error(`Ollama 오류 (${res.status}): ${msg || res.statusText}`);
  }
  return res;
}

async function listOllamaModels(): Promise<{ id: string; label: string }[]> {
  const res = await ollamaFetch('/api/tags', { signal: AbortSignal.timeout(5000) });
  const j = (await res.json()) as { models?: { name: string; details?: { parameter_size?: string } }[] };
  const out = (j.models || []).map((m) => ({ id: m.name, label: m.details?.parameter_size ? `${m.name} (${m.details.parameter_size})` : m.name }));
  if (!out.length) throw new Error("Ollama 에 받아 둔 모델이 없습니다. 터미널에서 'ollama pull qwen3' 처럼 모델을 먼저 받으세요.");
  return out;
}

/** Ollama 가 따로 정하지 않았을 때의 문맥 길이. 넘는 앞부분은 말없이 잘라 버린다 */
const OLLAMA_DEFAULT_CTX = 4096;

/** 토큰 수 어림: 한글은 한 글자에 하나쯤, 영문·숫자는 서너 글자에 하나 */
function estimateTokens(text: string): number {
  const ascii = (text.match(/[\x00-\x7f]/g) || []).length;
  return Math.ceil(text.length - ascii + ascii / 3);
}

/**
 * 보낼 글이 기본 문맥 길이를 넘으면 num_ctx 를 늘린다 (늘리지 않으면 긴 문서의 앞부분을 읽지 않고 답한다).
 * 값이 바뀔 때마다 모델을 다시 올리므로 두 배씩만 늘린다. 모델의 한도도 넘으면 tooLong
 */
async function ollamaContext(req: ChatRequest, signal: AbortSignal): Promise<{ numCtx?: number; tooLong?: boolean }> {
  const need = estimateTokens(req.system + req.messages.map((m) => m.content).join('\n')) + 2048;
  if (need <= OLLAMA_DEFAULT_CTX) return {};
  let max = Infinity;
  let own = 0;
  try {
    const res = await ollamaFetch('/api/show', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: req.model }), signal });
    const j = (await res.json()) as { model_info?: Record<string, unknown>; parameters?: string };
    max = Number(j.model_info?.[`${j.model_info['general.architecture']}.context_length`]) || Infinity;
    // 모델 설정(Modelfile)에 정해 둔 값이 있으면 줄이지 않는다
    own = Number(/^num_ctx\s+(\d+)/m.exec(j.parameters || '')?.[1]) || 0;
  } catch (e) {
    if (signal.aborted) throw e;
    // 모델 정보를 알려 주지 않는 서버: 필요한 만큼만 늘린다
  }
  const tooLong = need > max;
  if (need <= own) return { tooLong };
  let n = OLLAMA_DEFAULT_CTX;
  while (n < need) n *= 2;
  return { numCtx: Math.min(n, max), tooLong };
}

async function chatOllama(req: ChatRequest, emit: (e: ChatEvent) => void, signal: AbortSignal) {
  const { numCtx, tooLong } = await ollamaContext(req, signal);
  const res = await ollamaFetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: req.model,
      stream: true,
      messages: [...(req.system ? [{ role: 'system', content: req.system }] : []), ...req.messages],
      // 생각하는 모델(qwen3 등)의 생각 글은 받지 않는다
      think: false,
      ...(numCtx ? { options: { num_ctx: numCtx } } : {}),
    }),
    signal,
  });
  if (!res.body) throw new Error('Ollama 응답이 비어 있습니다.');
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let note: string | undefined;
  let model = req.model;
  let ended = false;
  const handle = (line: string) => {
    if (!line.trim()) return;
    const j = JSON.parse(line);
    if (j.error) throw new Error('Ollama 오류: ' + j.error);
    const t = j.message?.content;
    if (t) emit({ id: req.id, type: 'delta', text: t });
    if (j.done) {
      ended = true;
      if (j.model) model = j.model;
      if (j.done_reason === 'length') note = '응답이 최대 길이에 도달해 잘렸습니다.';
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      handle(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  }
  handle(buf);
  if (!ended) note = '응답이 중간에 끊겼습니다.';
  if (tooLong) note = [note, '보낸 내용이 이 모델이 한 번에 읽을 수 있는 길이를 넘어, 앞부분을 읽지 못하고 답했을 수 있습니다. 필요한 부분만 선택해 보내세요.'].filter(Boolean).join(' ');
  emit({ id: req.id, type: 'done', model, note });
}

// ---------------- 모델 목록 ----------------
export const CLAUDE_MODELS = [
  { id: 'claude-opus-5-6', label: 'Claude Opus 5.6' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
  { id: 'claude-fable-5-1', label: 'Claude Fable 5.1' },
];

export async function listModels(p: Provider): Promise<{ id: string; label: string }[]> {
  try {
    return await fetchModels(p);
  } catch (e) {
    throw new Error(friendlyError(p, e));
  }
}

async function fetchModels(p: Provider): Promise<{ id: string; label: string }[]> {
  if (p === 'claude') return CLAUDE_MODELS;
  if (p === 'ollama') return listOllamaModels();
  if (p === 'openai') {
    const client = new OpenAI({ apiKey: requireKey('openai') });
    const out: { id: string; label: string }[] = [];
    for await (const m of client.models.list()) {
      // 대화용 모델만 (임베딩·음성·이미지 등 제외)
      if (/^(gpt-|o\d|chatgpt)/.test(m.id) && !/(embed|audio|realtime|tts|transcribe|image|search|moderation|instruct)/.test(m.id)) out.push({ id: m.id, label: m.id });
    }
    // 새 GPT 가 앞에 오게: gpt- 계열 먼저, 판 번호는 수로 견준다 (5.10 > 5.9)
    const other = (id: string) => (id.startsWith('gpt-') ? 0 : 1);
    return out.sort((a, b) => other(a.id) - other(b.id) || b.id.localeCompare(a.id, 'en', { numeric: true }));
  }
  const ai = new GoogleGenAI({ apiKey: requireKey('gemini') });
  const out: { id: string; label: string }[] = [];
  const pager = await ai.models.list();
  for await (const m of pager) {
    if (!m.name || !(m.supportedActions || []).includes('generateContent')) continue;
    if (/(embedding|aqa|imagen|veo|tts|image)/.test(m.name)) continue;
    const id = m.name.replace(/^models\//, '');
    out.push({ id, label: m.displayName || id });
  }
  return out;
}

// ---------------- 채팅 ----------------
/** 서버 측 대체 모델(fallbacks: "default")을 지원하는 Claude 모델 */
const CLAUDE_FALLBACK_MODELS = new Set(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5']);

async function chatClaude(req: ChatRequest, emit: (e: ChatEvent) => void, signal: AbortSignal) {
  const client = await claudeClient();
  const useFallback = CLAUDE_FALLBACK_MODELS.has(req.model);
  const stream = client.beta.messages.stream(
    {
      model: req.model,
      max_tokens: 64000,
      system: req.system,
      messages: req.messages,
      ...(req.effort ? { output_config: { effort: req.effort } } : {}),
      ...(req.cache ? { cache_control: { type: 'ephemeral' as const } } : {}),
      ...(useFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
    },
    { signal },
  );
  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') emit({ id: req.id, type: 'delta', text: event.delta.text });
  }
  const final = await stream.finalMessage();
  if (final.stop_reason === 'refusal') throw new RefusalError(REFUSED);
  const notes: string[] = [];
  if (final.model !== req.model) notes.push(`${final.model} 모델이 대신 응답했습니다.`);
  if (final.stop_reason === 'max_tokens') notes.push('응답이 최대 길이에 도달해 잘렸습니다.');
  emit({ id: req.id, type: 'done', model: final.model, note: notes.join(' ') || undefined });
}

async function chatOpenAI(req: ChatRequest, emit: (e: ChatEvent) => void, signal: AbortSignal) {
  const client = new OpenAI({ apiKey: requireKey('openai') });
  const stream = await client.responses.create(
    {
      model: req.model,
      instructions: req.system,
      input: req.messages.map((m) => ({ role: m.role, content: m.content })),
      stream: true,
      // 지난 대화는 매번 다시 보내므로 문서 내용을 OpenAI 에 보관해 둘 까닭이 없다 (기본은 보관)
      store: false,
    },
    { signal },
  );
  let note: string | undefined;
  let refusal = '';
  for await (const event of stream) {
    if (event.type === 'response.output_text.delta') emit({ id: req.id, type: 'delta', text: event.delta });
    else if (event.type === 'response.refusal.delta') refusal += event.delta;
    else if (event.type === 'response.incomplete') note = '응답이 완료되지 않았습니다(길이 제한 등).';
    else if (event.type === 'error') throw new Error(event.message);
    else if (event.type === 'response.failed') throw new Error(event.response.error?.message || 'OpenAI 응답 실패');
  }
  if (refusal) throw new RefusalError(`${REFUSED} (${refusal.slice(0, 300)})`);
  emit({ id: req.id, type: 'done', model: req.model, note });
}

async function chatGemini(req: ChatRequest, emit: (e: ChatEvent) => void, signal: AbortSignal) {
  const ai = new GoogleGenAI({ apiKey: requireKey('gemini') });
  const stream = await ai.models.generateContentStream({
    model: req.model,
    contents: req.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
    config: { systemInstruction: req.system, abortSignal: signal },
  });
  let note: string | undefined;
  let any = false;
  for await (const chunk of stream) {
    // 질문 자체가 막히면 답 없이 까닭만 온다
    if (chunk.promptFeedback?.blockReason) throw new RefusalError(REFUSED);
    const t = chunk.text;
    if (t) {
      any = true;
      emit({ id: req.id, type: 'delta', text: t });
    }
    const reason = chunk.candidates?.[0]?.finishReason;
    if (reason === 'MAX_TOKENS') note = '응답이 최대 길이에 도달해 잘렸습니다.';
    else if (reason && reason !== 'STOP') note = `응답이 중단되었습니다 (${reason}).`;
  }
  if (!any && note) throw new Error(note);
  emit({ id: req.id, type: 'done', model: req.model, note });
}

/** 오류 응답 속의 설명 글 (SDK 의 message 는 상태 번호와 JSON 이 뒤섞여 있다) */
const apiMessage = (e: any): string => String(e?.error?.error?.message || e?.error?.message || e?.message || e);

function friendlyError(p: Provider, e: any): string {
  if (e instanceof RefusalError) return e.message;
  if (p === 'claude') {
    if (e instanceof Anthropic.AuthenticationError) return claudeViaLogin ? 'Claude 로그인 정보가 만료되었거나 올바르지 않습니다. 터미널에서 `ant auth login` 으로 다시 로그인하거나, 설정(⚙)에서 API 키를 넣으세요.' : 'Claude API 키가 올바르지 않습니다.';
    if (e instanceof Anthropic.PermissionDeniedError) return '이 Claude 모델을 사용할 권한이 없습니다.';
    if (e instanceof Anthropic.NotFoundError) return '모델을 찾을 수 없습니다. 모델 이름을 확인하세요.';
    if (e instanceof Anthropic.RateLimitError) return '요청이 너무 많습니다. 잠시 후 다시 시도하세요.';
    if (e instanceof Anthropic.BadRequestError) return '요청 오류: ' + apiMessage(e);
    if (e instanceof Anthropic.APIConnectionError) return '인터넷 연결을 확인하세요.';
    if (e instanceof Anthropic.APIError) {
      // 답이 흘러오던 중의 오류에는 상태 번호가 없다
      if (e.type === 'overloaded_error' || e.status === 529) return 'Claude 서버가 붐빕니다. 잠시 후 다시 시도하세요.';
      return `Claude 오류 (${e.status ?? e.type ?? '연결'}): ${apiMessage(e)}`;
    }
    // 로그인해 둔 계정으로 보내려다 로그인 정보를 읽지 못했다 (만료, 파일 권한 등: SDK 가 알려 준 까닭을 덧붙인다)
    if (claudeViaLogin) return `Claude 로그인 정보를 쓸 수 없습니다. 터미널에서 \`ant auth login\` 으로 다시 로그인하거나, 설정(⚙)에서 API 키를 넣으세요. (${String(e?.message || e).slice(0, 300)})`;
  }
  if (p === 'openai') {
    if (e instanceof OpenAI.AuthenticationError) return 'OpenAI API 키가 올바르지 않습니다.';
    if (e instanceof OpenAI.PermissionDeniedError) return '이 GPT 모델을 사용할 권한이 없습니다.';
    if (e instanceof OpenAI.NotFoundError) return '모델을 찾을 수 없습니다. 모델 이름을 확인하세요.';
    if (e instanceof OpenAI.RateLimitError) return '요청이 너무 많거나 사용 한도를 넘었습니다.';
    if (e instanceof OpenAI.APIConnectionError) return '인터넷 연결을 확인하세요.';
    if (e instanceof OpenAI.APIError) return `OpenAI 오류 (${e.status ?? e.code ?? '연결'}): ${apiMessage(e)}`;
  }
  if (p === 'gemini' && e instanceof GeminiApiError) {
    const raw = String(e.message || '');
    if (/API key not valid|API_KEY_INVALID/i.test(raw)) return 'Gemini API 키가 올바르지 않습니다.';
    if (e.status === 404) return '모델을 찾을 수 없습니다. 모델 이름을 확인하세요.';
    if (e.status === 429) return '요청이 너무 많거나 사용 한도를 넘었습니다.';
    if (e.status === 403) return '이 Gemini 모델을 사용할 권한이 없습니다.';
    const m = /"message":\s*"([^"]+)"/.exec(raw);
    return `Gemini 오류 (${e.status}): ${m ? m[1] : raw.slice(0, 200)}`;
  }
  return String(e?.message || e);
}

const running = new Map<string, AbortController>();

export async function startChat(req: ChatRequest, emit: (e: ChatEvent) => void) {
  const ctrl = new AbortController();
  const { signal } = ctrl;
  running.set(req.id, ctrl);
  const stopped = () => emit({ id: req.id, type: 'error', message: '중지했습니다.' });
  // 회사마다 멈췄을 때가 다르다 (OpenAI 는 오류 없이 끝난 것처럼 돌아온다): 멈춘 뒤에는 무엇이 오든 '중지'로 끝낸다
  const send = (e: ChatEvent) => (signal.aborted ? (e.type === 'delta' ? undefined : stopped()) : emit(e));
  try {
    if (req.provider === 'claude') await chatClaude(req, send, signal);
    else if (req.provider === 'openai') await chatOpenAI(req, send, signal);
    else if (req.provider === 'ollama') await chatOllama(req, send, signal);
    else await chatGemini(req, send, signal);
  } catch (e: any) {
    if (signal.aborted) stopped();
    else emit({ id: req.id, type: 'error', message: friendlyError(req.provider, e), ...(e instanceof RefusalError ? { discard: true } : {}) });
  } finally {
    running.delete(req.id);
  }
}

export function abortChat(id: string) {
  running.get(id)?.abort();
}
