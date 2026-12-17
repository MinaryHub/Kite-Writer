import { borderCss, parseBorderCss, type JNode } from './common';

/**
 * 한글이 문서에 적어 둔 배치(줄마다의 세로 자리, 개체의 자리)를 문서 노드의 화면 전용 속성으로 옮기는 셈법.
 * HWP(바이너리) 리더가 쓴다. HWPX 리더에도 같은 셈법이 들어 있다 (hwpx/reader.ts 의 convertP).
 *
 * - hwpVs   : 줄마다 [줄 위쪽, 줄 높이, 줄 아래 간격, 기준선] (px) → hwpMetrics 가 줄 상자를 그 값으로 만든다
 * - hwpTop  : 본문 블록의 쪽 안 세로 위치(px) → 쪽 나누기가 그 자리에 맞춘다
 * - hwpSeq  : 본문 블록의 차례, hwpLen: 그때의 내용 크기 → 고친 블록이 있는 쪽은 자연 배치로 흐른다
 * - float   : 떠 있는 개체(글자처럼 취급하지 않는 그림·글상자)의 자리
 */

const PT2PX = 96 / 72;
const r2 = (v: number) => Math.round(v * 100) / 100;

const INLINE_LEAVES = new Set(['image', 'hardBreak', 'footnote', 'math', 'shape', 'bookmark']);
const LEAF_BLOCKS = new Set(['pageBreak', 'columnBreak', 'horizontalRule']);
/** 쪽 나누기·단 나누기 (줄 정보를 갖지 않는 블록) */
export const isBreakBlock = (b: JNode) => b.type === 'pageBreak' || b.type === 'columnBreak';
function jsonSize(n: JNode): number {
  if (n.type === 'text') return (n.text || '').length;
  if (INLINE_LEAVES.has(n.type) || LEAF_BLOCKS.has(n.type)) return 1;
  return 2 + (n.content || []).reduce((a, c) => a + jsonSize(c), 0);
}
/** 내용 크기 (ProseMirror 의 node.content.size) */
export function jsonContentSize(n: JNode): number {
  return (n.content || []).reduce((a, c) => a + jsonSize(c), 0);
}

/**
 * 글자처럼 취급하는 표 앞의 빈칸: 한글에서는 표와 같은 줄에 있어 표를 그만큼 오른쪽으로 민다 (빈칸 폭 = 글자 크기의 절반).
 * 빈칸뿐인 문단들(blanks: 표보다 앞에 있는 것)의 폭(pt)을 표의 왼쪽 들여쓰기에 더한다. 가운데·오른쪽 정렬 표는 그대로 둔다
 */
export function indentByBlanks(table: JNode, blanks: JNode[]) {
  if (table.type !== 'table' || table.attrs?.align) return;
  let pt = 0;
  for (const b of blanks)
    for (const n of b.content || []) {
      if (n.type !== 'text') continue;
      const size = +(n.marks?.find((m) => m.type === 'textStyle')?.attrs?.fontSize || 10);
      pt += (n.text || '').length * (size / 2);
    }
  if (pt > 0.2 && pt < 200) table.attrs = { ...table.attrs, indent: r2((+table.attrs?.indent || 0) + pt) };
}

/** 빈칸 글의 폭(px): 한글의 빈칸은 글자 크기의 절반 (장평을 곱하고 자간 — 글자 크기에 대한 % — 을 더한다) */
function blankWidthPx(n: JNode): number {
  const ts = n.marks?.find((m) => m.type === 'textStyle')?.attrs || {};
  const size = +ts.fontSize > 0 ? +ts.fontSize : 10;
  const fw = +ts.fontWidth > 0 ? +ts.fontWidth / 100 : 1;
  const ls = Number.isFinite(+ts.letterSpacing) ? +ts.letterSpacing / 100 : 0;
  return (n.text || '').length * Math.max(0, size * (0.5 * fw + ls)) * PT2PX;
}

/**
 * 한 줄 문단에 글자처럼 취급하는 표 하나와 그 뒤의 글·그림이 함께 있는 것: 한글은 한 줄에 왼쪽부터 차례로 나란히 놓는다
 * (표 + 빈칸 + 그래프 그림, 표 + 글 등). 표는 블록이라 글·그림과 한 줄에 둘 수 없으므로, 표 뒤의 내용을 한 줄짜리 문단에 담아
 * 표 옆 제자리에 띄운다. paras: 표로 쪼개진 문단의 블록들 (표 앞은 빈칸만, 표는 하나).
 * line: 한글이 놓은 줄의 가로 자리 (x 는 본문·칸 왼쪽에서, px), align: 문단 정렬, seg: 그 줄의 [위쪽, 높이, 아래 간격, 기준선] (px).
 * 표는 정렬 대신 줄 안 자리만큼 들여 쓰고, 표 뒤 내용은 높이 없는 자리 표시(anchor)의 문단으로 — 그 문단의 줄 상자를 한글의
 * 줄(높이·기준선)과 같게 하므로 글은 기준선에, 그림은 글자처럼 놓인다. 자리 표시의 위쪽이 줄 위쪽이다
 * (본문에서는 부르는 쪽이 자리 표시를 그 줄의 쪽 안 위치(hwpTop)에 둔다).
 * 줄에서 가장 큰 개체가 표가 아니거나, 가운데·오른쪽 정렬인데 폭을 모르는 글이 있으면 null
 */
export function sideBySide(paras: JNode[], line: { x: number; w: number }, align: string | null | undefined, seg: number[]): { table: JNode; anchor: JNode } | null {
  const objs = paras.filter((b) => b.type !== 'paragraph');
  const table = objs.length === 1 && objs[0].type === 'table' && objs[0].attrs?.inline === true ? objs[0] : null;
  if (!table || !(seg[1] > 0)) return null;
  const om: number[] = Array.isArray(table.attrs?.outMargin) && table.attrs!.outMargin.length === 4 ? table.attrs!.outMargin.map((v: any) => +v || 0) : [0, 0, 0, 0];
  // 표 폭: 첫 줄 칸들의 폭 합
  let tw = 0;
  for (const c of table.content?.[0]?.content || []) {
    const cw = c.attrs?.colwidth;
    if (!Array.isArray(cw) || !cw.length) return null;
    for (const w of cw) tw += +w || 0;
  }
  const tH = (+table.attrs?.hwpH || 0) + om[2] + om[3];
  if (!(tw > 0) || !(tH > 0)) return null;
  const ti = paras.indexOf(table);
  // 표 앞: 빈칸만 (표를 그만큼 민다)
  let lead = 0;
  for (const b of paras.slice(0, ti))
    for (const n of b.content || []) {
      if (n.type === 'text' && !(n.text || '').trim()) lead += blankWidthPx(n);
      else return null;
    }
  // 표 뒤: 빈칸·글·그림
  const rest: JNode[] = [];
  let restW = 0;
  let text = false;
  let shown = false;
  let size: number | null = null;
  for (const b of paras.slice(ti + 1)) {
    if (size == null && +b.attrs?.fontSize > 0) size = +b.attrs!.fontSize;
    for (const n of b.content || []) {
      if (n.type === 'text') {
        if ((n.text || '').trim()) text = shown = true;
        else restW += blankWidthPx(n);
      } else if (n.type === 'image' && !n.attrs?.float && +n.attrs?.width > 0 && +n.attrs?.height > 0) {
        if (+n.attrs!.height > tH + 1) return null;
        restW += +n.attrs!.width;
        shown = true;
      } else return null;
      rest.push(n);
    }
  }
  if (!shown || (text && (align === 'right' || align === 'center'))) return null;
  // 정렬: 줄 폭에서 남는 만큼 (가운데·오른쪽). 양쪽·배분 정렬은 왼쪽부터
  const tOuter = om[0] + tw + om[1];
  const free = Math.max(0, line.w - (lead + tOuter + restW));
  const x0 = line.x + (align === 'right' ? free : align === 'center' ? free / 2 : 0);
  const { align: _drop, ...ta } = table.attrs || {};
  table.attrs = { ...ta, indent: r2(((x0 + lead) * 72) / 96) };
  const rx = x0 + lead + tOuter;
  const H = Math.max(seg[1], tH);
  const base = seg[3] >= seg[1] * 0.6 ? seg[3] : seg[1] * 0.85;
  const p: JNode = { type: 'paragraph', attrs: size ? { fontSize: size } : {}, content: rest };
  p.attrs = { ...p.attrs, hwpLen: jsonContentSize(p), hwpLines: [[0, r2(Math.max(10, line.x + line.w - rx))]], hwpVs: [[0, r2(H), 0, r2(base + (H - seg[1]))]] };
  const anchor: JNode = { type: 'textBox', attrs: { width: null, height: null, padding: [0, 0, 0, 0], float: { x: r2(rx), y: 0 } }, content: [p] };
  return { table, anchor };
}

/**
 * 글자처럼 취급하는 표는 문단의 첫 줄에 놓인 글자다: 문단의 왼쪽 여백과 첫 줄 들여쓰기만큼 오른쪽에서 시작한다
 * (내어쓰기 문단의 첫 줄은 왼쪽 여백에서 시작). 가운데·오른쪽 정렬 표는 부르는 쪽에서 가른다
 */
export function indentByPara(table: JNode, pp: { indentLeft: number; textIndent: number }) {
  if (table.type !== 'table' || !table.attrs?.inline || table.attrs?.align) return;
  const pt = (pp.indentLeft || 0) + Math.max(0, pp.textIndent || 0);
  if (pt > 0.05 && pt < 400) table.attrs = { ...table.attrs, indent: r2((+table.attrs?.indent || 0) + pt) };
}

