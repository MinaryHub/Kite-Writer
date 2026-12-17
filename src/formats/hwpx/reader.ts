import { LineSegStats, applyZoneBorder, captionInLine, cellContentNeed, coveredLineLift, lineRestarts, piledAtEnd, pushedInBox, clampAboveBody, squeezeOneLine, coverFakeLeads, pageAnchoredTop, dropHwpLayout, wrapFromHw, bodyPxOf, floatOverhang, floatTableX, flowPicturePara, headMark, indentByBlanks, indentByPara, leftOnPrevPage, markCellTrail, placeTableThenText, sideBySide, staleImageLine, tableThenText, type FloatHw, type ObjPos, type ParaHead } from '../hwpLayout';
import { cleanLook, type PicLook } from '../picLook';
import { olePreview } from '../olePreview';
import { isMetafileExt, metafileToSvg } from '../metafile';
import { applyClickHere, parseClickHereCommand } from '../clickHere';
import { applyCrossRef } from '../crossRef';
import { applyFormula, parseFormulaCommand } from '../formula';
import { chartToSvg } from '../chart';
import { hwpToLatex } from '../../math/hwpEq';
import { registerFontSubst } from '../../fontSubst';
import { attachSnaps, baseKey, digest, hfKey } from '../hwpBase';
import { paraShapeEl, rawParaXml } from './base';
import JSZip from 'jszip';
import { CELL_VMARGIN_HWP, FLOATING, HwpPageMarks, assembleTable, fitTableLines, placeCaptions, takeFloating, type Caption, type Captions } from '../hwp/reader';
import type { Columns, DocMeta, DocSettings, LoadedDoc, MasterPage, PageBorder, PageSetup } from '../../types';
import { type Gradient, type Mat, type ShapeData, type ShapeItem, type ShapeRaw, IDENTITY, SHADOW_DEFAULT, SHADOW_UNIT_PX, arrowOf, arrowSizeOf, composeMats, gradientToCss, matOfHwp, shapeBounds } from '../shape';
import {
  type JMark,
  type JNode,
  parseBorderCss,
  paraBorderSides,
  type ParaBorder,
  attr,
  bytesToDataUrl,
  defaultSettings,
  descendant,
  descendants,
  docNode,
  hwpToMm,
  hwpToPt,
  hwpToPx,
  isBrowserImage,
  kid,
  kids,
  localName,
  mimeFromExt,
  normColor,
  numAttr,
  paragraph,
  parseXml,
  placeholderImage,
  cleanPageHide,
  AUTO_NUM_KINDS,
  round,
  textNode,
  NumberingCounter,
  borderCss,
  hwpxBorderStyle,
  normCrop,
  type BorderSide,
  applyNumFormat,
  assertZipBudget,
  readZipEntry,
  FIXED_SPACE,
  pushAll,
} from '../common';

// ---------------- 헤더(스타일 정의) ----------------
export interface CharPr {
  fontFamily?: string;
  fontSize: number;
  color?: string | null;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  sup?: boolean;
  sub?: boolean;
  highlight?: string | null;
  letterSpacing?: number;
  fontWidth?: number;
  textEffect?: string | null;
  /** 한글 글꼴과 다른 언어별 글꼴 (영문·한자·기호) */
  langFonts?: LangFonts;
  /** 밑줄: 선 종류(실선이 아닐 때), 색(검정·글자 색이 아닐 때), 위치(top: 글자 위) */
  ulShape?: string | null;
  ulColor?: string | null;
  ulPos?: 'top' | null;
  /** 취소선: 선 종류, 색 */
  stShape?: string | null;
  stColor?: string | null;
  /** 강조점 (DOT_ABOVE, RING_ABOVE …) */
  emphasis?: string | null;
  /** 글자 위치 (%: 양수면 아래로) */
  offset?: number;
  /** 원본 보존형 저장 (formats/hwpBase.ts): 원본 글자 모양 번호 (HWPX charPr id) */
  hwpId?: number;
}

/** 줄(밑줄·취소선)의 색: 검정이거나 글자 색과 같으면 따로 두지 않는다 */
export function lineColorOf(c: string | null | undefined, textColor: string | null | undefined): string | null {
  const v = normColor(c);
  return v && v !== '#000000' && v !== (normColor(textColor) || '#000000') ? v : null;
}

export type LangFonts = { en?: string; hanja?: string; sym?: string };

/** 한글 글꼴과 다른 것만 담은 언어별 글꼴 (없으면 undefined) */
export function langFontsOf(base: string | undefined, en?: string, hanja?: string, sym?: string): LangFonts | undefined {
  const out: LangFonts = {};
  if (en && en !== base) out.en = en;
  if (hanja && hanja !== base) out.hanja = hanja;
  if (sym && sym !== base) out.sym = sym;
  return Object.keys(out).length ? out : undefined;
}

export interface ParaPr {
  align?: string | null;
  indentLeft: number;
  indentRight: number;
  textIndent: number;
  spaceBefore: number;
  spaceAfter: number;
  lineHeight: string | null;
  headingType: string;
  headingIdRef: string;
  headingLevel: number;
  pageBreakBefore: boolean;
  bg?: string | null;
  /** 한글 줄 나눔 단위가 글자 (기본은 어절) */
  breakChar?: boolean;
  /** 공백 최소값을 뺀 값(%): 줄이 넘칠 때 빈칸을 좁힐 수 있는 한도 (0~75) */
  condense?: number;
  /** 문단 테두리 */
  border?: ParaBorder | null;
}

export interface BorderFill {
  bg: string | null;
  /** 선이 없는 쪽: l, r, t, b */
  noBorders: string[];
  /** 기본과 다른 선 (굵기/색/종류) */
  css?: string | null;
  /** 그림 채우기: 그림 id (HWP 는 BinData 번호, HWPX 는 binaryItemIDRef) 와 채우는 방식 (TOTAL, TILE, CENTER …) */
  img?: { id: string; mode: string } | null;
  /** 그러데이션 채우기 (CSS background-image 값). bg 는 첫 색으로 두어 그러데이션을 모르는 형식에도 바탕색이 남는다 */
  gradient?: string | null;
  /** 대각선: slash 는 ／(왼쪽 아래→오른쪽 위), back 은 ＼(왼쪽 위→오른쪽 아래), c 는 선 색 */
  diag?: { slash?: boolean; back?: boolean; c: string } | null;
}

/**
 * 한글 그러데이션 → CSS. 한글의 기울임은 0 이 위→아래, 90 이 왼쪽→오른쪽 (CSS 는 0 이 아래→위, 90 이 왼쪽→오른쪽).
 * 종류: 줄무늬(선형)·원형·원뿔·사각형 (사각형은 원형으로 대신).
 */
export function gradientCss(type: 'LINEAR' | 'RADIAL' | 'CONICAL' | 'SQUARE', angle: number, cx: number, cy: number, colors: string[], stepCenter = 50): string | null {
  const g = gradientOf(type, angle, cx, cy, colors, stepCenter);
  return g ? gradientToCss(g) : null;
}

/** 한글 그러데이션 값 (색이 둘 이상일 때만). 줄무늬는 첫 색이 중심(가로·세로 중심)에 놓이고 양 끝으로 번진다 */
export function gradientOf(type: string, angle: number, cx: number, cy: number, colors: string[], stepCenter = 50): Gradient | null {
  const c = colors.map((x) => normColor(x)).filter((x): x is string => !!x);
  if (c.length < 2) return null;
  const t = (['LINEAR', 'RADIAL', 'CONICAL', 'SQUARE'].includes(type.toUpperCase()) ? type.toUpperCase() : 'LINEAR') as Gradient['t'];
  const g: Gradient = { t, a: angle, cx: Math.max(0, Math.min(100, cx)), cy: Math.max(0, Math.min(100, cy)), c };
  if (stepCenter !== 50) g.sc = stepCenter;
  return g;
}

/** 그림 채우기 방식 → 칸 배경 그림의 맞춤 */
export function imgFillFit(mode: string): 'stretch' | 'tile' | 'center' {
  if (mode === 'TOTAL' || mode === 'ZOOM') return 'stretch';
  if (mode.startsWith('TILE')) return 'tile';
  return 'center';
}

export interface Numbering {
  levels: { text: string; format: string; start: number; head?: ParaHead }[];
}

/** hh:paraHead 의 모양 (정렬·자동 내어쓰기·너비 조정·본문과의 거리·글자 모양) */
function parseParaHead(ph: Element): ParaHead {
  const al = attr(ph, 'align');
  const percent = (attr(ph, 'textOffsetType') || 'PERCENT') === 'PERCENT';
  const off = numAttr(ph, 'textOffset', 50);
  const cp = attr(ph, 'charPrIDRef');
  let adj = numAttr(ph, 'widthAdjust', 0);
  if (adj > 0x7fffffff) adj -= 0x100000000;
  return {
    align: al === 'CENTER' ? 'center' : al === 'RIGHT' ? 'right' : 'left',
    auto: attr(ph, 'autoIndent') === '1',
    adj: hwpToPt(adj),
    pct: percent ? off : null,
    gap: percent ? null : hwpToPt(off),
    charPr: cp && cp !== '4294967295' ? cp : null,
  };
}

export interface HeaderInfo {
  fonts: Map<string, string>; // HANGUL 글꼴 id → 이름
  charPrs: Map<string, CharPr>;
  paraPrs: Map<string, ParaPr>;
  borderFills: Map<string, BorderFill>;
  numberings: Map<string, Numbering>;
  bullets: Map<string, string>;
  /** 글머리표의 머리 모양 */
  bulletHeads?: Map<string, ParaHead>;
  styles: Map<string, { name: string; paraPr: string; charPr: string }>;
  /** 변경 추적: hh:trackChange id → 종류·시각·사람·사람 색 */
  trackChanges?: Map<string, { type: 'insertion' | 'deletion'; time: number; author: string; color: string | null }>;
  /** 호환 문서 대상이 MS 워드 (hh:compatibleDocument targetProgram="MS_WORD"): 한글이 칸 배치를 달리한다 */
  msWord?: boolean;
}

const DEFAULT_CHAR: CharPr = { fontSize: 10 };
const DEFAULT_PARA: ParaPr = {
  indentLeft: 0,
  indentRight: 0,
  textIndent: 0,
  spaceBefore: 0,
  spaceAfter: 0,
  lineHeight: null,
  headingType: 'NONE',
  headingIdRef: '0',
  headingLevel: 0,
  pageBreakBefore: false,
};

/**
 * hp:switch 처리: 직접 요소 → case → default 순서. 길이 값은 case(HwpUnitChar) 안의 것만 제값이고, default 와
 * switch 없이 바로 적힌 것(예전 방식)은 2배로 적혀 있다 (한글이 놓은 줄 자리로 확인: 문단 위 간격 600 이 실제 300)
 */
function pickSwitched(el: Element, name: string): { el: Element | null; factor: number } {
  const direct = kid(el, name);
  if (direct) return { el: direct, factor: 0.5 };
  for (const sw of kids(el, 'switch')) {
    const c = kid(kid(sw, 'case'), name);
    if (c) return { el: c, factor: 1 };
    const d = kid(kid(sw, 'default'), name);
    if (d) return { el: d, factor: 0.5 };
  }
  return { el: null, factor: 1 };
}

export function parseHeader(doc: Document): HeaderInfo {
  const info: HeaderInfo = {
    fonts: new Map(),
    charPrs: new Map(),
    paraPrs: new Map(),
    borderFills: new Map(),
    numberings: new Map(),
    bullets: new Map(),
    styles: new Map(),
  };
  // 글꼴 (한글 글꼴 목록 사용)
  const faces = descendants(doc, 'fontface');
  const hangul = faces.find((f) => attr(f, 'lang') === 'HANGUL') || faces[0];
  const latin = faces.find((f) => attr(f, 'lang') === 'LATIN');
  for (const f of kids(hangul, 'font')) info.fonts.set(attr(f, 'id') || '0', attr(f, 'face') || '');
  // 저장한 컴퓨터에 없던 글꼴에는 한글이 대신 그린 글꼴이 적혀 있다 (모든 언어 칸)
  for (const face of faces) for (const f of kids(face, 'font')) {
    const sub = kid(f, 'substFont');
    if (sub) registerFontSubst(attr(f, 'face') || '', attr(sub, 'face') || '');
  }
  const latinFonts = new Map<string, string>();
  for (const f of kids(latin, 'font')) latinFonts.set(attr(f, 'id') || '0', attr(f, 'face') || '');
  const langMap = (lang: string) => {
    const m = new Map<string, string>();
    for (const f of kids(faces.find((x) => attr(x, 'lang') === lang) || null, 'font')) m.set(attr(f, 'id') || '0', attr(f, 'face') || '');
    return m;
  };
  const hanjaFonts = langMap('HANJA');
  const symbolFonts = langMap('SYMBOL');

  for (const bf of descendants(doc, 'borderFill')) {
    const id = attr(bf, 'id') || '';
    let bg: string | null = null;
    const wb = descendant(bf, 'winBrush');
    if (wb) {
      const fc = attr(wb, 'faceColor');
      bg = normColor(fc);
    }
    const grad = descendant(bf, 'gradation');
    let gradient: string | null = null;
    if (grad) {
      const colors = kids(grad, 'color').map((c) => attr(c, 'value') || '');
      const gt = (attr(grad, 'type') || 'LINEAR').toUpperCase() as 'LINEAR' | 'RADIAL' | 'CONICAL' | 'SQUARE';
      gradient = gradientCss(gt, numAttr(grad, 'angle', 0), numAttr(grad, 'centerX', 50), numAttr(grad, 'centerY', 50), colors);
      if (!bg) bg = normColor(colors[0]);
    }
    if (bg === '#FFFFFF') bg = null;
    const noBorders: string[] = [];
    const det: Record<string, BorderSide> = {};
    const sides: [string, string][] = [
      ['leftBorder', 'l'],
      ['rightBorder', 'r'],
      ['topBorder', 't'],
      ['bottomBorder', 'b'],
    ];
    for (const [tag, s] of sides) {
      const b = kid(bf, tag);
      if (!b || attr(b, 'type') === 'NONE') noBorders.push(s);
      else det[s] = { w: parseFloat(attr(b, 'width') || '0.12') || 0.12, c: normColor(attr(b, 'color')) || '#000000', s: hwpxBorderStyle(attr(b, 'type') || 'SOLID') };
    }
    const ib = descendant(bf, 'imgBrush');
    const imgRef = ib ? attr(kid(ib, 'img'), 'binaryItemIDRef') : null;
    const slash = !!kid(bf, 'slash') && (attr(kid(bf, 'slash'), 'type') || 'NONE') !== 'NONE';
    const back = !!kid(bf, 'backSlash') && (attr(kid(bf, 'backSlash'), 'type') || 'NONE') !== 'NONE';
    const diag = slash || back ? { ...(slash ? { slash: true } : {}), ...(back ? { back: true } : {}), c: normColor(attr(kid(bf, 'diagonal'), 'color')) || '#000000' } : null;
    info.borderFills.set(id, { bg, noBorders, css: borderCss(det), img: ib && imgRef ? { id: imgRef, mode: attr(ib, 'mode') || 'TOTAL' } : null, gradient, diag });
  }

  for (const cp of descendants(doc, 'charPr')) {
    const id = attr(cp, 'id') || '0';
    const fontRef = kid(cp, 'fontRef');
    const hangulId = attr(fontRef, 'hangul') || '0';
    const latinId = attr(fontRef, 'latin');
    const ul = kid(cp, 'underline');
    const st = kid(cp, 'strikeout');
    const outline = kid(cp, 'outline');
    const shadow = kid(cp, 'shadow');
    const ratio = numAttr(kid(cp, 'ratio'), 'hangul', 100);
    const spacing = numAttr(kid(cp, 'spacing'), 'hangul', 0);
    const relSz = numAttr(kid(cp, 'relSz'), 'hangul', 100);
    const shade = normColor(attr(cp, 'shadeColor'));
    let effect: string | null = null;
    if (outline && attr(outline, 'type') && attr(outline, 'type') !== 'NONE') effect = 'outline';
    if (shadow && attr(shadow, 'type') && attr(shadow, 'type') !== 'NONE') effect = 'shadow';
    if (kid(cp, 'emboss')) effect = 'emboss';
    if (kid(cp, 'engrave')) effect = 'engrave';
    const stShape = attr(st, 'shape');
    const fontFamily = info.fonts.get(hangulId) || (latinId ? latinFonts.get(latinId) : undefined);
    const ref = (k: string, m: Map<string, string>) => {
      const v = attr(fontRef, k);
      return v != null ? m.get(v) || undefined : undefined;
    };
    info.charPrs.set(id, {
      hwpId: Number(id),
      fontFamily,
      langFonts: langFontsOf(fontFamily, ref('latin', latinFonts), ref('hanja', hanjaFonts), ref('symbol', symbolFonts)),
      fontSize: round((numAttr(cp, 'height', 1000) / 100) * (relSz / 100), 1),
      color: normColor(attr(cp, 'textColor')),
      bold: !!kid(cp, 'bold'),
      italic: !!kid(cp, 'italic'),
      underline: !!ul && !!attr(ul, 'type') && attr(ul, 'type') !== 'NONE',
      strike: !!st && !!stShape && stShape !== 'NONE' && stShape !== '3D',
      sup: !!kid(cp, 'supscript'),
      sub: !!kid(cp, 'subscript'),
      highlight: shade && shade !== '#FFFFFF' ? shade : null,
      letterSpacing: spacing || undefined,
      fontWidth: ratio !== 100 ? ratio : undefined,
      textEffect: effect,
      ulShape: ul && attr(ul, 'shape') && attr(ul, 'shape') !== 'SOLID' ? attr(ul, 'shape') : null,
      ulColor: lineColorOf(attr(ul, 'color'), attr(cp, 'textColor')),
      ulPos: attr(ul, 'type') === 'TOP' ? 'top' : null,
      stShape: stShape && stShape !== 'SOLID' && stShape !== 'NONE' && stShape !== '3D' ? stShape : null,
      stColor: lineColorOf(attr(st, 'color'), attr(cp, 'textColor')),
      emphasis: attr(cp, 'symMark') && attr(cp, 'symMark') !== 'NONE' ? attr(cp, 'symMark') : null,
      offset: numAttr(kid(cp, 'offset'), 'hangul', 0) || undefined,
    });
  }

  for (const pp of descendants(doc, 'paraPr')) {
    const id = attr(pp, 'id') || '0';
    const align = attr(kid(pp, 'align'), 'horizontal');
    const { el: margin, factor } = pickSwitched(pp, 'margin');
    const mv = (name: string) => {
      const e = kid(margin, name);
      if (!e) return 0;
      const v = numAttr(e, 'value', 0) * factor;
      // 글자 단위(CHAR): 한글이 놓은 줄 자리와 견주면 값 1 이 7.5 HWPUNIT 이었다 (문단 아래 간격 80 → 6pt, 글자 크기 11·14pt
      // 모두). 예전처럼 10pt 로 셈하면 800pt 가 되어 쪽이 수십 장 늘었다
      return attr(e, 'unit') === 'CHAR' ? hwpToPt(v * 7.5) : hwpToPt(v);
    };
    const { el: ls, factor: lsf } = pickSwitched(pp, 'lineSpacing');
    let lineHeight: string | null = null;
    if (ls) {
      const t = attr(ls, 'type') || 'PERCENT';
      const v = numAttr(ls, 'value', 160);
      if (t === 'PERCENT') lineHeight = v === 160 ? null : String(round(v / 100, 2));
      else if (t === 'FIXED' || t === 'AT_LEAST') lineHeight = `${round(hwpToPt(v * lsf), 1)}pt`;
      else if (t === 'BETWEEN_LINES') lineHeight = String(round(1.2 + hwpToPt(v * lsf) / 10, 2));
    }
    const heading = kid(pp, 'heading');
    const brk = kid(pp, 'breakSetting');
    const border = kid(pp, 'border');
    const bfId = attr(border, 'borderFillIDRef');
    const ALIGN: Record<string, string> = {
      LEFT: 'left',
      RIGHT: 'right',
      CENTER: 'center',
      JUSTIFY: 'justify',
      DISTRIBUTE: 'distribute',
      DISTRIBUTE_SPACE: 'distribute',
    };
    info.paraPrs.set(id, {
      align: align ? ALIGN[align] || null : null,
      indentLeft: mv('left'),
      indentRight: mv('right'),
      textIndent: mv('intent'),
      spaceBefore: mv('prev'),
      spaceAfter: mv('next'),
      lineHeight,
      headingType: attr(heading, 'type') || 'NONE',
      headingIdRef: attr(heading, 'idRef') || '0',
      headingLevel: numAttr(heading, 'level', 0),
      pageBreakBefore: attr(brk, 'pageBreakBefore') === '1',
      bg: bfId ? info.borderFills.get(bfId)?.bg || null : null,
      border: paraBorderFrom(bfId ? info.borderFills.get(bfId) : undefined, ['offsetLeft', 'offsetRight', 'offsetTop', 'offsetBottom'].map((k) => numAttr(border, k, 0)), attr(border, 'connect') === '1'),
      // 이름과 달리 한글은 KEEP_WORD 를 '글자' 단위(한글 기본값), BREAK_WORD 를 '어절' 단위로 쓴다
      // (한글이 저장한 줄 위치 lineseg 로 확인: KEEP_WORD 문단은 낱말 중간에서 줄이 바뀐다)
      breakChar: (attr(brk, 'breakNonLatinWord') || 'KEEP_WORD') === 'KEEP_WORD',
      condense: Math.max(0, Math.min(75, numAttr(pp, 'condense', 0))),
    });
  }

  for (const nb of descendants(doc, 'numbering')) {
    const id = attr(nb, 'id') || '';
    const levels: Numbering['levels'] = [];
    for (const ph of kids(nb, 'paraHead')) {
      const lv = numAttr(ph, 'level', levels.length + 1) - 1;
      levels[lv] = { text: ph.textContent || '', format: attr(ph, 'numFormat') || 'DIGIT', start: numAttr(ph, 'start', 1), head: parseParaHead(ph) };
    }
    info.numberings.set(id, { levels });
  }
  info.bulletHeads = new Map();
  for (const b of descendants(doc, 'bullet')) {
    info.bullets.set(attr(b, 'id') || '', attr(b, 'char') || '•');
    const ph = kid(b, 'paraHead');
    if (ph) info.bulletHeads.set(attr(b, 'id') || '', parseParaHead(ph));
  }
  for (const st of descendants(doc, 'style')) {
    info.styles.set(attr(st, 'id') || '', {
      name: attr(st, 'name') || '',
      paraPr: attr(st, 'paraPrIDRef') || '0',
      charPr: attr(st, 'charPrIDRef') || '0',
    });
  }
  // 변경 추적: 바뀐 내용(종류·시각·사람)과 사람 목록. 사람 번호(authorID)가 목록의 id 와 맞지 않으면 목록 차례(1부터)로 찾는다
  const authors = descendants(doc, 'trackChangeAuthor');
  const changes = descendants(doc, 'trackChange');
  if (changes.length) {
    info.trackChanges = new Map();
    for (const c of changes) {
      const t = (attr(c, 'type') || '').toLowerCase();
      if (t !== 'insert' && t !== 'delete') continue;
      const aid = attr(c, 'authorID') || '';
      const au = authors.find((x) => attr(x, 'id') === aid) || authors[(parseInt(aid, 10) || 1) - 1] || authors[0] || null;
      const time = Date.parse(attr(c, 'date') || '');
      info.trackChanges.set(attr(c, 'id') || '', {
        type: t === 'insert' ? 'insertion' : 'deletion',
        time: Number.isFinite(time) ? time : 0,
        author: (au && attr(au, 'name')) || '',
        color: normColor(attr(au, 'color')),
      });
    }
  }
  const compat = descendants(doc, 'compatibleDocument')[0];
  if (compat && attr(compat, 'targetProgram') === 'MS_WORD') info.msWord = true;
  return info;
}

