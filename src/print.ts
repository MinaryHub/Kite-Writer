import type { Node as PMNode } from '@tiptap/pm/model';
import type { DocSettings, HeaderFooter, PageNumFormat, PageNumbering, PageSetup, SectionHf } from './types';
import { blocksHtml, hfRichHtml } from './hfRich';
import { layoutTabsHtml } from './editor/tabLayout';
import type { DocTab } from './doc/docTab';
import { PX_PER_MM, cleanPageNumStart, formatPageNumber, xmlEscape } from './formats/common';
import { fontStack } from './fonts';
import { EN_LINE, FN_FONT_PX, FN_LINE, FN_SEP } from './editor/extensions/pagination';
import { changeBarsHtml, lineNumbersHtml } from './lineNumbers';

export const PAGE_GAP = 18;

export interface PageGeom {
  wMm: number;
  hMm: number;
  W: number;
  H: number;
  /** 본문 시작(위쪽 + 머리말) */
  mt: number;
  /** 본문 끝 아래(아래쪽 + 꼬리말) */
  mb: number;
  ml: number;
  mr: number;
  contentW: number;
  contentH: number;
  gap: number;
  P: number;
}

/** 첫 쪽의 용지: 첫 쪽만의 본문 영역(firstPage)이 있으면 그것을 넣은 것 */
export function firstPageSetup(s: DocSettings): PageSetup {
  return s.firstPage ? { ...s.page, ...s.firstPage } : s.page;
}

/** 문서의 쪽 기하 (첫 쪽의 것. 첫 쪽만 본문 영역이 다른 문서는 둘째 쪽부터 geomFor(s, s.page) 를 쓴다) */
export function computeGeom(s: DocSettings, gap = PAGE_GAP): PageGeom {
  const p = firstPageSetup(s);
  const wMm = p.landscape ? Math.max(p.width, p.height) : p.width;
  const hMm = p.landscape ? Math.min(p.width, p.height) : p.height;
  const W = wMm * PX_PER_MM;
  const H = hMm * PX_PER_MM;
  const mt = (p.marginTop + p.marginHeader) * PX_PER_MM;
  const mb = (p.marginBottom + p.marginFooter) * PX_PER_MM;
  const ml = (p.marginLeft + p.gutter) * PX_PER_MM;
  const mr = p.marginRight * PX_PER_MM;
  return {
    wMm,
    hMm,
    W,
    H,
    mt,
    mb,
    ml,
    mr,
    contentW: Math.max(40, W - ml - mr),
    contentH: Math.max(40, H - mt - mb),
    gap,
    P: H + gap,
  };
}

/** 구역 용지(없으면 문서 용지)로 본 쪽 기하 */
export function geomFor(s: DocSettings, setup: PageSetup | null, gap = PAGE_GAP): PageGeom {
  return computeGeom(setup ? { ...s, page: setup, firstPage: undefined } : s, gap);
}

/** 문서의 구역 용지들 (구역 나누기에 담긴 것) */
export function sectionSetups(doc: PMNode | null): PageSetup[] {
  const out: PageSetup[] = [];
  doc?.forEach((n) => {
    if (n.type.name === 'pageBreak' && n.attrs?.sectionPage) out.push(n.attrs.sectionPage as PageSetup);
  });
  return out;
}

/**
 * 쪽을 늘어놓는 무대의 폭: 구역마다 용지가 다르면 가장 넓은 용지. 쪽은 무대 가운데에 놓는다.
 * 문서 내용으로만 정해지므로 화면(PageView)과 구역 블록 위치(sections 확장)가 같은 값을 쓴다
 */
export function stageWidth(s: DocSettings, doc: PMNode | null): number {
  let w = computeGeom(s).W;
  for (const p of sectionSetups(doc)) w = Math.max(w, geomFor(s, p).W);
  return w;
}

export interface PagePlan {
  g: PageGeom;
  /** 이 쪽의 용지가 문서 용지와 다르면 그 용지 (머리말 자리 등을 그 용지로 잰다) */
  settings: DocSettings;
  /** 무대에서 용지 왼쪽·위 */
  left: number;
  top: number;
  /** 편집기 좌표(첫 쪽 본문 맨 위 = 0)에서 이 쪽 본문 맨 위 */
  contentTop: number;
  /** 문서 용지 본문 왼쪽에서 이 쪽 본문 왼쪽까지 (구역 블록이 옮겨진 만큼) */
  dx: number;
}

/** 쪽마다의 자리. 쪽 나누기 엔진(pagination)의 쪽 위치 계산과 같은 식이다 */
export function planPages(
  s: DocSettings,
  pageCount: number,
  pageSetups: (PageSetup | null)[] | undefined,
  W: number,
  gap = PAGE_GAP,
  pageHfs?: ({ hf: SectionHf; start: number } | null)[],
  /** 쪽마다 '새 번호로 시작' 한 번호 (pageNumStartsOf) */
  restarts?: Map<number, number>,
): PagePlan[] {
  const base = computeGeom(s, gap);
  // 용지가 따로 없는 쪽(첫 구역)의 설정: 첫 쪽만의 본문 영역을 넣은 것
  const s0 = s.firstPage ? { ...s, page: firstPageSetup(s) } : s;
  const hostLeft = (W - base.W) / 2 + base.ml;
  const out: PagePlan[] = [];
  let top = 0;
  /** 지금까지의 쪽 번호 매김 (구역에서 다시 시작하면 그 구역부터 바뀐다) */
  let numbering: PageNumbering = s.pageNumber;
  for (let k = 0; k < Math.max(1, pageCount); k++) {
    const setup = pageSetups?.[k] ?? null;
    const g = setup ? geomFor(s, setup, gap) : base;
    const left = (W - g.W) / 2;
    let settings: DocSettings = setup ? { ...s, page: setup } : s0;
    // 구역마다 다른 머리말·꼬리말: 그 구역의 것과 그 구역의 첫 쪽, 쪽 번호 다시 시작·모양
    const sh = pageHfs?.[k];
    if (sh && sh.start === k && (sh.hf.start != null || sh.hf.fmt)) {
      numbering = { ...numbering, ...(sh.hf.start != null ? { start: sh.hf.start, base: k } : {}), ...(sh.hf.fmt ? { format: sh.hf.fmt as PageNumFormat } : {}) };
    }
    // 새 번호로 시작: 이 쪽부터 그 번호
    const rs = restarts?.get(k);
    if (rs != null) numbering = { ...numbering, start: rs, base: k };
    if (sh) settings = { ...settings, header: sh.hf.header, footer: sh.hf.footer, hideFirst: undefined, sectionStart: sh.start, pageNumber: numbering };
    else if (numbering !== s.pageNumber) settings = { ...settings, pageNumber: numbering };
    out.push({ g, settings, left, top, contentTop: top + g.mt - base.mt, dx: left + g.ml - hostLeft });
    top += g.H + gap;
  }
  return out;
}