/**
 * 칸·글상자 안에서 자리를 차지하는 그림(글자처럼 취급하지 않는 그림)만 든 문단: 한글에서 그림은 문단 상자의 맨 위에서 시작하고
 * 문단의 빈 글 줄은 그림에 덮인다 — 칸의 내용 높이는 그림 높이다. Kite 는 그림을 줄 안에 놓으므로 문단 위·아래 간격을 없앤다
 */
export function flowPicturePara(para: JNode) {
  if (para.type !== 'paragraph') return;
  const kids = para.content || [];
  if (!kids.length || !kids.every((n) => n.type === 'image' && !n.attrs?.float)) return;
  if (!para.attrs || (para.attrs.spaceBefore == null && para.attrs.spaceAfter == null)) return;
  const a = { ...para.attrs };
  delete a.spaceBefore;
  delete a.spaceAfter;
  para.attrs = a;
}

/**
 * 자리를 차지하는(위아래로 글을 밀어내는) 문단 기준 표가 앞 쪽에 남았는가: 글이 있는 문단이 쪽 나누기 없이 새 쪽 맨 위에서
 * 시작했는데(첫 줄이 밀리지 않았다) 표의 세로 자리가 그 첫 줄에 걸친다. 글과 표는 겹칠 수 없으므로 표는 앞 쪽 끝에 놓이고
 * 글만 다음 쪽으로 넘어온 것이다 (한글 PDF 로 확인). 빈 문단은 한글 판에 따라 표가 줄을 덮을 수 있어 해당하지 않는다
 */
export function leftOnPrevPage(
  segV: number[][],
  wrap: string,
  vRel: string,
  vOff: number,
  o: { inSub: boolean; hwpPage: boolean; pageBreak: boolean; hasText?: boolean },
): boolean {
  if (o.inSub || !o.hwpPage || o.pageBreak || !o.hasText || !segV.length) return false;
  return wrap === 'TOP_AND_BOTTOM' && vRel === 'PARA' && segV[0][0] <= 4 && vOff < Math.max(4, segV[0][1]);
}

/**
 * 글자처럼 취급하는 표가 문단의 첫 줄을 차지하고 같은 문단의 글이 그 아래 줄들에 이어지는 문단 ([표, 글 문단]으로 나뉜다):
 * 글 문단에 한글의 줄 자리(둘째 줄부터)를 단다. 표가 놓인 줄은 글자 위치 0 에서, 글의 첫 줄은 표 바로 뒤(컨트롤 글자 8개)에서
 * 시작해야 한다. lineSegs: 줄마다 [한글 글자 위치, 줄 폭], at: 한글 글자 위치 → 글 문단 안 위치. 해당하면 true
 */
export function tableThenText(paras: JNode[], segV: number[][], lineSegs: number[][], at: Map<number, number>): boolean {
  if (paras.length !== 2 || paras[0].type !== 'table' || paras[0].attrs?.inline !== true || paras[1].type !== 'paragraph') return false;
  if (segV.length < 2 || lineSegs.length !== segV.length || lineSegs[0][0] !== 0 || lineSegs[1][0] !== 8) return false;
  const rest = lineSegs.slice(1);
  if (at.get(8) !== 0 || !rest.every((s) => at.has(s[0]))) return false;
  // 글의 줄들은 표 줄 아래로 같은 쪽에서 이어져야 한다 (쪽을 넘는 문단은 쪽 나누기가 줄 자리로 가린다)
  if (!(segV[1][0] > segV[0][0])) return false;
  const q = paras[1];
  q.attrs = { ...q.attrs, hwpLen: jsonContentSize(q), hwpLines: rest.map((s) => [at.get(s[0])!, r2(s[1])]), hwpVs: segV.slice(1) };
  return true;
}

/**
 * [표, 글 문단]으로 나뉜 문단의 쪽 안 자리: 표는 첫 줄 자리에, 글 문단은 그다음 줄 자리에 (문단 위 간격은 표가 놓인 줄 앞에
 * 이미 들었으므로 글 문단에서는 뺀다)
 */
export function placeTableThenText(paras: JNode[], segV: number[][]) {
  const [t, q] = paras;
  t.attrs = { ...t.attrs, hwpTop: r2(segV[0][0] + (+(t.attrs?.outMargin?.[2] || 0))) };
  const qa: Record<string, any> = { ...q.attrs, hwpTop: r2(segV[1][0]) };
  delete qa.spaceBefore;
  q.attrs = qa;
}

/**
 * 줄 정보가 낡은 그림 줄인가: 한 줄 문단인데 줄 안에 놓인(글자처럼 취급하는) 그림이 적힌 줄 높이보다 높다. 그림을 붙여 넣은 뒤
 * 한글이 다시 배치하지 않은 채 저장된 문서에서 본다 (한글은 열 때 다시 배치한다). 돌려주는 값은 그 그림의 높이(px), 아니면 0
 */
export function staleImageLine(para: JNode, segV: number[][]): number {
  if (para.type !== 'paragraph' || segV.length !== 1) return 0;
  let h = 0;
  for (const n of para.content || []) if (n.type === 'image' && !n.attrs?.float && !n.attrs?.pad) h = Math.max(h, +n.attrs?.height || 0);
  return h > segV[0][1] + 1.5 ? h : 0;
}

/**
 * 쪽·종이의 아래(가운데)에 맞춘 떠 있는 표의 쪽 안 위쪽 (본문 맨 위에서, px): 기준 높이에서 표 높이와 오프셋을 거꾸로 센다.
 * 공문 양식의 결재란처럼 쪽 맨 아래에 붙여 둔 표 (한글 PDF 로 확인). rel: 세로 기준 (PAPER 종이, 그 밖은 쪽 본문)
 */
export function pageAnchoredTop(p: ObjPos, rel: string, g: PageGeomPx): number {
  const refH = rel === 'PAPER' ? g.H : g.bodyH;
  const base = rel === 'PAPER' ? -g.mt : 0;
  return base + (p.vAl === 'CENTER' ? (refH - p.h) / 2 + p.vOff : refH - p.h - p.vOff - p.omB);
}

/**
 * 칸·글상자 안에서 자리를 차지하는 문단 기준 표가 문단의 줄을 밀어내지 않고 놓였을 때, 표를 끌어올릴 높이 (음수 px, 해당 없으면 0).
 * 한글은 빈 문단의 줄을 제자리에 둔 채 표를 '문단 위쪽 + 세로 오프셋'에 놓아 그 줄을 덮는다 (뒤 내용은 표 아래에서 이어진다).
 * Kite 는 표를 문단 뒤에 흘리므로 문단이 차지한 높이만큼 표가 내려간다: 그만큼 표의 위 여백에서 뺀다 (표의 hwpGap).
 * 글이 있는 문단은 표가 그 줄들 아래에 놓일 때만 (줄과 겹치는 표는 한글이 열 때 글을 밀어낸다)
 */
export function coveredLineLift(segV: number[][], p: ObjPos, pp: ParaBox, hasText: boolean): number {
  if (!segV.length || p.inline || p.wrap !== 'TOP_AND_BOTTOM' || p.vAl !== 'TOP') return 0;
  const org = Math.max(0, segV[0][0] - pp.spaceBefore * PT2PX);
  const l = segV[segV.length - 1];
  // 표 아래로 밀려난 줄이 있으면 (표가 문단 가운데에 낀다) 해당하지 않는다
  const tTop = org + p.vOff + p.omT;
  if (segV.some((s) => s[0] >= tTop + p.h - 0.5)) return 0;
  if (hasText && tTop < l[0] + l[1] - 1) return 0;
  const end = l[0] + l[1] + l[2] + (pp.spaceAfter || 0) * PT2PX;
  const up = org - end;
  return up < -0.5 && up > -2000 ? r2(up) : 0;
}

/**
 * 글자처럼 취급하는 그림의 위·아래 캡션 (그림 하나뿐인 한 줄 문단): 한글은 캡션을 그림과 한 줄 상자에 둔다 — 줄 높이 = 그림 +
 * 캡션과의 간격 + 캡션 글 (한글 PDF 로 확인). 캡션 문단을 그 줄 뒤(앞)에 따로 세우면 캡션만큼 뒤 내용이 밀려 쪽이 넘어가므로,
 * 그림 줄의 높이에서 캡션 몫을 덜고 캡션 문단의 줄 자리를 그림 줄에 이어 붙인다 (본문에서는 쪽 안 자리 hwpTop 도 단다).
 * 줄 높이가 '그림 + 간격 + 캡션'과 맞지 않으면(옆 캡션, 낡은 줄 정보) 그대로 둔다.
 * blocks: 문단에서 나온 블록들 (줄 자리를 단 뒤), caps: 캡션 문단들 (줄 자리는 캡션 상자 기준), gap: 그림과 캡션 사이 (px).
 * 돌려주는 값: 위 캡션이면 그 첫 문단 (이 문단 묶음의 첫 블록: 새 쪽 표시를 받는다), 아니면 null.
 *
 * 캡션 달린 그림이 줄마다 하나씩 여럿인 문단 (caps.sizes 로 그림마다의 캡션 문단 수를 알 때): 한글은 줄마다 '그림 + 캡션'을
 * 한 줄 상자에 둔다 (d022 3쪽: 두 그림의 캡션이 각 그림 바로 아래. 한글 PDF 로 확인). 문단을 줄마다 그림 하나인 문단으로 나누고
 * 그 뒤에 그 그림의 캡션을 붙인다 (blocks 안에서 바꾸고, 캡션 목록은 비운다)
 */