export function charMarks(cp: CharPr | undefined, link?: string | null, highlightOverride?: string | null): JMark[] {
  const marks: JMark[] = [];
  if (!cp) cp = DEFAULT_CHAR;
  const ts: Record<string, any> = {};
  if (cp.fontFamily) ts.fontFamily = cp.fontFamily;
  if (cp.fontSize) ts.fontSize = cp.fontSize;
  if (cp.color && cp.color !== '#000000') ts.color = cp.color;
  if (cp.letterSpacing) ts.letterSpacing = cp.letterSpacing;
  if (cp.fontWidth) ts.fontWidth = cp.fontWidth;
  if (cp.textEffect) ts.textEffect = cp.textEffect;
  if (cp.langFonts) ts.langFonts = cp.langFonts;
  if (cp.emphasis) ts.emphasis = cp.emphasis;
  if (cp.offset) ts.offset = cp.offset;
  // 원본 보존형 저장 (formats/hwpBase.ts): 원본 글자 모양 번호 (읽기 마무리에 그때의 글자 모양 열쇠를 더한다)
  if (cp.hwpId != null && Number.isInteger(cp.hwpId) && cp.hwpId >= 0) ts.hwpCp = [cp.hwpId];
  if (Object.keys(ts).length) marks.push({ type: 'textStyle', attrs: ts });
  if (cp.bold) marks.push({ type: 'bold' });
  if (cp.italic) marks.push({ type: 'italic' });
  const lineAttrs = (shape?: string | null, color?: string | null, pos?: string | null) => {
    const a: Record<string, any> = {};
    if (shape) a.shape = shape;
    if (color) a.color = color;
    if (pos) a.pos = pos;
    return Object.keys(a).length ? { attrs: a } : {};
  };
  if (cp.underline) marks.push({ type: 'underline', ...lineAttrs(cp.ulShape, cp.ulColor, cp.ulPos) });
  if (cp.strike) marks.push({ type: 'strike', ...lineAttrs(cp.stShape, cp.stColor) });
  if (cp.sup) marks.push({ type: 'superscript' });
  else if (cp.sub) marks.push({ type: 'subscript' });
  const hl = highlightOverride || cp.highlight;
  if (hl) marks.push({ type: 'highlight', attrs: { color: hl } });
  if (link) marks.push({ type: 'link', attrs: { href: link } });
  return marks;
}

/** 문단 테두리: 테두리/배경 정의에 선이 있을 때. offsets 는 글과의 간격(HWPUNIT: 왼·오른·위·아래) */
export function paraBorderFrom(bf: BorderFill | undefined, offsets: number[], connect: boolean): ParaBorder | null {
  if (!bf || bf.noBorders.length >= 4) return null;
  const pb = paraBorderSides(bf.noBorders, bf.css);
  const o = offsets.map((v) => Math.round(hwpToPx(v) * 100) / 100);
  if (o.some((v) => v)) pb.o = o;
  if (connect) pb.c = true;
  return pb;
}

export function paraAttrs(pp: ParaPr | undefined): Record<string, any> {
  if (!pp) return {};
  const a: Record<string, any> = {};
  if (pp.border) a.paraBorder = pp.border;
  if (pp.align && pp.align !== 'justify') a.textAlign = pp.align;
  if (pp.lineHeight) a.lineHeight = pp.lineHeight;
  if (pp.indentLeft) a.indentLeft = round(pp.indentLeft);
  if (pp.indentRight) a.indentRight = round(pp.indentRight);
  if (pp.textIndent) a.textIndent = round(pp.textIndent);
  if (pp.spaceBefore) a.spaceBefore = round(pp.spaceBefore);
  if (pp.spaceAfter) a.spaceAfter = round(pp.spaceAfter);
  if (pp.bg) a.paraBg = pp.bg;
  if (pp.breakChar) a.breakChar = true;
  if (pp.condense) a.condense = pp.condense;
  return a;
}

// ---------------- 본문 변환 ----------------
interface Ctx {
  inSub: boolean;
  bg?: string | null;
  /** 글이 놓이는 폭(px): 칸·글상자 안 폭 (떠 있는 개체의 가운데·오른쪽 맞춤에 쓴다) */
  width?: number;
  /** 머리말·꼬리말·바탕쪽 안: 그 영역의 왼쪽 위가 종이에서 놓인 자리(px). 종이·쪽 기준 개체의 자리를 셈할 수 있다 */
  origin?: { x: number; y: number };
}

const PT2PX = 96 / 72;
const MM2PX = 96 / 25.4;

/** 크기·오프셋 값: 음수가 부호 없는 32비트로 적힌 것(4294966911 = -385)을 되돌린다 */
/** 여백 값(HWPUNIT16): 부호 있는 16비트라 65535·4294967295(-1) 같은 값은 여백 없음이다 */
function mAttr(el: Element | null | undefined, name: string, def = 0): number {
  const v = numAttr(el, name, def);
  return v >= 0x8000 || v < 0 ? 0 : v;
}

function i32Attr(el: Element | null, name: string, def = 0): number {
  let v = numAttr(el, name, def);
  if (v > 0x7fffffff) v -= 0x100000000;
  return v;
}

/** 개체 크기(HWPUNIT): hp:sz(문서에 놓인 크기)부터, 없으면 curSz. 뒤집힌 개체의 음수 크기는 절댓값으로 */
function objSize(el: Element, thin = false): { w: number; h: number } {
  for (const tag of ['sz', 'curSz', 'orgSz']) {
    const e = kid(el, tag);
    const w = Math.abs(i32Attr(e, 'width', 0));
    const h = Math.abs(i32Attr(e, 'height', 0));
    if (w > 0 && h > 0 && w < 4000000 && h < 4000000) return { w, h };
    // 가로선·세로선은 한쪽 크기가 0 이다
    if (thin && (w > 0 || h > 0) && w < 4000000 && h < 4000000) return { w, h };
  }
  return { w: 0, h: 0 };
}

/** 그리기 개체의 렌더링 행렬: 이동 × Π(회전 × 크기) 를 px 단위 행렬 하나로. raw 는 저장할 때 그대로 쓰는 한글 값 */
function shapeMatrix(el: Element): { m: Mat; raw: ShapeRaw } {
  const ri = kid(el, 'renderingInfo');
  const read = (e: Element) => ['e1', 'e2', 'e3', 'e4', 'e5', 'e6'].map((k, i) => numAttr(e, k, i === 0 || i === 4 ? 1 : 0));
  const mats: number[][] = [];
  let trans: Mat = [...IDENTITY];
  const pairs: [Mat, Mat][] = [];
  let sca: Mat | null = null;
  for (const e of kids(ri)) {
    const n = localName(e);
    const v = read(e);
    if (n === 'transMatrix') {
      trans = matOfHwp(v);
      mats.unshift(v);
    } else if (n === 'scaMatrix') {
      sca = matOfHwp(v);
      mats.push(v);
    } else if (n === 'rotMatrix') {
      pairs.push([sca || [...IDENTITY], matOfHwp(v)]);
      sca = null;
      mats.push(v);
    }
  }
  if (sca) pairs.push([sca, [...IDENTITY]]);
  if (!mats.length) mats.push([1, 0, 0, 0, 1, 0]);
  const off = kid(el, 'offset');
  const org = kid(el, 'orgSz');
  const cur = kid(el, 'curSz');
  const flip = kid(el, 'flip');
  const rot = kid(el, 'rotationInfo');
  const raw: ShapeRaw = {
    off: [i32Attr(off, 'x', 0), i32Attr(off, 'y', 0)],
    org: [i32Attr(org, 'width', 0), i32Attr(org, 'height', 0)],
    cur: [i32Attr(cur, 'width', 0), i32Attr(cur, 'height', 0)],
    flip: [attr(flip, 'horizontal') === '1' ? 1 : 0, attr(flip, 'vertical') === '1' ? 1 : 0],
    rot: [i32Attr(rot, 'angle', 0), i32Attr(rot, 'centerX', 0), i32Attr(rot, 'centerY', 0)],
    mats,
    lvl: numAttr(el, 'groupLevel', 0),
  };
  const lw = numAttr(kid(el, 'lineShape'), 'width', -1);
  if (lw >= 0) raw.lw = lw;
  return { m: composeMats(trans, pairs, 1 / 75), raw };
}

