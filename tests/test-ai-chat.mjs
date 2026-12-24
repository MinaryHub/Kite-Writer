// AI 도우미 대화: 요청 만들기(src/ai/chat.ts), 답 그리기(src/ui/aiMarkdown.ts), 회사별 응답 처리(electron/ai.ts)
// 인터넷 없이 이 컴퓨터에 띄운 가짜 API 서버로 시험한다: node tests/test-ai-chat.mjs
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dom = new JSDOM('<!doctype html><body></body>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;

const load = async (entry, opts = {}) => {
  const out = path.resolve('tests/.build', 'chat-' + path.basename(entry).replace(/\.ts$/, '.mjs'));
  await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'error', ...opts });
  return import(pathToFileURL(out).href);
};
let n = 0;
const test = async (name, fn) => {
  await fn();
  n++;
  console.log('ok  ', name);
};

// ---------------- 요청 만들기 ----------------
const { buildChat, dropInlineImages, pickModel } = await load('src/ai/chat.ts');
const doc = (text) => ({ label: '문서', text });
const sel = (text) => ({ label: '선택', text });
const turn = (q, a, ctx, extra = {}) => [{ role: 'user', text: q, ctx }, { role: 'assistant', text: a, ...extra }];
const count = (r, s) => JSON.stringify(r.messages).split(s).length - 1;

await test('오류로 끝난 질문과 빈 답은 다음 요청에 넣지 않는다', () => {
  const h = [...turn('첫째', '답1'), ...turn('실패', '오류 글', null, { error: true }), ...turn('빈 답', '')];
  assert.deepEqual(buildChat(h, '둘째', null).messages, [
    { role: 'user', content: '첫째' },
    { role: 'assistant', content: '답1' },
    { role: 'user', content: '둘째' },
  ]);
});
await test('같은 문서는 한 번만 싣고, 앞부분은 그대로 둔다 (캐시)', () => {
  const h = [...turn('질문1', '답1', doc('본문')), ...turn('질문2', '답2', doc('본문'))];
  const r = buildChat(h, '질문3', doc('본문'));
  assert.equal(count(r, '본문'), 1);
  assert.match(r.messages[0].content, /<문서>\n본문\n<\/문서>/);
  assert.match(r.messages.at(-1).content, /앞에서 보낸 것과 같습니다/);
  assert.deepEqual(r.messages.slice(0, 3), buildChat(h.slice(0, 2), '질문2', doc('본문')).messages);
});
await test('문서를 고쳤으면 새 본문만 싣는다', () => {
  const r = buildChat(turn('질문1', '답1', doc('옛 본문')), '질문2', doc('새 본문'));
  assert.equal(count(r, '옛 본문'), 0);
  assert.match(r.messages.at(-1).content, /<문서>\n새 본문/);
});
await test('서로 다른 선택 영역은 모두 남긴다', () => {
  const r = buildChat(turn('질문1', '답1', sel('가')), '질문2', sel('나'));
  assert.equal(count(r, '<선택>'), 2);
});
await test('너무 길면 오래된 문답부터 빼고, 빠진 문서는 다시 싣는다', () => {
  const big = '가'.repeat(500_000);
  const h = [...turn('q1', 'a1', doc('본문')), ...turn('q2', big), ...turn('q3', big), ...turn('q4', big)];
  const r = buildChat(h, 'q5', doc('본문'));
  assert.equal(r.dropped, 2);
  assert.equal(count(r, '<문서>'), 1);
  assert.equal(r.messages[0].role, 'user');
  const many = Array.from({ length: 300 }, (_, i) => turn('q' + i, 'a')).flat();
  assert.ok(buildChat(many, 'q', null).messages.length <= 400);
});
await test('문서에 박힌 그림의 base64 는 보내지 않는다', () => {
  assert.equal(dropInlineImages('앞 ![](data:image/png;base64,AAAA) ![도장](data:image/png;base64,BBBB "제목") 뒤 ![x](https://a.b/c.png)'), '앞 [그림] [그림: 도장] 뒤 ![x](https://a.b/c.png)');
});
await test('목록에 없는 모델을 대신할 모델', () => {
  assert.equal(pickModel('openai', 'gpt-5.5', ['gpt-5.10-pro', 'gpt-5.10', 'gpt-5.9', 'o4-mini']), 'gpt-5.10');
  assert.equal(pickModel('ollama', 'qwen3', ['gemma3:4b', 'qwen3:latest']), 'qwen3:latest');
  assert.equal(pickModel('ollama', 'qwen3', ['gemma3:4b']), 'gemma3:4b');
  assert.equal(pickModel('claude', 'x', ['x', 'y']), 'x');
  assert.equal(pickModel('claude', 'x', []), 'x');
});