export function captionInLine(blocks: JNode[], caps: { before: JNode[]; after: JNode[]; gap?: number; sizes?: { n: number; gap: number }[] }): JNode | null {
  const top = caps.before.length > 0;
  const list = top ? caps.before : caps.after;
  if (!list.length || (caps.before.length && caps.after.length)) return null;
  const paras = blocks.filter((b) => !isBreakBlock(b) && !b.attrs?.float);
  const one = paras.length === 1 && paras[0].type === 'paragraph' ? paras[0] : null;
  const vs = one?.attrs?.hwpVs as number[][] | undefined;
  const kids = one?.content || [];
  if (!one || !Array.isArray(vs) || !kids.length || vs.length !== kids.length) return null;
  if (kids.some((k) => k.type !== 'image' || k.attrs?.float || k.attrs?.pad)) return null;
  const inBody = typeof one.attrs?.hwpTop === 'number';
  const sbOf = (b: JNode) => (+b.attrs?.spaceBefore || 0) * PT2PX;
  const okGap = (g: number | undefined): g is number => g != null && g >= 0 && g < 400;
  /** 그림 줄 하나(줄 자리 row, 그림 높이 h)와 그 캡션들: 맞으면 고칠 일(함수), 안 맞으면 null */
  const plan = (row: number[], h: number, capList: JNode[], gapPx: number, owner: JNode, sb: number) => {
    // 캡션 글의 높이: 마지막 줄의 글자 아래까지
    let capH = 0;
    for (const c of capList) {
      const cv = c.attrs?.hwpVs as number[][] | undefined;
      if (c.type !== 'paragraph' || !Array.isArray(cv) || !cv.length) return null;
      const l = cv[cv.length - 1];
      capH = Math.max(capH, l[0] + l[1]);
    }
    const [v0, H, S] = row;
    const gap = r2(gapPx);
    const imgH = H - capH - gap;
    if (!(capH > 0) || Math.abs(imgH - h) > 2) return null;
    /** 캡션 상자의 위쪽과 그림 줄의 위쪽 */
    const capTop = top ? v0 : v0 + imgH + gap;
    const imgTop = top ? v0 + capH + gap : v0;
    return () => {
      capList.forEach((c, k) => {
        const cv = (c.attrs!.hwpVs as number[][]).map((l) => [r2(capTop + l[0]), l[1], l[2], l[3]]);
        // 캡션의 마지막 줄 아래: 위 캡션은 그림과의 간격, 아래 캡션은 그 줄(그림 줄)의 줄 아래 간격 — 자연 배치로도 뒤 내용이 제자리에 온다
        if (k === capList.length - 1) cv[cv.length - 1][2] = top ? gap : S;
        c.attrs = { ...c.attrs, hwpVs: cv, ...(inBody ? { hwpTop: r2(cv[0][0] - sbOf(c)) } : {}) };
      });
      owner.attrs = { ...owner.attrs, hwpVs: [[r2(imgTop), r2(imgH), top ? S : gap, r2(imgH * 0.85)]], ...(inBody ? { hwpTop: r2(imgTop - sb) } : {}) };
    };
  };
  if (kids.length === 1) {
    if (!okGap(caps.gap)) return null;
    const fix = plan(vs[0], +kids[0].attrs?.height || 0, list, caps.gap, one, sbOf(one));
    if (!fix) return null;
    fix();
    return top ? list[0] : null;
  }
  // 줄마다 그림 하나: 줄 시작이 그림마다 (한글이 적은 줄 폭이 있어야 줄을 안다)
  const sizes = caps.sizes;
  const lines = one.attrs?.hwpLines as [number, number][] | undefined;
  if (!sizes || sizes.length !== kids.length || sizes.reduce((s, x) => s + x.n, 0) !== list.length || !sizes.every((x) => x.n > 0 && okGap(x.gap))) return null;
  if (!Array.isArray(lines) || lines.length !== kids.length || lines.some((l, i) => l[0] !== i)) return null;
  const at = blocks.indexOf(one);
  if (at < 0) return null;
  const { hwpLines: _l, hwpVs: _v, hwpLen: _n, spaceBefore, spaceAfter, textIndent, ...base } = one.attrs!;
  const fixes: (() => void)[] = [];
  const out: JNode[] = [];
  let from = 0;
  for (let i = 0; i < kids.length; i++) {
    const last = i === kids.length - 1;
    // 문단 위 간격·첫 줄 들여쓰기는 첫 문단에만, 아래 간격은 마지막 문단에만
    const p: JNode = { type: 'paragraph', attrs: { ...base, ...(i === 0 ? { spaceBefore, textIndent } : {}), ...(last ? { spaceAfter } : {}), hwpLines: [[0, lines[i][1]]] }, content: [kids[i]] };
    const capList = list.slice(from, from + sizes[i].n);
    from += sizes[i].n;
    const fix = plan(vs[i], +kids[i].attrs?.height || 0, capList, sizes[i].gap, p, i === 0 ? sbOf(one) : 0);
    if (!fix) return null;
    fixes.push(fix);
    if (top) out.push(...capList, p);
    else out.push(p, ...capList);
  }
  for (const f of fixes) f();
  blocks.splice(at, 1, ...out);
  list.length = 0;
  return top ? out[0] : null;
}

/**
 * 떠 있는 표(글자처럼 취급하지 않는 표)의 가로 자리: 문단 정렬이 아니라 개체의 가로 기준·맞춤·오프셋을 따른다.
 * 왼쪽 맞춤이면 기준(문단: 문단 왼쪽 여백, 종이: 용지 왼쪽 끝, 쪽·단: 본문 왼쪽)에서 오프셋만큼, 가운데·오른쪽은 표 정렬로.
 * 길이는 pt (marginLeft: 본문 왼쪽 여백). box(본문의 표만): 기준 폭(쪽·단: 본문 폭, 종이: 용지 폭)과 표 폭 — 가운데·오른쪽 맞춤에
 * 오프셋이 있으면 그 자리를 왼쪽에서 잰 거리로 바꿔 놓는다 (공문의 직인 표: 쪽 가운데에서 오른쪽으로 띄운다)
 */
export function floatTableX(table: JNode, p: { hAl: string; hRel: string; hOff: number }, pp: { indentLeft: number }, marginLeft: number, box?: { refW: number; w: number }) {
  if (table.type !== 'table' || table.attrs?.inline) return;
  const right = p.hAl === 'RIGHT' || p.hAl === 'OUTSIDE';
  if ((p.hAl === 'CENTER' || right) && box && Math.abs(p.hOff) > 0.5 && box.refW > 0 && box.w > 0 && p.hRel !== 'PARA') {
    const x = (p.hRel === 'PAPER' ? -marginLeft : 0) + (right ? box.refW - box.w - p.hOff : (box.refW - box.w) / 2 + p.hOff);
    const a: Record<string, any> = { ...table.attrs, indent: r2(x) };
    delete a.align;
    table.attrs = a;
    return;
  }
  if (p.hAl === 'CENTER') table.attrs = { ...table.attrs, align: 'center' };
  else if (right) table.attrs = { ...table.attrs, align: 'right' };
  else {
    const pt = (p.hRel === 'PARA' ? pp.indentLeft || 0 : p.hRel === 'PAPER' ? -marginLeft : 0) + p.hOff;
    if (Math.abs(pt) > 0.05 && Math.abs(pt) < 190) table.attrs = { ...table.attrs, indent: r2((+table.attrs?.indent || 0) + pt) };
  }
}

/**
 * 문단 머리(글머리표·문단 번호)의 모양: 한글의 '문단 번호 모양'.
 * 머리의 폭 = 머리 글자의 폭 + 너비 조정(adj) + 본문과의 거리(글자 크기의 pct%, 또는 gap).
 * auto(자동 내어쓰기)면 둘째 줄부터 머리 폭만큼 들어가 첫 줄의 본문 시작과 나란하다
 */
export interface ParaHead {
  align: 'left' | 'center' | 'right';
  auto: boolean;
  /** 너비 조정 (pt) */
  adj: number;
  /** 본문과의 거리: 글자 크기에 대한 비율(%) 또는 값(pt) */
  pct: number | null;
  gap: number | null;
  /** 머리 글자의 글자 모양 (없으면 문단 첫 글자의 모양) */
  charPr?: string | number | null;
}

/** 머리 글자에 붙이는 마크 (hwpMetrics 가 머리의 폭과 내어쓰기를 만든다). 길이는 px */
export function headMark(h: ParaHead): { type: string; attrs: Record<string, any> } {
  return { type: 'paraHead', attrs: { align: h.align, auto: h.auto, adj: r2(h.adj * PT2PX), pct: h.pct, gap: h.gap == null ? null : r2(h.gap * PT2PX) } };
}

/** 개체의 자리 정보 (px) */
export interface ObjPos {
  /** 글자처럼 취급 */
  inline: boolean;
  wrap: 'SQUARE' | 'TOP_AND_BOTTOM' | 'BEHIND_TEXT' | 'IN_FRONT_OF_TEXT';
  vRel: 'PAPER' | 'PAGE' | 'PARA';
  hRel: 'PAPER' | 'PAGE' | 'COLUMN' | 'PARA';
  vAl: 'TOP' | 'CENTER' | 'BOTTOM';
  hAl: 'LEFT' | 'CENTER' | 'RIGHT';
  vOff: number;
  hOff: number;
  w: number;
  h: number;
  omT: number;
  omB: number;
  /** 왼쪽·오른쪽 바깥 여백 (없으면 0) */
  omL?: number;
  omR?: number;
}

/** 용지 크기와 본문 자리 (px) */
export interface PageGeomPx {
  W: number;
  H: number;
  ml: number;
  mt: number;
  bodyW: number;
  bodyH: number;
}