const INLINE_LEAVES = new Set(['image', 'hardBreak', 'footnote', 'math', 'shape', 'bookmark']);
const LEAF_BLOCKS = new Set(['pageBreak', 'columnBreak', 'horizontalRule']);
/** 문서 노드(JSON)가 ProseMirror 에서 차지하는 크기 (nodeSize) */
function jsonSize(n: JNode): number {
  if (n.type === 'text') return (n.text || '').length;
  if (INLINE_LEAVES.has(n.type) || LEAF_BLOCKS.has(n.type)) return 1;
  return 2 + (n.content || []).reduce((a, c) => a + jsonSize(c), 0);
}
/** 내용 크기 (ProseMirror 의 node.content.size) */
export function jsonContentSize(n: JNode): number {
  return (n.content || []).reduce((a, c) => a + jsonSize(c), 0);
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * 편집기 밖에서 그리는 블록(머리말·꼬리말)용 사본: 편집기의 쪽 나누기·줄 바꿈이 쓰는 배치 정보는 빼고,
 * 줄 높이·기준선(hwpVs)과 문단 사이 간격(hwpGap)만 남긴다 (hfRich 가 한 줄 문단의 줄 상자를 그 값으로 만든다)
 */
export function stripLayout(n: JNode): JNode {
  const out: JNode = { ...n };
  if (n.attrs) {
    const a: Record<string, any> = {};
    for (const k of Object.keys(n.attrs)) if (!/^hwp(Lines|Len|Top|Seq|Page)$/.test(k)) a[k] = n.attrs[k];
    out.attrs = a;
  }
  if (n.content) out.content = n.content.map(stripLayout);
  return out;
}

/** 떠 있는 개체(글자처럼 취급하지 않는 개체)의 자리: 문단 상자의 왼쪽 위 기준 px */
export interface FloatPos {
  x: number;
  y: number;
  /** 글 뒤로 */
  behind?: boolean;
  /** 문서에 적힌 자리 값 (저장할 때 그대로 되돌려 쓴다) */
  hw?: FloatHw;
  /** 쪽·종이 기준으로 놓인 개체: 쪽 본문 맨 위에서의 세로 자리(px). 쪽 나누기가 끝난 뒤 그 자리에 놓는다 (y 는 그 전의 어림) */
  py?: number;
}

const SHAPES = new Set(['rect', 'ellipse', 'arc', 'polygon', 'curve', 'connectLine', 'line', 'textart']);
/** 원본 보존형 저장: 원문으로 남기는 본문 블록 (그 밖의 블록이 나온 문단은 원문을 남기지 않는다) */
const RAW_TYPES = new Set(['paragraph', 'table', 'textBox']);
/** 원본 보존형 저장: 글자 묶음의 글자 모양 번호를 적어 두는 개체 노드 */
const OBJ_TYPES = new Set(['table', 'textBox', 'image', 'shape']);

/**
 * hp:t 안 요소가 차지하는 한글 글자 수 (lineseg textpos 의 셈. HWP 와 같다: 탭은 컨트롤이라 8, 나머지 글자는 1).
 * 형광펜 시작·끝은 글자가 아니다. run 직속 개체(표·그림·컨트롤 등)는 8
 */
const T_WIDTH: Record<string, number> = { tab: 8, lineBreak: 1, nbSpace: 1, fwSpace: 1, hyphen: 1, markpenBegin: 0, markpenEnd: 0 };

/** 원본 보존형 저장: 자식 없는 요소의 원문 (속성 그대로) */
function elXml(el: Element | null): string {
  if (!el) return '';
  let s = '<' + el.nodeName;
  for (let i = 0; i < el.attributes.length; i++) {
    const a = el.attributes[i];
    if (a.name.startsWith('xmlns')) continue;
    s += ` ${a.name}="${a.value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}"`;
  }
  return s + '/>';
}

/** 원본 보존형 저장: lineseg 하나를 원본 값 그대로 (formats/hwpBase.ts 의 HwpSegRow) */
function segRow(s: Element): number[] {
  return ['textpos', 'vertpos', 'vertsize', 'textheight', 'baseline', 'spacing', 'horzpos', 'horzsize'].map((k) => i32Attr(s, k, 0)).concat(numAttr(s, 'flags', 0));
}

/** 한글 글자 위치(textpos) → 문단 내용 안 위치. 한글이 저장한 줄 첫 자리(lineseg)를 찾아 둔다 */
class LineTrack {
  pos = 0;
  readonly at = new Map<number, number>();
  constructor(
    private want: Set<number>,
    private size: () => number,
  ) {}
  /** 글자 n 개를 지나간다. text 를 주면 그 글자들이 그대로 내용이 되므로 사이의 줄 첫 자리도 찾는다 */
  step(n: number, text?: string) {
    if (this.want.size) {
      const base = this.size();
      if (text != null && text.length === n) {
        for (let k = 0; k < n; k++) if (this.want.has(this.pos + k)) this.at.set(this.pos + k, base + k);
      } else if (this.want.has(this.pos)) this.at.set(this.pos, base);
    }
    this.pos += n;
  }
  /** 문단 끝 (끝의 줄 바꿈 뒤 빈 줄) */
  end() {
    if (this.want.has(this.pos)) this.at.set(this.pos, this.size());
  }
}

export class HwpxConverter {
  settingsSet = false;
  outlineNumId = '1';
  counter = new NumberingCounter();
  private linkHref: string | null = null;
  private markpen: string | null = null;
  /** 이 문단에서 읽은 감추기 (첫 블록에 단다) */
  private pageHide: string | null = null;
  /** 새 번호로 시작 (쪽 번호): 이 문단의 첫 블록에 단다 */
  private pageNumStart: number | null = null;
  /** 필드 시작 id → 종류 (필드 끝이 어느 필드를 닫는지 알려고) */
  private fieldTypes = new Map<string, string>();
  /** 열린 누름틀 (fieldBegin id → 시작 자리·안내문) */
  private clickOpen = new Map<string, { inline: JNode[]; start: number; f: { guide: string; memo: string; name: string }; cp: CharPr | undefined }>();
  /** 열린 상호 참조 필드: 시작 id → 글 목록·시작 자리·명령 글 */
  private xrefOpen = new Map<string, { inline: JNode[]; start: number; cmd: string }>();
  /** 열린 계산식 필드: 시작 id → 글 목록·시작 자리·계산식 */
  private frmOpen = new Map<string, { inline: JNode[]; start: number; f: { formula: string; fmt: string } | null }>();
  /** 메모 필드 시작 id → 메모 id, 지금 글에 걸린 메모들 */
  private memoIds = new Map<string, string>();
  private activeMemos: string[] = [];
  /** 지금 읽는 변경 추적 구간 (hp:insertBegin~insertEnd, deleteBegin~deleteEnd) */
  private change: { type: 'insertion' | 'deletion'; id: string; author: string; time: number; color: string | null } | null = null;
  /** 한글이 배치해 둔 직전 문단 첫 줄의 세로 위치. 되돌아가면 한글이 새 쪽에 놓은 문단이다 */
  private lastVpos = 0;
  /** 앞 본문 문단의 마지막 줄이 차지한 높이 (줄 높이 + 줄 아래 간격, HWPUNIT) */
  private lastAdv = 0;
  /** 앞 본문 문단의 문단 아래 간격 (HWPUNIT) */
  private lastAfter = 0;
  private lastSb = 0;
  /** 앞 본문 문단에 딸려 그 문단 자리에 놓인 표(자리를 차지하는 문단 기준 표)의 아래 끝 (쪽 안, px. 없으면 0) */
  private prevFloatEnd = 0;
  private topParas = 0;
  private pageMarks = new HwpPageMarks();
  /** 탭 마크의 구분 값: 이웃한 탭이 모양이 같아도 한 글자 조각으로 합쳐지지 않게 번갈아 0·1 (합쳐지면 탭 여럿이 한 폭으로 그려진다) */
  private tabSeq = 0;
  /** 지금 구역의 다단 (한 단이면 null) */
  secCols: Columns | null = null;
  /** 본문 문단의 줄 정보가 형식뿐인지 (다른 프로그램이 쓴 파일) */
  segStats = new LineSegStats();

  /** 지금 구역의 용지 (없으면 문서 용지). 떠 있는 개체의 쪽·종이 기준 자리를 셈한다 */
  private secPage: PageSetup | null = null;
  /** 최상위 블록의 차례 (쪽 나누기가 한글 배치를 따를 수 있는지 — 중간에 지우거나 끼운 블록이 없는지 — 본다) */
  private seq = 0;
  /** 머리말·꼬리말을 읽는 중 (쪽 번호 필드를 {{PAGE}} 로) */
  private inHF = 0;
  /** 쪽 번호 매기기를 이미 만났다 */
  private pageNumSeen = false;
  /** 지금 문단이 놓인 쪽 (0부터; 쪽 나누기·한글의 새 쪽 표시로 센 어림값) */
  private pageNo = 0;
  /** 앞 본문 문단의 마지막 줄이 끝난 자리 (px, 쪽 본문 기준) */
  private prevEndV = 0;
  /** 다단: 지금 다단의 단 수와 지금 문단이 놓인 단 (줄의 세로 위치가 되돌아갈 때마다 다음 단으로 센다) */
  private colCount = 1;
  private col = 0;

  /** 구역이 바뀌면 쪽 세기를 새로 */
  startSection(page: PageSetup | null = null, newPage = false) {
    if (newPage) this.pageNo++;
    this.lastVpos = 0;
    this.lastAdv = 0;
    this.lastAfter = 0;
    this.lastSb = 0;
    this.prevFloatEnd = 0;
    this.topParas = 0;
    this.pageMarks.reset();
    this.secPage = page;
    this.prevEndV = 0;
    this.colCount = 1;
    this.col = 0;
    this.secCols = null;
  }

  /** 지금 구역 용지의 크기와 본문 자리 (px) */
  private pageGeom() {
    const p = this.secPage || this.settings.page;
    const W = (p.landscape ? Math.max(p.width, p.height) : p.width) * MM2PX;
    const H = (p.landscape ? Math.min(p.width, p.height) : p.height) * MM2PX;
    const ml = (p.marginLeft + p.gutter) * MM2PX;
    const mt = (p.marginTop + p.marginHeader) * MM2PX;
    return { W, H, ml, mt, bodyW: W - ml - p.marginRight * MM2PX, bodyH: H - mt - (p.marginBottom + p.marginFooter) * MM2PX };
  }

  /**
   * 떠 있는 개체(글자처럼 취급하지 않는 개체)의 자리: x 는 본문(칸) 왼쪽, y 는 문단 상자 위쪽 기준 px.
   * 글자처럼 취급하는 개체이거나 자리를 셈할 수 없으면 null (그러면 글 흐름 안에 놓는다)
   */
  private floatPos(el: Element, pp: ParaPr, segV: number[][], ctx: Ctx, pushed: (h: number, omB: number, vOff: number) => boolean): FloatPos | null {
    const pos = kid(el, 'pos');
    if (!pos || attr(pos, 'treatAsChar') === '1') return null;
    const sz = objSize(el, true);
    if (!sz.w && !sz.h) return null;
    const w = hwpToPx(sz.w);
    const h = hwpToPx(sz.h);
    const om = kid(el, 'outMargin');
    const omB = hwpToPx(mAttr(om, 'bottom', 0));
    const omT = hwpToPx(mAttr(om, 'top', 0));
    const omL = hwpToPx(mAttr(om, 'left', 0));
    const omR = hwpToPx(mAttr(om, 'right', 0));
    const wrap = attr(el, 'textWrap') || 'SQUARE';
    // 칸·글상자 안에서 자리를 차지하는 개체는 칸의 내용 높이에 든다 (칸의 세로 맞춤이 그 높이로 정해진다): 흐름 안에 둔다
    if (ctx.inSub && wrap === 'TOP_AND_BOTTOM') return null;
    // 칸·글상자 안의 개체는 문단 기준으로만 놓인다. 머리말·꼬리말·바탕쪽(origin)은 종이에서의 자리를 알므로 종이·쪽 기준도 된다
    const vRel = ctx.inSub && !ctx.origin ? 'PARA' : attr(pos, 'vertRelTo') || 'PARA';
    const hRel = attr(pos, 'horzRelTo') || 'COLUMN';
    const vAl = attr(pos, 'vertAlign') || 'TOP';
    const hAl = attr(pos, 'horzAlign') || 'LEFT';
    const vOff = hwpToPx(i32Attr(pos, 'vertOffset', 0));
    const hOff = hwpToPx(i32Attr(pos, 'horzOffset', 0));
    const sb = pp.spaceBefore * PT2PX;
    const v0 = segV.length ? segV[0][0] : null;
    const g = this.pageGeom();
    let y: number;
    /** 쪽 본문 맨 위에서의 자리 (본문의 쪽·종이 기준 개체) */
    let py: number | null = null;
    if (vRel === 'PARA') {
      // 자리를 차지하는 개체가 문단 첫 줄 자리에 걸치면 한글은 글을 개체 아래로 민다: 개체는 밀린 첫 줄 바로 위에 있다
      // 문단 기준의 세로 자리는 문단 위 간격 앞(문단 상자의 위쪽)에서 잰다 (hwpLayout 의 floatPos 와 같다)
      y = wrap === 'TOP_AND_BOTTOM' && pushed(h, omB, vOff) ? sb - omB - h : (v0 != null && v0 < sb - 0.5 ? sb : 0) + vOff + omT;
    } else {
      // 쪽(본문)·종이 기준. 바깥 여백: 개체는 여백 상자 안쪽에 놓인다 (한글의 미리 보기 그림으로 확인: 위·왼쪽 맞춤은 여백만큼 안으로)
      const refH = vRel === 'PAPER' ? g.H : g.bodyH;
      const top = vRel === 'PAPER' ? -g.mt : 0;
      const Y = top + (vAl === 'CENTER' ? (refH - h) / 2 + vOff : vAl === 'BOTTOM' || vAl === 'OUTSIDE' ? refH - h - vOff - omB : vOff + omT);
      if (ctx.origin) {
        // 영역 안: 문단 첫 줄의 영역 안 위치(없으면 맨 위)에서 거꾸로 셈한다
        y = Y + g.mt - ctx.origin.y - ((v0 ?? sb) - sb);
      } else {
        // 본문: 문단 첫 줄의 쪽 안 위치를 알면 그것으로 어림하고, 쪽 나누기가 끝나면 쪽 기준 자리(py)에 놓는다
        y = v0 != null ? Y - (v0 - sb) : 0;
        py = Y;
      }
    }
    const colW = ctx.inSub ? ctx.width ?? 0 : g.bodyW;
    let base = 0;
    let refW = colW;
    if (hRel === 'PARA') {
      base = pp.indentLeft * PT2PX;
      refW = colW - (pp.indentLeft + pp.indentRight) * PT2PX;
    } else if (hRel === 'PAPER' && (!ctx.inSub || ctx.origin)) {
      base = -(ctx.origin ? ctx.origin.x : g.ml);
      refW = g.W;
    } else if (hRel === 'PAGE' && ctx.origin) {
      base = g.ml - ctx.origin.x;
      refW = g.bodyW;
    }
    // 폭을 모르면(칸 안) 왼쪽 맞춤으로
    const x = base + (!(refW > 0) ? hOff + omL : hAl === 'CENTER' ? (refW - w) / 2 + hOff : hAl === 'RIGHT' || hAl === 'OUTSIDE' ? refW - w - hOff - omR : hOff + omL);
    const hw: FloatHw = { wrap, vr: attr(pos, 'vertRelTo') || 'PARA', hr: hRel, va: vAl, ha: hAl, vo: i32Attr(pos, 'vertOffset', 0), ho: i32Attr(pos, 'horzOffset', 0), om: ['left', 'right', 'top', 'bottom'].map((k) => mAttr(om, k, 0)) };
    return { x: r2(x), y: r2(y), ...(wrap === 'BEHIND_TEXT' ? { behind: true } : {}), ...(py != null ? { py: r2(py) } : {}), hw };
  }

  constructor(
    private h: HeaderInfo,
    private images: Map<string, string>,
    public settings: DocSettings,
    public warnings: string[],
    /** 차트 부분 (Chart/chartN.xml → DrawingML 차트 XML) */
    private charts: Map<string, string> = new Map(),
  ) {}

  /** 원본 보존형 저장: 지금 구역 파일의 뿌리 요소에 선언된 이름공간 (본문 문단 원문을 남길 때 견준다. null 이면 남기지 않는다) */
  rawNs: Map<string, string> | null = null;
  /** 원문 묶음 번호, 머리말·꼬리말·쪽 번호 컨트롤이 든 원문 묶음 수 */
  rawSeq = 0;
  rawHf = 0;

  /** 칸·글상자 안에서 앞 문단이 끝난 자리 (px. 칸의 첫 문단 앞은 0, 모르면 null) */
  private subPrevEnd: number | null = null;

  convertParagraphs(ps: Element[], ctx: Ctx): JNode[] {
    const out: JNode[] = [];
    // 칸·글상자 안: 한글이 놓은 문단 사이가 줄 높이·문단 간격으로 셈한 것보다 벌어져 있으면(개체가 글을 밀어낸 자리 등)
    // 그만큼 문단 위를 띄운다. 본문(최상위)은 쪽 나누기가 한글의 세로 위치에 직접 맞춘다 (hwpTop)
    let prevEnd: number | null = 0;
    // 칸·글상자 안: 앞 문단이 끝난 자리 (개체가 줄을 밀었는지 가리는 데 쓴다. 안쪽 칸을 읽는 동안에는 그 칸의 것)
    const outerEnd = this.subPrevEnd;
    if (ctx.inSub) this.subPrevEnd = 0;
    for (const p of ps) {
      const blocks = this.convertP(p, ctx);
      if (ctx.inSub) {
        const sgs = kids(kid(p, 'linesegarray'), 'lineseg');
        const lsg = sgs[sgs.length - 1];
        const ppE = this.h.paraPrs.get(attr(p, 'paraPrIDRef') || '');
        this.subPrevEnd = lsg ? hwpToPx(i32Attr(lsg, 'vertpos', 0) + i32Attr(lsg, 'vertsize', 0) + i32Attr(lsg, 'spacing', 0)) + (ppE?.spaceAfter || 0) * PT2PX : null;
      }
      // 원본 보존형 저장 (formats/hwpBase.ts): 본문 문단의 원문. 그 문단에서 나온 블록들이 한 묶음 (고치지 않았으면 원문으로 쓴다)
      if (!ctx.inSub && this.rawNs && !this.inHF) {
        const parts = blocks.filter((b) => b.type !== 'pageBreak' && b.type !== 'columnBreak');
        const raw = parts.length && parts.every((b) => RAW_TYPES.has(b.type)) ? rawParaXml(p, this.rawNs) : null;
        if (raw) {
          const g = ++this.rawSeq;
          parts.forEach((b, i) => {
            b.attrs = { ...b.attrs, hwpRaw: i ? { g, i, n: parts.length } : { g, i, n: parts.length, xml: raw.xml, flags: raw.flags } };
          });
          if (raw.flags.includes('h')) this.rawHf++;
        }
      }
      if (ctx.inSub) {
        const paras = blocks.filter((b) => b.type !== 'pageBreak' && !b.attrs?.float);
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
          const tg = prevEnd == null ? 0 : tvs[0][0] - prevEnd;
          if (tg > 0.5 && tg < 4000) paras[0].attrs!.hwpGap = r2(tg);
          prevEnd = tvs[0][0] + tvs[0][1] + (+paras[0].attrs!.hwpAfter || 0);
        }
        else prevEnd = null;
      }
      pushAll(out, blocks);
    }
    this.subPrevEnd = outerEnd;
    // 칸·글상자의 마지막 줄 아래 간격은 칸 높이에 들지 않는다: 마지막 블록이 표면 그 아래 간격을 지운다
    if (ctx.inSub) {
      const last = [...out].reverse().find((b) => b.type !== 'pageBreak' && !b.attrs?.float);
      if (last?.type === 'table' && last.attrs?.hwpAfter != null) {
        const { hwpAfter: _drop, ...rest } = last.attrs;
        last.attrs = rest;
      }
    }
    return out;
  }

  /** 방금 만든 머리 글자의 모양 (numberPrefix 가 채운다) */
  private prefixHead: ParaHead | null = null;

  private numberPrefix(pp: ParaPr): string | null {
    this.prefixHead = null;
    if (pp.headingType === 'NONE') return null;
    if (pp.headingType === 'BULLET') {
      this.prefixHead = this.h.bulletHeads?.get(pp.headingIdRef) || null;
      return (this.h.bullets.get(pp.headingIdRef) || '•') + ' ';
    }
    const numId = pp.headingType === 'OUTLINE' ? this.outlineNumId : pp.headingIdRef;
    const nb = this.h.numberings.get(numId);
    if (!nb) return null;
    const lvl = Math.max(0, Math.min(9, pp.headingLevel));
    const def = nb.levels[lvl];
    if (!def || !def.text) return null;
    this.prefixHead = def.head || null;
    const vals = this.counter.next(numId, lvl, def.start || 1);
    const fmts = nb.levels.map((l) => (l ? l.format : 'DIGIT'));
    return applyNumFormat(def.text, vals, fmts) + ' ';
  }

  convertP(p: Element, ctx: Ctx): JNode[] {
    const pp = this.h.paraPrs.get(attr(p, 'paraPrIDRef') || '0') || DEFAULT_PARA;
    const pAttrs = paraAttrs(pp);
    // 개요 문단: 차례 만들기가 제목으로 쓴다
    if (pp.headingType === 'OUTLINE') pAttrs.outlineLevel = Math.max(0, Math.min(9, pp.headingLevel)) + 1;
    if (ctx.bg && !pAttrs.paraBg) pAttrs.paraBg = ctx.bg;
    const blocks: JNode[] = [];
    const pageBreak = attr(p, 'pageBreak') === '1' || pp.pageBreakBefore;
    // 한글이 배치해 둔 줄: [줄 첫 글자 위치(textpos), 줄 폭(px)]. 화면에서 같은 자리에서 줄을 바꾸도록 문단에 넘긴다 (hwpMetrics)
    const segEls = kids(kid(p, 'linesegarray'), 'lineseg');
    // 셋째 값: 줄의 가로 시작 자리(horzpos)에서 문단 왼쪽 여백을 뺀 것 — 어울림으로 놓인 개체를 피해 들어간 몫
    const lineSegs: [number, number, number][] = segEls.map((s) => [numAttr(s, 'textpos', 0), hwpToPx(numAttr(s, 'horzsize', 0)), hwpToPx(i32Attr(s, 'horzpos', 0)) - pp.indentLeft * PT2PX]);
    /** 한글이 놓은 줄마다의 세로 자리 (px): [줄 위쪽(쪽 본문·칸 안), 줄 높이, 줄 아래 간격, 기준선] */
    const segV: number[][] = segEls.map((s) => ['vertpos', 'vertsize', 'spacing', 'baseline'].map((k) => r2(hwpToPx(i32Attr(s, k, 0)))));
    /** 떠 있는 개체: 문단 앞에 놓는 블록(글상자·표)과 문단 뒤에 놓는 표 */
    const before: JNode[] = [];
    const after: JNode[] = [];
    /** 글을 아래로 밀어낸 떠 있는 표 (문단 앞에 놓는다) */
    const leadTables: { node: JNode; h: number; omB: number; omT: number }[] = [];
    /** 문단에 보이는 글이 있는가. 자리를 차지하는 개체는 글 줄을 아래로 밀지만, 빈 문단의 줄은 그 자리에 둔 채 개체가 덮는다 */
    const hasText = kids(p, 'run').some((run) => kids(run, 't').some((t) => !!(t.textContent || '').trim()));
    /** 문단 뒤에 놓는 떠 있는 표의 쪽 안 위쪽 (문단 첫 줄 기준으로 셈한 것) */
    const tableTops = new Map<JNode, number>();
    /** 쪽 나누기 없이 한글이 새 쪽에 놓은 문단 (첫 줄의 세로 위치가 되돌아감) */
    let hwpPage = false;
    let vpos: number | null = null;
    /** 이 문단이 시작한 단 (다단), 단이 바뀌었는가 */
    let startCol = 0;
    let newCol = false;
    if (!ctx.inSub) {
      vpos = segEls.length ? numAttr(segEls[0], 'vertpos', 0) : null;
      if (vpos != null) this.segStats.note(segEls.length, vpos, i32Attr(segEls[0], 'vertsize', 0), i32Attr(segEls[0], 'spacing', 0));
      const first = this.topParas++ === 0;
      // (앞 문단에 딸린 표가 차지한 자리보다 위에서 시작해도 새 쪽이다: 그 표는 쪽을 넘어 이어졌을 수 있다)
      // 다만 앞 문단의 줄 바로 아래에 이어진 문단은 같은 쪽이다: 그 표는 한글이 다른 데(앞 쪽 끝)에 놓아 이 자리를 차지하지 않았다 (d130)
      const flows = vpos != null && Math.abs(vpos - (this.lastVpos + this.lastAdv + this.lastAfter + Math.round(pp.spaceBefore * 100))) <= 150;
      const reset = !first && !pageBreak && vpos != null && !piledAtEnd(vpos - Math.round(pp.spaceBefore * 100), this.lastVpos - this.lastSb, this.pageGeom().bodyH, i32Attr(segEls[0], 'vertsize', 0), this.lastAdv) && (lineRestarts(vpos, this.lastVpos, this.lastAdv) || (this.prevFloatEnd > 0 && !flows && hwpToPx(vpos) < this.prevFloatEnd - 4));
      // 다단 정의: 구역의 첫 문단에 있으면 그 구역의 다단, 그 밖에는 '다단 설정 나누기' (여기서부터 새 다단)
      const colPr = findColPr(p);
      const cols = colPr ? columnsOfColPr(colPr, this.pageGeom().bodyW / MM2PX) : null;
      const colBreak = attr(p, 'columnBreak') === '1';
      let zone = false;
      if (cols && first) {
        this.colCount = cols.count;
        if (cols.count > 1) (this.secPage || this.settings.page).columns = cols;
        this.secCols = cols.count > 1 ? cols : null;
      } else if (cols) {
        this.colCount = cols.count;
        zone = true;
      }
      if (pageBreak) this.col = 0;
      else if (zone) {
        // 새 다단은 앞 다단 아래에서 시작한다. 세로 위치가 되돌아갔으면 다음 쪽에서 시작한 것이다
        this.col = 0;
        hwpPage = reset;
      } else if (reset || colBreak) {
        // 세로 위치가 되돌아갔다: 다음 단으로 넘어갔거나, 마지막 단이었으면 다음 쪽이다
        if (this.col < this.colCount - 1) {
          this.col++;
          newCol = true;
        } else {
          this.col = 0;
          hwpPage = !first;
        }
      }
      startCol = this.col;
      // 문단 안에서 줄의 세로 위치가 되돌아간 곳마다 단(쪽)이 바뀐다
      for (let i = 1; i < segEls.length; i++) {
        if (numAttr(segEls[i], 'vertpos', 0) < numAttr(segEls[i - 1], 'vertpos', 0)) this.col = this.col < this.colCount - 1 ? this.col + 1 : 0;
      }
      // 다음 문단과는 이 문단 마지막 줄의 세로 위치로 견준다 (여러 줄 문단은 줄 사이에서 쪽이 바뀔 수 있다)
      if (segEls.length) {
        const ls = segEls[segEls.length - 1];
        this.lastVpos = numAttr(ls, 'vertpos', 0);
        this.lastAdv = i32Attr(ls, 'vertsize', 0) + i32Attr(ls, 'spacing', 0);
        this.lastAfter = Math.round(pp.spaceAfter * 100);
        // 한 줄 문단의 위 간격 (쪽 끝에 몰린 문단들은 문단 상자의 위끝이 같은 자리다: piledAtEnd)
        this.lastSb = segEls.length === 1 ? Math.round(pp.spaceBefore * 100) : 0;
      }
      if (pageBreak) blocks.push({ type: 'pageBreak' });
      if (zone) blocks.push({ type: 'columnBreak', attrs: { columns: cols, hwp: true } });
      else if (colBreak && !first && !pageBreak) blocks.push({ type: 'columnBreak', attrs: { hwp: true } });
      if ((pageBreak || hwpPage) && this.seq > 0) this.pageNo++;
    }
    /** 앞 문단이 끝난 자리 (새 쪽·새 단이면 맨 위) */
    const prevEnd = hwpPage || pageBreak || newCol ? 0 : this.prevEndV;
    /** 앞 문단에 딸린 표의 아래 끝 (이 문단을 읽기 전의 값) */
    const prevFloat = ctx.inSub ? 0 : this.prevFloatEnd;
    if (!ctx.inSub) this.prevFloatEnd = 0;
    if (!ctx.inSub && segV.length) {
      const l = segV[segV.length - 1];
      this.prevEndV = l[0] + l[1] + l[2];
    }
    /**
     * 자리를 차지하는 개체(높이 h, 아래 바깥 여백 omB, 세로 오프셋 vOff)가 이 문단의 첫 줄을 아래로 밀어냈는가.
     * 한글 판에 따라 빈 문단의 줄을 개체 아래로 밀기도 하고(2018) 제자리에 둔 채 개체가 덮기도 하므로(2014),
     * 첫 줄이 앞 문단 끝에서 개체 높이만큼 떨어져 있는지로 가린다
     */
    /** 같은 칸의 앞 문단이 끝난 자리 (이 문단을 읽기 전의 값) */
    const subEnd0 = ctx.inSub ? this.subPrevEnd : null;
    const pushed = (h: number, omB: number, vOff: number, omT = 0): boolean => {
      if (!segV.length || vOff >= Math.max(4, segV[0][1])) return false;
      const v0 = segV[0][0];
      if (ctx.inSub) return pushedInBox(v0, h, omB, subEnd0);
      // 새 쪽으로 넘어온 문단: 쪽 맨 위가 아니면 개체에 밀려 내려온 것. 다만 앞 문단에 딸린 표가 쪽을 넘어와 이 쪽 위쪽을 차지했을 수
      // 있으면, 줄이 꼭 이 개체 높이만큼 내려와 있을 때만 이 개체가 민 것이다 (아니면 줄은 넘어온 표 아래에 있고 개체가 그 줄을 덮는다)
      if (hwpPage) return v0 > 4 && (!(prevFloat > 0) || v0 <= h + omB + omT + pp.spaceBefore * PT2PX + 3);
      return h > 4 && v0 - prevEnd >= 0.9 * h - 1;
    };
    let inline: JNode[] = [];
    let firstSize: number | null = null;
    let produced = false;
    const captions: Captions = { before: [], after: [] };
    this.markpen = null;
    const inlineSize = () => inline.reduce((s, nd) => s + (nd.type === 'text' ? (nd.text || '').length : 1), 0);
    const track = new LineTrack(new Set(lineSegs.map((s) => s[0])), inlineSize);

    const prefix = this.numberPrefix(pp);
    const head = this.prefixHead;
    const flush = () => {
      if (!inline.length) return;
      blocks.push(paragraph({ ...pAttrs, fontSize: firstSize && firstSize !== 10 ? firstSize : null }, inline));
      inline = [];
      produced = true;
    };

    let prefixDone = !prefix;
    for (const run of kids(p, 'run')) {
      const cp = this.h.charPrs.get(attr(run, 'charPrIDRef') || '0');
      // 원본 보존형 저장 (formats/hwpBase.ts): 개체가 든 글자 묶음의 원본 글자 모양 번호 (한글은 개체 줄의 높이를 그 글자 크기로 셈한다)
      const runCp = numAttr(run, 'charPrIDRef', 0);
      if (firstSize == null && cp) firstSize = cp.fontSize;
      if (!prefixDone) {
        // 머리 글자: 제 글자 모양이 있으면 그것으로, 없으면 문단 첫 글자의 모양으로. 폭·내어쓰기는 마크가 전한다
        const hcp = head?.charPr != null ? this.h.charPrs.get(String(head.charPr)) || cp : cp;
        const t = textNode(prefix!, head ? [...charMarks(hcp), headMark(head)] : charMarks(cp));
        if (t) inline.push(t);
        prefixDone = true;
      }
      // hp:switch 안의 차트(ooxmlchart): 그릴 수 있으므로 case 의 것을 쓴다 (그 밖의 switch 는 예전처럼 둔다)
      const runKids = kids(run).flatMap((c) => {
        if (localName(c) !== 'switch') return [c];
        const ck = kids(kid(c, 'case'));
        return ck.length && ck.every((k) => localName(k) === 'chart') ? ck : [c];
      });
      for (const child of runKids) {
        const name = localName(child);
        if (name !== 't') track.step(8 * (name === 'ctrl' ? kids(child).length : 1));
        const mark0 = name === 't' || name === 'ctrl' ? null : { inl: inline, n: [inline.length, blocks.length, before.length, after.length] };
        switch (name) {
          case 't':
            this.handleT(child, cp, inline, track);
            break;
          case 'tbl': {
            const t = this.convertTable(child);
            const tpos = kid(child, 'pos');
            if (attr(tpos, 'treatAsChar') !== '1') {
              // 떠 있는 표: 문단 정렬이 아니라 개체의 가로 기준·맞춤을 따른다
              const pg = ctx.inSub ? null : this.pageGeom();
              const hRel = attr(tpos, 'horzRelTo') || 'COLUMN';
              floatTableX(t, { hAl: attr(tpos, 'horzAlign') || 'LEFT', hRel, hOff: hwpToPt(i32Attr(tpos, 'horzOffset', 0)) }, pp, pg ? pg.ml / PT2PX : 0, pg ? { refW: (hRel === 'PAPER' ? pg.W : pg.bodyW) / PT2PX, w: hwpToPx(objSize(child).w) / PT2PX } : undefined);
            } else if (pAttrs.textAlign === 'center' || pAttrs.textAlign === 'right') t.attrs = { ...t.attrs, align: pAttrs.textAlign };
            else indentByPara(t, pp);
            const cap = this.caption(child);
            // 캡션 문단 표시와 캡션 모양 (저장할 때 표 안의 캡션으로 되돌린다)
            if (cap) {
              for (const b of cap.blocks) if (b.type === 'paragraph') b.attrs = { ...b.attrs, caption: cap.top ? 'top' : 'bottom' };
              const ce = kid(child, 'caption');
              t.attrs = { ...t.attrs, hwpCap: { side: attr(ce, 'side') || 'BOTTOM', w: numAttr(ce, 'width', 8504), gap: numAttr(ce, 'gap', 850), full: attr(ce, 'fullSz') === '1' } };
            }
            const tb = cap ? (cap.top ? [...cap.blocks, t] : [t, ...cap.blocks]) : [t];
            const twrap = attr(child, 'textWrap') || 'TOP_AND_BOTTOM';
            // 글 앞·글 뒤로 놓인 표는 자리를 차지하지 않는다: 그 자리에 띄운다 (높이 없는 글상자에 담아)
            const tfp = tpos && attr(tpos, 'treatAsChar') !== '1' && (twrap === 'IN_FRONT_OF_TEXT' || twrap === 'BEHIND_TEXT') ? this.floatPos(child, pp, segV, ctx, pushed) : null;
            // 원본 보존형 저장 (formats/hwpBase.ts): 떠 있는 표의 원본 자리 (저장할 때 원본 문단 안의 개체로 되돌려 쓴다)
            const hwpPos = tpos && attr(tpos, 'treatAsChar') !== '1' ? { wrap: attr(child, 'textWrap') || 'TOP_AND_BOTTOM', pos: elXml(tpos), om: elXml(kid(child, 'outMargin')) } : null;
            if (tfp) {
              t.attrs = { ...t.attrs, outMargin: null, align: null, ...(hwpPos ? { hwpPos } : {}) };
              before.push({ type: 'textBox', attrs: { width: null, height: null, padding: [0, 0, 0, 0], float: tfp }, content: tb });
            } else if (segV.length && tpos && attr(tpos, 'treatAsChar') !== '1') {
              // 떠 있는 표는 문단의 글을 쪼개지 않는다. 글이 있는 문단의 첫 줄 자리에 걸친 표는 글을 아래로 밀어내므로 글보다 먼저 온다
              const tOff = hwpToPx(i32Attr(tpos, 'vertOffset', 0));
              const omT = hwpToPx(mAttr(kid(child, 'outMargin'), 'top', 0));
              const tH = hwpToPx(objSize(child).h);
              const tOmB = hwpToPx(mAttr(kid(child, 'outMargin'), 'bottom', 0));
              if (leftOnPrevPage(segV, attr(child, 'textWrap') || '', ctx.inSub ? 'PARA' : attr(tpos, 'vertRelTo') || 'PARA', tOff, { inSub: !!ctx.inSub, hwpPage, pageBreak, hasText })) {
                // 표는 앞 쪽 끝에 남고 글만 새 쪽으로 넘어왔다: 표를 글 앞에 흐르게 둔다 (앞 블록 바로 뒤)
                t.attrs = { ...t.attrs, hwpAnchor: 'next', hwpPos, hwpSeg: [] };
                before.push(...tb);
              } else if (pushed(tH, tOmB, tOff, omT)) {
                t.attrs = { ...t.attrs, hwpAnchor: 'next', hwpPos, hwpSeg: [] };
                before.push(...tb);
                leadTables.push({ node: t, h: tH, omB: tOmB, omT });
              } else {
                // 빈 문단(줄은 제자리)이나 첫 줄 아래에 놓인 표: 문단 뒤에 두고, 한글이 놓은 자리(문단 첫 줄 + 세로 오프셋)를 적어 둔다
                t.attrs = { ...t.attrs, hwpAnchor: 'prev', hwpPos, hwpSeg: [] };
                after.push(...tb);
                const rel = ctx.inSub ? 'PARA' : attr(tpos, 'vertRelTo') || 'PARA';
                const vAl = attr(tpos, 'vertAlign') === 'CENTER' ? 'CENTER' : attr(tpos, 'vertAlign') === 'BOTTOM' ? 'BOTTOM' : 'TOP';
                const op: ObjPos = { inline: false, wrap: twrap === 'SQUARE' ? 'SQUARE' : 'TOP_AND_BOTTOM', vRel: rel === 'PAPER' ? 'PAPER' : rel === 'PARA' ? 'PARA' : 'PAGE', hRel: 'PARA', vAl, hAl: 'LEFT', vOff: tOff, hOff: 0, w: 0, h: tH, omT, omB: tOmB };
                if (vAl === 'TOP') tableTops.set(t, rel === 'PARA' ? (ctx.inSub ? Math.max(0, segV[0][0] - pp.spaceBefore * PT2PX) + tOff : clampAboveBody(Math.max(0, segV[0][0] - pp.spaceBefore * PT2PX) + tOff)) + omT : rel === 'PAPER' ? tOff + omT - this.pageGeom().mt : tOff + omT);
                // 쪽·종이의 아래(가운데)에 맞춘 표 (공문 양식의 결재란 등)
                else if (rel !== 'PARA') tableTops.set(t, pageAnchoredTop(op, rel, this.pageGeom()));
                // 칸 안에서 빈 문단의 줄을 덮고 놓인 표: 문단이 차지한 높이만큼 끌어올린다
                if (!ctx.inSub && rel === 'PARA' && vAl === 'TOP' && op.wrap === 'TOP_AND_BOTTOM') this.prevFloatEnd = Math.max(this.prevFloatEnd, Math.max(0, segV[0][0] - pp.spaceBefore * PT2PX) + Math.min(0, tOff) + omT + tH + tOmB);
                if (ctx.inSub) {
                  const up = coveredLineLift(segV, op, pp, hasText);
                  if (up) t.attrs = { ...t.attrs, hwpGap: up };
                }
              }
            } else if (!segV.length && !ctx.inSub && tpos && attr(tpos, 'treatAsChar') !== '1' && (attr(tpos, 'vertRelTo') === 'PAGE' || attr(tpos, 'vertRelTo') === 'PAPER') && (attr(tpos, 'vertAlign') === 'BOTTOM' || attr(tpos, 'vertAlign') === 'CENTER')) {
              // 줄 정보가 없는 문단(한글이 배치하지 않은 파일): 쪽·종이의 아래나 가운데에 맞춘 표는 줄과 상관없이 자리가 정해진다
              // (공문의 결재란·직인). 그 밖의 표는 흐름 안에 둔다
              const rel = attr(tpos, 'vertRelTo') === 'PAPER' ? 'PAPER' : 'PAGE';
              const op: ObjPos = { inline: false, wrap: 'TOP_AND_BOTTOM', vRel: rel, hRel: 'PARA', vAl: attr(tpos, 'vertAlign') === 'CENTER' ? 'CENTER' : 'BOTTOM', hAl: 'LEFT', vOff: hwpToPx(i32Attr(tpos, 'vertOffset', 0)), hOff: 0, w: 0, h: hwpToPx(objSize(child).h), omT: hwpToPx(mAttr(kid(child, 'outMargin'), 'top', 0)), omB: hwpToPx(mAttr(kid(child, 'outMargin'), 'bottom', 0)) };
              t.attrs = { ...t.attrs, hwpAnchor: 'prev', hwpPos, hwpSeg: [] };
              after.push(...tb);
              tableTops.set(t, pageAnchoredTop(op, rel, this.pageGeom()));
            } else {
              flush();
              blocks.push(...tb);
              produced = true;
            }
            break;
          }
          case 'pic':
            {
              const pic = this.convertPic(child);
              const fp = this.floatPos(child, pp, segV, ctx, pushed);
              // 떠 있는 그림은 그 자리에 띄운다 (줄에 끼지 않는다). x 는 문단 상자 왼쪽 기준으로
              if (fp) pic.attrs = { ...pic.attrs, float: { ...fp, x: r2(fp.x - (pp.indentLeft + Math.max(0, -pp.textIndent)) * PT2PX) } };
              else if (attr(kid(child, 'pos'), 'treatAsChar') !== '1') pic.attrs = { ...pic.attrs, [FLOATING]: true };
              inline.push(pic);
              this.addCaption(child, captions, fp, before);
            }
            break;
          case 'ole': {
            // OLE 개체: 개체가 그려 둔 모양을 그림처럼 그 자리에 (떠 있으면 띄운다)
            const sz = objSize(child);
            const w = Math.max(1, Math.round(hwpToPx(sz.w || 12000)));
            const h = Math.max(1, Math.round(hwpToPx(sz.h || 6000)));
            const src = this.images.get(attr(child, 'binaryItemIDRef') || '') || placeholderImage('OLE 개체', w, h);
            const ole: JNode = { type: 'image', attrs: { src, width: w, height: h, alt: 'OLE 개체' } };
            const fp = this.floatPos(child, pp, segV, ctx, pushed);
            if (fp) ole.attrs = { ...ole.attrs, float: { ...fp, x: r2(fp.x - (pp.indentLeft + Math.max(0, -pp.textIndent)) * PT2PX) } };
            else if (attr(kid(child, 'pos'), 'treatAsChar') !== '1') ole.attrs = { ...ole.attrs, [FLOATING]: true };
            inline.push(ole);
            break;
          }
          case 'btn':
          case 'checkBtn':
          case 'radioBtn':
          case 'comboBox':
          case 'edit':
          case 'listBox': {
            // 양식 개체: 한글처럼 생긴 도형으로 (누르거나 고를 수는 없다)
            const node = this.formNode(child);
            if (node) this.placeShape(node, child, pp, segV, ctx, pushed, inline);
            break;
          }
          case 'video': {
            // 동영상: 문서에 든 첫 화면 그림(imageIDRef)을 그 자리에, 가운데 재생 단추와 함께 (동영상 파일은 문서 밖에 있을 수 있다)
            const sz = objSize(child);
            const w = Math.max(1, Math.round(hwpToPx(sz.w || 22500)));
            const h = Math.max(1, Math.round(hwpToPx(sz.h || 15000)));
            const thumb = this.images.get(attr(child, 'imageIDRef') || '');
            const vid: JNode = { type: 'image', attrs: { src: thumb || placeholderImage('동영상', w, h), width: w, height: h, alt: '동영상', look: { play: true } } };
            const fp = this.floatPos(child, pp, segV, ctx, pushed);
            if (fp) vid.attrs = { ...vid.attrs, float: { ...fp, x: r2(fp.x - (pp.indentLeft + Math.max(0, -pp.textIndent)) * PT2PX) } };
            else if (attr(kid(child, 'pos'), 'treatAsChar') !== '1') vid.attrs = { ...vid.attrs, [FLOATING]: true };
            inline.push(vid);
            break;
          }
          case 'equation': {
            const script = kid(child, 'script')?.textContent || '';
            if (script.trim()) inline.push({ type: 'math', attrs: { latex: hwpToLatex(script), hwp: script }, marks: charMarks(cp) });
            break;
          }
          case 'ctrl':
            this.handleCtrl(child, cp, inline);
            break;
          case 'secPr':
            this.handleSecPr(child);
            break;
          case 'chart': {
            // 차트: 함께 저장된 값(DrawingML 차트 XML)으로 그린 그림을 그 자리에 (못 그리면 자리 표시)
            const sz = objSize(child);
            const w = Math.max(1, Math.round(hwpToPx(sz.w || 32250)));
            const h = Math.max(1, Math.round(hwpToPx(sz.h || 18750)));
            const xml = this.charts.get(attr(child, 'chartIDRef') || '');
            const src = (xml && chartToSvg(xml, { w, h, font: '맑은 고딕' })) || placeholderImage('차트', w, h);
            const img: JNode = { type: 'image', attrs: { src, width: w, height: h, alt: '차트' } };
            const fp = this.floatPos(child, pp, segV, ctx, pushed);
            if (fp) img.attrs = { ...img.attrs, float: { ...fp, x: r2(fp.x - (pp.indentLeft + Math.max(0, -pp.textIndent)) * PT2PX) } };
            else if (attr(kid(child, 'pos'), 'treatAsChar') !== '1') img.attrs = { ...img.attrs, [FLOATING]: true };
            inline.push(img);
            this.addCaption(child, captions, fp, before);
            break;
          }
          case 'container': {
            // 묶은 개체: 자식들을 제자리에 그린 도형 하나로 (그릴 것이 없으면 예전처럼 자식을 차례로 놓는다)
            const node = name === 'container' ? this.shapeNode(child, ctx) : null;
            let cfp: FloatPos | null = null;
            if (node) cfp = this.placeShape(node, child, pp, segV, ctx, pushed, inline);
            else {
              flush();
              pushAll(blocks, this.convertContainer(child));
              produced = true;
            }
            this.addCaption(child, captions, cfp, before);
            break;
          }
          default:
            if (SHAPES.has(name)) {
              const fp = this.floatPos(child, pp, segV, ctx, pushed);
              if (this.isTextBox(child)) {
                const sub = this.convertShape(child, !!fp);
                if (sub.length && fp) {
                  // 떠 있는 글상자: 문단 앞에 높이 없는 블록으로 두고 그 자리에 띄운다
                  sub[0].attrs = { ...sub[0].attrs, float: fp };
                  before.push(...sub);
                } else if (sub.length) {
                  flush();
                  blocks.push(...sub);
                  produced = true;
                }
              } else {
                // 선·다각형·곡선·호, 글이 없거나 돌린 사각형·타원: 도형으로 그린다
                const node = this.shapeNode(child, ctx);
                if (node) this.placeShape(node, child, pp, segV, ctx, pushed, inline);
              }
              this.addCaption(child, captions, fp, before);
            } else if (name === 'fieldBegin' || name === 'fieldEnd') {
              this.handleField(child, inline, cp);
            } else if (name === 'dutmal') {
              // 덧말: 본말 위(아래)에 작은 글
              const sub = kid(child, 'subText')?.textContent || '';
              const main = kid(child, 'mainText')?.textContent || '';
              const marks = charMarks(cp, this.linkHref);
              if (sub) marks.push({ type: 'ruby', attrs: { text: sub, pos: attr(child, 'posType') === 'BOTTOM' ? 'bottom' : 'top' } });
              const t = textNode(main || sub, marks);
              if (t) inline.push(t);
            } else if (name === 'compose') {
              // 글자 겹침: 글자들을 한 글자 자리에 겹쳐 쓰고 원·네모 등으로 두른다 (글자 모양은 첫 글자의 것)
              const text = attr(child, 'composeText') || child.textContent || '';
              const cid = attr(kid(child, 'charPr'), 'prIDRef');
              const ccp = cid && this.h.charPrs.get(cid) ? this.h.charPrs.get(cid) : cp;
              const t = textNode(text, [...charMarks(ccp, this.linkHref), { type: 'compose', attrs: { shape: attr(child, 'circleType') || 'SHAPE_CIRCLE' } }]);
              if (t) inline.push(t);
            }
        }
        if (mark0) {
          // 칸 안처럼 Kite 가 글 흐름에 둔 떠 있는 그림: 원본 자리 (저장할 때 원본처럼 떠 있는 그림으로)
          const cpos = kid(child, 'pos');
          const rawPos = cpos && attr(cpos, 'treatAsChar') !== '1' ? { wrap: attr(child, 'textWrap') || 'TOP_AND_BOTTOM', pos: elXml(cpos), om: elXml(kid(child, 'outMargin')) } : null;
          const tag = (arr: JNode[], from: number) => {
            for (let k = from; k < arr.length; k++) {
              const nd = arr[k];
              if (OBJ_TYPES.has(nd.type) && nd.attrs?.hwpCp == null) nd.attrs = { ...nd.attrs, hwpCp: runCp };
              if (rawPos && nd.type === 'image' && !nd.attrs?.float && nd.attrs?.hwpPos == null) nd.attrs = { ...nd.attrs, hwpPos: rawPos };
            }
          };
          tag(inline, inline === mark0.inl ? mark0.n[0] : 0);
          tag(blocks, mark0.n[1]);
          tag(before, mark0.n[2]);
          tag(after, mark0.n[3]);
        }
      }
    }
    track.end();
    const lineSize = inline.length && !produced ? inlineSize() : 0;
    // 표(블록)로 쪼개진 문단에 떠 있는 개체만 남았으면: 한글에서는 표와 같은 줄에 걸린 개체다. 새 문단(빈 줄)을 세우지 않고
    // 높이 없는 자리 표시에 담아 표 앞에 둔다 (개체 자리는 문단 위끝 = 표 위끝 기준이므로 그대로)
    if (produced && inline.length && inline.every((n) => !!n.attrs?.float && n.type !== 'text')) {
      before.push({ type: 'textBox', attrs: { width: null, height: null, padding: [0, 0, 0, 0], float: { x: 0, y: 0 } }, content: [paragraph({ ...pAttrs, fontSize: firstSize && firstSize !== 10 ? firstSize : null }, inline)] });
      inline = [];
    }
    if (inline.length) flush();
    else if (!produced) blocks.push(paragraph({ ...pAttrs, fontSize: firstSize && firstSize !== 10 ? firstSize : null }));
    // 문단이 표 등으로 쪼개지지 않고 줄 위치를 모두 찾았을 때만 (HWP 와 같게). 첫 줄은 문단 번호(머리 글자)부터
    track.at.set(0, 0);
    // 떠 있는 개체 표시는 늘 지운다 (문서 노드에는 없는 속성)
    const floating = blocks.map(takeFloating).some(Boolean);
    let paras = blocks.filter((b) => !isBreak(b));
    let sideAnchor: JNode | null = null;
    // 글자처럼 취급하는 표·글상자 하나와 빈칸뿐인 글: 한글에서는 한 줄(개체 높이)이다. 빈칸 문단을 따로 세우면 줄이 하나 더 생긴다
    if (segV.length === 1 && paras.length > 1) {
      const objs = paras.filter((b) => b.type !== 'paragraph');
      const blank = (b: JNode) => b.type === 'paragraph' && (b.content || []).every((n) => n.type === 'text' && !(n.text || '').trim());
      if (objs.length === 1 && paras.every((b) => b === objs[0] || blank(b))) {
        // 표 앞의 빈칸은 표를 그만큼 오른쪽으로 민다
        indentByBlanks(objs[0], paras.slice(0, paras.indexOf(objs[0])));
        paras = objs;
      } else if (!floating && lineSegs.length) {
        // 표와 글·그림이 한 줄에 나란히: 표 뒤의 내용을 표 옆 제자리에 띄운다 (HWP 와 같게)
        const side = sideBySide(paras, { x: lineSegs[0][2] + pp.indentLeft * PT2PX, w: lineSegs[0][1] }, pAttrs.textAlign || null, segV[0]);
        if (side) {
          before.push(side.anchor);
          sideAnchor = side.anchor;
          paras = [side.table];
        }
      }
    }
    /** 한글의 줄 정보가 가리키는 블록: 글 문단 하나이거나, 글자처럼 취급하는 표·글상자 하나 */
    const one = paras.length === 1 ? paras[0] : null;
    // 원본 보존형 저장 (formats/hwpBase.ts): 원본 문단 모양·스타일 번호, 블록 하나로 온 문단은 원본 줄 정보와 글자 수 (한글 셈)
    {
      const pr = [numAttr(p, 'paraPrIDRef', 0), numAttr(p, 'styleIDRef', 0)];
      // (원본 문단 모양은 한글 문단 하나가 블록 하나로 온 것에만: 여러 블록으로 나뉜 조각마다 붙이면 문단 머리·위아래 간격이 되풀이된다)
      // (원본에 줄 정보가 없던 문단은 빈 목록: 저장할 때도 줄 정보 없이 쓰고, 그 뒤 문단의 줄 정보는 이어 쓴다)
      // 문단 끝 글자 모양: 마지막 글자 묶음의 것 (빈 문단의 줄 높이, 끝 줄 높이에 든다)
      const lastRun = kids(p, 'run').pop();
      const end = lastRun ? { hwpEnd: numAttr(lastRun, 'charPrIDRef', 0) } : {};
      if (one && !sideAnchor && (one.type === 'paragraph' || one.type === 'table' || one.type === 'textBox')) {
        const sh = paraShapeEl(p);
        one.attrs = { ...one.attrs, hwpPr: pr, hwpSeg: segEls.map(segRow), hwpChars: [sh.total, sh.lead, sh.shape], ...(one.type === 'paragraph' ? end : {}) };
      } else if (!one && !sideAnchor && paras.length === 2 && paras[0].type === 'table' && paras[0].attrs?.inline && paras[1].type === 'paragraph') {
        // 글자처럼 놓인 표 + 같은 문단의 글: 저장할 때 다시 한 문단으로 (표는 글 앞의 개체. 표를 고치면 합치지 않는다)
        const sh = paraShapeEl(p);
        paras[0].attrs = { ...paras[0].attrs, hwpJoin: 'next', hwpSeg: [] };
        paras[1].attrs = { ...paras[1].attrs, hwpPr: pr, hwpSeg: segEls.map(segRow), hwpChars: [sh.total, sh.lead, sh.shape], ...end };
      }
    }
    // 줄 정보가 낡은 그림 줄 (줄 높이가 줄 안 그림보다 낮다: hwpLayout 의 staleImageLine): 칸 안에서는 줄 높이를 그림 높이로
    // 바로잡고, 본문에서는 한글 자리를 따르지 않고 자연 배치로 흐르게 한다
    const stale = one ? staleImageLine(one, segV) : 0;
    if (one && one.type === 'paragraph' && segV.length && !floating && !(stale && !ctx.inSub)) {
      const a: Record<string, any> = { ...one.attrs, hwpLen: jsonContentSize(one) };
      if (lineSize && lineSegs.every((s) => track.at.has(s[0]))) a.hwpLines = lineSegs.map((s) => (s[2] > 2 ? [track.at.get(s[0])!, r2(s[1]), r2(s[2])] : [track.at.get(s[0])!, r2(s[1])]));
      // 줄 높이·기준선: 줄 자리를 모두 알거나 한 줄뿐인 문단 (빈 문단 포함)
      if (a.hwpLines || segV.length === 1) a.hwpVs = stale ? [[segV[0][0], stale, segV[0][2], r2(stale * 0.85)]] : segV;
      if (stale) a.hwpTrail = true;
      one.attrs = a;
    }
    // 글자처럼 취급하는 표(첫 줄) + 같은 문단의 글(나머지 줄): 글 문단에 한글의 줄 자리를 단다 (hwpLayout 의 tableThenText)
    const tq = !one && !floating && tableThenText(paras, segV, lineSegs, track.at);
    if (tq && ctx.inSub) paras[0].attrs = { ...paras[0].attrs, hwpVs: [segV[0]] };
    // 칸 안에서 자리를 차지하는 그림만 든 문단: 문단 위·아래 간격 없이 그림 높이만 차지한다
    if (ctx.inSub && floating && one) flowPicturePara(one);
    // 칸·글상자 안에서 글자처럼 취급하는 표 하나뿐인 문단: 표 아래에 그 줄의 아래 간격과 문단 아래 간격을 둔다
    // (한글은 표를 한 줄로 놓으므로 다음 문단은 줄 간격만큼 떨어진다). 다음 문단의 자리 셈에 쓰려고 줄 정보도 남긴다
    if (ctx.inSub && one && one.type === 'table' && segV.length === 1) {
      const after = segV[0][2] + pp.spaceAfter * PT2PX;
      one.attrs = { ...one.attrs, hwpVs: segV, ...(after > 0.3 && after < 400 ? { hwpAfter: r2(after) } : {}) };
    }
    if (!ctx.inSub) {
      // 본문: 블록의 쪽 안 세로 위치(테두리 상자의 위쪽). 쪽 나누기가 그 자리에 맞춘다
      const v0 = segV.length && !stale ? segV[0][0] : null;
      let lead: JNode | null = null;
      if (one && v0 != null) {
        const sb = one.type === 'paragraph' ? pp.spaceBefore * PT2PX : 0;
        const omT = one.type === 'table' ? +(one.attrs?.outMargin?.[2] || 0) : 0;
        one.attrs = { ...one.attrs, hwpTop: r2(v0 - sb + omT) };
        lead = one;
        // 떠 있는 글상자·도형은 문단 상자와 같은 자리에서 시작한다
        for (const b of before) if (b.attrs?.float) b.attrs = { ...b.attrs, hwpTop: r2(v0 - sb) };
        // 표 옆에 띄운 내용의 자리 표시는 줄 위쪽에 (그 안 문단의 줄 상자가 한글의 줄과 같다)
        if (sideAnchor) sideAnchor.attrs = { ...sideAnchor.attrs, hwpTop: r2(v0) };
        // 글을 밀어낸 표는 앞 블록 바로 뒤로 흐른다: 한글이 적어 둔 표 높이(sz)는 여러 쪽에 걸친 표에서 실제 높이와 달라
        // 표의 위쪽을 거꾸로 셈할 수 없다. 새 쪽 표시도 글 문단이 갖는다 (표는 앞 쪽에서 시작했을 수 있다)
        if (leadTables.length && one.type === 'paragraph' && !hwpPage) {
          // 밀린 첫 줄 바로 위에서부터 거꾸로 쌓아 올린다 (표가 여럿이면 차례로 위에)
          let y = v0 - sb;
          const tops: number[] = [];
          for (let k = leadTables.length - 1; k >= 0; k--) {
            y -= leadTables[k].omB + leadTables[k].h;
            tops[k] = y;
            y -= leadTables[k].omT;
          }
          if (y >= prevEnd - 2) leadTables.forEach((t, k) => (t.node.attrs = { ...t.node.attrs, hwpTop: r2(Math.max(0, tops[k])) }));
        }
        lead = [...before.filter((x) => x.attrs?.float), one].find((x) => x.attrs?.hwpTop != null) || one;
      } else if (tq) {
        placeTableThenText(paras, segV);
        lead = paras[0];
      }
      for (const [t, top] of tableTops) if (top > -1) t.attrs = { ...t.attrs, hwpTop: r2(Math.max(0, top)) };
      // 글자처럼 취급하는 그림의 캡션은 그림과 한 줄 상자에 있다: 줄 자리를 그렇게 고쳐 단다 (위 캡션이면 그 문단이 묶음의 첫 블록)
      lead = captionInLine([...before, ...paras, ...after], captions) || lead;
      const group = placeCaptions([...blocks.filter(isBreak), ...before, ...paras, ...after], captions);
      if (this.pageHide) {
        const first = group.find((b) => !isBreak(b));
        if (first) first.attrs = { ...first.attrs, pageHide: cleanPageHide(this.pageHide) };
        this.pageHide = null;
      }
      if (this.pageNumStart != null) {
        const first = group.find((b) => !isBreak(b));
        if (first) first.attrs = { ...first.attrs, pageNumStart: this.pageNumStart };
        this.pageNumStart = null;
      }
      for (const b of group) {
        if (isBreak(b)) continue;
        // 줄 정보가 낡은 문단은 차례를 달지 않는다: 그 쪽의 나머지는 자연 배치로 흐른다
        if (stale && b === one) continue;
        b.attrs = { ...b.attrs, hwpSeq: ++this.seq };
        if (b.attrs.hwpLen == null) b.attrs.hwpLen = jsonContentSize(b);
        if (startCol > 0) b.attrs.hwpCol = startCol;
      }
      this.pageMarks.mark(lead || group.find((b) => !isBreak(b)), vpos, hwpPage);
      return group;
    }
    captionInLine([...before, ...paras, ...after], captions);
    return placeCaptions([...before, ...paras, ...after], captions);
  }

  /** 개체의 캡션 (hp:caption, side 가 TOP 이면 개체 위) */
  private caption(el: Element): Caption | null {
    const cap = kid(el, 'caption');
    const ps = kids(kid(cap, 'subList'), 'p');
    if (!cap || !ps.length) return null;
    return { top: attr(cap, 'side') === 'TOP', blocks: this.convertParagraphs(ps, { inSub: true }) };
  }

  /**
   * 문단 안 개체의 캡션: 흐름 안의 개체는 문단 앞뒤에 놓고, 떠 있는 개체(fp)는 개체 아래(위)에 함께 띄운다
   * (before: 문단 앞에 놓는 떠 있는 블록들)
   */
  private addCaption(el: Element, captions: Captions, fp: FloatPos | null = null, before: JNode[] | null = null) {
    const cap = this.caption(el);
    if (!cap) return;
    if (fp && before) {
      const capEl = kid(el, 'caption');
      const sz = objSize(el);
      const gap = hwpToPx(numAttr(capEl, 'gap', 850));
      // 캡션 글의 높이: 마지막 문단의 마지막 줄 아래까지 (한글이 적어 둔 줄 자리)
      const segs = descendants(capEl, 'lineseg');
      const last = segs[segs.length - 1];
      const capH = last ? hwpToPx(i32Attr(last, 'vertpos', 0) + i32Attr(last, 'vertsize', 1000)) : 16;
      const y = cap.top ? fp.y - gap - capH : fp.y + hwpToPx(sz.h) + gap;
      before.push({
        type: 'textBox',
        attrs: { width: Math.round(hwpToPx(sz.w)) || null, height: null, padding: [0, 0, 0, 0], float: { x: fp.x, y: r2(y), ...(fp.behind ? { behind: true } : {}), ...(fp.py != null ? { py: r2(fp.py + y - fp.y) } : {}) } },
        content: cap.blocks.length ? cap.blocks : [paragraph()],
      });
      return;
    }
    (cap.top ? captions.before : captions.after).push(...cap.blocks);
    captions.gap = hwpToPx(numAttr(kid(el, 'caption'), 'gap', 850));
  }

  /** 글자 모양 표시 + 지금 읽는 변경 내용(넣음·지움) 표시 */
  private textMarks(cp: CharPr | undefined): JMark[] {
    const marks = charMarks(cp, this.linkHref, this.markpen);
    if (this.change) marks.push({ type: this.change.type, attrs: { id: this.change.id, author: this.change.author, time: this.change.time, color: this.change.color } });
    for (const id of this.activeMemos) marks.push({ type: 'comment', attrs: { id } });
    return marks;
  }

  private handleT(t: Element, cp: CharPr | undefined, inline: JNode[], track: LineTrack) {
    const push = (s: string) => {
      const n = textNode(s, this.textMarks(cp));
      if (n) inline.push(n);
    };
    for (let n = t.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 || n.nodeType === 4) {
        track.step((n.nodeValue || '').length, n.nodeValue || '');
        push(n.nodeValue || '');
        continue;
      }
      if (n.nodeType !== 1) continue;
      const el = n as Element;
      const ln = localName(el);
      track.step(T_WIDTH[ln] ?? (el.textContent || '').length, ln in T_WIDTH ? undefined : el.textContent || '');
      switch (ln) {
        case 'tab': {
          // 탭은 폭(HWPUNIT)·채움·종류를 가진다 → 탭 글자 하나에 마크로 붙인다
          const tw = numAttr(el, 'width', 0);
          const n = textNode('\t', [
            ...this.textMarks(cp),
            { type: 'tab', attrs: { width: tw > 0 ? Math.round(hwpToPx(tw) * 100) / 100 : null, leader: numAttr(el, 'leader', 0), type: numAttr(el, 'type', 0), k: this.tabSeq++ & 1 } },
          ]);
          if (n) inline.push(n);
          break;
        }
        case 'lineBreak':
          inline.push({ type: 'hardBreak' });
          break;
        case 'nbSpace':
          push(' ');
          break;
        case 'fwSpace':
          push(String.fromCharCode(FIXED_SPACE));
          break;
        case 'hyphen':
          push('-');
          break;
        case 'markpenBegin':
          this.markpen = normColor(attr(el, 'color')) || '#FFFF00';
          break;
        case 'markpenEnd':
          this.markpen = null;
          break;
        case 'insertBegin':
        case 'deleteBegin': {
          // 변경 추적: 넣은·지운 글자 (지운 글자도 문서에 남아 취소선으로 보인다). 문단을 넘어 이어질 수 있다
          const tc = this.h.trackChanges?.get(attr(el, 'TcId') || '');
          const type = ln === 'insertBegin' ? 'insertion' : 'deletion';
          this.change = { type, id: `h${attr(el, 'Id') || attr(el, 'TcId') || ''}`, author: tc?.author || '', time: tc?.time || 0, color: tc?.color || '#FF0000' };
          break;
        }
        case 'insertEnd':
        case 'deleteEnd':
          this.change = null;
          break;
        default:
          if (el.textContent) push(el.textContent);
      }
    }
  }

  private handleField(el: Element, inline: JNode[] = [], cp?: CharPr) {
    if (localName(el) === 'fieldEnd') {
      const ref = attr(el, 'beginIDRef') || '';
      const type = this.fieldTypes.get(ref);
      // 누름틀의 끝: 시작 뒤에 쌓인 글에 누름틀 표시 (비었으면 안내문 자리 표시)
      if (type === 'CLICK_HERE') {
        const open = this.clickOpen.get(ref);
        this.clickOpen.delete(ref);
        if (open) applyClickHere(open.inline === inline ? [[inline, open.start]] : [[open.inline, open.start], [inline, 0]], open.f, charMarks(open.cp, this.linkHref));
        return;
      }
      // 계산식의 끝: 시작 뒤에 쌓인 결과 글에 계산식 표시
      if (type === 'FORMULA') {
        const open = this.frmOpen.get(ref);
        this.frmOpen.delete(ref);
        if (open) applyFormula(open.inline === inline ? [[inline, open.start]] : [[open.inline, open.start], [inline, 0]], open.f);
        return;
      }
      // 상호 참조의 끝: 시작 뒤에 쌓인 결과 글에 상호 참조 표시
      if (type === 'CROSSREF') {
        const open = this.xrefOpen.get(ref);
        this.xrefOpen.delete(ref);
        if (open) applyCrossRef(open.inline === inline ? [[inline, open.start]] : [[open.inline, open.start], [inline, 0]], open.cmd);
        return;
      }
      // 메모의 끝: 그 메모 표시만 닫는다
      if (type === 'MEMO') {
        const mid = this.memoIds.get(ref);
        this.activeMemos = this.activeMemos.filter((x) => x !== mid);
        return;
      }
      this.linkHref = null;
      return;
    }
    const ftype = attr(el, 'type') || '';
    this.fieldTypes.set(attr(el, 'id') || '', ftype);
    if (ftype === 'MEMO') {
      // 메모: 쓴 사람·시각과 메모 글(subList 의 문단들). 메모가 걸린 글에 메모 표시를 단다 (Kite 의 메모·검토 창)
      const param = (name: string) => descendants(el, 'stringParam').find((sp) => attr(sp, 'name') === name)?.textContent || '';
      const text = kids(kid(el, 'subList'), 'p')
        .map((p) => descendants(p, 't').map((t) => t.textContent || '').join(''))
        .join('\n')
        .trim();
      const id = `h${param('ID') || attr(el, 'id') || this.memoIds.size + 1}`;
      const time = Date.parse(param('CreateDateTime'));
      this.settings.comments = { ...(this.settings.comments || {}), [id]: { author: param('Author'), time: Number.isFinite(time) ? time : 0, text, replies: [] } };
      this.memoIds.set(attr(el, 'id') || '', id);
      this.activeMemos.push(id);
      return;
    }
    if (ftype === 'CLICK_HERE') {
      const param = (name: string) => descendants(el, 'stringParam').find((sp) => attr(sp, 'name') === name)?.textContent;
      const fromCmd = parseClickHereCommand(param('Command') || '');
      const f = { guide: param('Direction') ?? fromCmd.guide, memo: param('HelpState') ?? fromCmd.memo, name: attr(el, 'name') || '' };
      this.clickOpen.set(attr(el, 'id') || '', { inline, start: inline.length, f, cp });
      return;
    }
    if (ftype === 'FORMULA') {
      // 계산식: 매개 변수 Formula·ResultFormat (없으면 명령 글에서)
      const param = (name: string) => descendants(el, 'stringParam').find((sp) => attr(sp, 'name') === name)?.textContent;
      const fromCmd = parseFormulaCommand(param('Command') || '');
      const formula = (param('Formula') || fromCmd?.formula || '').trim();
      const f = formula.startsWith('=') ? { formula, fmt: param('ResultFormat') || fromCmd?.fmt || '%g,' } : null;
      this.frmOpen.set(attr(el, 'id') || '', { inline, start: inline.length, f });
      return;
    }
    if (ftype === 'CROSSREF') {
      const cmd = descendants(el, 'stringParam').find((sp) => attr(sp, 'name') === 'Command')?.textContent || '';
      this.xrefOpen.set(attr(el, 'id') || '', { inline, start: inline.length, cmd });
      return;
    }
    if (ftype !== 'HYPERLINK') return;
    let href: string | null = null;
    for (const sp of descendants(el, 'stringParam')) {
      const nm = attr(sp, 'name');
      if (nm === 'Path' && sp.textContent) href = sp.textContent;
      else if (nm === 'Command' && !href && sp.textContent) href = sp.textContent.split(';')[0].replace(/\\:/g, ':');
    }
    this.linkHref = href;
  }

  private handleCtrl(ctrl: Element, cp: CharPr | undefined, inline: JNode[]) {
    for (const c of kids(ctrl)) {
      const name = localName(c);
      switch (name) {
        case 'header':
        case 'footer': {
          // 쪽 종류: 양쪽(BOTH)·홀수(ODD)는 기본 자리에, 짝수(EVEN)는 even 에. 같은 종류가 또 나오면(뒤 구역) 먼저 것을 둔다
          const type = attr(c, 'applyPageType') || 'BOTH';
          const main = name === 'header' ? this.settings.header : this.settings.footer;
          const mainSet = !!(main.text || main.content);
          let target: typeof main;
          if (type === 'EVEN') {
            if (main.even) break;
            target = main.even = { text: '', align: 'center' };
            // 짝수 쪽 것만 있는 문서: 홀수 쪽에는 없다 → 기본 자리를 비워 둔 채 둔다
          } else {
            if (mainSet) break;
            target = main;
            if (type === 'ODD') main.oddOnly = true;
          }
          // 머리말이 시작하는 쪽 (첫 구역이 아니면 앞 쪽들에는 없다)
          if (main.from == null || this.pageNo < main.from) main.from = this.pageNo;
          const sub = kid(c, 'subList');
          const ps = kids(sub, 'p');
          const text = ps.map((p) => this.plainText(p, true)).join(' ').trim();
          if (text) {
            target.text = text;
            const pp = this.h.paraPrs.get(attr(ps[0], 'paraPrIDRef') || '0');
            target.align = pp?.align === 'right' ? 'right' : pp?.align === 'left' ? 'left' : 'center';
          }
          // 글자 모양·정렬·표·그림까지 한글 그대로 그리도록 문단 블록도 담는다 (쪽 번호는 {{PAGE}})
          this.inHF++;
          let rich: JNode[] = [];
          try {
            // 영역의 종이 안 자리: 머리말은 위쪽 여백 아래, 꼬리말은 본문 아래 (종이·쪽 기준으로 놓인 개체의 자리를 셈한다)
            const g = this.pageGeom();
            const pg = this.secPage || this.settings.page;
            const origin = { x: g.ml, y: name === 'header' ? pg.marginTop * MM2PX : g.mt + g.bodyH };
            rich = this.convertParagraphs(ps, { inSub: true, width: g.bodyW, origin }).map(stripLayout);
          } finally {
            this.inHF--;
          }
          const hasObj = (n: JNode): boolean => n.type === 'table' || n.type === 'image' || n.type === 'textBox' || (n.content || []).some(hasObj);
          if (text || rich.some(hasObj)) target.content = rich as any;
          else delete target.content;
          const hva = attr(sub, 'vertAlign');
          if (hva === 'BOTTOM') target.valign = 'bottom';
          else if (hva === 'CENTER') target.valign = 'middle';
          else delete target.valign;
          break;
        }
        case 'bookmark': {
          // 책갈피: 이름 붙은 자리
          const name = (attr(c, 'name') || '').trim().slice(0, 64);
          if (name) inline.push({ type: 'bookmark', attrs: { name } });
          break;
        }
        case 'newNum': {
          // 새 번호로 시작 (쪽 번호): 이 문단이 있는 쪽이 그 번호가 된다
          // (첫 쪽이면 문서의 시작 번호, 그 뒤면 이 문단의 첫 블록에 표시: 그 블록이 놓인 쪽부터 다시 매긴다)
          if ((attr(c, 'numType') || 'PAGE') === 'PAGE') {
            if (this.pageNo > 0) this.pageNumStart = Math.max(0, Math.min(32767, numAttr(c, 'num', 1)));
            else this.settings.pageNumber.start = Math.max(1, numAttr(c, 'num', 1));
          }
          break;
        }
        case 'pageHiding': {
          // 감추기: 이 문단이 있는 쪽에서만 머리말·꼬리말·바탕쪽·쪽 테두리·배경·쪽 번호를 감춘다.
          // 문단의 첫 블록에 표시를 달고(pageHide), 쪽 나누기가 끝난 뒤 그 블록이 놓인 쪽에서 감춘다
          const flags = [['hideHeader', 'h'], ['hideFooter', 'f'], ['hideMasterPage', 'm'], ['hideBorder', 'b'], ['hideFill', 'x'], ['hidePageNum', 'n']]
            .filter(([k]) => attr(c, k) === '1')
            .map(([, f]) => f)
            .join('');
          if (flags) this.pageHide = (this.pageHide || '') + flags;
          if (this.pageNo === 0) {
            const h = { header: attr(c, 'hideHeader') === '1', footer: attr(c, 'hideFooter') === '1', pageNum: attr(c, 'hidePageNum') === '1' };
            if (h.header || h.footer || h.pageNum) this.settings.hideFirst = { ...this.settings.hideFirst, ...Object.fromEntries(Object.entries(h).filter(([, v]) => v)) };
          }
          break;
        }
        case 'pageNum': {
          const pos = (attr(c, 'pos') || 'BOTTOM_CENTER').toLowerCase().replace('_', '-');
          const valid = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'];
          const ft = attr(c, 'formatType') || 'DIGIT';
          const side = attr(c, 'sideChar') || '';
          // 위치 '없음'(NONE)은 쪽 번호를 찍지 않는다
          this.settings.pageNumber.pos = (pos === 'none' ? 'none' : valid.includes(pos) ? pos : pos.startsWith('top') ? 'top-center' : 'bottom-center') as any;
          this.settings.pageNumber.format =
            ft === 'ROMAN_SMALL' ? 'roman' : ft === 'ROMAN_CAPITAL' ? 'ROMAN' : side === '-' ? 'dash' : 'digit';
          // 쪽 번호 매기기가 뒤쪽에서 시작하면 앞 쪽들에는 찍지 않는다 (처음 나온 자리가 시작 쪽)
          if (!this.pageNumSeen && this.pageNo > 0 && pos !== 'none') this.settings.pageNumber.from = this.pageNo;
          this.pageNumSeen = true;
          break;
        }
        case 'footNote':
        case 'endNote': {
          const ps = kids(kid(c, 'subList'), 'p');
          const text = ps
            .map((p) => this.plainText(p, false))
            .join(' ')
            .trim();
          inline.push({ type: 'footnote', attrs: { text, ...(name === 'endNote' ? { kind: 'end' } : {}) } });
          break;
        }
        case 'fieldBegin':
        case 'fieldEnd':
          this.handleField(c, inline, cp);
          break;
        case 'autoNum': {
          const kind = attr(c, 'numType') || 'PAGE';
          const t = kind === 'PAGE' ? (this.inHF ? '{{PAGE}}' : '') : attr(c, 'num') || '';
          // 캡션 번호 등: 번호 표시를 남긴다 (저장할 때 번호 컨트롤로)
          const marks = kind !== 'PAGE' && AUTO_NUM_KINDS.includes(kind) ? [...charMarks(cp, this.linkHref), { type: 'autoNum', attrs: { kind } }] : charMarks(cp, this.linkHref);
          const n = textNode(t, marks);
          if (n) inline.push(n);
          break;
        }
      }
    }
  }

  /** 머리말/각주 등의 순수 텍스트 */
  plainText(p: Element, pageToken: boolean): string {
    let s = '';
    for (const run of kids(p, 'run')) {
      for (const c of kids(run)) {
        const name = localName(c);
        if (name === 't') {
          for (let n = c.firstChild; n; n = n.nextSibling) {
            if (n.nodeType === 3) s += n.nodeValue;
            else if (n.nodeType === 1) {
              const ln = localName(n);
              if (ln === 'tab') s += '\t';
              else if (ln === 'lineBreak') s += ' ';
              else s += n.textContent || '';
            }
          }
        } else if (name === 'ctrl') {
          for (const cc of kids(c)) {
            if (localName(cc) === 'autoNum' && attr(cc, 'numType') === 'PAGE' && pageToken) s += '{{PAGE}}';
          }
        }
      }
    }
    return s;
  }

  private handleSecPr(sec: Element) {
    const ol = attr(sec, 'outlineShapeIDRef');
    if (ol) this.outlineNumId = ol;
    if (this.settingsSet) return;
    const pg = pageOfSecPr(sec, this.settings.page);
    if (!pg) return;
    this.settingsSet = true;
    this.settings.page = pg;
    if (this.secCols) pg.columns = this.secCols;
    // 쪽 테두리/배경: 양쪽 쪽에 적용되는 것 (첫 구역)
    const pbf = kids(sec, 'pageBorderFill').find((e) => (attr(e, 'type') || 'BOTH') === 'BOTH') || kid(sec, 'pageBorderFill');
    if (pbf) {
      const bf = this.h.borderFills.get(attr(pbf, 'borderFillIDRef') || '');
      const off = kid(pbf, 'offset');
      const image = bf?.img ? this.images.get(bf.img.id) || null : null;
      const pb = pageBorderOf(bf, {
        paperBasis: (attr(pbf, 'textBorder') || 'PAPER') === 'PAPER',
        offsetHwp: ['left', 'right', 'top', 'bottom'].map((k) => numAttr(off, k, 1417)),
        headerInside: attr(pbf, 'headerInside') === '1',
        footerInside: attr(pbf, 'footerInside') === '1',
        fillArea: attr(pbf, 'fillArea') || 'PAPER',
        image: image && /^data:image\//.test(image) ? image : null,
      });
      if (pb) {
        const vis = kid(sec, 'visibility');
        const on = (v: string | null) => (v === 'HIDE_FIRST' ? 'notFirst' : v === 'SHOW_FIRST' ? 'first' : null);
        const bo = on(attr(vis, 'border'));
        const fo = on(attr(vis, 'fill'));
        if (bo) pb.borderOn = bo;
        if (fo) pb.fillOn = fo;
        this.settings.pageBorder = pb;
      }
    }
    if (attr(kid(sec, 'visibility'), 'hideFirstMasterPage') === '1') this.settings.hideFirst = { ...this.settings.hideFirst, masterPage: true };
    // 줄 번호: 보이기가 켜져 있을 때만 (새로 시작 1 쪽마다, 2 구역마다, 3 이어서)
    const lns = kid(sec, 'lineNumberShape');
    if (attr(kid(sec, 'visibility'), 'showLineNumber') === '1' && lns) {
      const rt = attr(lns, 'restartType');
      this.settings.lineNumbers = {
        restart: rt === '1' ? 'page' : rt === '2' ? 'section' : 'continue',
        countBy: Math.max(1, Math.min(100, numAttr(lns, 'countBy', 1) || 1)),
        distance: Math.round(hwpToMm(Math.max(0, Math.min(28346, numAttr(lns, 'distance', 1417)))) * 100) / 100,
        start: Math.max(1, Math.min(100000, numAttr(lns, 'startNumber', 1) || 1)),
      };
    }
  }

  /** 바탕쪽 (Contents/masterpageN.xml): 본문 영역의 왼쪽 위를 기준으로 그릴 블록들 */
  masterPage(root: Element): MasterPage | null {
    const t = (attr(root, 'type') || 'BOTH').toUpperCase();
    // 양쪽·짝수·홀수 쪽 바탕쪽만 (마지막 쪽·임의 쪽 바탕쪽은 그리지 않는다)
    const type = t === 'BOTH' ? 'both' : t === 'EVEN' ? 'even' : t === 'ODD' ? 'odd' : null;
    if (!type) return null;
    const ps = kids(kid(root, 'subList'), 'p');
    if (!ps.length) return null;
    const g = this.pageGeom();
    this.inHF++;
    let content: JNode[] = [];
    try {
      content = this.convertParagraphs(ps, { inSub: true, width: g.bodyW, origin: { x: g.ml, y: g.mt } }).map(stripLayout);
    } finally {
      this.inHF--;
    }
    // 빈 문단뿐인 바탕쪽은 그릴 것이 없다
    const visible = (n: JNode): boolean => (n.type === 'text' ? !!(n.text || '').trim() : ['image', 'shape', 'table', 'textBox', 'math'].includes(n.type) || (n.content || []).some(visible));
    return content.some(visible) ? { content: content as any, type } : null;
  }

  convertPic(pic: Element): JNode {
    const img = descendant(pic, 'img');
    const ref = attr(img, 'binaryItemIDRef') || '';
    const sz = objSize(pic);
    // 0.001px 까지 (원본 보존형 저장: 정수 px 로 자르면 HWPUNIT 로 되돌릴 때 어긋나 한글이 그 줄부터 다시 배치한다)
    const w = Math.max(1, Math.round(hwpToPx(sz.w || 7500) * 1000) / 1000);
    const h = Math.max(1, Math.round(hwpToPx(sz.h || 7500) * 1000) / 1000);
    let src = this.images.get(ref);
    if (!src) {
      this.warnings.push(`그림을 찾을 수 없음: ${ref}`);
      src = placeholderImage('그림 없음', w || 100, h || 60);
    }
    // 자르기: imgClip은 원본(imgDim) 좌표
    const dim = kid(pic, 'imgDim');
    const org = kid(pic, 'orgSz');
    const dw = numAttr(dim, 'dimwidth', 0) || numAttr(org, 'width', 0);
    const dh = numAttr(dim, 'dimheight', 0) || numAttr(org, 'height', 0);
    const clip = kid(pic, 'imgClip');
    let crop = null;
    if (clip && dw && dh) {
      crop = normCrop(numAttr(clip, 'top', 0) / dh, 1 - numAttr(clip, 'right', dw) / dw, 1 - numAttr(clip, 'bottom', dh) / dh, numAttr(clip, 'left', 0) / dw);
    }
    // 돌린 그림 (한글은 사진의 방향 정보를 따르지 않고 개체를 돌려 둔다)
    const angle = ((Math.round(numAttr(kid(pic, 'rotationInfo'), 'angle', 0)) % 360) + 360) % 360;
    const look = picLookOf(pic, img);
    return { type: 'image', attrs: { src, width: w || null, height: h || null, crop, ...(angle ? { rotate: angle } : {}), ...(look ? { look } : {}) } };
  }

  /** 도형 노드를 문단에 놓는다: 떠 있는 개체는 제자리에 띄우고, 글자처럼 취급하는 개체는 글줄 안에 */
  private placeShape(node: JNode, el: Element, pp: ParaPr, segV: number[][], ctx: Ctx, pushed: (h: number, omB: number, vOff: number) => boolean, inline: JNode[]): FloatPos | null {
    const fp = this.floatPos(el, pp, segV, ctx, pushed);
    if (fp) node.attrs = { ...node.attrs, float: { ...fp, x: r2(fp.x - (pp.indentLeft + Math.max(0, -pp.textIndent)) * PT2PX) } };
    else if (attr(kid(el, 'pos'), 'treatAsChar') !== '1') node.attrs = { ...node.attrs, [FLOATING]: true };
    inline.push(node);
    return fp;
  }

  /** 글상자로 읽을 도형인가: 글이 든, 돌리지 않은 사각형·타원 (그 밖의 도형은 그려서 보여 준다) */
  private isTextBox(el: Element): boolean {
    const name = localName(el);
    if (name !== 'rect' && name !== 'ellipse') return false;
    const ps = kids(kid(kid(el, 'drawText'), 'subList'), 'p');
    if (!ps.length) return false;
    // 글이 없는 빈 문단 하나뿐이면 도형으로 그린다 (선·채우기 모양을 그대로 살린다)
    const hasContent = ps.some((p) => kids(p, 'run').some((run) => kids(run).some((c) => localName(c) !== 't' || !!(c.textContent || '').trim() || kids(c).length > 0)));
    if (!hasContent) return false;
    const m = shapeMatrix(el).m;
    // 회전·기울임이 없는 것만
    return Math.abs(m[1]) < 1e-4 && Math.abs(m[2]) < 1e-4 && m[0] > 0 && m[3] > 0;
  }

  /** 그리기 개체의 선·채우기·그림자 */
  private shapeStyle(el: Element): Partial<ShapeItem> {
    const out: Partial<ShapeItem> = {};
    const ls = kid(el, 'lineShape');
    const style = (attr(ls, 'style') || 'SOLID').toUpperCase();
    if (ls && style !== 'NONE') {
      const lw = Math.max(0, numAttr(ls, 'width', 33));
      out.sc = normColor(attr(ls, 'color')) || '#000000';
      // 선 굵기는 HWPUNIT (33 ≈ 0.12mm)
      out.sw = Math.max(0.3, hwpToPx(lw));
      if (style !== 'SOLID') out.sd = style;
      if ((attr(ls, 'endCap') || '').toUpperCase() === 'ROUND') out.cap = 'round';
      const head = arrowOf(attr(ls, 'headStyle'), attr(ls, 'headfill') === '1');
      if (head.s) {
        out.hs = head.s;
        out.hf = head.f;
        out.hz = arrowSizeOf(attr(ls, 'headSz'));
      }
      const tail = arrowOf(attr(ls, 'tailStyle'), attr(ls, 'tailfill') === '1');
      if (tail.s) {
        out.ts = tail.s;
        out.tf = tail.f;
        out.tz = arrowSizeOf(attr(ls, 'tailSz'));
      }
    }
    const fill = kid(el, 'fillBrush');
    const wb = kid(fill, 'winBrush');
    const fc = normColor(attr(wb, 'faceColor'));
    if (fc) out.fc = fc;
    const grad = kid(fill, 'gradation');
    if (grad) {
      const g = gradientOf(attr(grad, 'type') || 'LINEAR', numAttr(grad, 'angle', 0), numAttr(grad, 'centerX', 50), numAttr(grad, 'centerY', 50), kids(grad, 'color').map((c) => attr(c, 'value') || ''), numAttr(grad, 'stepCenter', 50));
      if (g) out.fg = g;
    }
    const ib = kid(fill, 'imgBrush');
    const fi = ib ? this.images.get(attr(kid(ib, 'img'), 'binaryItemIDRef') || '') : null;
    if (fi) out.fi = fi;
    const shadow = kid(el, 'shadow');
    const st = (attr(shadow, 'type') || 'NONE').toUpperCase();
    if (shadow && st !== 'NONE') {
      // 그림자 거리는 0.01mm 단위. 0 으로 적힌 그림자도 한글은 조금 벗어난 자리에 그린다
      const rx = Math.min(5000, Math.abs(i32Attr(shadow, 'offsetX', 0)));
      const ry = Math.min(5000, Math.abs(i32Attr(shadow, 'offsetY', 0)));
      const dx = (rx || ry ? rx : SHADOW_DEFAULT) * SHADOW_UNIT_PX;
      const dy = (rx || ry ? ry : SHADOW_DEFAULT) * SHADOW_UNIT_PX;
      const c = normColor(attr(shadow, 'color'));
      if (c) out.sh = { c, x: /LEFT/.test(st) ? -dx : dx, y: /TOP/.test(st) ? -dy : dy };
    }
    return out;
  }

  /**
   * 그리기 개체 하나를 도형 항목으로 (묶음이면 자식들까지). 자식의 행렬에는 묶음의 변환이 이미 들어 있어
   * 모두 최상위 개체의 틀 기준이다
   */
  private shapeItems(el: Element, out: ShapeItem[], ctx: Ctx) {
    const name = localName(el);
    if (name === 'container') {
      for (const ch of kids(el)) if (SHAPES.has(localName(ch)) || localName(ch) === 'pic' || localName(ch) === 'container') this.shapeItems(ch, out, ctx);
      return;
    }
    const { m, raw } = shapeMatrix(el);
    const org = kid(el, 'orgSz');
    const w = hwpToPx(Math.abs(i32Attr(org, 'width', 0)));
    const h = hwpToPx(Math.abs(i32Attr(org, 'height', 0)));
    const base = { m, w, h, raw };
    const pt = (e: Element | null): [number, number] => [hwpToPx(i32Attr(e, 'x', 0)), hwpToPx(i32Attr(e, 'y', 0))];
    if (name === 'pic') {
      const img = descendant(el, 'img');
      const src = this.images.get(attr(img, 'binaryItemIDRef') || '');
      if (!src || !/^data:image\//.test(src)) return;
      const dim = kid(el, 'imgDim');
      const dw = numAttr(dim, 'dimwidth', 0) || numAttr(org, 'width', 0);
      const dh = numAttr(dim, 'dimheight', 0) || numAttr(org, 'height', 0);
      const clip = kid(el, 'imgClip');
      const crop = clip && dw && dh ? normCrop(numAttr(clip, 'top', 0) / dh, 1 - numAttr(clip, 'right', dw) / dw, 1 - numAttr(clip, 'bottom', dh) / dh, numAttr(clip, 'left', 0) / dw) : null;
      out.push({ k: 'img', ...base, src, crop });
      return;
    }
    const style = this.shapeStyle(el);
    switch (name) {
      case 'line':
      case 'connectLine': {
        const a = pt(kid(el, 'startPt'));
        const b = pt(kid(el, 'endPt'));
        // 꺾인·굽은 연결선: 조절점을 차례로 잇는다
        const cps = kids(kid(el, 'controlPoints'), 'point').map(pt);
        const ctype = name === 'connectLine' ? (attr(el, 'type') || '').toUpperCase() : '';
        if (name === 'connectLine' && cps.length > 2) out.push({ k: 'poly', ...base, ...style, fc: null, fg: null, fi: null, p: cps.flat() });
        else if (ctype.startsWith('STROKE')) {
          // 꺾인 연결선: 이어진 변(오른쪽·왼쪽이면 가로로, 위·아래면 세로로 나간다)에 맞춰 직각으로 꺾는다
          const sIdx = numAttr(kid(el, 'startPt'), 'subjectIdx', 1);
          const eIdx = numAttr(kid(el, 'endPt'), 'subjectIdx', 0);
          const sH = sIdx % 2 === 1;
          const eH = eIdx % 2 === 1;
          const mid: number[] = sH && eH ? [(a[0] + b[0]) / 2, a[1], (a[0] + b[0]) / 2, b[1]] : !sH && !eH ? [a[0], (a[1] + b[1]) / 2, b[0], (a[1] + b[1]) / 2] : sH ? [b[0], a[1]] : [a[0], b[1]];
          out.push({ k: 'poly', ...base, ...style, fc: null, fg: null, fi: null, p: [...a, ...mid, ...b] });
        } else out.push({ k: 'line', ...base, ...style, p: [...a, ...b] });
        // 연결선의 화살표는 종류에 적혀 있다 (STRAIGHT_ONEWAY, …BOTH)
        if (name === 'connectLine') {
          const it = out[out.length - 1];
          if (/ONEWAY|BOTH/.test(ctype) && !it.ts) Object.assign(it, { ts: 'ARROW', tf: true, tz: [1, 1] });
          if (/BOTH/.test(ctype) && !it.hs) Object.assign(it, { hs: 'ARROW', hf: true, hz: [1, 1] });
        }
        break;
      }
      case 'rect': {
        const pts = ['pt0', 'pt1', 'pt2', 'pt3'].map((k) => kid(el, k));
        const ratio = numAttr(el, 'ratio', 0);
        // 꼭짓점이 상자 모서리와 다르면(기울인 사각형) 다각형으로
        const corners = pts.every(Boolean) ? pts.map(pt) : null;
        const boxLike = !corners || (Math.abs(corners[0][0]) < 0.5 && Math.abs(corners[0][1]) < 0.5 && Math.abs(corners[2][0] - w) < 0.5 && Math.abs(corners[2][1] - h) < 0.5 && Math.abs(corners[1][1]) < 0.5 && Math.abs(corners[3][0]) < 0.5);
        if (boxLike) out.push({ k: 'rect', ...base, ...style, ...(ratio > 0 ? { r: Math.min(50, ratio) } : {}) });
        else out.push({ k: 'poly', ...base, ...style, p: corners!.flat(), z: true });
        break;
      }
      case 'ellipse':
        out.push({ k: 'ellipse', ...base, ...style });
        break;
      case 'arc': {
        const t = (attr(el, 'type') || 'NORMAL').toUpperCase();
        out.push({ k: 'arc', ...base, ...style, at: t === 'PIE' || t === 'CHORD' ? t : 'NORMAL', p: [...pt(kid(el, 'center')), ...pt(kid(el, 'ax1')), ...pt(kid(el, 'ax2'))] });
        break;
      }
      case 'polygon': {
        const p = kids(el, 'pt').map(pt);
        if (p.length < 2) return;
        const closed = p.length > 2 && Math.abs(p[0][0] - p[p.length - 1][0]) < 0.01 && Math.abs(p[0][1] - p[p.length - 1][1]) < 0.01;
        out.push({ k: 'poly', ...base, ...style, p: p.flat(), ...(closed ? { z: true } : {}) });
        break;
      }
      case 'curve': {
        const segs = kids(el, 'seg');
        if (!segs.length) return;
        const p: number[] = [hwpToPx(i32Attr(segs[0], 'x1', 0)), hwpToPx(i32Attr(segs[0], 'y1', 0))];
        let seg = '';
        for (const sg of segs) {
          p.push(hwpToPx(i32Attr(sg, 'x2', 0)), hwpToPx(i32Attr(sg, 'y2', 0)));
          seg += (attr(sg, 'type') || 'CURVE').toUpperCase() === 'LINE' ? 'L' : 'C';
        }
        out.push({ k: 'curve', ...base, ...style, p, seg });
        break;
      }
      case 'textart': {
        const text = (attr(el, 'text') || '').replace(/\r\n?/g, '\n');
        if (!text.trim()) return;
        const pr = kid(el, 'textartPr');
        out.push({ k: 'art', ...base, text, font: attr(pr, 'fontName') || undefined, fc: style.fc || '#000000', sc: style.sc });
        return;
      }
      default:
        return;
    }
    // 도형 안의 글 (화면 전용: 도형의 개체 좌표 상자에 놓는다)
    const dt = kid(el, 'drawText');
    const ps = kids(kid(dt, 'subList'), 'p');
    if (dt && ps.length && ps.some((p) => kids(p, 'run').some((run) => kids(run).length > 0))) {
      const tm = kid(dt, 'textMargin');
      const pad = ['top', 'right', 'bottom', 'left'].map((k) => r2(hwpToPx(numAttr(tm, k, 283))));
      const content = this.convertParagraphs(ps, { inSub: true, width: w - pad[1] - pad[3] }).map(stripLayout);
      const va = attr(kid(dt, 'subList'), 'vertAlign');
      if (content.length) out.push({ k: 'text', m, w, h, content, pad, ...(va === 'CENTER' ? { va: 'middle' as const } : va === 'BOTTOM' ? { va: 'bottom' as const } : {}) });
    }
  }

  /** 그리기 개체(묶음 포함) → 도형 노드. 그릴 것이 없으면 null */
  shapeNode(el: Element, ctx: Ctx): JNode | null {
    const items: ShapeItem[] = [];
    try {
      this.shapeItems(el, items, ctx);
    } catch {
      return null;
    }
    if (!items.length) return null;
    const d: ShapeData = { items };
    if (localName(el) === 'container') {
      d.group = true;
      d.raw = shapeMatrix(el).raw;
    }
    // 틀 크기: 문서에 놓인 크기(sz). 비율로 적힌 크기는 도형이 차지하는 범위로
    const sz = kid(el, 'sz');
    let w = (attr(sz, 'widthRelTo') || 'ABSOLUTE') === 'ABSOLUTE' ? hwpToPx(Math.abs(i32Attr(sz, 'width', 0))) : 0;
    let h = (attr(sz, 'heightRelTo') || 'ABSOLUTE') === 'ABSOLUTE' ? hwpToPx(Math.abs(i32Attr(sz, 'height', 0))) : 0;
    if (!(w > 0) || !(h > 0)) {
      const b = shapeBounds(d);
      if (!(w > 0)) w = b ? Math.max(1, b.x1) : 1;
      if (!(h > 0)) h = b ? Math.max(1, b.y1) : 1;
    }
    return { type: 'shape', attrs: { width: r2(w), height: r2(h), d } };
  }

  /**
   * 양식 개체(명령 단추·선택 상자·라디오 단추·콤보 상자·입력 상자·목록 상자) → 한글(윈도 기본 모양)처럼 그린 도형.
   * 단추는 볼록한 입체 테두리, 입력 칸은 오목한 테두리, 선택 상자·라디오 단추는 왼쪽의 작은 네모·동그라미와 글.
   * 글은 양식 글자 모양(formCharPr)과 글자색(foreColor)으로
   */
  private formNode(el: Element): JNode | null {
    const sz = objSize(el);
    const itemsEls = kids(el, 'listItem');
    const sel = attr(el, 'selectedValue') || '';
    const shown = itemsEls.find((li) => attr(li, 'value') === sel && sel) || null;
    const al = attr(el, 'alignText');
    return formShape(
      {
        kind: localName(el) as FormDesc['kind'],
        w: hwpToPx(sz.w),
        h: hwpToPx(sz.h),
        fore: normColor(attr(el, 'foreColor')) || '#000000',
        back: normColor(attr(el, 'backColor')) || '#FFFFFF',
        transparent: attr(el, 'backStyle') === 'TRANSPARENT',
        caption: attr(el, 'caption') || '',
        checked: attr(el, 'value') === 'CHECKED',
        label: shown ? attr(shown, 'displayText') || '' : sel || (itemsEls[0] && localName(el) === 'listBox' ? attr(itemsEls[0], 'displayText') || '' : ''),
        text: kid(el, 'text')?.textContent || '',
        password: attr(el, 'passwordChar') || '',
        align: al === 'CENTER' ? 'center' : al === 'RIGHT' ? 'right' : 'left',
      },
      this.h.charPrs.get(attr(kid(el, 'formCharPr'), 'charPrIDRef') || '0'),
    );
  }

  /** 글상자 등 도형 → 글상자 노드 (크기·테두리·배경을 가진 상자 안의 문단) */
  convertShape(shape: Element, floating = false): JNode[] {
    const dt = kid(shape, 'drawText');
    const name = localName(shape);
    // 글이 없는 도형은 떠 있는 사각형·타원만 그린다 (흐름 안에서는 자리만 차지하므로 뺀다)
    if (!dt && !(floating && (name === 'rect' || name === 'ellipse'))) return [];
    const fill = kid(shape, 'fillBrush');
    const wb = kid(fill, 'winBrush');
    let bg = normColor(attr(wb, 'faceColor'));
    if (bg === '#FFFFFF' && !floating) bg = null;
    const sz = objSize(shape);
    const w = Math.round(hwpToPx(sz.w) * 1000) / 1000 || null;
    const h = Math.round(hwpToPx(sz.h) * 1000) / 1000 || null;
    const tm0 = kid(dt, 'textMargin');
    const innerW = w ? w - hwpToPx(numAttr(tm0, 'left', 283) + numAttr(tm0, 'right', 283)) : undefined;
    const ps = dt ? kids(kid(dt, 'subList'), 'p') : [];
    const content = this.convertParagraphs(ps, { inSub: true, width: innerW });
    const va = attr(kid(dt, 'subList'), 'vertAlign');
    const ls = kid(shape, 'lineShape');
    const lineStyle = attr(ls, 'style');
    const borderColor = ls && lineStyle !== 'NONE' && numAttr(ls, 'width', 1) > 0 ? normColor(attr(ls, 'color')) || '#000000' : null;
    // 선 굵기 단위는 HWPUNIT (33 ≈ 0.12mm). 화면에서 가는 선도 보이게 바닥값을 둔다
    const borderWidth = borderColor ? Math.max(0.75, Math.min(12, hwpToPx(numAttr(ls, 'width', 33)))) : null;
    const tm = kid(dt, 'textMargin');
    const padding = tm ? ['top', 'right', 'bottom', 'left'].map((k) => Math.round(hwpToPx(numAttr(tm, k, 283)) * 1000) / 1000) : null;
    let radius: string | null = null;
    if (name === 'ellipse') radius = '50%';
    else {
      const ratio = numAttr(shape, 'ratio', 0);
      if (ratio > 0 && w && h) radius = `${Math.round((Math.min(w, h) * Math.min(50, ratio)) / 100)}px`;
    }
    const ib = kid(fill, 'imgBrush');
    const bgImage = ib ? this.images.get(attr(kid(ib, 'img'), 'binaryItemIDRef') || '') || null : null;
    const grad = kid(fill, 'gradation');
    const bgGradient = grad ? gradientCss((attr(grad, 'type') || 'LINEAR').toUpperCase() as any, numAttr(grad, 'angle', 0), numAttr(grad, 'centerX', 50), numAttr(grad, 'centerY', 50), kids(grad, 'color').map((c) => attr(c, 'value') || ''), numAttr(grad, 'stepCenter', 50)) : null;
    const borderDash = borderColor && lineStyle && lineStyle !== 'SOLID' ? lineStyle : null;
    const attrs: Record<string, any> = { width: w, height: h, bg, bgImage, bgGradient, borderColor, borderWidth, borderDash, radius, padding };
    // 세로쓰기 글상자
    if (attr(kid(dt, 'subList'), 'textDirection') === 'VERTICAL') attrs.vertical = true;
    if (va === 'CENTER') attrs.valign = 'middle';
    else if (va === 'BOTTOM') attrs.valign = 'bottom';
    // 세로 맞춤은 떠 있는 개체까지 넣은 내용 높이로: 글 아래로 나온 개체만큼 아래 안 여백을 늘린다
    const over = attrs.valign ? floatOverhang(content) : 0;
    if (over > 0) attrs.padding = (padding || [4, 4, 4, 4]).map((v, i) => (i === 2 ? v + over : v));
    return [{ type: 'textBox', attrs, content: content.length ? content : [paragraph()] }];
  }

  convertContainer(c: Element): JNode[] {
    const out: JNode[] = [];
    for (const ch of kids(c)) {
      const name = localName(ch);
      if (name === 'pic') out.push(paragraph({ textAlign: 'center' }, [this.convertPic(ch)]));
      else if (name === 'container') out.push(...this.convertContainer(ch));
      else if (SHAPES.has(name)) out.push(...this.convertShape(ch));
    }
    return out;
  }

  /**
   * 칸(subList) 안 문단에 떠 있는 개체(글자처럼 취급하지 않고 문단 기준으로 놓인 것)의 아래 끝 가운데 가장 아래 (HWPUNIT, 칸 안쪽 위끝 기준).
   * 줄 정보가 없는 문단은 셈하지 않는다. 없으면 0
   */
  private cellObjectsBottom(sub: Element | null): number {
    let bottom = 0;
    /** 앞 문단이 끝난 자리 (HWPUNIT): 개체에 밀려 내려간 첫 줄의 문단 위끝 */
    let prevEnd = 0;
    for (const p of kids(sub, 'p')) {
      const segs = kids(kid(p, 'linesegarray'), 'lineseg');
      const seg = segs[0];
      if (!seg) continue;
      const pp = this.h.paraPrs.get(attr(p, 'paraPrIDRef') || '0') || DEFAULT_PARA;
      const v0 = numAttr(seg, 'vertpos', 0);
      // 문단 위끝: 첫 줄 자리에서 문단 위 간격을 뺀 곳 (간격은 pt 로 읽어 두었다)
      const top0 = v0 - Math.round(pp.spaceBefore * 100);
      const segEnd = numAttr(segs[segs.length - 1], 'vertpos', 0) + numAttr(segs[segs.length - 1], 'vertsize', 0) + numAttr(segs[segs.length - 1], 'spacing', 0);
      for (const run of kids(p, 'run'))
        for (const ob of kids(run)) {
          const name = localName(ob);
          if (name !== 'pic' && name !== 'container' && name !== 'ole' && name !== 'equation' && !SHAPES.has(name)) continue;
          const pos = kid(ob, 'pos');
          const sz = kid(ob, 'sz');
          if (!pos || !sz || attr(pos, 'treatAsChar') === '1' || attr(pos, 'vertRelTo') !== 'PARA') continue;
          let vo = numAttr(pos, 'vertOffset', 0);
          // 음수 오프셋이 부호 없는 수로 적힌 문서
          if (vo >= 2 ** 31) vo -= 2 ** 32;
          const om = kid(ob, 'outMargin');
          const raw = vo + numAttr(sz, 'height', 0) + (om ? mAttr(om, 'bottom', 0) : 0);
          // 자리를 차지하는 개체가 첫 줄을 아래로 밀었으면(첫 줄이 앞 문단 끝에서 개체 높이만큼 떨어져 있다) 문단 위끝은 앞 문단 끝이다
          // (밀린 줄 자리를 위끝으로 보면 개체 높이를 두 번 센다)
          const pushed = (attr(ob, 'textWrap') || '') === 'TOP_AND_BOTTOM' && v0 >= prevEnd + raw - 100;
          const b = (pushed ? prevEnd : top0) + raw;
          if (b > bottom && b < 2_000_000) bottom = b;
        }
      prevEnd = segEnd;
    }
    return bottom;
  }

  convertTable(tbl: Element): JNode {
    type Cell = { row: number; col: number; cs: number; rs: number; w: number; node: JNode };
    const cells: Cell[] = [];
    const rowCnt = numAttr(tbl, 'rowCnt', 0);
    const rowH: number[] = [];
    /** 여러 줄을 합친 칸: 첫 줄, 줄 수, 칸 높이(HWPUNIT). 낱칸이 없는 줄의 높이를 여기서 거꾸로 셈한다 */
    const spans: { row: number; rs: number; h: number; need: number }[] = [];
    /** 줄마다 낱칸 내용이 요구하는 높이(px, 위아래 안 여백 포함): 적힌 칸 높이보다 클 때만 */
    const rowNeed: number[] = [];
    /** 표의 기본 안 여백 [왼, 오른, 위, 아래] (HWPUNIT) */
    const inM0 = kid(tbl, 'inMargin');
    const tblMargin = inM0 ? ['left', 'right', 'top', 'bottom'].map((k) => mAttr(inM0, k, k === 'top' || k === 'bottom' ? 141 : 510)) : [510, 510, 141, 141];
    kids(tbl, 'tr').forEach((tr, ri) => {
      kids(tr, 'tc').forEach((tc, ci) => {
        const addr = kid(tc, 'cellAddr');
        const span = kid(tc, 'cellSpan');
        const sz = kid(tc, 'cellSz');
        const sub = kid(tc, 'subList');
        const row = addr ? numAttr(addr, 'rowAddr', ri) : ri;
        const col = addr ? numAttr(addr, 'colAddr', ci) : ci;
        const cs = Math.max(1, Math.min(512, numAttr(span, 'colSpan', 1)));
        const rs = Math.max(1, Math.min(4096, numAttr(span, 'rowSpan', 1)));
        const w = hwpToPx(numAttr(sz, 'width', 0));
        if (rs === 1) rowH[row] = Math.max(rowH[row] || 0, hwpToPx(numAttr(sz, 'height', 0) - CELL_VMARGIN_HWP));
        else spans.push({ row, rs, h: numAttr(sz, 'height', 0), need: 0 });
        const bf = this.h.borderFills.get(attr(tc, 'borderFillIDRef') || '');
        // 칸의 안 여백: '칸 여백 지정'(hasMargin)이 켜진 칸만 제 값을 쓰고, 아니면 표의 기본 안 여백을 쓴다
        const cmEl = kid(tc, 'cellMargin');
        const ownMargin = attr(tc, 'hasMargin') === '1' && !!cmEl;
        const cmv = ownMargin ? ['left', 'right', 'top', 'bottom'].map((k) => mAttr(cmEl, k, 0)) : tblMargin;
        let content = this.convertParagraphs(kids(sub, 'p'), { inSub: true, width: w - hwpToPx(cmv[0] + cmv[1]) });
        // '한 줄로 입력' 칸: 줄 정보가 없는 문단도 한 줄에 맞춘다
        if (attr(sub, 'lineWrap') === 'SQUEEZE') squeezeOneLine(content, w - hwpToPx(cmv[0] + cmv[1]));
        content = content.filter((n) => n.type !== 'pageBreak');
        if (!content.length) content = [paragraph()];
        // 적힌 칸 높이가 글(마지막 줄의 글자 높이까지)보다 작으면 한글은 칸 높이를 그 내용 높이로 늘린다 (마지막 줄 아래 간격·
        // 문단 아래 간격은 넣지 않는다: 한글이 적어 둔 표 높이와 맞는 셈). 여러 줄을 합친 칸은 모자란 만큼 합친 마지막 줄이 늘어난다
        // 칸 안에 떠 있는 개체(문단 기준)도 칸을 늘린다: 한글은 개체의 아래 끝(문단 위끝 + 세로 오프셋 + 높이 + 바깥 아래 여백)까지 칸에 넣는다
        // (글 앞으로·뒤로 놓은 것도. 한글이 적어 둔 표 높이와 맞는 셈). 문단 위끝 = 첫 줄 자리 - 문단 위 간격
        const objNeed = this.cellObjectsBottom(sub);
        const objPx = objNeed > 0 ? hwpToPx(objNeed + cmv[2] + cmv[3]) : 0;
        if (rs === 1 && objPx > 0) rowH[row] = Math.max(rowH[row] || 0, objPx - hwpToPx(CELL_VMARGIN_HWP));
        {
          // MS 워드 호환 문서의 위 맞춤 칸은 마지막 줄 간격·문단 아래 간격까지 든다 (한글 PDF 로 확인: hwpLayout 의 markCellTrail)
          const need = Math.max(markCellTrail(content, hwpToPx(numAttr(sz, 'height', 0)), hwpToPx(cmv[2] + cmv[3]), attr(sub, 'vertAlign') === 'TOP' && !!this.h.msWord), objPx > hwpToPx(numAttr(sz, 'height', 0)) + 1 ? objPx : 0);
          if (rs > 1 && need > 0) spans[spans.length - 1].need = need;
          // 낱칸의 내용 높이: 합친 칸이 덮은 줄의 실제 높이를 셈할 때 쓴다
          else if (rs === 1 && need > 0) rowNeed[row] = Math.max(rowNeed[row] || 0, need);
        }
        const va = attr(sub, 'vertAlign');
        // 세로쓰기 칸: 한글이 적어 둔 가로 줄 자리는 따르지 않는다 (브라우저가 세로로 배치)
        const vertical = attr(sub, 'textDirection') === 'VERTICAL';
        if (vertical) content = content.map(stripLayout);
        // 원본 보존형 저장: 칸의 원본 크기 (HWPUNIT)
        // (원본 테두리/배경 번호: 읽기 마무리에 그때의 칸 테두리/배경 열쇠를 더한다)
        const attrs: Record<string, any> = { colspan: cs, rowspan: rs, colwidth: null, hwpSz: [numAttr(sz, 'width', 0), numAttr(sz, 'height', 0)], hwpBf: [numAttr(tc, 'borderFillIDRef', 0)] };
        if (bf?.bg) attrs.backgroundColor = bf.bg;
        if (bf?.gradient) attrs.bgGradient = bf.gradient;
        const fillSrc = bf?.img ? this.images.get(bf.img.id) : null;
        if (fillSrc && bf?.img) attrs.bgImages = [{ src: fillSrc, fit: imgFillFit(bf.img.mode) }];
        if (bf && bf.noBorders.length) attrs.borderStyle = bf.noBorders.join(' ');
        if (bf?.diag) attrs.diag = bf.diag;
        if (bf?.css) attrs.borderCss = bf.css;
        if (va === 'TOP') attrs.verticalAlign = 'top';
        else if (va === 'BOTTOM') attrs.verticalAlign = 'bottom';
        if (vertical) attrs.vertical = true;
        // 칸 자체 여백, 또는 표의 기본 안 여백이 위·아래 0.5mm 가 아닐 때 (화면의 기본 위·아래 여백은 0.5mm)
        if (ownMargin || Math.abs(tblMargin[2] - 141) > 2 || Math.abs(tblMargin[3] - 141) > 2) attrs.margins = cmv.map((v) => Math.round(hwpToPx(v) * 100) / 100);
        // 제목 칸이고 표가 제목 줄을 되풀이하면 제목 칸으로 (쪽이 바뀌면 되풀이된다)
        const head = attr(tbl, 'repeatHeader') === '1' && attr(tc, 'header') === '1';
        cells.push({ row, col, cs, rs, w, node: { type: head ? 'tableHeader' : 'tableCell', attrs, content } });
      });
    });
    // 셀 영역(여러 칸에 걸친 테두리·대각선): 영역 전체를 가로지르는 대각선을 칸마다 제 몫만큼 그리고, 영역 안쪽 경계선은 없앤다
    for (const z of kids(kid(tbl, 'cellzoneList'), 'cellzone')) {
      const zbf = this.h.borderFills.get(attr(z, 'borderFillIDRef') || '');
      if (!zbf) continue;
      const r0 = numAttr(z, 'startRowAddr', 0);
      const r1 = numAttr(z, 'endRowAddr', r0);
      const c0 = numAttr(z, 'startColAddr', 0);
      const c1 = numAttr(z, 'endColAddr', c0);
      if (!zbf.diag) {
        applyZoneBorder(cells, { r0, r1, c0, c1 }, zbf);
        continue;
      }
      const inZ = cells.filter((c) => c.row >= r0 && c.row <= r1 && c.col >= c0 && c.col <= c1);
      if (!inZ.length || inZ.length > 400) continue;
      const rowHt = (r: number) => (rowH[r] ?? 16) + hwpToPx(CELL_VMARGIN_HWP);
      const span = (from: number, n: number) => { let t = 0; for (let r = from; r < from + n; r++) t += rowHt(r); return t; };
      const zoneH = span(r0, r1 - r0 + 1);
      const zoneW = Math.max(...[...new Set(inZ.map((c) => c.row))].map((r) => inZ.filter((c) => c.row === r).reduce((a, c) => a + c.w, 0)));
      for (const c of inZ) {
        const x = inZ.filter((k) => k.row === c.row && k.col < c.col).reduce((a, k) => a + k.w, 0);
        const y = span(r0, c.row - r0);
        const ch = span(c.row, c.rs);
        const pct = (v: number) => Math.round(v * 100) / 100;
        c.node.attrs!.diag = {
          ...zbf.diag,
          zw: pct((zoneW / Math.max(1, c.w)) * 100),
          zh: pct((zoneH / Math.max(1, ch)) * 100),
          px: zoneW - c.w > 0.5 ? pct((x / (zoneW - c.w)) * 100) : 0,
          py: zoneH - ch > 0.5 ? pct((y / (zoneH - ch)) * 100) : 0,
        };
        const hide = new Set(String(c.node.attrs!.borderStyle || '').split(' ').filter(Boolean));
        if (c.col > c0) hide.add('l');
        if (c.col + c.cs - 1 < c1) hide.add('r');
        if (c.row > r0) hide.add('t');
        if (c.row + c.rs - 1 < r1) hide.add('b');
        if (hide.size) c.node.attrs!.borderStyle = [...hide].join(' ');
      }
    }
    // 낱칸이 없는 줄(합친 칸으로만 덮인 줄): 합친 칸의 높이에서 아는 줄들의 높이를 빼 구한다 (모르는 줄이 하나 남을 때마다)
    for (let pass = 0; pass < spans.length + 1; pass++) {
      let found = false;
      for (const sp of spans) {
        const unknown: number[] = [];
        let known = 0;
        for (let r = sp.row; r < sp.row + sp.rs; r++) {
          if (rowH[r] == null) unknown.push(r);
          else known += rowH[r] + hwpToPx(CELL_VMARGIN_HWP);
        }
        if (unknown.length !== 1) continue;
        const h = hwpToPx(sp.h) - known;
        if (h > 0) {
          rowH[unknown[0]] = Math.max(0.1, h - hwpToPx(CELL_VMARGIN_HWP));
          found = true;
        }
      }
      if (!found) break;
    }
    // 합친 칸의 내용이 덮은 줄들의 높이보다 크면 한글은 합친 마지막 줄을 늘린다 (브라우저는 줄마다 나눠 늘려 다른 칸이 커진다).
    // 덮은 줄의 높이는 실제로 그려질 높이: 적힌 칸 높이와 그 줄 낱칸들의 내용 높이 가운데 큰 값
    // (적힌 높이만 더하면 모자람을 크게 셈해 줄이 너무 늘었다: 31줄 표가 한글보다 40px 넘게 길어 쪽을 넘었다)
    const vm = hwpToPx(CELL_VMARGIN_HWP);
    const eff = (r: number) => Math.max(rowH[r] + vm, rowNeed[r] || 0);
    for (const sp of spans) {
      if (!(sp.need > 0)) continue;
      let sum = 0;
      let all = true;
      for (let r = sp.row; r < sp.row + sp.rs; r++) {
        if (rowH[r] == null) all = false;
        else sum += eff(r);
      }
      const lastRow = sp.row + sp.rs - 1;
      if (all && sp.need > sum + 1) rowH[lastRow] = eff(lastRow) - vm + (sp.need - sum);
    }
    const t = assembleTable(cells, rowCnt, numAttr(tbl, 'colCnt', 0), hwpToPx(numAttr(kid(tbl, 'sz'), 'width', 0)), rowH);
    const rows = t.content!;
    const inM = kid(tbl, 'inMargin');
    const tAttrs: Record<string, any> = {};
    // 0.001px 까지 (원본 보존형 저장: 0.1px 로 자르면 HWPUNIT 로 되돌릴 때 어긋나 한글이 그 뒤를 다시 배치한다)
    if (inM) tAttrs.cellPadding = Math.round(hwpToPx((mAttr(inM, 'left', 510) + mAttr(inM, 'right', 510)) / 2) * 1000) / 1000;
    // 쪽 경계에서 나눔: 한글은 '나눔'을 CELL 로, '셀 단위로 나눔'(줄을 통째로 넘김)을 TABLE 로 적는다 (한글의 미리 보기 그림으로 확인)
    const pbk = (attr(tbl, 'pageBreak') || 'CELL').toUpperCase();
    if (pbk === 'TABLE') tAttrs.pageSplit = 'row';
    else if (pbk === 'NONE') tAttrs.pageSplit = 'none';
    const pos = kid(tbl, 'pos');
    if (attr(pos, 'treatAsChar') === '1') tAttrs.inline = true;
    const pb = attr(tbl, 'pageBreak');
    tAttrs.hwpSplit = pb === 'CELL' ? 'cell' : pb === 'NONE' ? 'none' : 'row';
    const outM = kid(tbl, 'outMargin');
    if (outM) tAttrs.outMargin = ['left', 'right', 'top', 'bottom'].map((k) => Math.round(hwpToPx(mAttr(outM, k, 283)) * 1000) / 1000);
    // 떠 있는 표(글자처럼 취급 아님)가 문단 기준으로 아래로 떨어져 있으면 그만큼 위 여백으로 (Kite 에는 떠 있는 개체가 없다)
    if (!tAttrs.inline && pos && attr(pos, 'vertRelTo') === 'PARA') {
      const vOff = hwpToPx(numAttr(pos, 'vertOffset', 0));
      if (vOff > 0.5) {
        const m = tAttrs.outMargin || [0, 0, 0, 0];
        tAttrs.outMargin = [m[0], m[1], Math.round((m[2] + vOff) * 1000) / 1000, m[3]];
        // 표가 이어지는 쪽에서는 이 오프셋이 들지 않는다 (쪽 나누기가 뺀다)
        tAttrs.hwpVOff = Math.round((tAttrs.outMargin[2] - m[2]) * 1000) / 1000;
      }
    }
    // 한글이 적어 둔 표 높이 (px, 쪽에 걸친 표는 첫 쪽 몫). 문서 노드에는 없는 값: 견주기 도구가 읽는다
    tAttrs.hwpH = Math.round(hwpToPx(numAttr(kid(tbl, 'sz'), 'height', 0)) * 100) / 100;
    // 원본 보존형 저장: 표의 원본 크기 (HWPUNIT)
    tAttrs.hwpSz = [numAttr(kid(tbl, 'sz'), 'width', 0), numAttr(kid(tbl, 'sz'), 'height', 0)];
    // 원본 보존형 저장: 표 자체의 테두리/배경 번호 (칸은 제 것을 쓴다)
    tAttrs.hwpBf = numAttr(tbl, 'borderFillIDRef', 0);
    const out: JNode = { type: 'table', attrs: tAttrs, content: rows };
    fitTableLines(out);
    return out;
  }
}