/** 편집기 좌표 y 가 놓인 쪽 (0부터) */
export function pageAtY(plans: PagePlan[], y: number): number {
  let k = 0;
  while (k + 1 < plans.length && plans[k + 1].contentTop <= y) k++;
  return k;
}

export function hfText(text: string, page: number, pages: number, fmt: string): string {
  return text.replace(/\{\{PAGE\}\}/g, formatPageNumber(page, fmt === 'dash' ? 'digit' : fmt)).replace(/\{\{PAGES\}\}/g, String(pages));
}

/** k 번째 쪽(0부터)의 쪽 번호 */
export function pageNumAt(s: DocSettings, k: number): number {
  // Word 는 0 부터 매길 수 있다 (표지를 0 쪽으로)
  return Math.max(0, s.pageNumber.start + k - (s.pageNumber.base || 0));
}

/**
 * 쪽 번호의 모양 (CSS)과 내용 (HTML). 한글 문서는 '쪽 번호' 스타일의 글꼴·크기로, 줄 높이는 글자 크기만큼 두고
 * 영역 끝에서 글자 크기의 0.16배 띄운다 (한글 PDF 로 잰 자리: 기준선이 꼬리말 영역 아래에서 3.1pt 위 — 10pt 일 때).
 * 빈칸은 한글처럼 글자 크기의 절반 폭
 */
export function pageNumStyle(s: DocSettings, top: boolean): Record<string, string> {
  const pn = s.pageNumber;
  if (!s.hwpMetrics || !(pn.fontSize && pn.fontSize > 0)) return { fontFamily: "'함초롬바탕','HCR Batang','바탕',serif", fontSize: '9pt' };
  const size = Math.max(4, Math.min(72, pn.fontSize));
  const color = pn.color && /^#[0-9A-Fa-f]{6}$/.test(pn.color) ? pn.color : '#000';
  return {
    fontFamily: fontStack(pn.fontFamily || '함초롬돋움'),
    fontSize: `${size}pt`,
    lineHeight: `${size}pt`,
    color,
    ...(pn.bold ? { fontWeight: 'bold' } : {}),
    ...(pn.italic ? { fontStyle: 'italic' } : {}),
    [top ? 'paddingTop' : 'paddingBottom']: '0.16em',
    whiteSpace: 'pre',
  };
}
export function pageNumCss(s: DocSettings, top: boolean): string {
  return Object.entries(pageNumStyle(s, top))
    .map(([k, v]) => `${k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())}:${v}`)
    .join(';');
}
export function pageNumHtml(s: DocSettings, num: number): string {
  const t = xmlEscape(formatPageNumber(num, s.pageNumber.format));
  return s.hwpMetrics ? t.replace(/ /g, '<span style="display:inline-block;width:0.5em"></span>') : t;
}

/** k 번째 쪽에 쪽 번호를 찍는가 */
export function pageNumShown(s: DocSettings, k: number): boolean {
  return s.pageNumber.pos !== 'none' && k >= (s.pageNumber.from || 0) && !(k === 0 && s.hideFirst?.pageNum);
}

/** k 번째 쪽에 그릴 머리말/꼬리말 (짝수 쪽·시작 쪽·첫 쪽 감추기를 따른다). 없으면 null */
export function hfAt(s: DocSettings, which: 'header' | 'footer', k: number): HeaderFooter | null {
  const def = s[which];
  if (k === 0 && s.hideFirst?.[which]) return null;
  // 첫 쪽: 문서의 첫 쪽, 구역마다 다른 머리말이면 그 구역의 첫 쪽
  if (k === (s.sectionStart ?? 0) && def.first) return def.first;
  if (def.from != null && k < def.from) return null;
  if (pageNumAt(s, k) % 2 === 0) return def.even ?? (def.oddOnly ? null : def);
  return def;
}

/** 머리말/꼬리말 영역 위치 (px) */
export function hfZones(s: DocSettings, g: PageGeom) {
  const p = s.page;
  const minH = 6 * PX_PER_MM;
  let hTop = p.marginTop * PX_PER_MM;
  let hH = p.marginHeader * PX_PER_MM;
  if (hH < minH) {
    hH = minH;
    hTop = Math.max(2 * PX_PER_MM, g.mt - minH);
  }
  let fTop = g.H - g.mb;
  let fH = p.marginFooter * PX_PER_MM;
  if (fH < minH) {
    fH = minH;
    fTop = Math.min(g.H - minH - 2 * PX_PER_MM, g.H - g.mb);
  }
  return { header: { top: hTop, height: hH }, footer: { top: fTop, height: fH } };
}

