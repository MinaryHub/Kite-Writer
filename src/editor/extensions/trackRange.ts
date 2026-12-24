import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';

/**
 * 시간이 걸리는 일(AI 답 기다리기)을 하는 동안 문서를 고쳐도, 처음에 고른 글의 자리를 따라간다.
 * 편집기의 transaction 이벤트는 뒤따르는 변경(변경 내용 추적이 지운 글을 되돌려 넣는 것 등)을 알려 주지 않으므로 플러그인 상태로 둔다.
 */

export interface Range {
  from: number;
  to: number;
}

type Ranges = ReadonlyMap<number, Range>;
const trackRangeKey = new PluginKey<Ranges>('trackRange');

/** 고친 뒤 이 범위가 놓인 자리. 범위가 지워졌거나 어디인지 알 수 없으면 null */
function mapRange(tr: Transaction, { from, to }: Range): Range | null {
  // 공동 편집은 상대가 한 글자만 고쳐도 문서를 통째로 갈아 끼운다: 자리 옮김(mapping)이 남지 않으므로 달라진 부분을 견준다
  if (tr.getMeta('y-sync$')) {
    const start = tr.before.content.findDiffStart(tr.doc.content);
    if (start == null) return { from, to };
    let { a, b } = tr.before.content.findDiffEnd(tr.doc.content)!;
    // 같은 글자가 이어지면 앞에서 견준 자리와 뒤에서 견준 자리가 엇갈린다
    const over = Math.max(0, start - Math.min(a, b));
    a += over;
    b += over;
    if (to <= start) return { from, to };
    if (from >= a) return { from: from + b - a, to: to + b - a };
    return null;
  }
  // 범위 바로 앞뒤에 넣은 글은 범위에 넣지 않는다
  const r = { from: tr.mapping.map(from, 1), to: tr.mapping.map(to, -1) };
  return r.from < r.to ? r : null;
}

export const TrackRange = Extension.create({
  name: 'trackRange',
  addProseMirrorPlugins() {
    return [
      new Plugin<Ranges>({
        key: trackRangeKey,
        state: {
          init: () => new Map(),
          apply(tr, value) {
            const meta = tr.getMeta(trackRangeKey) as { id: number; range: Range | null } | undefined;
            if (!meta && (!tr.docChanged || !value.size)) return value;
            const next = new Map<number, Range>();
            for (const [id, range] of value) {
              const r = tr.docChanged ? mapRange(tr, range) : range;
              if (r) next.set(id, r);
            }
            if (meta?.range) next.set(meta.id, meta.range);
            else if (meta) next.delete(meta.id);
            return next;
          },
        },
      }),
    ];
  },
});

let seq = 0;

/** 범위를 따라가기 시작한다. get 은 지금 자리(잃었으면 null), 다 쓰면 stop 을 부른다 */
export function trackRange(editor: Pick<Editor, 'state' | 'view' | 'isDestroyed'>, range: Range): { get(): Range | null; stop(): void } {
  const id = ++seq;
  const set = (r: Range | null) => editor.view.dispatch(editor.state.tr.setMeta(trackRangeKey, { id, range: r }));
  set(range);
  return {
    get: () => trackRangeKey.getState(editor.state as EditorState)?.get(id) || null,
    stop: () => {
      if (!editor.isDestroyed) set(null);
    },
  };
}