/**
 * 그림의 보정과 효과 (hc:img 의 밝기·대비·효과·투명도, hp:lineShape 의 선, hp:effects 의 그림자·네온·부드러운 가장자리·반사).
 * 쓸 것이 없으면 null
 */
function picLookOf(pic: Element, img: Element | null): PicLook | null {
  const look: PicLook = {};
  const b = numAttr(img, 'bright', 0);
  const c = numAttr(img, 'contrast', 0);
  if (b) look.bright = b;
  if (c) look.contrast = c;
  const eff = attr(img, 'effect') || 'REAL_PIC';
  if (eff === 'GRAY_SCALE') look.gray = 1;
  else if (eff === 'BLACK_WHITE') look.gray = 2;
  // 투명도: 0~1 이거나 0~255 로 적힌다
  const al = parseFloat(attr(img, 'alpha') || '0') || 0;
  if (al > 0) look.alpha = al > 1 ? al / 255 : al;
  const ls = kid(pic, 'lineShape');
  const lw = numAttr(ls, 'width', 0);
  const lst = attr(ls, 'style') || 'NONE';
  if (ls && lw > 0 && lst !== 'NONE') look.line = { w: Math.max(1, Math.round(hwpToPx(lw) * 100) / 100), c: normColor(attr(ls, 'color')) || '#000000', s: hwpxBorderStyle(lst) };
  const fx = kid(pic, 'effects');
  const colorOf = (el: Element | null): string => {
    const rgb = kid(kid(el, 'effectsColor'), 'rgb');
    if (!rgb) return '#000000';
    const h = (k: string) => Math.max(0, Math.min(255, numAttr(rgb, k, 0))).toString(16).padStart(2, '0');
    return ('#' + h('r') + h('g') + h('b')).toUpperCase();
  };
  const sh = kid(fx, 'shadow');
  if (sh && (attr(sh, 'style') || 'OUTSIDE') === 'OUTSIDE') {
    const d = hwpToPx(numAttr(sh, 'distance', 0));
    const dir = (numAttr(sh, 'direction', 0) * Math.PI) / 180;
    look.shadow = { x: Math.round(d * Math.cos(dir) * 100) / 100, y: Math.round(d * Math.sin(dir) * 100) / 100, blur: Math.round(hwpToPx(numAttr(sh, 'radius', 0)) * 100) / 100, c: colorOf(sh), a: 1 - Math.max(0, Math.min(1, parseFloat(attr(sh, 'alpha') || '0') || 0)) };
  }
  const gl = kid(fx, 'glow');
  if (gl) look.glow = { r: Math.round(hwpToPx(numAttr(gl, 'radius', 0)) * 100) / 100, c: colorOf(gl), a: 1 - Math.max(0, Math.min(1, parseFloat(attr(gl, 'alpha') || '0') || 0)) };
  const se = kid(fx, 'softEdge');
  if (se) look.soft = Math.round(hwpToPx(numAttr(se, 'radius', 0)) * 100) / 100;
  const rf = kid(fx, 'reflection');
  if (rf) {
    const a0 = parseFloat(attr(kid(rf, 'alpha'), 'start') || '0.5') || 0;
    const end = parseFloat(attr(kid(rf, 'pos'), 'end') || '0.5') || 0.5;
    look.reflect = { gap: Math.round(hwpToPx(numAttr(rf, 'distance', 0)) * 100) / 100, a: 1 - Math.max(0, Math.min(1, a0)), size: Math.max(0.05, Math.min(1, end)) };
  }
  return cleanLook(look);
}