// ---------------- 답 그리기 ----------------
const { renderMarkdown } = await load('src/ui/aiMarkdown.ts');
const md = (s) => renderMarkdown(s).trim();
await test('물결표 하나는 취소선이 아니다', () => {
  assert.equal(md('1~2일, 3~4일'), '<p>1~2일, 3~4일</p>');
  assert.equal(md('~~지움~~ 끝'), '<p><del>지움</del> 끝</p>');
});
await test('문장 부호로 끝난 굵은 글씨에 조사가 붙어도 굵게', () => {
  assert.equal(md('**중요(필수)**입니다'), '<p><strong>중요(필수)</strong>입니다</p>');
  assert.equal(md('이것은**“강조”**이다'), '<p>이것은<strong>“강조”</strong>이다</p>');
  assert.equal(md('**가** 그리고 **나(다)**는'), '<p><strong>가</strong> 그리고 <strong>나(다)</strong>는</p>');
  assert.equal(md('**굵고 *기운* 글(a)**은'), '<p><strong>굵고 <em>기운</em> 글(a)</strong>은</p>');
});
await test('그 밖의 별표는 표준대로', () => {
  assert.equal(md('***둘 다***'), '<p><em><strong>둘 다</strong></em></p>');
  assert.equal(md('2 ** 3 ** 4'), '<p>2 ** 3 ** 4</p>');
  assert.equal(md('`a**b(c)**d`'), '<p><code>a**b(c)**d</code></p>');
  assert.equal(md('\\*\\*그대로(a)\\*\\*은'), '<p>**그대로(a)**은</p>');
});
await test('바깥 그림은 지운다', () => assert.ok(!md('![x](https://evil.example/?q=1)').includes('evil')));

