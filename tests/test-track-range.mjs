// 선택 영역 AI 고치기: 답을 기다리는 동안 문서를 고쳐도 고른 글의 자리를 따라가는지 (src/editor/extensions/trackRange.ts)
import { load } from './harness.mjs';
for (const k of ['MutationObserver', 'getComputedStyle', 'Element', 'Text', 'DocumentFragment']) globalThis[k] ??= window[k];
globalThis.requestAnimationFrame ??= (f) => setTimeout(f, 0);
document.getSelection ??= () => null;
const { Editor, getExtensions, TrackRange, trackRange, TrackChanges, trackKey, ySyncPlugin, prosemirrorToYXmlFragment, Y } = await load('tests/track-range.entry.ts');

const TARGET = '고칠대상';
const find = (doc, t) => {
  let from = -1;
  doc.descendants((n, pos) => {
    if (n.isText && from < 0 && n.text.includes(t)) from = pos + n.text.indexOf(t);
  });
  return { from, to: from + t.length };
};
const open = () => {
  const ed = new Editor({ element: document.createElement('div'), extensions: [...getExtensions(), TrackChanges, TrackRange], content: `<p>첫째 문단</p><p>앞 ${TARGET} 뒤</p><p>셋째 문단</p>` });
  return { ed, r: find(ed.state.doc, TARGET) };
};
/** 자리를 따라가며 고친 뒤, 그 자리의 글 (잃었으면 null) */
const after = (ed, range, change) => {
  const t = trackRange(ed, range);
  change(t);
  const at = t.get();
  t.stop();
  if (t.get()) throw new Error('stop 뒤에도 범위가 남음');
  return at && ed.state.doc.textBetween(at.from, at.to);
};
let fail = 0;
const test = (name, got, want) => {
  if (got !== want) fail++;
  console.log(got === want ? 'OK  ' : 'FAIL', name, got === want ? '' : JSON.stringify({ got, want }));
};
const plain = (name, want, fn) => {
  const { ed, r } = open();
  test(name, after(ed, r, () => fn(ed, r)), want);
  ed.destroy();
};
const tr = (ed, f) => ed.view.dispatch(f(ed.state.tr));

plain('고치지 않음', TARGET, () => {});
plain('앞에 글을 넣음', TARGET, (ed) => tr(ed, (t) => t.insertText('끼움', 1)));
plain('앞 문단을 지움', TARGET, (ed) => tr(ed, (t) => t.delete(0, ed.state.doc.child(0).nodeSize)));
plain('뒤에 글을 넣음', TARGET, (ed, r) => tr(ed, (t) => t.insertText('끼움', r.to + 2)));
plain('바로 앞에 붙여 넣음', TARGET, (ed, r) => tr(ed, (t) => t.insertText('끼움', r.from)));
plain('바로 뒤에 붙여 넣음', TARGET, (ed, r) => tr(ed, (t) => t.insertText('끼움', r.to)));
plain('서식만 바꿈', TARGET, (ed, r) => tr(ed, (t) => t.addMark(r.from, r.to, ed.schema.marks.bold.create())));
plain('여러 번 고치고 되돌림', TARGET, (ed) => { tr(ed, (t) => t.insertText('하나', 1)); tr(ed, (t) => t.insertText('둘', 3)); ed.commands.undo(); });
plain('고른 글을 지움', null, (ed, r) => tr(ed, (t) => t.delete(r.from, r.to)));
plain('고른 글 가운데에 넣음', '고칠새대상', (ed, r) => tr(ed, (t) => t.insertText('새', r.from + 2)));
plain('문서를 새로 불러옴', null, (ed) => ed.commands.setContent('<p>다른 문서</p>'));

// 변경 내용 추적: 지운 글이 표시를 단 채 제자리로 돌아온다
const tracked = (name, want, fn) => plain(name, want, (ed, r) => { tr(ed, (t) => t.setMeta(trackKey, { enabled: true, author: '나' })); fn(ed, r); });
tracked('추적: 앞의 글을 지움', TARGET, (ed) => tr(ed, (t) => t.delete(1, 3)));
tracked('추적: 바로 앞의 글을 지움', TARGET, (ed, r) => tr(ed, (t) => t.delete(r.from - 2, r.from)));
tracked('추적: 바로 뒤의 글을 지움', TARGET, (ed, r) => tr(ed, (t) => t.delete(r.to, r.to + 2)));
tracked('추적: 앞에 글을 넣음', TARGET, (ed) => tr(ed, (t) => t.insertText('끼움', 1)));
tracked('추적: 고른 글을 지움', null, (ed, r) => tr(ed, (t) => t.delete(r.from, r.to)));

// 공동 편집: 상대가 고친 것이 Yjs 를 거쳐 들어온다
const collab = async (name, want, fn) => {
  const { ed } = open();
  const mine = new Y.Doc();
  prosemirrorToYXmlFragment(ed.state.doc, mine.getXmlFragment('p'));
  ed.view.updateState(ed.state.reconfigure({ plugins: [...ed.state.plugins, ySyncPlugin(mine.getXmlFragment('p'))] }));
  await new Promise((r) => setTimeout(r, 20));
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(mine));
  const r = find(ed.state.doc, TARGET);
  const got = after(ed, r, () => {
    const frag = other.getXmlFragment('p');
    fn(frag, (i) => frag.get(i).get(0));
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(other, Y.encodeStateVector(mine)), 'remote');
  });
  test(name, got, want);
  ed.destroy();
};
await collab('공동 편집: 상대가 앞을 고침', TARGET, (_f, text) => text(0).insert(2, ' 끼운'));
await collab('공동 편집: 상대가 앞에 되풀이되는 글자를 넣음', TARGET, (_f, text) => text(0).insert(2, '째째'));
await collab('공동 편집: 상대가 앞 문단을 지움', TARGET, (f) => f.delete(0, 1));
await collab('공동 편집: 상대가 같은 문단의 앞을 고침', TARGET, (_f, text) => text(1).insert(1, '쪽'));
await collab('공동 편집: 상대가 뒤를 고침', TARGET, (_f, text) => text(2).insert(3, '고친 '));
await collab('공동 편집: 상대가 고른 글을 고침', null, (_f, text) => text(1).insert(4, '새'));

console.log(fail ? `실패 ${fail}` : '모두 OK');
process.exit(fail ? 1 : 0);