/** 구역 정의(hp:secPr)의 편집 용지. 없으면 null (base 의 값을 기본으로) */
/** 쪽 나누기·단 나누기 (줄 정보를 갖지 않는 블록) */
const isBreak = (b: JNode) => b.type === 'pageBreak' || b.type === 'columnBreak';

/** 문단에 든 다단 정의 (hp:ctrl 의 hp:colPr) */
function findColPr(p: Element): Element | null {
  for (const run of kids(p, 'run'))
    for (const c of kids(run, 'ctrl')) {
      const cp = kid(c, 'colPr');
      if (cp) return cp;
    }
  return null;
}

/** 다단 정의 → 다단 값. 너비가 다른 단의 너비·간격은 본문 폭에 대한 비율(합 32768)이므로 본문 폭(mm)에 맞춘다 */
function columnsOfColPr(el: Element, bodyMm: number): Columns {
  const n = Math.max(1, Math.min(20, numAttr(el, 'colCount', 1)));
  if (n < 2) return { count: 1, gap: 0 };
  const out: Columns = { count: n, gap: round(hwpToMm(numAttr(el, 'sameGap', 0)), 2) };
  if (attr(el, 'sameSz') === '0') {
    const szs = kids(el, 'colSz');
    const ws = szs.map((x) => numAttr(x, 'width', 0));
    const gs = szs.map((x) => numAttr(x, 'gap', 0));
    const total = ws.reduce((a, b) => a + b, 0) + gs.slice(0, n - 1).reduce((a, b) => a + b, 0);
    if (szs.length === n && total > 0 && ws.every((w) => w > 0)) {
      const k = bodyMm / total;
      out.widths = ws.map((w) => round(w * k, 2));
      out.gaps = gs.map((g, i) => (i < n - 1 ? round(g * k, 2) : 0));
    }
  }
  const ln = kid(el, 'colLine');
  const type = (attr(ln, 'type') || 'NONE').toUpperCase();
  if (ln && type !== 'NONE') {
    const w = parseFloat(attr(ln, 'width') || '0.12') || 0.12;
    out.line = { w, c: normColor(attr(ln, 'color')) || '#000000', s: /DOUBLE|SLIM/.test(type) ? 'double' : /DASH/.test(type) ? 'dashed' : /DOT/.test(type) ? 'dotted' : 'solid' };
  }
  return out;
}