/** k 번째 쪽의 배경 그림 스타일 (PDF 에서 온 쪽 바탕 그림) — 없거나 이상하면 null */
export function pageBackgroundStyle(s: DocSettings, k: number, dy = 0): Record<string, string> | null {
  const b = s.pageBackgrounds?.[k];
  if (!b || typeof b.src !== 'string' || !/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(b.src)) return null;
  const n = (v: any) => (typeof v === 'number' && isFinite(v) ? v : null);
  const x = n(b.x), y = n(b.y), w = n(b.w), h = n(b.h);
  if (x == null || y == null || w == null || h == null || w <= 0 || h <= 0) return null;
  const px = 96 / 72;
  return {
    backgroundImage: `url("${b.src}")`,
    // dy: 이 요소가 쪽 위끝에서 떨어진 거리(px) — 쪽 경계 가리개에도 같은 배경을 이어 그린다
    backgroundPosition: `${x * px}px ${y * px - dy}px`,
    backgroundSize: `${w * px}px ${h * px}px`,
    backgroundRepeat: 'no-repeat',
  };
}

const SAFE_IMG = /^data:image\/(png|jpeg|gif|webp|bmp);base64,[A-Za-z0-9+/=]+$/;
const SAFE_GRADIENT = /^(linear|radial|conic)-gradient\([\w\s%.,#()-]{1,400}\)$/;

/**
 * k 번째 쪽의 바탕 그림 HTML: 쪽 테두리/배경과 바탕쪽. 종이의 왼쪽 위를 (0,0) 으로 하는 종이 크기의 층이며 본문 뒤에 깔린다.
 * 화면(PageView)의 용지와 쪽 경계 가리개, 인쇄용 쪽이 같은 것을 쓴다. 그릴 것이 없으면 빈 문자열
 */
const hideCache = new WeakMap<object, Map<number, string>>();
const restartCache = new WeakMap<object, Map<number, number>>();

/** 블록이 시작하는 쪽 (쪽 시작 자리 목록에서): 시작 자리가 블록 자리 이하인 마지막 쪽 */
function pageOfOffset(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** 쪽마다 '새 번호로 시작' 한 번호: 블록의 pageNumStart 를 그 블록이 시작하는 쪽에. 쪽 나누기 결과가 바뀔 때마다 다시 셈한다 */
export function pageNumStartsOf(tab: DocTab): Map<number, number> {
  let m = restartCache.get(tab.layout);
  if (m) return m;
  const out = new Map<number, number>();
  const starts = tab.layout.pageStarts?.length ? tab.layout.pageStarts : [0];
  tab.editor.state.doc.forEach((node, offset) => {
    const n = cleanPageNumStart(node.attrs?.pageNumStart);
    if (n != null) out.set(pageOfOffset(starts, offset), n);
  });
  m = out;
  restartCache.set(tab.layout, m);
  return m;
}

/**
 * 쪽마다 감출 것 (한글의 '감추기'): 블록의 pageHide 표시를 그 블록이 시작하는 쪽에 모은다.
 * 값은 h 머리말, f 꼬리말, m 바탕쪽, b 쪽 테두리, x 쪽 배경, n 쪽 번호 글자들. 쪽 나누기 결과가 바뀔 때마다 다시 셈한다
 */
export function pageHidesOf(tab: DocTab): Map<number, string> {
  let m = hideCache.get(tab.layout);
  if (m) return m;
  const out = new Map<number, string>();
  const starts = tab.layout.pageStarts?.length ? tab.layout.pageStarts : [0];
  tab.editor.state.doc.forEach((node, offset) => {
    const h = node.attrs?.pageHide;
    if (typeof h !== 'string' || !h) return;
    // 블록이 시작하는 쪽: 시작 자리가 블록 자리 이하인 마지막 쪽
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    out.set(lo, (out.get(lo) || '') + h);
  });
  m = out;
  hideCache.set(tab.layout, m);
  return m;
}

/** 쪽 테두리/배경·바탕쪽. hide: 이 쪽에서 감출 것 (pageHidesOf 의 b·x·m). pages: 전체 쪽 수 (바탕쪽의 쪽 번호 자리에 쓴다) */
export function pagePaintHtml(s: DocSettings, g: PageGeom, k: number, hide = '', pages = 0): string {
  const pb = s.pageBorder;
  const first = k === 0;
  let html = '';
  const on = (v: 'first' | 'notFirst' | null | undefined) => !v || (v === 'first' ? first : !first);
  if (pb && typeof pb === 'object') {
    const off = (Array.isArray(pb.offset) ? pb.offset : []).map((v) => (Number.isFinite(+v) ? Math.max(-100, Math.min(200, +v)) * PX_PER_MM : 0));
    const p = s.page;
    // 테두리 상자: 본문 기준은 본문 영역에서 바깥으로(머리말·꼬리말을 넣으면 그 영역까지), 종이 기준은 종이 끝에서 안으로
    const bx = pb.body
      ? { x0: g.ml - (off[0] || 0), x1: g.W - g.mr + (off[1] || 0), y0: (pb.headerInside ? p.marginTop * PX_PER_MM : g.mt) - (off[2] || 0), y1: g.H - (pb.footerInside ? p.marginBottom * PX_PER_MM : g.mb) + (off[3] || 0) }
      : { x0: off[0] || 0, x1: g.W - (off[1] || 0), y0: off[2] || 0, y1: g.H - (off[3] || 0) };
    const color = (c: unknown) => (typeof c === 'string' && /^#[0-9A-Fa-f]{6}$/.test(c) ? c : null);
    const bg = color(pb.bg);
    const grad = typeof pb.gradient === 'string' && SAFE_GRADIENT.test(pb.gradient) && !/url|var|expression/i.test(pb.gradient) ? pb.gradient : null;
    const img = typeof pb.image === 'string' && SAFE_IMG.test(pb.image) ? pb.image : null;
    if ((bg || grad || img) && on(pb.fillOn) && !hide.includes('x')) {
      const area = pb.fillArea === 'border' ? bx : pb.fillArea === 'page' ? { x0: g.ml, x1: g.W - g.mr, y0: g.mt, y1: g.H - g.mb } : { x0: 0, x1: g.W, y0: 0, y1: g.H };
      const st = [`position:absolute`, `left:${area.x0}px`, `top:${area.y0}px`, `width:${Math.max(0, area.x1 - area.x0)}px`, `height:${Math.max(0, area.y1 - area.y0)}px`];
      if (bg) st.push(`background-color:${bg}`);
      if (img) {
        const mode = String(pb.imageMode || 'TOTAL');
        st.push(`background-image:url('${img}')`);
        if (mode === 'TOTAL') st.push('background-size:100% 100%', 'background-repeat:no-repeat');
        else if (mode === 'ZOOM') st.push('background-size:contain', 'background-repeat:no-repeat', 'background-position:center');
        else if (mode.startsWith('TILE')) st.push('background-repeat:repeat');
        else st.push('background-repeat:no-repeat', `background-position:${mode.includes('LEFT') ? 'left' : mode.includes('RIGHT') ? 'right' : 'center'} ${mode.includes('TOP') ? 'top' : mode.includes('BOTTOM') ? 'bottom' : 'center'}`);
      } else if (grad) st.push(`background-image:${grad}`);
      html += `<div class="pg-fill" style="${st.join(';')}"></div>`;
    }
    const sides = pb.sides || {};
    if (on(pb.borderOn) && (sides.l || sides.r || sides.t || sides.b) && !hide.includes('b')) {
      const names = { l: 'left', r: 'right', t: 'top', b: 'bottom' } as const;
      const st = [`position:absolute`, `box-sizing:border-box`, `left:${bx.x0}px`, `top:${bx.y0}px`, `width:${Math.max(0, bx.x1 - bx.x0)}px`, `height:${Math.max(0, bx.y1 - bx.y0)}px`];
      for (const k2 of ['l', 'r', 't', 'b'] as const) {
        const b = sides[k2];
        const c = b ? color(b.c) : null;
        if (!b || !c) continue;
        const w = Math.max(0.1, Math.min(10, +b.w || 0.12));
        const style = ['solid', 'dashed', 'dotted', 'double'].includes(b.s) ? b.s : 'solid';
        // 가는 선도 화면에서 보이게 (이중선은 세 배 굵기가 있어야 두 줄로 보인다)
        st.push(`border-${names[k2]}:max(${style === 'double' ? 3 : 1}px, ${w}mm) ${style} ${c}`);
      }
      html += `<div class="pg-border" style="${st.join(';')}"></div>`;
    }
  }
  // 바탕쪽: 본문 영역의 왼쪽 위를 기준으로 그린다 (개체는 종이·쪽 기준 자리에 놓여 있다)
  const mps = Array.isArray(s.masterPages) ? s.masterPages : [];
  if (mps.length && !(first && s.hideFirst?.masterPage) && !hide.includes('m')) {
    const even = pageNumAt(s, k) % 2 === 0;
    // 한글은 그 쪽에 맞는 짝수·홀수 바탕쪽이 있으면 그것만 그리고, 없을 때만 양쪽 바탕쪽을 그린다
    // (양쪽+홀수 바탕쪽 문서의 홀수 쪽에는 양쪽 바탕쪽이 나오지 않는다 — 한글 2018 로 확인)
    const own = mps.filter((mp) => mp && mp.type === (even ? 'even' : 'odd'));
    for (const mp of own.length ? own : mps.filter((x) => x && x.type !== 'even' && x.type !== 'odd')) {
      // 바탕쪽에 넣은 쪽 번호({{PAGE}})도 머리말·꼬리말처럼 그 쪽의 번호로 바꾼다 (한글은 바탕쪽의 쪽 번호 필드를 쪽마다 채운다)
      const raw = blocksHtml(mp.content);
      const inner = raw && raw.includes('{{PAGE') ? hfText(raw, pageNumAt(s, k), pageNumAt(s, Math.max(k, pages - 1)), s.pageNumber?.format || 'digit') : raw;
      if (inner) html += `<div class="kdoc-content master-page${s.hwpMetrics ? ' hwp-metrics' : ''}" style="position:absolute;left:${g.ml}px;top:${g.mt}px;width:${g.contentW}px;height:${g.contentH}px">${inner}</div>`;
    }
  }
  return html ? `<div class="pg-paint" style="position:absolute;left:0;top:0;width:${g.W}px;height:${g.H}px;pointer-events:none">${html}</div>` : '';
}

/**
 * k 번째 쪽 맨 위에 되풀이할 표 제목 줄의 HTML. 쪽 나누기가 그 자리를 비워 두었으므로(LayoutResult.repeats)
 * 편집 화면의 표에서 제목 줄만 복제해 본문 맨 위에 놓는다. 편집 대상은 아니다.
 */
export function repeatHeadsHtml(tab: DocTab, g: PageGeom, k: number): string {
  const reps = (tab.layout.repeats || []).filter((r) => r.page === k);
  const cuts = (tab.layout.cuts || []).filter((c) => c.page === k);
  const lines = (tab.layout.colLines || []).filter((c) => c.page === k);
  if (!reps.length && !cuts.length && !lines.length && !(tab.layout.cuts || []).some((c) => c.page === k - 1)) return '';
  const cls = 'kdoc-content' + (tab.settings.hwpMetrics ? ' hwp-metrics' : '') + (tab.settings.fixedLines ? ' fixed-lines' : '');
  let html = '';
  // 다단의 단 구분선
  for (const l of lines) {
    const w = Math.max(0.5, l.w * PX_PER_MM);
    const st = l.s === 'dashed' || l.s === 'dotted' || l.s === 'double' ? l.s : 'solid';
    const bw = st === 'double' ? Math.max(3, w) : w;
    const col = /^#[0-9a-fA-F]{3,8}$/.test(l.c) ? l.c : '#000';
    html += `<div class="pg-col-line" style="position:absolute;left:${(g.ml + l.x - bw / 2).toFixed(2)}px;top:${(g.mt + l.y1).toFixed(2)}px;height:${Math.max(0, l.y2 - l.y1).toFixed(2)}px;width:0;border-left:${bw.toFixed(2)}px ${st} ${col};pointer-events:none"></div>`;
  }
  for (const r of reps) {
    let dom: Node | null = null;
    try {
      dom = tab.editor.view.nodeDOM(r.table);
    } catch {
      continue;
    }
    const table = dom instanceof HTMLElement ? (dom.tagName === 'TABLE' ? dom : dom.querySelector(':scope > table')) : null;
    if (!table) continue;
    const clone = table.cloneNode(true) as HTMLElement;
    let head = true;
    clone.querySelectorAll(':scope > tbody > tr').forEach((tr) => {
      // 제목 줄: 제목 칸으로만 된 줄, 또는 되풀이로 표시한 줄 (Word 의 tblHeader)
      if (head && tr.children.length && (tr.getAttribute('data-repeat') === '1' || Array.from(tr.children).every((c) => c.tagName === 'TH'))) return;
      head = false;
      tr.remove();
    });
    clone.querySelectorAll('.pg-spacer, .table-handle, .column-resize-handle, .ProseMirror-separator, .ProseMirror-trailingBreak').forEach((e) => e.remove());
    clone.querySelectorAll('.pg-push-row, .selectedCell').forEach((e) => e.classList.remove('pg-push-row', 'selectedCell'));
    // 이어지는 쪽에서는 표의 실제 위 바깥 여백만 든다 (문단 기준 세로 오프셋·칸 안 간격은 첫 쪽에서만)
    const omc = parseFloat(table.getAttribute('data-om-top') || '');
    if (isFinite(omc) && clone.style.marginTop) clone.style.marginTop = `${omc}px`;
    html += `<div class="${cls} pg-repeat-head" style="position:absolute;left:${g.ml}px;top:${g.mt}px;width:${g.contentW}px;pointer-events:none">${clone.outerHTML}</div>`;
  }
  // 쪽 경계에서 칸이 나뉜 표: 이 쪽에서 표가 끝나는 곳에 닫는 선 (한글은 나뉜 표의 아래를 선으로 닫는다)
  for (const c of cuts) {
    let dom: Node | null = null;
    try {
      dom = tab.editor.view.nodeDOM(c.table);
    } catch {
      continue;
    }
    const table = dom instanceof HTMLElement ? (dom.tagName === 'TABLE' ? dom : (dom.querySelector(':scope > table') as HTMLElement | null)) : null;
    if (!table || table.getAttribute('data-borderless') === 'true') continue;
    const wrap = table.parentElement as HTMLElement | null;
    const left = (wrap && wrap !== tab.editor.view.dom ? wrap.offsetLeft : 0) + table.offsetLeft;
    // Word 등: 표 자신의 선으로 닫는다 (pagination 이 적어 둔 그 자리의 선). 한글 문서: 실제 굵기(0.12mm)의 검은 선
    const word = !tab.settings.hwpMetrics && c.line != null;
    const y = Math.min(g.contentH, Math.max(0, c.y + (word ? c.off || 0 : 0)));
    if (word) {
      const line = /^[\w\s.#(),%-]+$/.test(c.line!) ? c.line! : 'none';
      html += `<div class="pg-table-cut" style="position:absolute;left:${g.ml + left}px;top:${g.mt + y}px;width:${table.offsetWidth}px;height:${Math.max(0, g.contentH - y)}px;border-top:${line};background:#fff;box-sizing:border-box;pointer-events:none"></div>`;
      continue;
    }
    html += `<div class="pg-table-cut" style="position:absolute;left:${g.ml + left}px;top:${g.mt + y}px;width:${table.offsetWidth}px;height:${Math.max(0, g.contentH - y)}px;box-shadow:inset 0 max(0.12mm, var(--k-hair, 0px)) 0 0 #000;background:#fff;box-sizing:border-box;pointer-events:none"></div>`;
  }
  // 앞 쪽에서 칸이 나뉘어 넘어온 표: 이 쪽에서 이어지는 자리의 맨 위(되풀이한 제목 줄 아래)에 여는 선 (한글은 나뉜 표의 위도 선으로 연다)
  const opened = new Set<number>();
  for (const c of (tab.layout.cuts || []).filter((x) => x.page === k - 1)) {
    if (opened.has(c.table)) continue;
    opened.add(c.table);
    let dom: Node | null = null;
    try {
      dom = tab.editor.view.nodeDOM(c.table);
    } catch {
      continue;
    }
    const table = dom instanceof HTMLElement ? (dom.tagName === 'TABLE' ? dom : (dom.querySelector(':scope > table') as HTMLElement | null)) : null;
    if (!table || table.getAttribute('data-borderless') === 'true') continue;
    const wrap = table.parentElement as HTMLElement | null;
    const left = (wrap && wrap !== tab.editor.view.dom ? wrap.offsetLeft : 0) + table.offsetLeft;
    const headH = reps.find((r) => r.table === c.table)?.h || 0;
    let omTop = 0;
    try {
      const om = JSON.parse(table.getAttribute('data-out-margin') || 'null');
      if (Array.isArray(om) && om[2] > 0 && om[2] < 200) omTop = +om[2];
    } catch {
      /* 여백 없음 */
    }
    const omc = parseFloat(table.getAttribute('data-om-top') || '');
    if (isFinite(omc) && omc >= 0 && omc < 200) omTop = omc;
    html += `<div class="pg-table-open" style="position:absolute;left:${g.ml + left}px;top:${g.mt + headH + omTop}px;width:${table.offsetWidth}px;height:0;box-shadow:0 0 0 max(0.06mm, calc(var(--k-hair, 0px) / 2)) #000;pointer-events:none"></div>`;
  }
  return html;
}

/** 한 쪽의 머리말/꼬리말/쪽 번호/각주 HTML */
export function pageChromeHtml(tab: DocTab, g: PageGeom, k: number, pageCount: number, s: DocSettings = tab.settings): string {
  const z = hfZones(s, g);
  const num = pageNumAt(s, k);
  const total = pageNumAt(s, pageCount - 1);
  let html = '';
  const zone = (def: HeaderFooter, top: number, height: number, valign: string) => {
    const rich = hfRichHtml(def);
    if (rich) {
      // 영역 안 세로 맞춤 (아래·가운데면 영역 높이 안에서 맞춘다. 넘치는 내용은 자르지 않는다)
      const va = def.valign === 'bottom' ? 'flex-end' : def.valign === 'middle' ? 'center' : 'flex-start';
      return `<div style="position:absolute;left:${g.ml}px;width:${g.contentW}px;top:${top}px;height:${height}px;display:flex;flex-direction:column;justify-content:${va}"><div class="kdoc-content hf-rich${s.hwpMetrics ? ' hwp-metrics' : ''}">${layoutTabsHtml(hfText(rich, num, total, s.pageNumber.format), g.contentW)}</div></div>`;
    }
    if (!def.text.trim()) return '';
    return `<div style="position:absolute;left:${g.ml}px;width:${g.contentW}px;top:${top}px;height:${height}px;display:flex;align-items:${valign};justify-content:${def.align === 'left' ? 'flex-start' : def.align === 'right' ? 'flex-end' : 'center'};font-family:'함초롬바탕','HCR Batang','바탕',serif;font-size:9pt;white-space:pre;overflow:hidden">${xmlEscape(hfText(def.text, num, total, s.pageNumber.format))}</div>`;
  };
  html += repeatHeadsHtml(tab, g, k);
  // 이 쪽의 머리말·꼬리말 (짝수 쪽, 시작 쪽, 첫 쪽 감추기, 이 쪽의 감추기)
  const hide = pageHidesOf(tab).get(k) || '';
  const hd = hide.includes('h') ? null : hfAt(s, 'header', k);
  const ft = hide.includes('f') ? null : hfAt(s, 'footer', k);
  if (hd) html += zone(hd, z.header.top, z.header.height, 'flex-start');
  if (ft) html += zone(ft, z.footer.top, z.footer.height, 'flex-end');
  if (pageNumShown(s, k) && !hide.includes('n')) {
    const [v, h] = s.pageNumber.pos.split('-');
    const zz = v === 'top' ? z.header : z.footer;
    html += `<div style="position:absolute;left:${g.ml}px;width:${g.contentW}px;top:${zz.top}px;height:${zz.height}px;display:flex;align-items:${v === 'top' ? 'flex-start' : 'flex-end'};justify-content:${h === 'left' ? 'flex-start' : h === 'right' ? 'flex-end' : 'center'}"><span style="${xmlEscape(pageNumCss(s, v === 'top'))}">${pageNumHtml(s, num)}</span></div>`;
  }
  // 줄 번호와 변경 막대 (본문 왼쪽 여백)
  html += lineNumbersHtml(tab, g, k);
  html += changeBarsHtml(tab, g, k);
  // 미주 (문서 끝: 쪽 본문 맨 위부터)
  const ens = (tab.layout.endnotes || []).filter((f) => f.page === k);
  for (const f of ens)
    html += `<div style="position:absolute;left:${g.ml}px;width:${g.contentW}px;top:${g.mt + f.y}px;font-family:'함초롬바탕','HCR Batang','바탕',serif;font-size:${FN_FONT_PX}px;line-height:${EN_LINE};padding-left:1.6em;text-indent:-1.6em;word-break:keep-all;text-align:justify;box-sizing:border-box">${f.num}) ${xmlEscape(f.text)}</div>`;
  const fns = tab.layout.footnotes.filter((f) => f.page === k);
  if (fns.length) {
    html += `<div style="position:absolute;left:${g.ml}px;width:${g.contentW}px;bottom:${g.mb}px;font-family:'함초롬바탕','HCR Batang','바탕',serif;font-size:${FN_FONT_PX}px;line-height:${FN_LINE}">`;
    html += `<div style="width:35%;border-top:1px solid #000;height:${FN_SEP}px"></div>`;
    for (const f of fns) html += `<div style="padding-left:1.6em;text-indent:-1.6em;word-break:keep-all">${f.num}) ${xmlEscape(f.text)}</div>`;
    html += '</div>';
  }
  return html;
}

export interface PageBox {
  el: HTMLElement;
  top: number;
  bottom: number;
  /** 다단에서 다른 단·쪽으로 옮겨 그린 줄까지 넣은 세로 범위 (없으면 top~bottom) */
  vTop?: number;
  vBottom?: number;
  /** 편집기 본문 왼쪽에서 블록 왼쪽(여백 포함 자리)까지와 블록 폭 */
  left: number;
  width: number;
}

/** 편집기 최상위 블록들의 자리 (쪽 나누기 공간은 제외) */
export function collectPageBoxes(root: HTMLElement): PageBox[] {
  const children = Array.from(root.children) as HTMLElement[];
  const rootRect = root.getBoundingClientRect();
  // 화면 배율(CSS 변환)이 걸려 있으면 화면 좌표를 문서 px 로 되돌린다
  const z = root.offsetHeight > 0 ? rootRect.height / root.offsetHeight || 1 : 1;
  return children
    .filter((el) => !el.classList.contains('pg-spacer') && !el.classList.contains('ProseMirror-gapcursor'))
    .map((el) => {
      const box: PageBox = { el, top: el.offsetTop, bottom: el.offsetTop + el.offsetHeight, left: el.offsetLeft, width: el.offsetWidth };
      const segs = el.querySelectorAll('.pg-seg');
      if (segs.length) {
        let vTop = box.top;
        let vBottom = box.bottom;
        segs.forEach((sg) => {
          for (const r of Array.from(sg.getClientRects())) {
            vTop = Math.min(vTop, (r.top - rootRect.top) / z);
            vBottom = Math.max(vBottom, (r.bottom - rootRect.top) / z);
          }
        });
        box.vTop = vTop;
        box.vBottom = vBottom;
      }
      return box;
    });
}

/** 둘레 글이 비켜 가는 자리(floatWrap)가 제 블록 아래로 이어지는 것 (편집기 본문 기준 px) */
interface WrapCarry {
  f: string;
  left: number;
  right: number;
  /** 글이 비켜 가기 시작하는 곳 (float 위쪽 + 꼴의 위 안쪽) */
  top: number;
  bottom: number;
  owner: HTMLElement;
}

/** 블록 사본은 따로 놓여 앞 블록의 float 가 미치지 않는다: 이어지는 비킴 자리를 모아 뒤 블록의 사본에도 둔다 */
function wrapCarries(root: HTMLElement): WrapCarry[] {
  // 비킴 자리와, 스스로 float 인 틀(k-cfloat: 높이 없는 자리 표시 안에 있어 뒤 블록으로 이어진다)
  const els = root.querySelectorAll<HTMLElement>('.k-wrap-x, .k-cfloat');
  if (!els.length) return [];
  const rr = root.getBoundingClientRect();
  const z = root.offsetHeight > 0 ? rr.height / root.offsetHeight || 1 : 1;
  const out: WrapCarry[] = [];
  for (const el of Array.from(els)) {
    let owner: HTMLElement | null = el;
    while (owner && owner.parentElement !== root) owner = owner.parentElement;
    if (!owner) continue;
    const r = el.getBoundingClientRect();
    const bottom = (r.bottom - rr.top) / z;
    if (bottom <= owner.offsetTop + owner.offsetHeight) continue;
    out.push({ f: el.dataset.f || 'left', left: (r.left - rr.left) / z, right: (r.right - rr.left) / z, top: (r.top - rr.top) / z + (parseFloat(el.dataset.t || '0') || 0), bottom, owner });
  }
  return out;
}

/** 앞 블록에서 이어지는 비킴 자리를 이 문단 사본 맨 앞에 둔다 */
function addWrapCarries(clone: HTMLElement, b: PageBox, carries: WrapCarry[]) {
  if (!/^(P|H[1-6])$/.test(b.el.tagName)) return;
  let cs: CSSStyleDeclaration | null = null;
  for (const c of carries) {
    if (c.owner === b.el || c.owner.offsetTop >= b.top || c.bottom <= b.top) continue;
    cs = cs || getComputedStyle(b.el);
    const px = (v: string) => parseFloat(v) || 0;
    const ct = b.top + px(cs.borderTopWidth) + px(cs.paddingTop);
    const cl = b.left + px(cs.borderLeftWidth) + px(cs.paddingLeft);
    const cr = b.left + b.width - px(cs.borderRightWidth) - px(cs.paddingRight);
    if (c.bottom <= ct) continue;
    const width = c.f === 'full' ? '100%' : c.f === 'right' ? `${Math.max(0, cr - c.left).toFixed(2)}px` : `${Math.max(0, c.right - cl).toFixed(2)}px`;
    const span = document.createElement('span');
    span.className = 'k-wrap-x';
    span.style.cssText = `float:${c.f === 'right' ? 'right' : 'left'};width:${width};height:${(c.bottom - ct).toFixed(2)}px;shape-outside:inset(${Math.max(0, c.top - ct).toFixed(2)}px 0 0 0)`;
    clone.insertBefore(span, clone.firstChild);
  }
}

/** 편집 화면의 쪽 배치 (구역마다 용지가 다르면 쪽마다 다르다) */
export function printPlans(tab: DocTab): PagePlan[] {
  const pageCount = Math.max(1, tab.layout.pageCount);
  return planPages(tab.settings, pageCount, tab.layout.pageSetups, stageWidth(tab.settings, tab.editor.state.doc), PAGE_GAP, tab.layout.pageHfs, pageNumStartsOf(tab));
}

/** k 번째 쪽: 편집 화면의 블록 사본을 쪽 안 자리에 놓고 머리말·꼬리말·쪽 번호·각주를 붙인다 */
export function buildPrintPage(tab: DocTab, plan: PagePlan, k: number, boxes: PageBox[], pageCount: number): HTMLElement {
  const g = plan.g;
  const page = document.createElement('div');
  // 한글 문서의 쪽 (투명 선이 자리를 차지하는 그리기 규칙을 머리말·꼬리말까지 지킨다: editor.css)
  page.className = 'print-page' + (tab.settings.hwpMetrics ? ' hwp-page' : '');
  page.style.width = `${g.wMm}mm`;
  page.style.height = `${g.hMm}mm`;
  // 인쇄 용지 크기: 쪽마다 이름 붙은 @page (withPrintRoot)
  (page.style as any).page = pageName(g);
  const bg = pageBackgroundStyle(tab.settings, k);
  if (bg) Object.assign(page.style, bg);
  // 쪽 테두리/배경·바탕쪽 (본문 뒤에)
  const paint = pagePaintHtml(plan.settings, g, k, pageHidesOf(tab).get(k) || '', pageCount);
  if (paint) {
    const holder = document.createElement('div');
    holder.innerHTML = paint;
    while (holder.firstChild) page.appendChild(holder.firstChild);
  }
  const body = document.createElement('div');
  body.className = 'print-body';
  Object.assign(body.style, { left: `${g.ml}px`, top: `${g.mt}px`, width: `${g.contentW}px`, height: `${g.contentH}px` });
  // 표 줄이 본문 끝 아래로 나온 쪽(한글처럼 글이 다 들어간 줄은 넘기지 않는다): 그 높이만큼 아래를 더 보인다
  const over = Math.min(g.mb, Math.max(0, ...(tab.layout.overs || []).filter((o) => o.page === k).map((o) => o.h)));
  if (over > 0) body.style.clipPath = `inset(0 -100vw ${-over}px -100vw)`;
  const content = document.createElement('div');
  const root = boxes[0]?.el.parentElement || null;
  const carries = root ? wrapCarries(root) : [];
  content.className = 'kdoc-content' + (tab.settings.hwpMetrics ? ' hwp-metrics' : '') + (tab.settings.fixedLines ? ' fixed-lines' : '') + (root?.classList.contains('k-has-wrap') ? ' k-has-wrap' : '');
  Object.assign(content.style, { position: 'relative', width: `${g.contentW}px`, height: `${g.contentH}px` });
  const y0 = plan.contentTop;
  const y1 = y0 + g.contentH;
  for (const b of boxes) {
    // 높이 없는 블록(떠 있는 개체의 자리 표시)은 쪽 맨 위에 걸쳐 있어도 이 쪽 것이다
    const bt = b.vTop ?? b.top;
    const bb = b.vBottom ?? b.bottom;
    // 블록 자리(offsetTop)는 정수로 반올림되어 있어, 쪽 맨 위의 높이 없는 블록이 쪽 시작(소수: 예 2281.04)보다 살짝 위로 읽힐 수 있다.
    // 그대로 두면 어느 쪽에도 들지 않아 그 쪽의 떠 있는 개체가 통째로 빠진다 (쪽 사이에는 틈이 있어 앞쪽 것과 헷갈리지 않는다)
    const slack = bb === bt ? 1 : 0;
    if (bb < y0 - slack || bt >= y1 || (bb === y0 && bb > bt)) continue;
    const clone = b.el.cloneNode(true) as HTMLElement;
    clone.style.position = 'absolute';
    clone.style.top = `${b.top - y0}px`;
    // 화면에서의 자리 그대로 (구역 블록은 이 쪽 본문 왼쪽 기준으로 옮긴다)
    clone.style.left = `${b.left - plan.dx}px`;
    clone.style.width = `${b.width}px`;
    clone.style.marginLeft = '0';
    clone.style.marginRight = '0';
    clone.classList.remove('pg-measuring');
    clone.querySelectorAll('.selectedCell').forEach((e) => e.classList.remove('selectedCell'));
    clone.querySelectorAll('.search-match').forEach((e) => e.classList.remove('search-match', 'current'));
    if (carries.length) addWrapCarries(clone, b, carries);
    content.appendChild(clone);
  }
  body.appendChild(content);
  page.appendChild(body);
  const chrome = document.createElement('div');
  chrome.innerHTML = pageChromeHtml(tab, g, k, pageCount, plan.settings);
  while (chrome.firstChild) page.appendChild(chrome.firstChild);
  return page;
}

/** 용지 크기별 @page 이름 */
function pageName(g: PageGeom): string {
  return `kp-${Math.round(g.wMm * 10)}-${Math.round(g.hMm * 10)}`;
}

/** 편집 화면의 배치를 그대로 쪽 단위로 잘라 인쇄용 DOM을 만든다 */
export function buildPrintPages(tab: DocTab): HTMLElement[] {
  const boxes = collectPageBoxes(tab.editor.view.dom as HTMLElement);
  const pageCount = Math.max(1, tab.layout.pageCount);
  const plans = printPlans(tab);
  const pages: HTMLElement[] = [];
  for (let k = 0; k < pageCount; k++) pages.push(buildPrintPage(tab, plans[k], k, boxes, pageCount));
  return pages;
}

async function waitImages(el: HTMLElement) {
  const imgs = Array.from(el.querySelectorAll('img'));
  await Promise.all(imgs.map((i) => (i.complete ? Promise.resolve() : i.decode().catch(() => {}))));
}

export async function withPrintRoot<T>(tab: DocTab, fn: (g: PageGeom) => Promise<T>): Promise<T> {
  const g = computeGeom(tab.settings);
  document.getElementById('print-root')?.remove();
  document.getElementById('print-style')?.remove();
  const root = document.createElement('div');
  root.id = 'print-root';
  for (const p of buildPrintPages(tab)) root.appendChild(p);
  const style = document.createElement('style');
  style.id = 'print-style';
  // 구역마다 용지가 다르면 쪽마다 그 크기로 (이름 붙은 @page)
  const sizes = new Map<string, PageGeom>();
  for (const p of printPlans(tab)) sizes.set(pageName(p.g), p.g);
  style.textContent = `@page { size: ${g.wMm}mm ${g.hMm}mm; margin: 0; }` + [...sizes].map(([n, x]) => `@page ${n} { size: ${x.wMm}mm ${x.hMm}mm; margin: 0; }`).join('');
  document.head.appendChild(style);
  document.body.appendChild(root);
  await waitImages(root);
  try {
    return await fn(g);
  } finally {
    root.remove();
    style.remove();
  }
}