/** 문단 모양 가운데 배치에 쓰는 값 (pt) */
export interface ParaBox {
  spaceBefore: number;
  /** 문단 아래 간격 (pt). 없으면 0 */
  spaceAfter?: number;
  indentLeft: number;
  indentRight: number;
  textIndent: number;
}

/** 리더가 문단들을 읽는 동안 이어 가는 값 */
export interface LayoutState {
  /** 앞 본문 문단의 마지막 줄이 끝난 자리 (px) */
  prevEndV: number;
  /** 본문 블록의 차례 */
  seq: number;
  /**
   * 앞 본문 문단에 딸려 그 문단 자리에 놓인 표(자리를 차지하는 문단 기준 표: 문단의 줄을 덮는다)의 아래 끝 (쪽 안, px. 없으면 0).
   * 다음 문단이 그보다 위에서 시작하면 새 쪽이다 — 표가 쪽을 넘어 이어졌을 수 있다
   */
  prevFloatEnd?: number;
}

/** 한글 문서에 적힌 개체 자리 (저장할 때 그대로 되돌려 쓴다): 본문과의 배치, 세로·가로 기준과 맞춤, 오프셋·바깥 여백(HWPUNIT) */
export interface FloatHw {
  wrap: string;
  vr: string;
  hr: string;
  va: string;
  ha: string;
  vo: number;
  ho: number;
  /** 바깥 여백 [왼, 오른, 위, 아래] */
  om?: number[];
}

export interface FloatAt {
  x: number;
  y: number;
  behind?: boolean;
  hw?: FloatHw;
  /** 쪽·종이 기준으로 놓인 개체: 쪽 본문 맨 위에서의 세로 자리(px). 쪽 나누기가 끝난 뒤 그 자리에 놓는다 */
  py?: number;
}

/** 문단 하나의 배치 셈 */
export class ParaLayout {
  /** 떠 있는 개체: 문단 앞에 놓는 블록(글상자·글을 밀어낸 표)과 문단 뒤에 놓는 표 */
  readonly before: JNode[] = [];
  readonly after: JNode[] = [];
  private leadTables: { node: JNode; h: number; omB: number; omT: number }[] = [];
  private tableTops = new Map<JNode, number>();
  private prevEnd: number;
  /** 앞 문단에 딸린 표의 아래 끝 (LayoutState.prevFloatEnd: 이 문단을 읽기 전의 값) */
  private prevFloat = 0;

  constructor(
    /** 줄마다 [줄 위쪽, 줄 높이, 줄 아래 간격, 기준선] (px) */
    readonly segV: number[][],
    private o: {
      inSub: boolean;
      width?: number;
      geom: () => PageGeomPx;
      hwpPage: boolean;
      pageBreak: boolean;
      pp: ParaBox;
      state: LayoutState;
      origin?: { x: number; y: number };
      /** 첫 줄의 가로 자리 (본문·칸 왼쪽에서, px)와 문단 정렬: 한 줄에 나란히 놓인 표와 글·그림을 그 자리에 놓는 데 쓴다 */
      line0?: { x: number; w: number };
      align?: string | null;
      /** 문단에 글이 있다 (빈칸·컨트롤뿐이 아니다) */
      hasText?: boolean;
      /** 칸·글상자 안: 같은 칸의 앞 문단이 끝난 자리(px, 칸 안 세로 위치). 칸의 첫 문단이면 0, 모르면 null */
      subPrevEnd?: number | null;
    },
  ) {
    this.prevEnd = o.hwpPage || o.pageBreak ? 0 : o.state.prevEndV;
    if (!o.inSub) {
      this.prevFloat = o.state.prevFloatEnd || 0;
      o.state.prevFloatEnd = 0;
    }
    if (!o.inSub && segV.length) {
      const l = segV[segV.length - 1];
      o.state.prevEndV = l[0] + l[1] + l[2];
    }
  }

  /**
   * 자리를 차지하는 개체가 이 문단의 첫 줄을 아래로 밀어냈는가. 한글 판에 따라 빈 문단의 줄을 개체 아래로 밀기도 하고
   * 제자리에 둔 채 개체가 덮기도 하므로, 첫 줄이 앞 문단 끝에서 개체 높이만큼 떨어져 있는지로 가린다
   */
  pushed(h: number, omB: number, vOff: number, omT = 0): boolean {
    const segV = this.segV;
    if (!segV.length || vOff >= Math.max(4, segV[0][1])) return false;
    const v0 = segV[0][0];
    if (this.o.inSub) return pushedInBox(v0, h, omB, this.o.subPrevEnd);
    // 새 쪽으로 넘어온 문단: 쪽 맨 위가 아니면 개체에 밀려 내려온 것. 다만 앞 문단에 딸린 표가 쪽을 넘어와 이 쪽 위쪽을 차지했을 수
    // 있으면, 줄이 꼭 이 개체 높이만큼 내려와 있을 때만 이 개체가 민 것이다 (아니면 줄은 넘어온 표 아래에 있고 개체가 그 줄을 덮는다)
    if (this.o.hwpPage) return v0 > 4 && (!(this.prevFloat > 0) || v0 <= h + omB + omT + this.o.pp.spaceBefore * PT2PX + 3);
    return h > 4 && v0 - this.prevEnd >= 0.9 * h - 1;
  }

  /** 떠 있는 개체의 자리: x 는 본문(칸) 왼쪽, y 는 문단 상자 위쪽 기준 px. 흐름 안에 둘 개체면 null */
  floatPos(p: ObjPos): FloatAt | null {
    // 가로선·세로선은 한쪽 크기가 0 이다
    if (p.inline || (!(p.w > 0) && !(p.h > 0))) return null;
    const { inSub, pp } = this.o;
    // 칸·글상자 안에서 자리를 차지하는 개체는 칸의 내용 높이에 든다: 흐름 안에 둔다
    if (inSub && p.wrap === 'TOP_AND_BOTTOM') return null;
    const sb = pp.spaceBefore * PT2PX;
    const v0 = this.segV.length ? this.segV[0][0] : null;
    const g = this.o.geom();
    // 칸·글상자 안의 개체는 문단 기준으로만 놓인다. 머리말·꼬리말·바탕쪽(origin)은 종이에서의 자리를 알므로 종이·쪽 기준도 된다
    const origin = this.o.origin;
    const vRel = inSub && !origin ? 'PARA' : p.vRel;
    let y: number;
    let py: number | null = null;
    // 문단 기준의 세로 자리는 문단 위 간격 앞(문단 상자의 위쪽)에서 잰다: 위 간격을 주면 줄은 내려가도 개체는 제자리다 (한글 PDF 로 확인).
    // 쪽 맨 위에서 위 간격이 빠진 문단(줄 자리가 위 간격보다 작다)은 줄 자리가 기준이다
    if (vRel === 'PARA') y = p.wrap === 'TOP_AND_BOTTOM' && this.pushed(p.h, p.omB, p.vOff) ? sb - p.omB - p.h : (v0 != null && v0 < sb - 0.5 ? sb : 0) + p.vOff + p.omT;
    else {
      const refH = vRel === 'PAPER' ? g.H : g.bodyH;
      const top = vRel === 'PAPER' ? -g.mt : 0;
      // 바깥 여백: 개체는 여백 상자 안쪽에 놓인다
      const Y = top + (p.vAl === 'CENTER' ? (refH - p.h) / 2 + p.vOff : p.vAl === 'BOTTOM' ? refH - p.h - p.vOff - p.omB : p.vOff + p.omT);
      if (origin) y = Y + g.mt - origin.y - ((v0 ?? sb) - sb);
      else {
        // 본문: 문단 첫 줄의 쪽 안 위치를 알면 그것으로 어림하고, 쪽 나누기가 끝나면 쪽 기준 자리(py)에 놓는다
        y = v0 != null ? Y - (v0 - sb) : 0;
        py = Y;
      }
    }
    const colW = inSub ? this.o.width ?? 0 : g.bodyW;
    let base = 0;
    let refW = colW;
    if (p.hRel === 'PARA') {
      base = pp.indentLeft * PT2PX;
      refW = colW - (pp.indentLeft + pp.indentRight) * PT2PX;
    } else if (p.hRel === 'PAPER' && (!inSub || origin)) {
      base = -(origin ? origin.x : g.ml);
      refW = g.W;
    } else if (p.hRel === 'PAGE' && origin) {
      base = g.ml - origin.x;
      refW = g.bodyW;
    }
    const omL = p.omL || 0;
    const x = base + (!(refW > 0) ? p.hOff + omL : p.hAl === 'CENTER' ? (refW - p.w) / 2 + p.hOff : p.hAl === 'RIGHT' ? refW - p.w - p.hOff - (p.omR || 0) : p.hOff + omL);
    const hw: FloatHw = { wrap: p.wrap, vr: p.vRel, hr: p.hRel, va: p.vAl, ha: p.hAl, vo: Math.round(p.vOff * 75), ho: Math.round(p.hOff * 75), om: [p.omL || 0, p.omR || 0, p.omT, p.omB].map((v) => Math.round(v * 75)) };
    return { x: r2(x), y: r2(y), ...(p.wrap === 'BEHIND_TEXT' ? { behind: true } : {}), ...(py != null ? { py: r2(py) } : {}), hw };
  }

  /** 문단 상자의 왼쪽 (CSS margin-left, px): 문단 안에 띄우는 그림의 x 는 이만큼 뺀다 */
  paraLeft(): number {
    return (this.o.pp.indentLeft + Math.max(0, -this.o.pp.textIndent)) * PT2PX;
  }

