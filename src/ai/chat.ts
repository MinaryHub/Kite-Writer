/**
 * AI 도우미 대화를 모델에 보낼 요청으로 만드는 셈 (화면과 떼어 놓아 따로 시험한다: tests/test-ai-chat.mjs)
 */

/** 질문에 붙인 문서 내용 */
export interface ChatContext {
  label: '문서' | '선택';
  text: string;
}

/** 화면의 말 한 마디. 요청을 만들 때 쓰는 것만 */
export interface ChatTurnMsg {
  role: 'user' | 'assistant';
  text: string;
  ctx?: ChatContext | null;
  error?: boolean;
  pending?: boolean;
}

export interface ChatPayload {
  messages: { role: 'user' | 'assistant'; content: string }[];
  /** 너무 길어 빼고 보낸 앞쪽 문답의 수 */
  dropped: number;
}

/** 한 번에 보내는 글자 수의 한도 (메인 프로세스의 한도 2MB 보다 작게) */
const MAX_CHARS = 1_200_000;
/** 함께 보내는 지난 문답의 수 (메인 프로세스의 한도는 말 400마디) */
const MAX_PAIRS = 150;

type Pair = { q: string; ctx?: ChatContext | null; a?: string };

/** 답을 제대로 받은 문답만 고른다: 오류로 끝난 질문을 남기면 다음 질문에서 모델이 그것까지 다시 답한다 */
function goodPairs(msgs: ChatTurnMsg[]): Pair[] {
  const out: Pair[] = [];
  for (let i = 0; i + 1 < msgs.length; i++) {
    const u = msgs[i];
    const a = msgs[i + 1];
    if (u.role !== 'user' || a.role !== 'assistant') continue;
    if (!a.error && !a.pending && a.text) out.push({ q: u.text, ctx: u.ctx, a: a.text });
  }
  return out;
}

/**
 * 문서 내용은 한 번만 싣는다: 앞에서 보낸 것과 같으면 다시 싣지 않고, 그 뒤 고쳐져 낡은 '문서 전체'는 뺀다.
 * (문서 전체를 함께 보내면 질문할 때마다 사본이 하나씩 쌓여 비용이 불고, 모델이 옛 글을 보고 답하기도 한다)
 */
function render(pairs: Pair[]): ChatPayload['messages'] {
  const latestDoc = pairs.filter((p) => p.ctx?.label === '문서').pop()?.ctx?.text;
  const sent = new Set<string>();
  const out: ChatPayload['messages'] = [];
  for (const p of pairs) {
    let content = p.q;
    if (p.ctx) {
      const { label, text } = p.ctx;
      const key = label + '\n' + text;
      if (label === '문서' && text !== latestDoc) content += '\n\n(이때 함께 보낸 문서는 그 뒤 고쳐져 여기서는 뺐습니다.)';
      else if (sent.has(key)) content += `\n\n(함께 보내는 <${label}>의 내용은 앞에서 보낸 것과 같습니다.)`;
      else {
        sent.add(key);
        content += `\n\n<${label}>\n${text}\n</${label}>`;
      }
    }
    out.push({ role: 'user', content });
    if (p.a !== undefined) out.push({ role: 'assistant', content: p.a });
  }
  return out;
}

/** 지난 대화와 새 질문으로 요청을 만든다. 길면 오래된 문답부터 뺀다 */
export function buildChat(history: ChatTurnMsg[], question: string, ctx: ChatContext | null): ChatPayload {
  const pairs = goodPairs(history);
  const last: Pair = { q: question, ctx };
  for (let from = Math.max(0, pairs.length - MAX_PAIRS); ; from++) {
    const messages = render([...pairs.slice(from), last]);
    if (from >= pairs.length || messages.reduce((n, m) => n + m.content.length, 0) <= MAX_CHARS) return { messages, dropped: from };
  }
}

/**
 * Markdown 에 박힌 그림(data: 주소)을 자리 표시로 바꾼다.
 * 그림 한 장이 수십만 글자의 base64 로 실려 문서가 너무 크다고 막히거나 뜻 없는 글에 비용을 쓰게 된다.
 */
export function dropInlineImages(md: string): string {
  return md.replace(/!\[([^\]]*)\]\(\s*<?data:[^)]*\)/gi, (_m, alt: string) => (alt.trim() ? `[그림: ${alt.trim()}]` : '[그림]'));
}

/** 고른 모델이 목록에 없을 때 대신 쓸 모델: 같은 모델의 다른 이름표 → 그 회사의 기본 계열 → 목록의 첫 모델 */
export function pickModel(provider: string, current: string, ids: string[]): string {
  if (!ids.length || ids.includes(current)) return current;
  if (provider === 'ollama') {
    const base = current.split(':')[0];
    return ids.find((id) => id === `${current}:latest`) || ids.find((id) => id.split(':')[0] === base) || ids[0];
  }
  // 곁가지(-mini, -pro, 날짜 등)가 붙지 않은 것 가운데 앞선 것 (목록은 새 모델이 앞에 온다)
  const plain = provider === 'openai' ? /^gpt-[\d.]+$/ : provider === 'gemini' ? /^gemini-[\d.]+-flash$/ : null;
  return (plain && ids.find((id) => plain.test(id))) || ids[0];
}