// ---------------- 회사별 응답 처리 (가짜 서버) ----------------
// 메인 프로세스에는 화면이 없다 (남겨 두면 SDK 가 브라우저로 알고 키 쓰기를 거부한다)
delete globalThis.window;
delete globalThis.document;
let mode = '';
let last = null;
let shows = 0;
const srv = http.createServer(async (q, s) => {
  let b = '';
  for await (const c of q) b += c;
  const body = b ? JSON.parse(b) : null;
  const json = (o, code = 200) => {
    s.writeHead(code, { 'content-type': 'application/json' });
    s.end(JSON.stringify(o));
  };
  if (q.url === '/api/show') {
    shows++;
    return json({ model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': 32768 } });
  }
  if (q.url === '/v1/models') return mode === 'badkey' ? json({ error: { message: 'Incorrect API key provided: sk-abc' } }, 401) : json({ object: 'list', data: ['o4-mini', 'gpt-5.9', 'gpt-5.10', 'text-embedding-3'].map((id) => ({ id })) });
  last = { url: q.url, body };
  if (mode === 'hang') return;
  const ollama = q.url === '/api/chat';
  s.writeHead(200, { 'content-type': ollama ? 'application/x-ndjson' : 'text/event-stream' });
  const ev = (o) => s.write(`event: ${o.type || 'message'}\ndata: ${JSON.stringify(o)}\n\n`);
  // 'stall': 앞부분만 보내고 멈춰 있는다 (받는 쪽이 끊을 때까지)
  if (q.url.includes('/v1/messages')) {
    ev({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '부분' } });
    if (mode === 'stall') return;
    if (mode === 'overload') {
      ev({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
      return s.end();
    }
    ev({ type: 'content_block_stop', index: 0 });
    ev({ type: 'message_delta', delta: { stop_reason: mode === 'refuse' ? 'refusal' : 'end_turn' }, usage: { output_tokens: 3 } });
    ev({ type: 'message_stop' });
  } else if (q.url.includes('/v1/responses')) {
    if (mode === 'refuse') ev({ type: 'response.refusal.delta', delta: '도울 수 없습니다' });
    else ev({ type: 'response.output_text.delta', delta: '부분' });
    if (mode === 'stall') return;
    ev({ type: 'response.completed', response: {} });
  } else if (ollama) {
    s.write(JSON.stringify({ message: { content: '부분' } }) + '\n');
    if (mode === 'stall') return;
    if (mode !== 'cut') s.write(JSON.stringify({ done: true, model: body.model, done_reason: 'stop' }) + '\n');
  } else {
    const chunk = (o) => s.write(`data: ${JSON.stringify(o)}\n\n`);
    if (mode === 'refuse') chunk({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } });
    else chunk({ candidates: [{ content: { parts: [{ text: '부분' }] } }] });
    if (mode === 'stall') return;
  }
  s.end();
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + srv.address().port;
Object.assign(process.env, { ANTHROPIC_BASE_URL: base, OPENAI_BASE_URL: base + '/v1', GOOGLE_GEMINI_BASE_URL: base, NO_PROXY: '127.0.0.1,localhost' });

const ai = await load('electron/ai.ts', {
  alias: { electron: path.resolve('tests/ai-electron-stub.mjs') },
  banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
});
for (const p of ['claude', 'openai', 'gemini']) ai.setKey(p, 'test-key');
ai.setKey('ollama', base);
const MODELS = { claude: 'claude-opus-5-5', openai: 'gpt-5.5', gemini: 'gemini-flash-latest', ollama: 'qwen3' };
/** 한 번 묻고 받은 이벤트를 모두 돌려준다. abortOn: 이 종류의 이벤트가 오면(또는 'wait': 잠시 뒤) 멈춘다 */
async function chat(provider, m, { abortOn, content = '안녕', ...extra } = {}) {
  mode = m;
  const evs = [];
  const done = ai.startChat({ id: 't', provider, model: MODELS[provider], system: 's', messages: [{ role: 'user', content }], ...extra }, (e) => {
    evs.push(e);
    if (e.type === abortOn) ai.abortChat('t');
  });
  if (abortOn === 'wait') setTimeout(() => ai.abortChat('t'), 150);
  await done;
  return evs;
}

for (const p of ['claude', 'openai', 'gemini', 'ollama']) {
  await test(`${p}: 답을 받는다`, async () => {
    const e = await chat(p, '');
    assert.equal(e.filter((x) => x.type === 'delta').map((x) => x.text).join(''), '부분');
    assert.equal(e.at(-1).type, 'done');
    assert.equal(e.at(-1).note, undefined);
  });
  await test(`${p}: 멈추면 늘 '중지'로 한 번만 끝난다 (기다리는 중·받는 중)`, async () => {
    for (const o of [await chat(p, 'hang', { abortOn: 'wait' }), await chat(p, 'stall', { abortOn: 'delta' })]) {
      const ends = o.filter((x) => x.type !== 'delta');
      assert.equal(ends.length, 1);
      assert.equal(ends[0].message, '중지했습니다.');
    }
  });
  if (p === 'ollama') continue;
  await test(`${p}: 거부된 답은 버리라고 알린다`, async () => {
    const e = (await chat(p, 'refuse')).at(-1);
    assert.equal(e.type, 'error');
    assert.equal(e.discard, true);
    assert.match(e.message, /안전 정책/);
  });
}
await test('claude: 키도 로그인도 없으면 그 안내만', async () => {
  const env = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CONFIG_DIR'].map((k) => [k, process.env[k]]);
  for (const [k] of env) delete process.env[k];
  process.env.ANTHROPIC_CONFIG_DIR = path.resolve('tests/.build/no-login');
  ai.setKey('claude', null);
  assert.match((await chat('claude', '')).at(-1).message, /^Claude API 키가 없습니다/);
  ai.setKey('claude', 'test-key');
  for (const [k, v] of env) v == null ? delete process.env[k] : (process.env[k] = v);
});
await test('claude: 받는 중의 과부하를 사람 말로', async () => assert.match((await chat('claude', 'overload')).at(-1).message, /붐빕니다/));
await test('claude: 이어질 대화에만 프롬프트 캐시', async () => {
  await chat('claude', '', { cache: true });
  assert.deepEqual(last.body.cache_control, { type: 'ephemeral' });
  await chat('claude', '');
  assert.equal(last.body.cache_control, undefined);
});
await test('openai: 대화를 보관하지 않게 보낸다', async () => {
  await chat('openai', '');
  assert.equal(last.body.store, false);
});
await test('openai: 새 GPT 가 앞에 오고, 키 오류는 우리말로', async () => {
  mode = '';
  assert.deepEqual((await ai.listModels('openai')).map((m) => m.id), ['gpt-5.10', 'gpt-5.9', 'o4-mini']);
  mode = 'badkey';
  await assert.rejects(ai.listModels('openai'), /API 키가 올바르지 않습니다/);
});
await test('ollama: 긴 글이면 문맥 길이를 늘리고, 모델 한도를 넘으면 알린다', async () => {
  await chat('ollama', '');
  assert.equal(last.body.options, undefined);
  assert.equal(shows, 0);
  let e = await chat('ollama', '', { content: '가'.repeat(10_000) });
  assert.equal(last.body.options.num_ctx, 16384);
  assert.equal(e.at(-1).note, undefined);
  e = await chat('ollama', '', { content: '가'.repeat(60_000) });
  assert.equal(last.body.options.num_ctx, 32768);
  assert.match(e.at(-1).note, /읽을 수 있는 길이를 넘어/);
});
await test('ollama: 중간에 끊기면 알린다', async () => assert.match((await chat('ollama', 'cut')).at(-1).note, /끊겼습니다/));
await test('ollama: 주소 정리', () => {
  const addr = async (v) => {
    ai.setKey('ollama', v);
    // 연결하지 않고 오류 글에 적힌 주소로 확인한다
    const real = globalThis.fetch;
    globalThis.fetch = () => Promise.reject(new Error('막음'));
    try {
      await ai.listModels('ollama');
    } catch (e) {
      return /\((https?:[^)]*)\)/.exec(e.message)[1];
    } finally {
      globalThis.fetch = real;
    }
  };
  return (async () => {
    assert.equal(await addr('0.0.0.0'), 'http://127.0.0.1:11434');
    assert.equal(await addr('0.0.0.0:8080'), 'http://127.0.0.1:8080');
    assert.equal(await addr('192.168.0.5'), 'http://192.168.0.5:11434');
    assert.equal(await addr('https://ai.example.com/x'), 'https://ai.example.com');
    assert.throws(() => ai.setKey('ollama', 'http://'), /주소가 올바르지 않습니다/);
  })();
});

for (const p of ['claude', 'openai', 'gemini', 'ollama']) ai.setKey(p, null);
srv.closeAllConnections();
srv.close();
console.log(`\n${n}개 통과`);
process.exit(0);