  /**
   * 떠 있는 표(글자처럼 취급하지 않는 표)를 놓는다: 문단의 글을 쪼개지 않고, 글을 밀어낸 표는 글 앞에, 그 밖에는 뒤에.
   * 줄 정보가 없거나 글자처럼 취급하는 표면 false (부르는 쪽이 흐름 안에 놓는다)
   */
  placeTable(blocks: JNode[], table: JNode, p: ObjPos): boolean {
    if (p.inline) return false;
    if (!this.segV.length) {
      // 줄 정보가 없는 문단(한글이 배치하지 않은 파일): 쪽·종이의 아래나 가운데에 맞춘 표는 줄과 상관없이 자리가 정해진다
      // (공문의 결재란·직인: 쪽 아래에 맞춘 표). 그 밖의 표는 흐름 안에 둔다
      if (this.o.inSub || p.vRel === 'PARA' || (p.vAl !== 'BOTTOM' && p.vAl !== 'CENTER')) return false;
      this.after.push(...blocks);
      this.tableTops.set(table, pageAnchoredTop(p, p.vRel, this.o.geom()));
      return true;
    }
    if (leftOnPrevPage(this.segV, p.wrap, this.o.inSub ? 'PARA' : p.vRel, p.vOff, this.o)) {
      // 표는 앞 쪽 끝에 남고 글만 새 쪽으로 넘어왔다: 표를 글 앞에 흐르게 둔다 (앞 블록 바로 뒤)
      this.before.push(...blocks);
      return true;
    }
    if (this.pushed(p.h, p.omB, p.vOff, p.omT)) {
      this.before.push(...blocks);
      this.leadTables.push({ node: table, h: p.h, omB: p.omB, omT: p.omT });
    } else {
      this.after.push(...blocks);
      const rel = this.o.inSub ? 'PARA' : p.vRel;
      // 문단 기준: 문단 위 간격 앞에서 잰다 (floatPos 와 같다)
      const org = Math.max(0, this.segV[0][0] - this.o.pp.spaceBefore * PT2PX);
      // 문단 기준 표를 위로 올린 오프셋(음수)이 본문 위로 나가면 한글은 본문 맨 위에 붙여 놓는다 (h057: 쪽 첫 문단의 표, 오프셋 -14px —
      // 자리를 모르는 표로 두면 빈 문단 줄 아래로 흘러 표가 40px 내려가고 마지막 줄이 다음 쪽으로 넘어간다). 칸 안은 그대로
      if (p.vAl === 'TOP') this.tableTops.set(table, rel === 'PARA' ? (this.o.inSub ? org + p.vOff : clampAboveBody(org + p.vOff)) + p.omT : rel === 'PAPER' ? p.vOff + p.omT - this.o.geom().mt : p.vOff + p.omT);
      else if (rel !== 'PARA') this.tableTops.set(table, pageAnchoredTop(p, rel, this.o.geom()));
      // 표가 차지하는 자리는 문단 위끝부터 '표 높이 + 위·아래 바깥 여백'이다: 아래로 내린 세로 오프셋은 들지 않는다 (h114: 오프셋 16px 인 표 뒤
      // 문단이 표 그림의 아래 끝보다 16px 위에 놓여 있다 — 오프셋까지 넣어 견주면 그 문단을 새 쪽의 시작으로 잘못 본다)
      if (!this.o.inSub && rel === 'PARA' && p.vAl === 'TOP' && p.wrap === 'TOP_AND_BOTTOM') this.o.state.prevFloatEnd = Math.max(this.o.state.prevFloatEnd || 0, org + Math.min(0, p.vOff) + p.omT + p.h + p.omB);
      if (this.o.inSub) {
        const up = coveredLineLift(this.segV, p, this.o.pp, !!this.o.hasText);
        if (up) table.attrs = { ...table.attrs, hwpGap: up };
      }
    }
    return true;
  }

  /**
   * 마무리: blocks(흐름 안 블록, 쪽 나누기 포함)에 줄 자리·쪽 안 위치·차례를 달고 떠 있는 블록을 앞뒤에 놓는다.
   * lines: 줄 첫 자리 목록([문단 안 위치, 줄 폭]) — 모두 찾았을 때만. floating: 자리를 모르는 떠 있는 그림이 줄 안에 있다
   */
  finish(blocks: JNode[], lines: [number, number][] | null, floating: boolean, tail?: { lineSegs: number[][]; at: Map<number, number> }): { blocks: JNode[]; lead: JNode | null } {
    const { segV } = this;
    const { inSub, pp, state } = this.o;
    let paras = blocks.filter((b) => !isBreakBlock(b));
    let sideAnchor: JNode | null = null;
    // 글자처럼 취급하는 표·글상자 하나와 빈칸뿐인 글: 한글에서는 한 줄(개체 높이)이다
    if (segV.length === 1 && paras.length > 1) {
      const objs = paras.filter((b) => b.type !== 'paragraph');
      const blank = (b: JNode) => b.type === 'paragraph' && (b.content || []).every((n) => n.type === 'text' && !(n.text || '').trim());
      if (objs.length === 1 && paras.every((b) => b === objs[0] || blank(b))) {
        indentByBlanks(objs[0], paras.slice(0, paras.indexOf(objs[0])));
        paras = objs;
      } else if (!floating && this.o.line0) {
        // 표와 글·그림이 한 줄에 나란히: 표 뒤의 내용을 표 옆 제자리에 띄운다
        const side = sideBySide(paras, this.o.line0, this.o.align, segV[0]);
        if (side) {
          this.before.push(side.anchor);
          sideAnchor = side.anchor;
          paras = [side.table];
        }
      }
    }
    // 글자처럼 취급하는 표가 줄마다 하나씩이고 그 사이의 글은 빈칸뿐: 줄마다 그 표가 곧 줄이다 (h058: 안내 상자 표와 기관 로고 표가
    // 한 문단의 두 줄 — 빈칸 문단을 따로 한 줄로 세우면 로고 표가 그만큼 내려가 쪽을 넘긴다). 표마다 제 줄의 자리를 단다
    let perLine: JNode[] | null = null;
    if (!inSub && !floating && segV.length >= 2 && paras.length > segV.length) {
      const objs = paras.filter((b) => b.type !== 'paragraph');
      const blank = (b: JNode) => b.type === 'paragraph' && (b.content || []).every((n) => n.type === 'text' && !(n.text || '').trim());
      if (objs.length === segV.length && objs.every((b) => b.type === 'table' && b.attrs?.inline === true) && paras.every((b) => objs.includes(b) || blank(b))) {
        let from = 0;
        objs.forEach((o, k) => {
          const at = paras.indexOf(o);
          // 둘째 줄부터: 그 줄에서 표 앞에 놓인 빈칸만큼 들인다 (첫 줄은 문단 정렬·들여쓰기를 따른다)
          if (k > 0) indentByBlanks(o, paras.slice(from, at));
          from = at + 1;
          // 줄 자리가 되돌아간 줄은 한글이 다음 쪽으로 넘긴 줄이다 (h120: 둘째 표가 다음 쪽 맨 위 — 표시하지 않으면 같은 쪽 맨 위에 겹친다)
          const back = k > 0 && segV[k][0] < segV[k - 1][0] + Math.min(0.5, segV[k - 1][1]);
          o.attrs = { ...o.attrs, hwpTop: r2(segV[k][0] + (+(o.attrs?.outMargin?.[2] || 0))), ...(back ? { hwpPage: true } : {}) };
        });
        paras = objs;
        perLine = objs;
      }
    }
    const one = paras.length === 1 ? paras[0] : null;
    // 줄 정보가 낡은 그림 줄: 칸 안에서는 줄 높이를 그림 높이로 바로잡고(한글이 다시 배치하면 줄 간격까지 칸 높이에 든다),
    // 본문에서는 한글 자리를 따르지 않고 자연 배치로 흐르게 한다 (뒤 문단의 자리도 낡았다)
    const stale = one ? staleImageLine(one, segV) : 0;
    if (one && one.type === 'paragraph' && segV.length && !floating && !(stale && !inSub)) {
      const a: Record<string, any> = { ...one.attrs, hwpLen: jsonContentSize(one) };
      if (lines) a.hwpLines = lines;
      else delete a.hwpLines;
      if (a.hwpLines || segV.length === 1) a.hwpVs = stale ? [[segV[0][0], stale, segV[0][2], r2(stale * 0.85)]] : segV;
      if (stale) a.hwpTrail = true;
      one.attrs = a;
    }
    // 칸·글상자 안에서 글자처럼 취급하는 표 하나뿐인 문단: 표 아래에 그 줄의 아래 간격과 문단 아래 간격을 둔다 (HWPX 와 같게)
    if (inSub && one && one.type === 'table' && segV.length === 1) {
      const after = segV[0][2] + (pp.spaceAfter || 0) * PT2PX;
      one.attrs = { ...one.attrs, hwpVs: segV, ...(after > 0.3 && after < 400 ? { hwpAfter: r2(after) } : {}) };
    }
    const breaks = blocks.filter(isBreakBlock);
    // 글자처럼 취급하는 표(첫 줄) + 같은 문단의 글(나머지 줄): 글 문단에 한글의 줄 자리를 단다
    const tq = !one && !perLine && !floating && !!tail && tableThenText(paras, segV, tail.lineSegs, tail.at);
    if (tq && inSub) paras[0].attrs = { ...paras[0].attrs, hwpVs: [segV[0]] };
    // 칸 안에서 자리를 차지하는 그림만 든 문단: 문단 위·아래 간격 없이 그림 높이만 차지한다
    if (inSub && floating && one) flowPicturePara(one);
    if (inSub) return { blocks: [...this.before, ...paras, ...this.after], lead: null };
    const v0 = segV.length && !stale ? segV[0][0] : null;
    let lead: JNode | null = null;
    if (one && v0 != null) {
      const sb = one.type === 'paragraph' ? pp.spaceBefore * PT2PX : 0;
      const omT = one.type === 'table' ? +(one.attrs?.outMargin?.[2] || 0) : 0;
      one.attrs = { ...one.attrs, hwpTop: r2(v0 - sb + omT) };
      for (const b of this.before) if (b.attrs?.float) b.attrs = { ...b.attrs, hwpTop: r2(v0 - sb) };
      // 표 옆에 띄운 내용의 자리 표시는 줄 위쪽에 (그 안 문단의 줄 상자가 한글의 줄과 같다)
      if (sideAnchor) sideAnchor.attrs = { ...sideAnchor.attrs, hwpTop: r2(v0) };
      if (this.leadTables.length && one.type === 'paragraph' && !this.o.hwpPage) {
        // 밀린 첫 줄 바로 위에서부터 거꾸로 쌓아 올린다
        let y = v0 - sb;
        const tops: number[] = [];
        for (let k = this.leadTables.length - 1; k >= 0; k--) {
          y -= this.leadTables[k].omB + this.leadTables[k].h;
          tops[k] = y;
          y -= this.leadTables[k].omT;
        }
        if (y >= this.prevEnd - 2) this.leadTables.forEach((t, k) => (t.node.attrs = { ...t.node.attrs, hwpTop: r2(Math.max(0, tops[k])) }));
      }
      lead = [...this.before.filter((x) => x.attrs?.float), one].find((x) => x.attrs?.hwpTop != null) || one;
    } else if (tq) {
      placeTableThenText(paras, segV);
      lead = paras[0];
    } else if (perLine) lead = perLine[0];
    for (const [t, top] of this.tableTops) if (top > -1) t.attrs = { ...t.attrs, hwpTop: r2(Math.max(0, top)) };
    const group = [...breaks, ...this.before, ...paras, ...this.after];
    for (const b of group) {
      if (isBreakBlock(b)) continue;
      // 줄 정보가 낡은 문단은 차례를 달지 않는다: 그 쪽의 나머지는 자연 배치로 흐른다
      if (stale && b === one) continue;
      b.attrs = { ...b.attrs, hwpSeq: ++state.seq };
      if (b.attrs.hwpLen == null) b.attrs.hwpLen = jsonContentSize(b);
    }
    return { blocks: group, lead: lead || group.find((b) => !isBreakBlock(b)) || null };
  }
}