function pageOfSecPr(sec: Element, base: PageSetup): PageSetup | null {
  const pagePr = kid(sec, 'pagePr');
  if (!pagePr) return null;
  const m = kid(pagePr, 'margin');
  // 다단은 구역마다 따로 정한다 (구역의 첫 문단에 든 다단 정의)
  const pg: PageSetup = { ...base };
  delete pg.columns;
  pg.width = round(hwpToMm(numAttr(pagePr, 'width', 59528)), 1);
  pg.height = round(hwpToMm(numAttr(pagePr, 'height', 84188)), 1);
  pg.landscape = attr(pagePr, 'landscape') === 'NARROWLY';
  if (m) {
    pg.marginLeft = round(hwpToMm(numAttr(m, 'left', 8504)), 1);
    pg.marginRight = round(hwpToMm(numAttr(m, 'right', 8504)), 1);
    pg.marginTop = round(hwpToMm(numAttr(m, 'top', 5668)), 1);
    pg.marginBottom = round(hwpToMm(numAttr(m, 'bottom', 4252)), 1);
    pg.marginHeader = round(hwpToMm(numAttr(m, 'header', 4252)), 1);
    pg.marginFooter = round(hwpToMm(numAttr(m, 'footer', 4252)), 1);
    pg.gutter = round(hwpToMm(numAttr(m, 'gutter', 0)), 1);
  }
  return pg;
}

