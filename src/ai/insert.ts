import { app } from '../app/controller';
import { htmlToJson } from '../formats/html';
import { writeMarkdown } from '../formats/markdown';
import { dropInlineImages, type ChatContext } from './chat';

/**
 * AI 도우미가 함께 쓰는 것: 문서·선택 영역을 AI 로 보낼 글(Markdown)로 꺼내기, AI 가 쓴 답(정리된 HTML)을 문서에 넣기
 */

/** 현재 문서 또는 선택 영역의 내용 (Markdown). 보낼 것이 없으면 null */
export function getAiContext(mode: 'doc' | 'selection' | 'none'): ChatContext | null {
  const tab = app.active;
  if (!tab || mode === 'none') return null;
  // 배포용 문서는 내용을 AI 로 보내지 않는다 (복사를 막은 문서에서 글을 꺼내는 길이 된다)
  if (tab.protect) return null;
  const ed = tab.editor;
  const { from, to, empty } = ed.state.selection;
  if (mode === 'selection') {
    if (empty) return null;
    const slice = ed.state.doc.cut(from, to);
    const md = dropInlineImages(writeMarkdown({ content: slice.toJSON(), settings: tab.settings, meta: tab.meta })).trim();
    const text = md || ed.state.doc.textBetween(from, to, '\n').trim();
    return text ? { text, label: '선택' } : null;
  }
  const text = dropInlineImages(writeMarkdown(tab.toKDocument())).trim();
  return text ? { text, label: '문서' } : null;
}

/**
 * 정리된 HTML(sanitizeAiHtml·renderMarkdown 을 거친 것)을 문서에 넣고 결과를 알린다.
 * replace: 선택 영역을 바꾼다. 아니면 선택 끝(커서 자리)에 넣는다
 */
export function insertAiHtml(html: string, replace: boolean) {
  const tab = app.active;
  if (!tab) return app.toast('내용을 넣을 문서를 먼저 여세요.', 'warn');
  // 편집기 명령은 읽기 전용이어도 문서를 바꾸므로 여기서 막는다
  if (tab.protect || !tab.editor.isEditable) return app.toast('읽기 전용 문서라 고칠 수 없습니다.', 'warn');
  // 선택이 없는데 '바꾸기'를 하면 커서 자리에 끼어든다
  if (replace && tab.editor.state.selection.empty) return app.toast('문서에서 바꿀 부분을 먼저 선택하세요.', 'warn');
  const json = htmlToJson(html);
  let content = json.content || [];
  // 한 문단이면 글자만 넣어 현재 문단 서식을 유지
  if (content.length === 1 && content[0].type === 'paragraph') content = content[0].content || [];
  if (!content.length) return app.toast('넣을 내용이 없습니다.', 'warn');
  const c = tab.editor.chain().focus();
  if (!replace) {
    const { to } = tab.editor.state.selection;
    c.setTextSelection(to);
  }
  c.insertContent(content).run();
  app.toast(replace ? '선택 영역을 바꾸었습니다.' : '문서에 넣었습니다.');
}