/**
 * 칸·글상자 안 문단들: 한글이 놓은 문단 사이가 줄 높이·문단 간격으로 셈한 것보다 벌어져 있으면 그만큼 위를 띄운다 (hwpGap).
 * groups: 한글 문단 하나에서 나온 블록들의 목록
 */
export function gapInBox(groups: JNode[][]) {
  let prevEnd: number | null = 0;
  for (const blocks of groups) {
    const paras = blocks.filter((b) => !isBreakBlock(b) && !b.attrs?.float);
    const one = paras.length === 1 && paras[0].type === 'paragraph' ? paras[0] : null;
    const vs = one?.attrs?.hwpVs as number[][] | undefined;
    // 글자처럼 취급하는 표 하나뿐인 문단: 표 아래 간격(hwpAfter)까지 그 줄이 끝난 자리
    const tvs = paras.length === 1 && paras[0].type === 'table' ? (paras[0].attrs?.hwpVs as number[][] | undefined) : undefined;
    if (one && vs && vs.length) {
      const sb = (+one.attrs!.spaceBefore || 0) * PT2PX;
      const gap = prevEnd == null ? 0 : vs[0][0] - sb - prevEnd;
      if (gap > 0.5 && gap < 4000) one.attrs!.hwpGap = r2(gap);
      const last = vs[vs.length - 1];
      prevEnd = last[0] + last[1] + last[2] + (+one.attrs!.spaceAfter || 0) * PT2PX;
    } else if (tvs && tvs.length === 1) {
      // 글자처럼 취급하는 표: 앞 블록보다 더 벌어져 있으면(표가 놓인 문단의 위 간격 등) 그만큼 표 위를 띄운다.
      // 표가 놓인 줄의 아래 간격·문단 아래 간격(hwpAfter)은 표 아래에 둔다
      const tg: number = prevEnd == null ? 0 : tvs[0][0] - prevEnd;
      if (tg > 0.5 && tg < 4000) paras[0].attrs!.hwpGap = r2(tg);
      prevEnd = tvs[0][0] + tvs[0][1] + (+paras[0].attrs!.hwpAfter || 0);
    } else prevEnd = null;
  }
  // 칸·글상자의 마지막 줄 아래 간격은 칸 높이에 들지 않는다: 마지막 블록이 표면 그 아래 간격을 지운다
  for (let g = groups.length - 1; g >= 0; g--) {
    const last = [...groups[g]].reverse().find((b) => !isBreakBlock(b) && !b.attrs?.float);
    if (!last) continue;
    if (last.type === 'table' && last.attrs?.hwpAfter != null) {
      const { hwpAfter: _drop, ...rest } = last.attrs;
      last.attrs = rest;
    }
    break;
  }
}

/**
 * 칸 내용이 요구하는 높이(px): 적힌 칸 높이가 글(마지막 줄의 글자 높이까지 + 위아래 안 여백)보다 작으면 한글은 칸 높이를
 * 그 내용 높이로 늘린다. 마지막 줄 아래 간격과 문단 아래 간격은 넣지 않는다 — 한글이 적어 둔 표 높이(sz)와 견주어
 * 표 42개 모두 이 셈과 맞았다. 적힌 높이로 충분하면 0
 */
export function cellContentNeed(content: JNode[], cellHeightPx: number, vMarginPx: number): number {
  const lastP = content[content.length - 1];
  const vs = lastP && lastP.type === 'paragraph' ? (lastP.attrs?.hwpVs as number[][] | undefined) : undefined;
  if (!vs || !vs.length) return 0;
  // 빈 문단 하나뿐인 칸(색 띠로 쓰는 낮은 칸 등)은 줄 높이만큼만 차지한다
  if (content.length === 1 && !(lastP.content || []).length) return 0;
  const l = vs[vs.length - 1];
  const textOnly = l[0] + l[1] + vMarginPx;
  return cellHeightPx >= textOnly - 1 ? 0 : textOnly;
}

/**
 * 칸의 내용 높이 (한글 PDF 의 표 줄 높이로 확인한 규칙). 적힌 칸 높이가 글(마지막 줄의 글자 높이까지 + 위아래 안 여백)보다
 * 작으면 한글은 칸을 내용 높이로 늘린다. 그 내용 높이는 칸의 세로 맞춤에 따라 다르다:
 *  - MS 워드 호환 문서(호환 문서 대상 MS_WORD)의 위 맞춤 칸: 마지막 줄 아래의 줄 간격과 문단 아래 간격까지 든다
 *    (글을 다 놓은 자리까지: hwpTrail. top 은 이 경우에만 참으로 넘긴다)
 *  - 그 밖의 칸 (한글 문서의 위 맞춤 칸, 가운데·아래 맞춤 칸): 마지막 줄의 글자 높이까지만. 한글 2018 로 확인:
 *    HWP201X 문서는 마지막 문단의 줄 간격·문단 아래 간격을 바꿔도 칸 높이가 그대로이고, 대상만 MS_WORD 로 바꾸면 늘어난다
 * 적힌 칸 높이가 글보다 크면 그 높이를 지킨다. 돌려주는 값은 내용이 요구하는 높이(px), 적힌 높이를 지키거나 알 수 없으면 0
 */
export function markCellTrail(content: JNode[], cellHeightPx: number, vMarginPx: number, top: boolean): number {
  const lastP = content[content.length - 1];
  const vs = lastP && lastP.type === 'paragraph' ? (lastP.attrs?.hwpVs as number[][] | undefined) : undefined;
  if (!vs || !vs.length) return 0;
  // 빈 문단 하나뿐인 칸은 적힌 높이를 지킨다 (한글은 빈 칸을 글자 높이보다 낮게 둘 수 있다)
  if (content.length === 1 && !(lastP.content && lastP.content.length)) return 0;
  const l = vs[vs.length - 1];
  const textOnly = l[0] + l[1] + vMarginPx;
  if (cellHeightPx >= textOnly - 1) return 0;
  if (!top) return textOnly;
  lastP.attrs = { ...lastP.attrs, hwpTrail: true };
  return textOnly + l[2] + (+lastP.attrs.spaceAfter || 0) * PT2PX;
}

/**
 * 표 줄 높이 마무리 (rowH: 줄마다 '칸 높이 - 위아래 안 여백' px, 낱칸에서 읽은 것).
 * 합친 칸으로만 덮인 줄의 높이를 거꾸로 셈하고, 합친 칸의 내용이 덮은 줄들보다 크면 마지막 줄을 늘린다
 */
export function solveSpanRows(rowH: number[], spans: { row: number; rs: number; h: number; need: number }[], vMarginPx: number, rowNeed: number[] = []) {
  for (let pass = 0; pass < spans.length + 1; pass++) {
    let found = false;
    for (const sp of spans) {
      const unknown: number[] = [];
      let known = 0;
      for (let r = sp.row; r < sp.row + sp.rs; r++) {
        if (rowH[r] == null) unknown.push(r);
        else known += rowH[r] + vMarginPx;
      }
      if (unknown.length !== 1) continue;
      const h = sp.h - known;
      if (h > 0) {
        rowH[unknown[0]] = Math.max(0.1, h - vMarginPx);
        found = true;
      }
    }
    if (!found) break;
  }
  // 합친 칸의 내용이 덮은 줄들보다 크면 합친 마지막 줄을 늘린다. 덮은 줄의 높이는 실제로 그려질 높이:
  // 적힌 칸 높이와 그 줄 낱칸들의 내용 높이(rowNeed) 가운데 큰 값 (적힌 높이만 더하면 모자람을 크게 셈해 줄이 너무 늘었다)
  const eff = (r: number) => Math.max(rowH[r] + vMarginPx, rowNeed[r] || 0);
  for (const sp of spans) {
    if (!(sp.need > 0)) continue;
    let sum = 0;
    let all = true;
    for (let r = sp.row; r < sp.row + sp.rs; r++) {
      if (rowH[r] == null) all = false;
      else sum += eff(r);
    }
    const last = sp.row + sp.rs - 1;
    if (all && sp.need > sum + 1) rowH[last] = eff(last) - vMarginPx + (sp.need - sum);
  }
}