/**
 * 쪽 테두리/배경 값. 테두리/배경 정의(bf)의 선과 채우기에 위치 기준·간격·채울 영역을 더한다. 그릴 것이 없으면 null.
 * paperBasis: 문서에 '종이'(HWPX 의 PAPER, HWP 의 bit 0 = 1)로 적힌 것 — 한글은 이것을 본문 영역에서 바깥으로 잰다
 * (기본값인 5mm 가 본문에서 5mm 바깥에 그려진다: 한글의 미리 보기 그림으로 확인)
 */
export function pageBorderOf(
  bf: BorderFill | undefined,
  o: { paperBasis: boolean; offsetHwp: number[]; headerInside: boolean; footerInside: boolean; fillArea: string; image: string | null },
): PageBorder | null {
  if (!bf) return null;
  const sides: NonNullable<PageBorder['sides']> = {};
  const css = parseBorderCss(bf.css || '');
  for (const k of ['l', 'r', 't', 'b'] as const) {
    if (bf.noBorders.includes(k)) continue;
    const b = css[k];
    sides[k] = b ? { w: b.w, c: b.c, s: b.s } : { w: 0.12, c: '#000000', s: 'solid' };
  }
  const hasFill = !!(bf.bg || bf.gradient || o.image);
  if (!Object.keys(sides).length && !hasFill) return null;
  const out: PageBorder = { body: o.paperBasis, offset: o.offsetHwp.map((v) => round(hwpToMm(v), 2)) };
  if (Object.keys(sides).length) out.sides = sides;
  if (o.headerInside) out.headerInside = true;
  if (o.footerInside) out.footerInside = true;
  if (hasFill) {
    if (bf.bg) out.bg = bf.bg;
    if (bf.gradient) out.gradient = bf.gradient;
    if (o.image) {
      out.image = o.image;
      out.imageMode = bf.img?.mode || 'TOTAL';
    }
    out.fillArea = o.fillArea === 'BORDER' ? 'border' : o.fillArea === 'PAGE' ? 'page' : 'paper';
  }
  return out;
}

