import { Marked } from 'marked';
import DOMPurify from 'dompurify';

/**
 * AI 가 만든 Markdown 을 안전한 HTML 로 (AI 패널 표시, 문서에 넣기, MCP 도구가 함께 쓴다)
 */

// 응답 속 외부 그림은 표시만으로 주소(=문서 내용)가 전송될 수 있으므로 제거한다.
// (문서에 숨겨진 지시로 조작된 응답이 데이터를 빼내는 경로 차단)
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  const el = node as Element;
  if (el.tagName === 'IMG') {
    const src = el.getAttribute('src') || '';
    if (!/^data:image\//i.test(src)) el.remove();
  }
});

/** 바깥에서 온 HTML(AI 응답, 웹 대화창에서 고른 답)을 문서에 넣어도 되게 정리한다 */
export function sanitizeAiHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'iframe', 'object', 'embed', 'video', 'audio', 'source', 'link', 'meta', 'svg', 'math', 'button', 'input', 'textarea', 'select'],
    // 인라인 CSS·대체 그림 주소 등으로 바깥에 요청이 나가지 않도록
    FORBID_ATTR: ['style', 'srcset', 'poster', 'ping', 'formaction', 'background', 'target'],
  });
}

/**
 * AI 답에 맞춘 Markdown 해석. 표준(GFM) 규칙이 한국어 글에서 어긋나는 두 가지를 고친다:
 *  - 물결표 하나는 취소선이 아니다: "1~2일, 3~4일" 의 가운데가 지워진 글로 보인다 (취소선은 ~~ 만)
 *  - 문장 부호로 끝난 굵은 글씨 뒤에 조사가 붙어도 굵게: "**중요(필수)**입니다" 의 별표가 그대로 남는다
 */
const aiMarked = new Marked({
  tokenizer: {
    // false: 표준 규칙에 맡긴다, undefined: 취소선이 아니다
    del(src) {
      return src.startsWith('~~') ? false : undefined;
    },
    emStrong(src) {
      const m = /^\*\*(?![\s*])((?:(?!\*\*)[^\n])*?)(?<![\s*])\*\*(?!\*)/.exec(src);
      if (!m || !m[1]) return false;
      return { type: 'strong', raw: m[0], text: m[1], tokens: this.lexer.inlineTokens(m[1]) };
    },
  },
});

export function renderMarkdown(md: string): string {
  return sanitizeAiHtml(aiMarked.parse(md, { gfm: true, breaks: true, async: false }) as string);
}