/**
 * 한글이 줄 정보를 적지 않은 문단(HWP 의 일부 제목·글머리표 문단)의 줄 높이 어림: 같은 글꼴·글자 크기·줄 간격으로
 * 줄 정보가 있는 다른 문단의 값을 빌린다 (hwpPitch: [줄 높이(다음 줄까지), 기준선] px). 글꼴마다 한글이 쓰는 줄 높이가
 * 달라(맑은 고딕은 글자 크기의 1.7배) 글자 크기 × 줄 간격으로는 맞지 않는다
 */
export function estimateMissingLines(root: JNode) {
  const firstText = (n: JNode): JNode | null => {
    for (const c of n.content || []) {
      if (c.type === 'text') return c;
      const t = firstText(c);
      if (t) return t;
    }
    return null;
  };
  const keyOf = (n: JNode) => {
    const ts = firstText(n)?.marks?.find((m) => m.type === 'textStyle')?.attrs;
    return [ts?.fontFamily || '', n.attrs?.lineHeight || '', +(ts?.fontSize || n.attrs?.fontSize || 10)].join('|');
  };
  const stats = new Map<string, [number, number]>();
  const paras: JNode[] = [];
  const walk = (n: JNode) => {
    if (n.type === 'paragraph') paras.push(n);
    else (n.content || []).forEach(walk);
  };
  walk(root);
  for (const p of paras) {
    const vs = p.attrs?.hwpVs as number[][] | undefined;
    if (!vs || !vs.length || !firstText(p)) continue;
    const k = keyOf(p);
    if (stats.has(k)) continue;
    const v = vs[0];
    const pitch = vs[1] && vs[1][0] > v[0] + 0.5 ? vs[1][0] - v[0] : v[1] + v[2];
    if (pitch > 1) stats.set(k, [r2(pitch), r2(v[3] >= v[1] * 0.6 ? v[3] : v[1] * 0.85)]);
  }
  if (!stats.size) return;
  for (const p of paras) {
    if (p.attrs?.hwpVs || !firstText(p)) continue;
    const s = stats.get(keyOf(p));
    if (s) p.attrs = { ...p.attrs, hwpPitch: s };
  }
}

/**
 * 한글 배치 정보(줄 자리·쪽 안 위치·차례 등)를 모두 뺀 사본. 줄 정보가 형식만 갖춘 문서(Kite 등 다른 프로그램이 쓴 HWP:
 * 문단마다 세로 위치 0 인 줄 하나)는 그 값을 따르면 모든 문단이 쪽 맨 위에 겹치므로, 배치 정보 없이 자연 배치로 흐르게 한다
 */
export function dropHwpLayout(n: JNode): JNode {
  const out: JNode = { ...n };
  if (n.attrs) {
    // 줄 폭이 적힌 한 줄짜리 줄 정보는 남긴다: 한글은 그런 문단을 다시 배치하지 않고 적힌 대로 한 줄에 눌러 담아 그린다
    // (줄 폭이 0 이면 다시 배치한다 — 한글 2018 로 확인: hwp/writer.ts 의 줄 정보 주석. h214: 옛 Kite 가 본문 폭으로 적어 저장한
    // 문서 — 한글은 한 줄을 넘는 문단을 글자 사이를 좁혀 한 줄에 그리고, 문단 끝의 줄 바꿈도 줄을 더 만들지 않는다).
    // 세로 위치는 쓰지 않는다 (모두 0 이다): 줄 높이만 남기고 문단은 차례로 흐르게 한다
    const ls = n.attrs.hwpLines as number[][] | undefined;
    const vs = n.attrs.hwpVs as number[][] | undefined;
    const oneLine = n.type === 'paragraph' && Array.isArray(ls) && ls.length === 1 && ls[0][0] === 0 && ls[0][1] > 1 && Array.isArray(vs) && vs.length === 1 && vs[0][1] > 0;
    const drop = oneLine ? /^hwp(Top|Seq|Page|Col|Gap|Trail|Pitch|Seg|Chars)$/ : /^hwp(Lines|Len|Top|Seq|Page|Col|Vs|Gap|Trail|Pitch|Seg|Chars)$/;
    const a: Record<string, any> = {};
    for (const k of Object.keys(n.attrs)) if (!drop.test(k)) a[k] = n.attrs[k];
    if (oneLine) a.hwpVs = [[0, vs![0][1], vs![0][2], vs![0][3]]];
    out.attrs = a;
  }
  if (n.content) out.content = n.content.map(dropHwpLayout);
  return out;
}

/**
 * '한 줄로 입력' 칸(칸 속성: 자간을 줄여 한 줄을 지킨다 — HWP 문단 목록 속성 bit 19~20 = 1, HWPX lineWrap="SQUEEZE")의 문단:
 * 한글은 줄을 바꾸지 않고 넘치는 만큼 글자 사이를 좁혀 칸 폭에 넣는다. 한글이 배치한 문서는 줄 정보가 이미 한 줄이라 그대로
 * 되지만, 줄 정보가 없는 문서(다른 프로그램이 쓴 파일)는 Kite 가 줄을 바꿔 표 줄이 높아진다 (h030: 장비 목록 표의 칸마다
 * 두세 줄로 접혀 31쪽이 32쪽이 되었다). 줄 정보가 없는 문단에 '칸 안 폭의 한 줄'을 달아 hwpMetrics 가 한 줄에 맞추게 한다
 */
export function squeezeOneLine(content: JNode[], innerPx: number) {
  for (const p of content) {
    if (p.type !== 'paragraph' || p.attrs?.hwpLines || !(p.content || []).length) continue;
    if ((p.content || []).some((n) => n.type !== 'text')) continue;
    const w = innerPx - ((+p.attrs?.indentLeft || 0) + (+p.attrs?.indentRight || 0)) * PT2PX;
    if (!(w > 4)) continue;
    p.attrs = { ...p.attrs, hwpLen: jsonContentSize(p), hwpLines: [[0, r2(w)]] };
  }
}

/**
 * 줄 정보가 형식뿐인 문서(dropHwpLayout)에서 자리를 차지하는 표가 걸린 빈 문단: 한글은 그 문단을 다시 배치하지 않으므로 표가
 * 문단의 줄 자리에 그대로 놓여 줄을 덮는다 (줄이 표 아래로 밀리지 않는다). 빈 문단이 줄 높이를 차지하지 않게 한다
 * (h214: 표가 한글보다 한 줄 높이만큼 내려가 마지막 줄이 다음 쪽으로 넘어갔다)
 */
export function coverFakeLeads(blocks: JNode[]): JNode[] {
  return blocks.map((b, i) => {
    const next = blocks[i + 1];
    if (b.type !== 'paragraph' || b.attrs?.hwpLead !== true || (b.content || []).length || !next || next.type !== 'table' || next.attrs?.inline === true) return b;
    return { ...b, attrs: { ...b.attrs, hwpLen: 0, hwpVs: [[0, 0.02, 0, 0.02]] } };
  });
}

/**
 * 한글의 줄 배치 없이 흐르는 문서(줄 정보가 형식뿐인 파일 — Kite 가 저장한 것 등)에서는 어울림·자리 차지 개체 둘레로
 * 글이 비켜 가도록 float.wrap 을 채운다 (한글이 배치한 문서는 줄 정보가 이미 개체를 비켜 있으므로 하지 않는다).
 * 어울림은 개체가 본문 가운데보다 오른쪽이면 글을 왼쪽으로, 아니면 오른쪽으로 흘린다. bodyPx: 본문 폭
 */
/** 본문 폭 (px) */
export function bodyPxOf(p: { width: number; height: number; marginLeft: number; marginRight: number; gutter?: number; landscape?: boolean }): number {
  const w = p.landscape ? p.height : p.width;
  return Math.max(50, ((w - p.marginLeft - p.marginRight - (p.gutter || 0)) * 96) / 25.4);
}

export function wrapFromHw(n: JNode, bodyPx: number): JNode {
  let out = n;
  const fl = n.attrs?.float;
  const hw = fl?.hw as FloatHw | undefined;
  if (hw && !fl.wrap && !fl.behind && (hw.wrap === 'SQUARE' || hw.wrap === 'TOP_AND_BOTTOM')) {
    const d = (hw.om || [0, 0, 0, 0]).map((v) => Math.max(0, Math.min(500, (v * 96) / 7200)));
    // om: 왼·오른·위·아래 → wrap.d: 위·오른·아래·왼
    const wd = [d[2], d[1], d[3], d[0]];
    const w = +n.attrs!.width || 0;
    const right = hw.ha === 'RIGHT' || (hw.ha !== 'CENTER' && +fl.x + w / 2 > bodyPx / 2);
    const s = hw.wrap === 'TOP_AND_BOTTOM' || hw.ha === 'CENTER' ? 'tb' : right ? 'l' : 'r';
    out = { ...n, attrs: { ...n.attrs, float: { ...fl, wrap: { s, d: wd } } } };
  }
  if (out.content) out = { ...out, content: out.content.map((c) => wrapFromHw(c, bodyPx)) };
  return out;
}