// ---------------- 패키지 ----------------
async function zipText(zip: JSZip, path: string): Promise<string | null> {
  let f = zip.file(path);
  if (!f) {
    const lower = path.toLowerCase();
    const name = Object.keys(zip.files).find((n) => n.toLowerCase() === lower);
    if (name) f = zip.file(name);
  }
  return f ? readZipEntry(f, 'string') : null;
}

export async function readHwpx(data: Uint8Array): Promise<LoadedDoc> {
  const zip = await JSZip.loadAsync(data);
  assertZipBudget(zip);
  const warnings: string[] = [];
  let hpfPath = 'Contents/content.hpf';
  const containerXml = await zipText(zip, 'META-INF/container.xml');
  if (containerXml) {
    const rf = descendants(parseXml(containerXml), 'rootfile').find((r) => /\.hpf$/i.test(attr(r, 'full-path') || ''));
    if (rf) hpfPath = attr(rf, 'full-path')!;
  }
  const hpfXml = await zipText(zip, hpfPath);
  const items = new Map<string, { href: string; type: string }>();
  const spine: string[] = [];
  const meta: DocMeta = {};
  if (hpfXml) {
    const hpf = parseXml(hpfXml);
    for (const it of descendants(hpf, 'item')) items.set(attr(it, 'id') || '', { href: attr(it, 'href') || '', type: attr(it, 'media-type') || '' });
    for (const ir of descendants(hpf, 'itemref')) spine.push(attr(ir, 'idref') || '');
    meta.title = descendant(hpf, 'title')?.textContent || undefined;
    for (const m of descendants(hpf, 'meta')) {
      const nm = attr(m, 'name');
      if (nm === 'creator') meta.author = m.textContent || undefined;
      else if (nm === 'subject') meta.subject = m.textContent || undefined;
      else if (nm === 'keyword') meta.keywords = m.textContent || undefined;
      else if (nm === 'CreatedDate') meta.created = m.textContent || undefined;
      else if (nm === 'ModifiedDate') meta.modified = m.textContent || undefined;
    }
  }
  const hpfDir = hpfPath.includes('/') ? hpfPath.slice(0, hpfPath.lastIndexOf('/') + 1) : '';
  const resolve = (href: string) => (zip.file(href) ? href : zip.file(hpfDir + href) ? hpfDir + href : href);

  // 그림
  const images = new Map<string, string>();
  for (const [id, it] of items) {
    const path = resolve(it.href);
    if (!/^BinData\//i.test(path) && !it.type.startsWith('image')) continue;
    const f = zip.file(path);
    if (!f) continue;
    const ext = path.split('.').pop() || '';
    const mime = it.type && it.type.startsWith('image/') && it.type !== 'image/jpg' ? it.type : mimeFromExt(ext);
    if (isBrowserImage(mime)) images.set(id, bytesToDataUrl(await readZipEntry(f, 'uint8array'), mime));
    else if (/^ole$/i.test(ext) || /ole/i.test(it.type || '')) {
      // OLE 개체: 개체가 그려 둔 모양(비트맵)을 꺼낸다. 못 꺼내면 자리 표시
      images.set(id, olePreview(await readZipEntry(f, 'uint8array')) || placeholderImage('OLE 개체'));
    } else if (isMetafileExt(ext)) {
      // 윈도 메타파일(WMF·EMF): 그려서 SVG 로
      images.set(id, metafileToSvg(await readZipEntry(f, 'uint8array')) || placeholderImage(`그림(${ext.toUpperCase()})`));
    } else images.set(id, placeholderImage(`그림(${ext.toUpperCase()})`));
  }

  // 헤더
  const headerItem = items.get('header') || [...items.values()].find((i) => /header\.xml$/i.test(i.href));
  const headerXml = await zipText(zip, headerItem ? resolve(headerItem.href) : 'Contents/header.xml');
  const header = headerXml
    ? parseHeader(parseXml(headerXml))
    : { fonts: new Map(), charPrs: new Map(), paraPrs: new Map(), borderFills: new Map(), numberings: new Map(), bullets: new Map(), styles: new Map() };

  // 구역
  let sectionPaths = spine
    .map((id) => items.get(id))
    .filter((i): i is { href: string; type: string } => !!i && /section\d+\.xml$/i.test(i.href))
    .map((i) => resolve(i.href));
  if (!sectionPaths.length) {
    sectionPaths = Object.keys(zip.files)
      .filter((n) => /Contents\/section\d+\.xml$/i.test(n))
      .sort((a, b) => parseInt(a.replace(/\D/g, ''), 10) - parseInt(b.replace(/\D/g, ''), 10));
  }
  const settings = defaultSettings();
  settings.hwpMetrics = true;
  // 쪽 번호는 '쪽 번호' 스타일의 글자 모양으로 찍힌다
  applyPageNumStyle(settings, [...header.styles.values()].filter((s) => s.name === '쪽 번호' || s.name === 'Page Number').map((s) => header.charPrs.get(s.charPr)).find(Boolean));
  // 차트 부분 (한글의 OOXML 차트)
  const charts = new Map<string, string>();
  for (const name of Object.keys(zip.files)) {
    if (!/^Chart\/[^/]+\.xml$/i.test(name)) continue;
    const xml = await zipText(zip, name);
    if (xml && xml.length < 8_000_000) charts.set(name, xml);
  }
  const conv = new HwpxConverter(header, images, settings, warnings, charts);
  const blocks: JNode[] = [];
  let firstSecPr: string | null = null;
  for (let i = 0; i < sectionPaths.length; i++) {
    const xml = await zipText(zip, sectionPaths[i]);
    if (!xml) continue;
    const sec = parseXml(xml).documentElement;
    // 원본 보존형 저장: 이 구역 파일의 이름공간 (본문 문단 원문을 남길 때 견준다)
    conv.rawNs = new Map(Array.from(sec.attributes).filter((a) => a.name.startsWith('xmlns:')).map((a) => [a.name.slice(6), a.value] as [string, string]));
    // 구역 나누기: 구역마다 용지가 다를 수 있으므로 쪽 나누기에 이 구역의 용지를 담는다
    const secPr = descendant(sec, 'secPr');
    const secPage = i > 0 && secPr ? pageOfSecPr(secPr, settings.page) : null;
    // 원본 보존형 저장: 그 구역의 원본 구역 정의 (원문 그대로. 읽기 마무리에 그때의 용지 열쇠를 더한다)
    const rawSec = i > 0 && secPage ? /<hp:secPr\b[\s\S]*?<\/hp:secPr>/.exec(xml)?.[0] : null;
    if (i > 0 && blocks.length) blocks.push(secPage ? { type: 'pageBreak', attrs: { sectionPage: secPage, ...(rawSec ? { hwpSec: [rawSec] } : {}) } } : { type: 'pageBreak' });
    conv.startSection(secPage, i > 0);
    // 원본 보존형 저장: 첫 구역 정의 (원문 그대로)
    if (i === 0) firstSecPr = /<hp:secPr\b[\s\S]*?<\/hp:secPr>/.exec(xml)?.[0] || null;
    pushAll(blocks, conv.convertParagraphs(kids(sec, 'p'), { inSub: false }));
  }
  while (blocks.length && blocks[0].type === 'pageBreak') blocks.shift();
  // 바탕쪽
  const masters: MasterPage[] = [];
  const masterPaths = [...items.values()].filter((i) => /masterpage\d*\.xml$/i.test(i.href)).map((i) => resolve(i.href));
  for (const n of Object.keys(zip.files)) if (/Contents\/masterpage\d*\.xml$/i.test(n) && !masterPaths.includes(n)) masterPaths.push(n);
  for (const path of masterPaths.slice(0, 8)) {
    try {
      const xml = await zipText(zip, path);
      const mp = xml ? conv.masterPage(parseXml(xml).documentElement) : null;
      if (mp) masters.push(mp);
    } catch {
      /* 바탕쪽을 읽지 못해도 본문은 연다 */
    }
  }
  if (masters.length) settings.masterPages = masters;
  // 줄 정보가 형식뿐인 문서(한글이 배치하지 않은 파일)는 그 값을 따르지 않고 자연 배치로 흐르게 한다
  const content = docNode(conv.segStats.fake ? coverFakeLeads(blocks.map((b) => wrapFromHw(dropHwpLayout(b), bodyPxOf(settings.page)))) : conv.segStats.none ? blocks.map((b) => wrapFromHw(b, bodyPxOf(settings.page))) : blocks);
  // 원본 보존형 저장 (formats/hwpBase.ts): 원본 머리부·첫 구역 정의와 그때의 쪽 설정 열쇠, 문단마다 그때의 문단 모양 열쇠
  if (headerXml) {
    const bins = Object.fromEntries([...images].map(([id, src]) => [id, digest(src)]));
    const ver = await zipText(zip, 'version.xml');
    const appSet = await zipText(zip, 'settings.xml');
    settings.hwpBase = {
      fmt: 'hwpx',
      header: headerXml,
      ...(firstSecPr ? { secPr: firstSecPr } : {}),
      key: baseKey(settings),
      ...(images.size ? { bins } : {}),
      hf: hfKey(settings),
      hfGroups: conv.rawHf,
      ...(ver && ver.length < 4000 && /<hv:HCFVersion\b[^<>]*\/>/.test(ver) ? { ver } : {}),
      ...(appSet && appSet.length < 20000 && /<ha:HWPApplicationSetting\b/.test(appSet) ? { appSet } : {}),
    };
    attachSnaps(content.content);
  }
  return { content, settings, meta, warnings: dedupe(warnings) };
}

/** 쪽 번호의 글자 모양을 설정에 담는다 */
export function applyPageNumStyle(settings: DocSettings, cp: CharPr | undefined) {
  if (!cp) return;
  const pn = settings.pageNumber;
  if (cp.fontFamily) pn.fontFamily = cp.fontFamily;
  if (cp.fontSize) pn.fontSize = cp.fontSize;
  if (cp.bold) pn.bold = true;
  if (cp.italic) pn.italic = true;
  if (cp.color && cp.color !== '#000000') pn.color = cp.color;
}

function dedupe(a: string[]) {
  return [...new Set(a)].slice(0, 20);
}


/** 양식 개체 하나 (HWPX 요소·HWP 양식 레코드에서 읽은 값) */
export interface FormDesc {
  kind: 'btn' | 'checkBtn' | 'radioBtn' | 'comboBox' | 'edit' | 'listBox';
  /** 크기 (px) */
  w: number;
  h: number;
  fore: string;
  back: string;
  /** 배경 없음 (선택 상자·라디오 단추) */
  transparent: boolean;
  /** 단추·선택 상자의 글 */
  caption: string;
  checked: boolean;
  /** 콤보 상자·목록 상자에 보이는 항목 */
  label: string;
  /** 입력 상자의 글 */
  text: string;
  password: string;
  align: 'left' | 'center' | 'right';
}

/**
 * 양식 개체(명령 단추·선택 상자·라디오 단추·콤보 상자·입력 상자·목록 상자) → 한글(윈도 기본 모양)처럼 그린 도형.
 * 단추는 볼록한 입체 테두리, 입력 칸은 오목한 테두리, 선택 상자·라디오 단추는 왼쪽의 작은 네모·동그라미와 글.
 * 글은 양식 글자 모양(cp)과 글자색(fore)으로
 */
export function formShape(f: FormDesc, cp: CharPr | undefined): JNode | null {
  {
    const name = f.kind;
    const w = r2(f.w);
    const h = r2(f.h);
    if (!(w > 2) || !(h > 2) || w > 4000 || h > 4000) return null;
    const fore = f.fore;
    const back = f.back;
    const at = (x: number, y: number): Mat => [1, 0, 0, 1, r2(x), r2(y)];
    const items: ShapeItem[] = [];
    const rect = (x: number, y: number, rw: number, rh: number, fc: string | null, sc: string | null = null) => items.push({ k: 'rect', m: at(x, y), w: rw, h: rh, fc, sc, ...(sc ? { sw: 1 } : {}) });
    const line = (pts: number[], sc: string) => items.push({ k: 'poly', m: at(0, 0), w, h, p: pts.map(r2), sc, sw: 1, fc: null });
    /** 입체 테두리: 볼록(raised)이면 위·왼쪽이 밝고 아래·오른쪽이 어둡다 */
    const bevel = (x: number, y: number, bw: number, bh: number, raised: boolean) => {
      const lt = raised ? '#FFFFFF' : '#808080';
      const rb = raised ? '#808080' : '#FFFFFF';
      line([x + 0.5, y + bh - 0.5, x + 0.5, y + 0.5, x + bw - 0.5, y + 0.5], lt);
      line([x + 0.5, y + bh - 0.5, x + bw - 0.5, y + bh - 0.5, x + bw - 0.5, y + 0.5], rb);
    };
    const text = (t: string, x: number, align: 'left' | 'center' | 'right') => {
      if (!t) return;
      const marks = charMarks(cp).filter((m) => m.type !== 'highlight');
      const ts = marks.find((m) => m.type === 'textStyle');
      if (ts) ts.attrs = { ...ts.attrs, color: fore };
      else marks.push({ type: 'textStyle', attrs: { color: fore } });
      const tn = textNode(t, marks);
      if (!tn) return;
      items.push({ k: 'text', m: at(x, 0), w: Math.max(1, w - x), h, content: [paragraph({ textAlign: align, lineHeight: '1' }, [tn])], pad: [0, 2, 0, 2], va: 'middle' });
    };
    const checked = f.checked;
    // 단추·선택 상자의 글은 윈도 컨트롤 글: '&&' 는 '&' 하나, 홀로 쓴 '&' 는 단축키 표시라 보이지 않는다
    const caption = f.caption.replace(/&(&?)/g, '$1');
    if (name === 'btn') {
      rect(0, 0, w, h, back);
      bevel(0, 0, w, h, true);
      text(caption, 0, 'center');
    } else if (name === 'checkBtn' || name === 'radioBtn') {
      if (!f.transparent && back !== '#FFFFFF') rect(0, 0, w, h, back);
      const bs = Math.min(13, h - 2);
      const by = (h - bs) / 2;
      if (name === 'checkBtn') {
        rect(1, by, bs, bs, '#FFFFFF', '#333333');
        if (checked) line([3.5, by + bs * 0.5, 1 + bs * 0.42, by + bs - 3, bs - 1, by + 3], '#000000');
      } else {
        items.push({ k: 'ellipse', m: at(1, by), w: bs, h: bs, fc: '#FFFFFF', sc: '#808080', sw: 1 });
        if (checked) items.push({ k: 'ellipse', m: at(1 + bs * 0.32, by + bs * 0.32), w: bs * 0.36, h: bs * 0.36, fc: '#000000', sc: null });
      }
      text(caption, bs + 3, 'left');
    } else if (name === 'comboBox' || name === 'listBox') {
      rect(0, 0, w, h, back);
      bevel(0, 0, w, h, false);
      const label = f.label;
      if (name === 'comboBox') {
        // 내림 단추: 오른쪽 끝의 볼록한 단추와 검은 세모
        const bw = Math.min(w / 3, h * 1.25);
        const bx = w - bw - 1;
        rect(bx, 1, bw, h - 2, '#F0F0F0');
        bevel(bx, 1, bw, h - 2, true);
        const cx = bx + bw / 2;
        const cy = h / 2;
        items.push({ k: 'poly', m: at(0, 0), w, h, p: [cx - 3.5, cy - 2, cx + 3.5, cy - 2, cx, cy + 2].map(r2), z: true, fc: '#000000', sc: null });
        const t0 = items.length;
        text(label, 0, 'left');
        if (items.length > t0) items[items.length - 1].w = Math.max(1, bx);
      } else text(label, 0, 'left');
    } else if (name === 'edit') {
      rect(0, 0, w, h, back);
      bevel(0, 0, w, h, false);
      const raw = f.text;
      const pw = f.password;
      text(pw && raw ? pw.charAt(0).repeat(Array.from(raw).length) : raw, 0, f.align);
    }
    if (!items.length) return null;
    return { type: 'shape', attrs: { width: w, height: h, d: { items } } };
  }
}