/**
 * 문단의 첫 줄이 새 쪽(단)에서 시작했는가 — 쪽 나누기 없이 한글이 넘긴 문단. vpos: 첫 줄의 세로 위치, lastVpos·lastAdv: 앞 문단
 * 마지막 줄의 세로 위치와 그 줄이 차지한 높이(줄 높이 + 줄 아래 간격). 모두 HWPUNIT.
 * 세로 위치가 되돌아갔거나, 앞 줄이 차지한 자리 안에서 시작하면 새 쪽이다: 쪽보다 큰 표(글자처럼 취급)가 쪽 맨 위의 한 줄을
 * 차지하고 다음 문단이 다음 쪽 맨 위(같은 세로 위치 0)에서 시작하는 문서가 있다. 줄 간격이 줄 높이를 지운 줄(차지한 높이 0)은
 * 같은 자리에 겹쳐 놓이므로 해당하지 않는다
 */
export function lineRestarts(vpos: number, lastVpos: number, lastAdv: number): boolean {
  if (vpos < lastVpos) return true;
  return lastAdv > 0 && vpos < lastVpos + lastAdv - Math.max(200, lastAdv * 0.2);
}

/**
 * 칸·글상자 안에서 자리를 차지하는 개체가 문단의 첫 줄을 아래로 밀었는가. 첫 줄이 같은 칸의 앞 문단 끝에서 개체 높이만큼 떨어져
 * 있으면 밀린 것이다. 앞 문단을 모르면(prevEnd null) 칸 위에서부터 개체 높이만큼 내려와 있는지로 어림한다 — 칸 가운데의 문단은
 * 줄 자리가 본디 커서 그 어림으로는 늘 '밀렸다'가 되므로(h009: 칸 가운데의 표가 줄을 덮고 놓였는데 밀린 것으로 보아 표 뒤에
 * 빈 줄이 하나 더 생겼다) 앞 문단 끝을 알면 그것으로 가린다. v0·prevEnd: 칸 안 세로 위치(px)
 */
export function pushedInBox(v0: number, h: number, omB: number, prevEnd: number | null | undefined): boolean {
  if (prevEnd == null) return v0 >= h + omB - 1;
  return h > 4 && v0 - prevEnd >= Math.min(h + omB - 1, 0.9 * h - 1);
}

/**
 * 문단 기준 표의 위끝(본문 맨 위 기준 px)이 본문 위로 살짝 나가면(한 줄 남짓: 48px 안) 본문 맨 위로 붙인다. 크게 올린 표
 * (x065: -725px — 한글은 그런 표를 다음 쪽으로 넘겨 놓았다)는 그대로 둔다: 자리를 모르는 표로 남아 앞 블록 뒤에 흐른다
 */
export function clampAboveBody(top: number): number {
  return top < 0 && top > -48 ? 0 : top;
}

/**
 * 쪽 끝에 몰린 문단인가: 첫 줄이 본문 끝을 넘고(들어갈 자리가 없다) 앞 문단보다 위가 아니다. 한글은 쪽 끝에서 넘친 빈 문단들을
 * 다음 쪽으로 넘기지 않고 본문 끝 한 자리에 겹쳐 둔다 (h058: 쪽 나누기 앞의 빈 문단 둘이 모두 본문 끝 934px·918px 자리 —
 * 같은 자리의 둘째 문단을 새 쪽의 시작으로 보면 그런 곳마다 빈 쪽이 하나씩 끼어 16쪽이 26쪽이 된다).
 * vpos·lastVpos·lineH(첫 줄의 높이): HWPUNIT, bodyH: 본문 높이(px)
 */
export function piledAtEnd(vpos: number, lastVpos: number, bodyH: number, lineH: number, lastAdv = 0): boolean {
  if (!(bodyH > 0) || vpos < lastVpos) return false;
  const px = (v: number) => (v * 96) / 7200;
  const y = px(vpos);
  if (y <= bodyH * 0.6) return false;
  // 이 줄이 본문 끝을 넘거나, 앞 문단의 줄이 넘쳐 있었다(그 자리를 차지하지 못했다: 같은 자리에 놓인 이 문단은 들어가는 줄이다 —
  // h058 의 '【붙임6】': 넘친 빈 문단 둘과 같은 자리(본문 끝의 한 줄)에 놓여 그 쪽에 남는다)
  return y + px(Math.max(0, lineH)) > bodyH + 0.5 || px(lastVpos + Math.max(0, lastAdv)) > bodyH + 0.5;
}

/** 본문 문단들의 줄 정보가 형식뿐인가: 줄 정보가 있는 문단이 둘 이상인데 모두 '세로 위치 0 인 줄 하나'일 때 */
export class LineSegStats {
  private paras = 0;
  private zero = 0;
  /** 본문 문단 하나: 줄 수와 첫 줄의 세로 위치, 그 줄의 높이와 줄 아래 간격 (HWPUNIT) */
  note(lines: number, vpos: number, height = 0, spacing = 0) {
    if (lines < 1) return;
    this.paras++;
    // 줄 높이를 줄 간격이 그대로 지운 줄(다음 줄까지 0)은 한글이 놓은 것이다: 종이 기준으로 띄운 표만 든 문단들이 모두 쪽 맨 위의
    // 높이 없는 줄에 걸려 있는 문서(공고문 양식)가 있다. 형식뿐인 줄 정보는 줄마다 높이를 차지한다
    if (lines === 1 && vpos === 0 && !(height > 0 && height + spacing <= 0)) this.zero++;
  }
  get fake(): boolean {
    return this.paras >= 2 && this.zero === this.paras;
  }
  /** 줄 정보가 있는 본문 문단이 하나도 없다 (한글이 배치하지 않은 파일) */
  get none(): boolean {
    return this.paras === 0;
  }
}

/**
 * 글상자 안에서 떠 있는 개체가 글 아래로 나온 높이 (px). 한글은 글의 세로 맞춤(가운데·아래)을 떠 있는 개체까지 넣은
 * 내용 높이로 한다: 글 아래로 나온 만큼을 상자의 아래 안 여백에 더하면 같은 자리에 온다.
 * 줄 자리(hwpVs)를 모르는 문단이 있으면 셈하지 않는다 (0)
 */
export function floatOverhang(content: JNode[]): number {
  let textBottom = 0;
  let floatBottom = 0;
  /** 뒤따르는 문단을 기다리는 떠 있는 상자 (자리는 그 문단 상자의 위쪽 기준) */
  const waiting: JNode[] = [];
  const num = (v: any) => (Number.isFinite(+v) ? +v : 0);
  for (const b of content) {
    if (b.attrs?.float && b.type !== 'paragraph') {
      waiting.push(b);
      continue;
    }
    if (b.type !== 'paragraph') return 0;
    const vs = b.attrs?.hwpVs as number[][] | undefined;
    if (!Array.isArray(vs) || !vs.length) return 0;
    const top = vs[0][0] - num(b.attrs?.spaceBefore) * PT2PX;
    const last = vs[vs.length - 1];
    textBottom = Math.max(textBottom, last[0] + last[1]);
    for (const w of waiting.splice(0)) floatBottom = Math.max(floatBottom, top + num(w.attrs!.float.y) + num(w.attrs!.height));
    for (const n of b.content || []) if (n.attrs?.float) floatBottom = Math.max(floatBottom, top + num(n.attrs.float.y) + num(n.attrs.height));
  }
  const d = floatBottom - textBottom;
  return d > 0.5 && d < 5000 ? r2(d) : 0;
}

/**
 * 셀 영역(여러 칸을 묶은 영역)의 테두리/배경: 한글은 영역의 바깥 선을 영역 테두리의 선으로 긋고, 배경을 영역 전체에 채운다
 * (칸 자체의 테두리/배경은 그대로 두고 그 위에). 영역 테두리에서 선이 없는 쪽은 칸의 선을 그대로 둔다.
 * h4: 칸마다 선이 없는 조직도 표에서 '실장' 상자와 이음선이 모두 영역 테두리다 (한글로 HWPX 로 다시 저장해 확인)
 */
export function applyZoneBorder(
  cells: { row: number; col: number; cs: number; rs: number; node: JNode }[],
  z: { r0: number; r1: number; c0: number; c1: number },
  bf: { noBorders: string[]; css?: string | null; bg?: string | null },
) {
  const zoneSides = parseBorderCss(bf.css);
  for (const c of cells) {
    if (c.row < z.r0 || c.row > z.r1 || c.col < z.c0 || c.col > z.c1) continue;
    const a = (c.node.attrs = { ...(c.node.attrs || {}) });
    if (bf.bg && !a.backgroundColor) a.backgroundColor = bf.bg;
    const edges: ('l' | 'r' | 't' | 'b')[] = [];
    if (c.col === z.c0) edges.push('l');
    if (c.col + c.cs - 1 >= z.c1) edges.push('r');
    if (c.row === z.r0) edges.push('t');
    if (c.row + c.rs - 1 >= z.r1) edges.push('b');
    const on = edges.filter((e) => !bf.noBorders.includes(e));
    if (!on.length) continue;
    const hide = new Set(String(a.borderStyle || '').split(' ').filter(Boolean));
    const sides = parseBorderCss(a.borderCss);
    for (const e of on) {
      hide.delete(e);
      if (zoneSides[e]) sides[e] = zoneSides[e];
      else delete sides[e];
    }
    if (hide.size) a.borderStyle = [...hide].join(' ');
    else delete a.borderStyle;
    const css = borderCss(sides);
    if (css) a.borderCss = css;
    else delete a.borderCss;
  }
}
