import { Extension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { DEFAULT_FONT, DEFAULT_FONT_SIZE, FIXED_SPACE, hwpToPx } from '../../formats/common';
import { CELL_VMARGIN_HWP } from '../../formats/hwp/reader';
import { fontMissing, fontStack, fontWeightFallback, isFamilyBoldFace } from '../../fonts';
import { hftCharEm, isHftFont } from '../../hftWidths';
import { decorationSet } from '../decoSet';

/**
 * 한글(HWP)과 같은 글자 폭.
 *
 * 한글은 글자마다 '글꼴의 글자 폭 × 장평 × (1 + 자간)' 만큼 나아간다 (자간·장평 모두 그 글자 폭에 대한 비율).
 * 빈칸은 글꼴과 상관없이 글자 크기의 절반 폭이다. 브라우저의 letter-spacing 은 글자 크기 기준으로 더하는
 * 값이고 장평(font-stretch)은 한글 글꼴에 폭 변형이 없어 먹지 않으므로, 그대로 두면 줄 바꿈 위치가 달라져
 * 쪽이 넘친다. 글자 묶음(텍스트 노드)마다 한글 방식의 폭을 캔버스로 재서, 브라우저 폭과의 차이를
 * 글자 수로 나눈 letter-spacing 을 덧씌운다.
 *
 * HWP/HWPX 에서 연 문서에만 켠다 (DocSettings.hwpMetrics → storage.enabled).
 */
export const hwpMetricsKey = new PluginKey<HState>('hwpMetrics');

interface HState {
  decos: DecorationSet;
  /** 조합(IME) 중에 미룬 범위 */
  pending: [number, number] | null;
}

const PT2PX = 96 / 72;
/** 한글 칸의 위+아래 안 여백 (HWP 리더가 줄 높이에서 뺀 값) */
const CELL_VMARGIN_PX = hwpToPx(CELL_VMARGIN_HWP);
let ctx: CanvasRenderingContext2D | null | undefined;
const widthCache = new Map<string, number>();

/** 폭을 재는 캔버스. 한글은 글자 쌍의 간격을 조정(커닝)하지 않으므로 끈다 (화면도 editor.css 에서 끈다) */
function measureCtx(): CanvasRenderingContext2D | null {
  if (ctx === undefined) {
    ctx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
    if (ctx) (ctx as any).fontKerning = 'none';
  }
  return ctx;
}

function measure(font: string, text: string): number | null {
  const ctx = measureCtx();
  if (!ctx) return null;
  if (ctx.font !== font) ctx.font = font;
  return ctx.measureText(text).width;
}

const boxCache = new Map<string, { a: number; d: number } | null>();
/** 글꼴의 글자 상자: 기준선 위(a)·아래(d) 높이(px) */
function fontBox(font: string): { a: number; d: number } | null {
  let b = boxCache.get(font);
  if (b !== undefined) return b;
  b = null;
  const ctx = measureCtx();
  if (ctx) {
    if (ctx.font !== font) ctx.font = font;
    const m = ctx.measureText('한');
    if (m.fontBoundingBoxAscent > 0) b = { a: m.fontBoundingBoxAscent, d: m.fontBoundingBoxDescent };
  }
  boxCache.set(font, b);
  return b;
}

function spaceWidth(font: string): number | null {
  let w = widthCache.get(font);
  if (w == null) {
    const m = measure(font, ' ');
    if (m == null) return null;
    widthCache.set(font, (w = m));
  }
  return w;
}

type Lang = 'base' | 'en' | 'hanja' | 'sym';

/**
 * 한글이 글자 모양의 어느 언어 글꼴로 그리는 글자인가 (빈칸은 null: 앞 글자를 따른다).
 * 언어 칸마다 다른 글꼴을 준 문서를 한글에서 PDF 로 내어 확인한 것:
 * 영문 = 라틴 문자(기본 라틴·라틴-1·확장·음성 기호, 숫자·문장 부호 포함)와 둥근따옴표(‘ ’ ‚ “ ” „),
 * 한자 = CJK 한자, 기호 = 그 밖의 부호·기호(… – ※ △ ｢ ∼ ① ㎡ 등)와 그리스·키릴 문자·ˇ ˚ 같은 꾸밈 부호.
 * 한글 자모는 한글 글꼴(base). 일어 가나는 일어 글꼴이지만 문서에는 보통 한글 글꼴과 같으므로 base 로 둔다.
 */
function langOf(cp: number): Lang | null {
  if (cp === 0x20 || cp === 0xa0 || cp === FIXED_SPACE) return null;
  if (cp < 0x2b0 || (cp >= 0x2018 && cp <= 0x201f)) return 'en';
  if ((cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x3130 && cp <= 0x318f) || (cp >= 0xa960 && cp <= 0xa97f) || (cp >= 0xd7b0 && cp <= 0xd7ff)) return 'base';
  if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0xf900 && cp <= 0xfaff) || cp >= 0x20000) return 'hanja';
  // 붙는 꾸밈 부호는 앞 글자를 따른다
  if (cp >= 0x300 && cp <= 0x36f) return null;
  // 꾸밈 부호·그리스·키릴 문자는 기호 글꼴
  if (cp < 0x530) return 'sym';
  // 그 밖의 문자(히브리·아랍·타이 등)와 일어 가나는 한글 글꼴로
  if (cp < 0x2000 || (cp >= 0x3040 && cp <= 0x30ff)) return 'base';
  return 'sym';
}

/** 글자 조각 하나: 한글 방식의 폭(px)과 그 폭을 내는 letter-spacing·word-spacing */
interface Piece {
  from: number;
  to: number;
  ls: number;
  ws: number;
  /** 빈칸이 아닌 글자 수, 빈칸 수 */
  n: number;
  spaces: number;
  width: number;
  /** 바탕 글꼴과 다른 언어 글꼴 (font-family 를 입힌다) */
  font: string | null;
  /** 빈칸 하나의 한글 폭(px) */
  sw?: number;
  /** 자간을 걸기 전 빈칸 하나의 한글 폭(px): 공백 최소값으로 줄일 수 있는 양은 이 폭의 비율이다 */
  sw0?: number;
  /** 글자 하나 뒤에 붙는 한글 자간(px, 평균). 줄 끝 글자의 자간은 줄 폭에 들지 않는다 */
  tail?: number;
  /** 줄 첫머리 빈칸: 한글은 양쪽 정렬로 늘리지도, 넘칠 때 좁히지도 않는다 */
  lead?: boolean;
  /** 줄 끝 빈칸: 폭 0 으로 (한글은 줄 끝 빈칸을 줄 폭에 넣지 않는다) */
  hang?: boolean;
  /** 밑줄·취소선이 그어진 글 (줄 끝 빈칸이어도 선이 보인다: 줄에 남는 자리만큼은 폭을 지킨다) */
  deco?: boolean;
  /** 줄 끝 빈칸 가운데 지키는 폭(px) */
  keep?: number;
  /** 줄 바꿈을 Kite 가 하는 문단의 첫머리 빈칸: 양쪽 정렬로 늘어나지 않게 통짜 상자(inline-block)로 둔다 */
  solid?: boolean;
  /** 문단 머리(글머리표·문단 번호): width 폭의 상자에 놓는다. sb 는 머리 글자 뒤 빈칸의 폭(상자 안에서 없앤다) */
  head?: { align: string; auto: boolean; sb: number };
}

/** 한컴 전용(HFT) 글꼴을 굵게 했을 때 글자마다 늘어나는 폭 (em) */
const HFT_BOLD_EM = 0.05;

/**
 * 한글이 글자 폭을 잡는 단위: 1/25pt (HWPUNIT 4). 폭은 늘 이 단위의 정수다 (한글로 견본을 만들어 PDF 로 잰 것):
 * - 글자: 글자 크기를 이 단위로 내림한 값(em; 10.5pt → 262)에 글꼴의 글자 폭(em 비율)을 곱해 반올림한다.
 *   KoPub바탕체 Light(한글 글자 0.936em): 9pt 211, 10pt 234, 10.5pt 245(= 9.80pt — 그대로 곱하면 9.83), 11pt 257, 12pt 281,
 *   13pt 304, 16pt 374, 20pt 468. 'a'(0.558em): 9pt 126, 10.5pt 146, 12pt 167. 맑은 고딕(1em) 10.5pt 262(= 10.48pt)
 * - 장평: 그 폭 × 장평을 내림한다 (KoPub돋움체 Medium 20pt: 가 436 → 80% 348, '1' 282 → 225)
 * - 자간: 그 폭 × 자간을 반올림(0.5 는 0 에서 먼 쪽)해 더한다 (가 245: -2% 240, -5% 233, -10% 220; 436: -10% 392, +20% 523;
 *   장평 80% 의 '1' 225: -10% → 202)
 * - 빈칸: 글자 크기(내림하지 않은 값) × 장평 ÷ 2 를 내림하고 자간을 같은 식으로 더한다
 *   (10.5pt 131, 11pt 137, 10.5pt 장평 90% 118; 131: 자간 -2% 128, -5% 124, -10% 118; 10pt 125: -5% 119)
 * 한 줄(한글 40자쯤)에 1~2px 이 달라, 맞추지 않으면 줄 끝에 들어가는 글자 수가 한글과 달라진다
 */
const HWP_W_UNIT_PX = PT2PX / 25;
/** 글자·빈칸의 바탕 폭(단위)에 장평(%)과 자간(%)을 건 폭(단위) */
function hwpUnits(w0: number, ratio: number, spacing: number): number {
  const w1 = Math.floor((w0 * ratio) / 100 + 1e-9);
  const d = (w1 * spacing) / 100;
  return w1 + Math.sign(d) * Math.floor(Math.abs(d) + 0.5 + 1e-9);
}
/** 글꼴의 글자 폭(em 비율)을 재는 크기(px) */
const REF_PX = 200;
const emCache = new Map<string, number>();
/** 글꼴(REF_PX 크기의 canvas 글꼴)에서 글자 하나의 폭 (em 비율) */
function glyphEm(font: string, ch: string): number | null {
  const key = font + '\n' + ch;
  let w = emCache.get(key);
  if (w == null) {
    const m = measure(font, ch);
    if (m == null) return null;
    emCache.set(key, (w = m / REF_PX));
  }
  return w;
}

/**
 * 한 텍스트 노드의 폭 보정: 언어별 글꼴이 다른 곳과 cuts(문서 위치)에서 나눈 조각마다 한글 폭과 letter-spacing.
 * 폭을 잴 수 없는 글자 묶음(탭·위첨자 등)이면 null
 */
function piecesFor(node: PMNode, pos: number, parent: PMNode, cuts: number[]): Piece[] | null {
  const text = node.text || '';
  if (!text || text.includes('\t')) return null;
  let ts: Record<string, any> | null = null;
  let bold = false;
  let italic = false;
  let head: Record<string, any> | null = null;
  for (const m of node.marks) {
    const n = m.type.name;
    if (n === 'textStyle') ts = m.attrs;
    else if (n === 'bold') bold = true;
    else if (n === 'italic') italic = true;
    else if (n === 'paraHead') head = m.attrs;
    else if (n === 'superscript' || n === 'subscript' || n === 'tab' || n === 'compose') return null;
  }
  // 제목 문단처럼 글자 크기를 문단 모양이 정하는 경우는 잴 수 없으므로 건드리지 않는다
  const sizePt = +(ts?.fontSize || parent.attrs?.fontSize || (parent.type.name === 'heading' ? 0 : DEFAULT_FONT_SIZE));
  if (!(sizePt > 0)) return null;
  const family = String(ts?.fontFamily || DEFAULT_FONT);
  const lf: Record<string, string> = ts?.langFonts && typeof ts.langFonts === 'object' ? ts.langFonts : {};
  const ratio = Math.max(50, Math.min(200, +(ts?.fontWidth || 100)));
  const spacing = Math.max(-50, Math.min(50, +(ts?.letterSpacing || 0)));
  const f = (ratio / 100) * (1 + spacing / 100);
  const sizePx = sizePt * PT2PX;
  // 한글이 글자 폭을 잡는 단위(1/25pt)로 내림한 글자 크기, 그 단위로 잡은 빈칸의 폭(px)
  const emSize = Math.floor(sizePt * 25 + 1e-9);
  const spw0 = emSize > 0 ? Math.floor((sizePt * 25 * ratio) / 200 + 1e-9) * HWP_W_UNIT_PX : (ratio / 100) * (sizePx / 2);
  const spw = emSize > 0 ? hwpUnits(Math.floor((sizePt * 25 * ratio) / 200 + 1e-9), 100, spacing) * HWP_W_UNIT_PX : f * (sizePx / 2);

  // 문단 머리(글머리표·문단 번호): 한글은 '머리 글자의 폭 + 너비 조정 + 본문과의 거리' 폭의 상자에 머리를 놓는다.
  // 머리 글자의 폭은 영문·숫자·문장 부호는 글꼴의 폭, 그 밖의 글자(기호·한글)는 전각이다 (한글 PDF 로 잰 값:
  // 10pt '•' 머리의 폭 15pt = 전각 10 + 거리 50%, 12pt '-' 머리의 폭 12pt = 반각 6 + 거리 50%). 자간은 들지 않는다
  if (head) {
    const body = text.replace(/[ \u00a0]+$/, '');
    const enFont = typeof lf.en === 'string' ? lf.en : family;
    const font = `${italic ? 'italic ' : ''}normal ${sizePx}px ${fontStack(enFont, { canvas: true })}`;
    let ascii = '';
    let wide = 0;
    for (const ch of body) {
      if (ch.codePointAt(0)! < 0x80) ascii += ch;
      else wide++;
    }
    // 영문 글꼴이 HFT 면 한글에서 잰 폭으로 (없는 글자만 잰다)
    let aw: number | null = 0;
    let measured = ascii;
    if (ascii && isHftFont(enFont)) {
      measured = '';
      for (const ch of ascii) {
        const em = hftCharEm(enFont, ch.codePointAt(0)!, 'en');
        if (em != null) aw += em * sizePx;
        else measured += ch;
      }
    }
    if (measured) {
      const m = measure(font, measured);
      aw = m == null ? null : aw + m;
    }
    const sb = spaceWidth(`${italic ? 'italic ' : ''}${bold ? 'bold' : 'normal'} ${sizePx}px ${fontStack(family, { canvas: true })}`);
    if (aw == null || sb == null) return null;
    const gap = head.gap != null && Number.isFinite(+head.gap) ? +head.gap : (sizePx * (Number.isFinite(+head.pct) && head.pct != null ? +head.pct : 50)) / 100;
    const w = Math.max(0, (ratio / 100) * (aw + wide * sizePx) + (+head.adj || 0) + gap);
    return [{ from: pos, to: pos + text.length, ls: 0, ws: 0, n: 0, spaces: 0, width: w, font: null, head: { align: head.align === 'center' || head.align === 'right' ? head.align : 'left', auto: !!head.auto, sb } }];
  }

  // 글꼴이 같은 글자끼리 조각으로 (빈칸은 앞 조각에 붙인다). cuts 에서는 늘 끊는다
  // lat: 한컴 전용(HFT) 글꼴의 영문·숫자·문장 부호 — 대신 그리는 글꼴과 폭이 달라 한글의 폭(hftCharEm)으로 맞추는데,
  // 그 차이가 같은 글꼴의 한글 글자에까지 퍼지지 않도록 따로 끊는다
  // wide: 한글·한자(글꼴 안에서 폭이 모두 같은 글자)와 나머지(영문·숫자·부호: 글자마다 폭이 다르다)도 따로 끊는다 —
  // 장평·자간이 걸렸거나 대체 글꼴로 그릴 때. 한글은 글자마다 그 폭에 비례해 줄이고 늘이는데(자간 -5%: 한글 글자
  // 9.83 → 9.34pt, 'l' 3.04 → 2.88pt) letter-spacing 은 조각의 글자마다 같은 값이라, 한데 두면 조각의 폭은 맞아도
  // 줄마다 한글·영문이 섞인 정도에 따라 줄 폭이 달라져 줄 바꿈 자리가 어긋난다
  const segs: { from: number; to: number; font: string; lat: boolean; wide: boolean }[] = [];
  const cutSet = new Set(cuts.map((c) => c - pos));
  const scaled = Math.abs(f - 1) > 1e-6;
  let i = 0;
  for (const ch of text) {
    const lang = langOf(ch.codePointAt(0)!);
    const font = lang && lang !== 'base' && typeof lf[lang] === 'string' ? lf[lang] : lang ? family : null;
    const lat = font != null && lang === 'en' && isHftFont(font);
    const wide = (lang === 'base' || lang === 'hanja') && (scaled || (font != null && fontMissing(font)));
    const last = segs[segs.length - 1];
    if (last && !cutSet.has(i) && (font == null || (font === last.font && lat === last.lat && wide === last.wide))) last.to = i + ch.length;
    else segs.push({ from: i, to: i + ch.length, font: font ?? last?.font ?? family, lat: font != null ? lat : !!last?.lat, wide: font != null ? wide : !!last?.wide });
    i += ch.length;
  }
  const out: Piece[] = [];
  for (const s of segs) {
    const part = text.slice(s.from, s.to);
    const other = s.font !== family;
    const weight = bold ? 'bold' : fontWeightFallback(s.font) || 'normal';
    const stack = fontStack(s.font, { canvas: true });
    const canvasFont = `${italic ? 'italic ' : ''}${weight} ${sizePx}px ${stack}`;
    // 한글은 굵게 해도 글자 폭이 그대로다 (굵은 글꼴이 따로 있어도 보통 글꼴의 폭). 목표 폭은 보통 굵기로 잰다
    // ('KoPub돋움체 Bold' 처럼 굵은 꼴 자체가 문서의 글꼴이면 그 꼴의 폭이 목표다: isFamilyBoldFace)
    const plainFont = weight === 'normal' || isFamilyBoldFace(s.font) ? canvasFont : `${italic ? 'italic ' : ''}normal ${sizePx}px ${stack}`;
    // 빈칸과 나머지 글자를 따로 맞춘다: 글자는 letter-spacing, 빈칸은 word-spacing 으로
    // (한데 섞어 나누면 줄 끝 글자가 뒤 빈칸 몫까지 떠안아 줄 바꿈 자리가 달라진다)
    const glyphs = part.replace(/[  ]/g, '');
    const spaces = part.length - glyphs.length;
    const n = Array.from(glyphs).length;
    let ls = 0;
    let ws = 0;
    // 문서의 글꼴이 이 컴퓨터에 없으면 대체 글꼴로 그려진다. 한글·한자는 한글 글꼴이라면 어느 것이든 글자 크기와
    // 같은 폭(전각)이므로, 대체 글꼴의 폭(예: Apple SD Gothic Neo 는 0.865em)이 아니라 1em 을 목표 폭으로 삼아야
    // 한글과 같은 자리에서 줄이 바뀐다. 영문·숫자·기호는 글꼴마다 달라 대체 글꼴의 폭을 그대로 쓴다
    // (한 조각에 한글과 영문이 섞일 수 있으므로 — 영문 글꼴이 따로 없으면 같은 글꼴 — 글자마다 가른다)
    // HFT 글꼴: 한글에서 잰 폭이 있는 글자(영문·숫자·문장 부호, 몇몇 기호)는 그 폭으로 — fixed 는 그 합(px), free 는 재서 정할 나머지
    let fixed = 0;
    let free = glyphs;
    const hft = isHftFont(s.font);
    // HCI 글꼴(영문 전용 HFT)은 굵은·기울인 글자가 따로 있고, 그 폭은 대신 그리는 글꼴(Book Antiqua·Arial·Times New Roman)의
    // 굵은·기울인 글자와 같다 (한글 PDF 로 잰 값: HCI Hollyhock 굵게 '"' +0.12em = Arial Bold). 그때는 표 대신 그 글꼴로 잰다
    const styled = hft && /^\s*HCI /i.test(s.font) && (bold || italic);
    if (hft && !styled) {
      free = '';
      for (const ch of glyphs) {
        const cp = ch.codePointAt(0)!;
        const l = langOf(cp);
        const em = l === 'en' || l === 'sym' ? hftCharEm(s.font, cp, l) : null;
        if (em != null) fixed += em * sizePx;
        else free += ch;
      }
      // 한글·영문을 함께 가진 HFT 글꼴(한양·신명·# 계열, 명조·고딕 등)은 굵게 하면 글자마다 폭이 글자 크기의 5% 늘어난다
      // (TTF 는 그대로). 빈칸은 늘지 않는다. 한글 PDF 로 잰 값: 한양신명조 12pt '가' 11.99 → 굵게 12.59, 15pt 굵게 15.75,
      // 'a' 6.12 → 6.72. 장평·자간은 늘어난 폭에 곱해진다 (16pt 장평 90% 자간 -10% 굵게: 16.8 × 0.81 = 13.6)
      if (bold) fixed += HFT_BOLD_EM * sizePx * n;
    }
    const missing = fontMissing(s.font);
    let cjk = 0;
    let rest = '';
    if (missing) {
      for (const ch of free) {
        const l = langOf(ch.codePointAt(0)!);
        if (l === 'base' || l === 'hanja') cjk++;
        else rest += ch;
      }
    }
    let gw = 0;
    if (n) {
      const wb = measure(canvasFont, glyphs);
      const goal = styled ? canvasFont : plainFont;
      const wp = cjk ? (rest ? measure(goal, rest) : 0) : !free ? 0 : free === glyphs && goal === canvasFont ? wb : measure(goal, free);
      if (wb == null || wp == null) return null;
      // 한글 폭: 글자마다 (보통 굵기의) 글꼴 폭 × 장평 × (1 + 자간)
      const exact = fixed + (cjk ? wp + cjk * sizePx : wp);
      gw = f * exact;
      // 한글의 글자 폭 단위(1/25pt)로: 글자마다 반올림한 폭의 합. 글자를 하나씩 잰 합이 통째로 잰 폭과 다르면
      // (붙는 꾸밈 부호처럼 앞뒤 글자와 어울려 놓이는 글자) 그대로 둔다
      const refGoal = goal.replace(` ${sizePx}px `, ` ${REF_PX}px `);
      if (emSize > 0 && refGoal !== goal) {
        let units = 0;
        let lin = 0;
        for (const ch of glyphs) {
          const cp = ch.codePointAt(0)!;
          const l = langOf(cp);
          let em = hft && !styled && (l === 'en' || l === 'sym') ? hftCharEm(s.font, cp, l) : null;
          if (em == null) em = missing && (l === 'base' || l === 'hanja') ? 1 : glyphEm(refGoal, ch);
          if (em == null) {
            lin = NaN;
            break;
          }
          if (hft && !styled && bold) em += HFT_BOLD_EM;
          units += hwpUnits(Math.round(em * emSize), ratio, spacing);
          lin += em;
        }
        if (Math.abs(lin * sizePx - exact) <= Math.max(0.5, exact * 0.01)) gw = units * HWP_W_UNIT_PX;
      }
      ls = (gw - wb) / n;
    }
    if (spaces) {
      const sb = spaceWidth(canvasFont);
      if (sb == null) return null;
      // 빈칸은 글꼴과 상관없이 글자 크기의 절반 × 장평 × (1 + 자간)
      ws = spw - sb - ls;
    }
    if (!isFinite(ls)) ls = 0;
    if (!isFinite(ws)) ws = 0;
    out.push({ from: pos + s.from, to: pos + s.to, ls, ws, n, spaces, width: gw + spaces * spw, sw: spw, sw0: spw0, tail: n && spacing ? (gw / n) * (spacing / (100 + spacing)) : 0, font: other ? s.font : null });
  }
  return out;
}

/** 조각에 입히는 CSS (없으면 null) */
function pieceStyle(p: Piece): string | null {
  // 문단 머리: 정해진 폭의 상자 (머리 글자 뒤 빈칸은 상자 안에서 폭 0)
  if (p.head) return `display: inline-block; width: ${p.width.toFixed(2)}px; text-align: ${p.head.align}; text-indent: 0; white-space: pre; word-spacing: ${(-p.head.sb).toFixed(2)}px`;
  if (Math.abs(p.ls) < 0.005 && Math.abs(p.ws) < 0.005 && !p.font && !p.solid) return null;
  return (
    `letter-spacing: ${p.ls.toFixed(3)}px` +
    (p.spaces ? `; word-spacing: ${p.ws.toFixed(3)}px` : '') +
    (p.font ? `; font-family: ${fontStack(p.font)}` : '') +
    // 통짜 상자: 안의 빈칸은 브라우저의 양쪽 정렬로 늘어나지 않는다 (문단의 들여쓰기는 상자 안에 다시 걸리지 않게)
    (p.solid ? '; display: inline-block; white-space: pre; text-indent: 0' : '')
  );
}

/**
 * 편집기 밖에서 그리는 글(머리말·꼬리말)용: 글자 묶음 하나의 한글 폭 보정 — [묶음 안 시작, 끝, CSS] 목록.
 * 보정할 것이 없거나 잴 수 없으면 빈 목록
 */
export function hwpTextStyles(node: PMNode, parent: PMNode): { from: number; to: number; style: string }[] {
  const ps = piecesFor(node, 0, parent, []);
  if (!ps) return [];
  const out: { from: number; to: number; style: string }[] = [];
  for (const p of ps) {
    const style = pieceStyle(p);
    if (style) out.push({ from: p.from, to: p.to, style });
  }
  return out;
}

function pieceDeco(p: Piece, first: boolean): Decoration | null {
  const style = pieceStyle(p);
  if (!style) return null;
  if (p.head) return Decoration.inline(p.from, p.to, { style }, { inclusiveStart: false, inclusiveEnd: false });
  // 앞뒤로 글자를 칠 때 꾸밈이 따라 늘어나게 (조각 사이에서는 앞 조각만)
  return Decoration.inline(p.from, p.to, { style }, { inclusiveStart: first, inclusiveEnd: true });
}

/** 줄 바꿈 표시 (한글이 줄을 바꾼 자리) */
function lineBreakWidget(): HTMLElement {
  const br = document.createElement('br');
  br.className = 'hwp-lb';
  return br;
}

/** 한글이 놓은 줄 상자: 줄 높이(다음 줄까지, px)와 줄 위에서 기준선까지(px) */
export interface HwpLineBox {
  pitch: number;
  base: number;
}

/**
 * 한글이 놓은 줄마다의 줄 상자 (hwpVs: [줄 위쪽, 줄 높이, 줄 아래 간격, 기준선]). 문단 내용이 그대로이고 줄 첫 자리를
 * 모두 알 때만 (여러 줄이면 hwpLines 가 있어야 한다). lastInBox: 칸·글상자의 마지막 문단 — 한글은 마지막 줄 아래
 * 간격을 칸 높이에 넣지 않는다
 */
export function hwpLineBoxes(node: PMNode, lastInBox: boolean): HwpLineBox[] | null {
  const vs = node.attrs?.hwpVs as number[][] | null;
  if (!Array.isArray(vs) || !vs.length || node.attrs?.hwpLen !== node.content.size) return null;
  const lines = node.attrs?.hwpLines as [number, number][] | null;
  if (vs.length > 1 && !(Array.isArray(lines) && lines.length === vs.length)) return null;
  const out: HwpLineBox[] = [];
  for (let i = 0; i < vs.length; i++) {
    const v = vs[i];
    if (!Array.isArray(v) || !(v[1] > 0)) return null;
    const next = vs[i + 1];
    let pitch = v[1] + (+v[2] || 0);
    // 같은 쪽에서 이어지는 줄은 다음 줄의 자리까지 (개체를 피해 밀린 줄 포함). 다음 줄이 새 쪽(자리가 되돌아감)이면 줄 높이 + 간격
    if (next && next[0] > v[0] + 0.5) pitch = next[0] - v[0];
    // 칸의 마지막 줄 아래 간격은 칸 높이에 들지 않는다. 다만 적힌 칸 높이가 글보다 작은 위 맞춤 칸(hwpTrail)은 한글이
    // 마지막 줄 간격과 문단 아래 간격까지 칸의 내용 높이로 센다
    else if (!next && lastInBox && node.attrs?.hwpTrail !== true) pitch = v[1];
    // 기준선: 문단의 줄 안 세로 정렬이 '가운데'·'위'면 한글은 기준선 자리에 줄 가운데(높이의 절반)나 위를 적어 둔다.
    // 그 값은 글자의 기준선이 아니므로, 줄 높이의 0.6 에 못 미치면 한글 글꼴의 보통 기준선(높이의 0.85)으로 본다
    const base = v[3] >= v[1] * 0.6 ? v[3] : v[1] * 0.85;
    out.push({ pitch: Math.max(1, Math.round(pitch * 100) / 100), base: Math.round(base * 100) / 100 });
  }
  return out;
}

/**
 * 줄 첫머리의 버팀대: 줄 상자를 한글의 줄 높이로 만들고 글자 기준선을 한글의 기준선에 놓는다.
 * x: 줄이 시작하는 가로 자리 (어울림으로 놓인 개체 옆으로 비켜 선 줄: 문단 왼쪽에서 그만큼 들어가 시작한다)
 */
function lineStartWidget(box: HwpLineBox, x = 0): () => HTMLElement {
  return () => {
    const strut = document.createElement('span');
    strut.className = 'hwp-strut';
    strut.contentEditable = 'false';
    if (x > 0) strut.style.marginLeft = x + 'px';
    // 빈 inline-block 의 기준선은 아래 끝: 기준선 아래로 (줄 높이 - 기준선)만큼 내리면 위 끝이 기준선 위 base 에 온다
    strut.style.height = box.pitch + 'px';
    strut.style.verticalAlign = (-(box.pitch - box.base)).toFixed(2) + 'px';
    return strut;
  };
}

/**
 * 한글이 배치해 둔 줄(hwpLines)대로 줄을 바꾼다: 문단은 저절로 줄을 바꾸지 않게 하고(white-space: pre) 줄 첫 자리마다
 * 줄 바꿈을 넣는다. 한글 글꼴이 없어 대신 그린 글꼴의 폭이 달라도 줄이 한글 폭에 맞도록, 넘치는 줄은 글자 사이를
 * 좁히고 양쪽 정렬 줄은 빈칸을 넓혀 한글의 줄 폭에 맞춘다.
 */
function lineDecos(node: PMNode, pos: number, pieces: Piece[] | null, out: Decoration[], boxes: HwpLineBox[] | null = null, headHang: number | null = null): boolean {
  const lines = node.attrs?.hwpLines as [number, number][] | null;
  if (!Array.isArray(lines) || !lines.length || node.attrs?.hwpLen !== node.content.size) return false;
  const start = pos + 1;
  const align = node.attrs?.textAlign || 'justify';
  // 한글이 저장한 줄 폭은 문단 왼쪽·오른쪽 여백만 뺀 폭이라 모든 줄이 같다. 들여쓰기(첫 줄)·내어쓰기(둘째 줄부터)로
  // 안으로 들어간 줄은 그만큼 좁다
  const indentPx = (+node.attrs?.textIndent || 0) * PT2PX;
  const cond = Math.max(0, Math.min(75, +node.attrs?.condense || 0));
  for (let k = 0; k < lines.length; k++) {
    const a = start + lines[k][0];
    const b = k + 1 < lines.length ? start + lines[k + 1][0] : start + node.content.size;
    const before = a > start ? node.childBefore(lines[k][0]).node : null;
    const br = k > 0 && !(before && before.type.name === 'hardBreak');
    // 차례: 줄 바꿈(-3) → 쪽 나누기의 줄 사이 공간(-2) → 줄 버팀대(-1)
    if (br) out.push(Decoration.widget(a, lineBreakWidget, { side: -3, key: 'hwp-lb', ignoreSelection: true }));
    // 줄의 가로 시작 자리 (한글이 개체를 피해 놓은 줄)
    const x = Math.max(0, Math.min(4000, +(lines[k] as number[])[2] || 0));
    if (boxes && boxes[k]) out.push(Decoration.widget(a, lineStartWidget(boxes[k], x), { side: -1, key: `hwp-ls-${boxes[k].pitch}-${boxes[k].base}-${x}`, ignoreSelection: true }));
    if (!pieces) continue;
    const ps = pieces.filter((p) => p.from >= a && p.to <= b && !p.hang);
    if (!ps.length) continue;
    const w = ps.reduce((s, p) => s + p.width, 0);
    const chars = ps.reduce((s, p) => s + p.n + p.spaces, 0);
    // 줄 첫머리 빈칸은 늘리거나 좁히는 데서 뺀다 (한글 PDF 로 잰 값: 빈칸 둘로 시작하는 양쪽 정렬 줄의 첫 글자 자리가 늘 같다)
    const sp = ps.reduce((s, p) => s + (p.lead ? 0 : p.spaces), 0);
    // 자동 내어쓰기 머리: 둘째 줄부터 첫 줄의 시작 자리 + 머리 폭만큼 들어간다
    const target = lines[k][1] - (k === 0 ? Math.max(0, indentPx) : headHang != null ? Math.max(0, indentPx) + headHang : Math.max(0, -indentPx));
    if (!(target > 0) || !chars) continue;
    // 한글은 줄 끝 글자 뒤의 자간을 줄 폭에 넣지 않는다 (자간이 음수여도 끝 글자가 오른쪽 여백에 닿는다).
    // CSS 의 letter-spacing 은 끝 글자 뒤에도 붙으므로 그만큼 목표 폭을 옮긴다
    const endP = ps[ps.length - 1];
    const goal = align === 'justify' || align === 'distribute' ? target + (endP.n ? endP.tail || 0 : 0) : target;
    // 문단 끝 줄과 줄 바꿈(Shift+Enter) 앞 줄은 양쪽 정렬하지 않는다
    const last = k === lines.length - 1 || node.childBefore(b - start).node?.type.name === 'hardBreak';
    if (w > goal) {
      // 한글은 줄이 넘치면 먼저 빈칸을 좁혀 한 줄에 넣는다: 빈칸마다 '공백 최소값'(condense)만큼까지이되 20% 를 넘지 않고,
      // 그래도 남는 몫은 글자 사이에서 고르게 뺀다 (한글 PDF 로 잰 값: 10pt 에서 condense 10 → 빈칸 4.5pt, 20·30·50·75 → 4.0pt 에서
      // 멈추고 글자 간격이 9.71 → 9.62·9.32·8.99pt 로 줄어든다)
      let over = w - goal;
      const cap = Math.min(cond, 20) / 100;
      const room = cap ? ps.reduce((s, p) => s + (p.lead ? 0 : p.spaces * (p.sw0 || 0)), 0) : 0;
      if (room > 0) {
        const r = Math.min(cap, over / room);
        for (const p of ps) if (!p.lead && p.spaces && p.sw0) p.ws -= r * p.sw0;
        over -= r * room;
      }
      const glyphs = ps.reduce((s, p) => s + (p.head ? 0 : p.n), 0);
      if (over > 0.01 && cond && glyphs) {
        // 빈칸은 그대로 두고 글자만 (letter-spacing 은 빈칸에도 붙으므로 word-spacing 으로 되돌린다)
        const e = -over / glyphs;
        for (const p of ps) if (!p.head && p.n) {
          p.ls += e;
          if (p.spaces) p.ws -= e;
        }
      } else if (over > 0.01) {
        // 공백 최소값이 없는 문단이 넘치는 것은 대신 그린 글꼴의 폭이 달라서다: 글자 사이를 고르게 좁힌다
        const e = -over / chars;
        for (const p of ps) if (!p.head) p.ls += e;
      }
    } else if (align === 'distribute' && chars > 1) {
      const e = (goal - w) / chars;
      for (const p of ps) p.ls += e;
    } else if (align === 'justify' && !last && sp) {
      const e = (goal - w) / sp;
      for (const p of ps) if (!p.lead) p.ws += e;
    } else if (align === 'left' || align === 'justify') {
      // 왼쪽 맞춤 줄(양쪽 맞춤의 끝 줄 포함)의 끝에 밑줄·취소선 그은 빈칸: 한글은 줄에 남는 자리까지 선을 긋는다 (서식의 '성명: ____' 같은
      // 밑줄 칸. h214: 폭을 0 으로 두면 밑줄이 통째로 사라진다). 남는 자리만큼만 폭을 지키고 넘치는 몫은 버린다
      const tails = pieces.filter((p) => p.from >= a && p.to <= b && p.hang && p.deco && p.width > 0);
      const tw = tails.reduce((s, p) => s + p.width, 0);
      const room = Math.min(tw, target - w);
      if (room > 0.5) for (const p of tails) p.keep = (p.width / tw) * room;
    }
  }
  if (pieces) for (const p of pieces) if (p.hang) {
    // 줄 끝 빈칸은 폭 0 (가운데·오른쪽 정렬이 한글처럼 글자 끝에 맞도록)
    p.ws -= (p.width - Math.min(p.width, p.keep || 0)) / Math.max(1, p.spaces);
  }
  out.push(Decoration.node(pos, pos + node.nodeSize, { style: 'white-space: pre' }));
  return true;
}

/** 지금 보정하는 문서의 본문 폭(px). 모르면(다단 등) null — 플러그인이 보정을 셈하기 직전에 넣는다 */
let bodyWidthPx: number | null = null;

/** 본문 문단이 (빈칸을 줄이지 않고도) 첫 줄에 다 들어가는가. 폭을 모르면 false */
function fitsOneLine(node: PMNode, parent: PMNode | null, pieces: Piece[] | null): boolean {
  if (!pieces || !bodyWidthPx || !parent || parent.type.name !== 'doc') return false;
  let forced = false;
  node.forEach((c) => {
    if (c.type.name === 'hardBreak') forced = true;
  });
  if (forced) return false;
  const a = node.attrs || {};
  // 첫 줄의 자리: 본문 폭 - 왼쪽·오른쪽 여백 - 첫 줄 들여쓰기 (내어쓰기 문단의 첫 줄은 왼쪽 여백에서 시작한다)
  const avail = bodyWidthPx - ((+a.indentLeft || 0) + (+a.indentRight || 0) + Math.max(0, +a.textIndent || 0)) * PT2PX;
  const w = pieces.reduce((s, p) => s + p.width, 0);
  return w <= avail - 1;
}

/** from~to 에 걸친 글 덩어리(textblock)들의 보정 */
function decosIn(doc: PMNode, from: number, to: number, out: Decoration[]) {
  doc.nodesBetween(from, to, (node, pos, parent, index) => {
    // 줄 높이(최소)는 칸의 위아래 안 여백을 뺀 값으로 저장되어 있다. 한글의 칸 높이는 여백을 포함하므로 되돌린다
    // (범위에 통째로 든 줄만: 일부만 다시 할 때 같은 줄에 겹쳐 달지 않게)
    if (node.type.name === 'tableRow') {
      const h = +node.attrs?.height;
      if (h > 0 && pos >= from && pos + node.nodeSize <= to) out.push(Decoration.node(pos, pos + node.nodeSize, { style: `height: ${(h + CELL_VMARGIN_PX).toFixed(2)}px; --row-h: ${(h + CELL_VMARGIN_PX).toFixed(2)}px` }));
      return true;
    }
    if (!node.isTextblock) return true;
    // 한글 줄 자리: 줄 첫 자리와 줄 끝 빈칸의 시작에서 조각을 끊는다
    const lines = node.attrs?.hwpLines as [number, number][] | null;
    const useLines = Array.isArray(lines) && lines.length > 0 && node.attrs?.hwpLen === node.content.size;
    const cuts: number[] = [];
    const hangs: [number, number][] = [];
    const leads: [number, number][] = [];
    if (useLines) {
      for (let k = 0; k < lines.length; k++) {
        const a = lines[k][0];
        const b = k + 1 < lines.length ? lines[k + 1][0] : node.content.size;
        const t = node.textBetween(a, b, '', '\n');
        const trail = t.length - t.replace(/[  ]+$/, '').length;
        cuts.push(pos + 1 + a);
        // textBetween 은 글자 아닌 것(그림 등)을 빼므로 길이가 맞을 때만
        if (trail && t.length === b - a) {
          cuts.push(pos + 1 + b - trail);
          hangs.push([pos + 1 + b - trail, pos + 1 + b]);
        }
        // 줄 첫머리 빈칸도 따로 끊는다 (lineDecos 가 늘리거나 좁히지 않게)
        const lead = t.length - t.replace(/^[  ]+/, '').length;
        if (lead && lead < t.length - trail && t.length === b - a) {
          cuts.push(pos + 1 + a + lead);
          leads.push([pos + 1 + a, pos + 1 + a + lead]);
        }
      }
    } else if (node.type.name === 'paragraph') {
      // 줄 바꿈을 Kite 가 하는 문단: 문단 첫머리의 빈칸을 따로 끊는다 (아래에서 늘어나지도 좁아지지도 않게 한다)
      let lead = 0;
      let more = true;
      node.forEach((c) => {
        if (!more) return;
        const t = c.isText ? c.text || '' : '';
        const k = t.length - t.replace(/^[  ]+/, '').length;
        lead += k;
        if (!c.isText || k < t.length) more = false;
      });
      if (lead && lead < node.content.size) {
        cuts.push(pos + 1 + lead);
        leads.push([pos + 1, pos + 1 + lead]);
      }
    }
    let maxPt = 0;
    // 글자 묶음마다의 조각. 폭을 모르는 것(그림·탭 등)이 끼면 줄 폭은 맞추지 않는다
    const groups: Piece[][] = [];
    let measurable = true;
    node.forEach((child, off) => {
      if (!child.isText) {
        // 떠 있는 그림은 줄에서 자리를 차지하지 않는다
        if (child.type.name !== 'hardBreak' && !child.attrs?.float) measurable = false;
        return;
      }
      const ts = child.marks.find((m) => m.type.name === 'textStyle');
      maxPt = Math.max(maxPt, +(ts?.attrs.fontSize || node.attrs?.fontSize || DEFAULT_FONT_SIZE));
      const ps = piecesFor(child, pos + 1 + off, node, cuts);
      if (ps && child.marks.some((m) => m.type.name === 'underline' || m.type.name === 'strike')) for (const q of ps) q.deco = true;
      if (ps) groups.push(ps);
      else measurable = false;
    });
    const all = groups.flat();
    for (const p of all) {
      p.hang = !p.head && hangs.some(([a, b]) => p.from >= a && p.to <= b);
      p.lead = !p.head && !p.n && leads.some(([a, b]) => p.from >= a && p.to <= b);
    }
    // 자동 내어쓰기 머리: 첫 줄은 제자리(왼쪽 여백 + 들여쓰기)에서 시작하고, 둘째 줄부터 머리 폭만큼 들인다
    const headP = all.find((p) => p.head);
    const headHang = headP && headP.head!.auto ? headP.width : null;
    if (headHang != null) {
      const first = ((+node.attrs?.indentLeft || 0) + Math.max(0, +node.attrs?.textIndent || 0)) * PT2PX;
      out.push(Decoration.node(pos, pos + node.nodeSize, { style: `margin-left: ${(first + headHang).toFixed(2)}px; text-indent: ${(-headHang).toFixed(2)}px` }));
    }
    // 한글이 놓은 줄 상자 (높이·기준선): 줄 첫머리마다 버팀대를 세우고 문단 자체의 줄 높이는 없앤다
    const inBox = !!parent && (parent.type.name === 'tableCell' || parent.type.name === 'tableHeader' || parent.type.name === 'textBox');
    const boxes = node.type.name === 'paragraph' ? hwpLineBoxes(node, inBox && index === parent!.childCount - 1) : null;
    if (useLines) lineDecos(node, pos, measurable ? all : null, out, boxes, headHang);
    // 한글 줄 자리가 없는 문단(줄 바꿈을 Kite 가 한다)의 공백 최소값: 한글은 빈칸을 그만큼(20% 까지) 줄여서라도 들어가는 글자까지
    // 그 줄에 넣는다 (d025: 줄마다 한 글자쯤 더 들어가 29쪽, 빈칸을 줄이지 않으면 32쪽). 빈칸을 최소 폭으로 두어 브라우저가 같은
    // 자리에서 줄을 바꾸게 한다 — 양쪽 맞춤 줄은 브라우저가 빈칸을 다시 늘려 한글과 같아진다 (맞추지 않는 마지막 줄은 빈칸이 좁게 남는다).
    // 한 줄에 다 들어가는 문단은 줄일 까닭이 없으므로 그대로 둔다 (본문 문단만 알 수 있다: 본문 폭)
    // 한글로 잰 기준(함초롬바탕 견본): 제 폭으로 들어가지 않는 첫 글자가 든 낱말은, 넘치는 양이 그 줄 빈칸 폭 합의 공백 최소값(%)
    // 이하인 데까지 글자를 더 넣는다 (그다음 낱말은 당겨 오지 않는다 — 빈칸이 열댓 개 넘는 줄이 아니면 어차피 들어가지 않는다).
    // 줄 첫머리의 빈칸은 좁히지 않고(예산에도 들지 않는다) 양쪽 정렬로 늘리지도 않는다: 통짜 상자(solid)로 둔다.
    // 빈칸 하나가 줄어들 수 있는 양은 자간을 걸기 전 빈칸 폭(sw0)의 공백 최소값(%)이다 — d025 의 줄 866개를 1/25pt 단위로
    // 따져, 한글이 넣은 줄(넘침 130.75 ≤ 131×20%×5, 235.75 ≤ 131×20%×9)과 넣지 않은 줄(157.75 > 131×20%×6)이 모두 맞는다
    else if (!boxes && node.type.name === 'paragraph') {
      for (const p of all) if (p.lead) p.solid = true;
      const cap = Math.min(Math.max(0, +node.attrs?.condense || 0), 20) / 100;
      if (cap > 0 && all.some((p) => p.spaces && !p.lead) && !fitsOneLine(node, parent, measurable ? all : null)) {
        for (const p of all) if (!p.head && !p.lead && p.spaces && p.sw0) p.ws -= cap * p.sw0;
      }
    }
    // 앞뒤로 글자를 칠 때 꾸밈이 따라 늘어나게 (글자 묶음의 첫 조각만 앞으로)
    for (const g of groups)
      g.forEach((p, k) => {
        const d = pieceDeco(p, k === 0);
        if (d) out.push(d);
      });
    if (boxes) {
      // 빈 문단(줄 정보는 한 줄, 줄 첫 자리 목록은 없음)도 버팀대를 세운다
      if (!useLines) out.push(Decoration.widget(pos + 1, lineStartWidget(boxes[0]), { side: -1, key: `hwp-ls-${boxes[0].pitch}-${boxes[0].base}`, ignoreSelection: true }));
      const gap = +node.attrs?.hwpGap;
      // 칸의 마지막 문단: 문단 아래 간격도 칸 높이에 들지 않는다 (hwpTrail 인 칸은 든다)
      const noAfter = inBox && index === parent!.childCount - 1 && node.attrs?.hwpTrail !== true && +node.attrs?.spaceAfter > 0;
      // 줄 간격이 음수라 줄 높이(다음 줄까지)가 기준선 높이보다 작은 한 줄 문단: 글자가 줄 상자 밖(아래)으로 나가 줄 상자가
      // 버팀대보다 커진다. 문단 높이를 한글의 줄 높이로 못박고 글자는 넘쳐 보이게 둔다 (한글도 뒤 문단이 겹쳐 놓인다)
      const tight = boxes.length === 1 && boxes[0].pitch < boxes[0].base - 0.5;
      // 빈 문단 하나뿐인 칸: 한글은 빈 칸을 글자 높이보다 낮게 둘 수 있다 (적힌 칸 높이 그대로: 상자 사이를 띄우는 얇은 줄 등).
      // 빈 문단이 줄 높이를 차지하지 않게 해 표 줄이 적힌 높이를 지키게 한다
      const emptyCell = inBox && parent!.type.name !== 'textBox' && parent!.childCount === 1 && node.content.size === 0;
      // 그림뿐인 줄: 한글의 줄 간격은 그림 아래에 온다 (그림은 줄 위쪽에 맞춘다)
      let imgOnly = node.childCount > 0;
      node.forEach((c) => {
        if (c.type.name !== 'image' || c.attrs?.float) imgOnly = false;
      });
      out.push(Decoration.node(pos, pos + node.nodeSize, { ...(imgOnly ? { class: 'hwp-imgline' } : {}), style: 'line-height: 0; white-space: pre' + (gap > 0 ? `; margin-top: ${gap.toFixed(2)}px` : '') + (noAfter ? '; padding-bottom: 0' : '') + (emptyCell ? '; height: 0' : tight ? `; height: ${boxes[0].pitch}px` : '') }));
      return false;
    }
    // 줄 높이 = 문단에서 가장 큰 글자 크기 × 줄 간격 (한글처럼). 글자 묶음은 줄 높이에 관여하지 않으므로(hwp-metrics CSS)
    // 문단의 글자 크기(줄 높이의 기준)를 그 크기로 맞춘다
    if (node.type.name !== 'paragraph') return false;
    // 한글 줄 정보가 없는 문단: 같은 모양의 문단에서 빌린 줄 높이·기준선으로 (줄 바꿈은 Kite 가 한다)
    const est = node.attrs?.hwpPitch as number[] | null;
    if (Array.isArray(est) && est[0] > 1) {
      const ts0 = node.firstChild?.marks.find((m) => m.type.name === 'textStyle');
      const px = +(ts0?.attrs.fontSize || node.attrs?.fontSize || DEFAULT_FONT_SIZE) * PT2PX;
      const fm = fontBox(`${px}px ${fontStack(String(ts0?.attrs.fontFamily || DEFAULT_FONT), { canvas: true })}`);
      const st = [`line-height: ${est[0]}px`];
      // CSS 는 글자 상자를 줄 상자 한가운데에 둔다. 기준선이 한글의 자리에 오도록 옮긴다
      if (fm) st.push(`transform: translateY(${(est[1] - ((est[0] - (fm.a + fm.d)) / 2 + fm.a)).toFixed(2)}px)`);
      out.push(Decoration.node(pos, pos + node.nodeSize, { style: st.join('; ') }));
      return false;
    }
    const own = +(node.attrs?.fontSize || DEFAULT_FONT_SIZE);
    const size = maxPt > 0 ? maxPt : own;
    const styles: string[] = [];
    if (size !== own) styles.push(`font-size: ${size}pt`);
    // 한글은 줄 간격의 여백을 모두 글자 아래에 둔다 (CSS 는 위아래로 반씩). 글자를 반만큼 올려 그리고,
    // 칸의 마지막 줄 아래 여백은 칸 높이에 넣지 않으므로 뺀다
    const lead = leadingPt(node.attrs?.lineHeight, size);
    // 글자 없이 그림만 든 문단은 줄 높이가 그림 높이다: 글자 줄 간격의 여백을 빼면 칸이 그림보다 낮아진다.
    // 빈칸과 (글자보다 큰) 그림만 든 문단도 같다 (d107: 로고 칸이 그림 뒤의 빈칸 때문에 한글보다 2.7px 낮았다)
    let bigObj = false;
    node.forEach((child) => {
      if (!child.isText && child.type.name !== 'hardBreak' && !child.attrs?.float && +child.attrs?.height >= size * PT2PX) bigObj = true;
    });
    const objOnly = node.childCount > 0 && (maxPt === 0 || (bigObj && !node.textContent.trim()));
    if (Math.abs(lead) > 0.05 && !objOnly) {
      styles.push(`transform: translateY(${(-lead / 2).toFixed(2)}pt)`);
      const inCell = parent && (parent.type.name === 'tableCell' || parent.type.name === 'tableHeader');
      if (inCell && index === parent!.childCount - 1) styles.push(`margin-bottom: ${(-lead).toFixed(2)}pt`);
    }
    if (styles.length) out.push(Decoration.node(pos, pos + node.nodeSize, { style: styles.join('; ') }));
    return false;
  });
}

/** 줄 높이에서 글자 크기를 뺀 여백(pt): lineHeight 는 배수("1.6") 또는 "12pt", 없으면 기본 160% */
function leadingPt(lineHeight: unknown, size: number): number {
  const v = typeof lineHeight === 'string' ? lineHeight.trim() : lineHeight == null ? '' : String(lineHeight);
  if (!v) return size * 0.6;
  if (/pt$/.test(v)) return (parseFloat(v) || size) - size;
  const n = parseFloat(v);
  return isFinite(n) && n > 0 ? size * (n - 1) : 0;
}

function buildAll(doc: PMNode): DecorationSet {
  const out: Decoration[] = [];
  decosIn(doc, 0, doc.content.size, out);
  // 블록 수만 개 문서에서도 블록 수에 비례하는 시간에 (decoSet)
  return decorationSet(doc, out);
}

/** 트랜잭션이 바꾼 범위 (새 문서 기준) */
function changedRange(tr: Transaction): [number, number] | null {
  let f = Infinity;
  let t = -Infinity;
  tr.mapping.maps.forEach((m, i) => {
    const rest = tr.mapping.slice(i + 1);
    m.forEach((_os, _oe, ns, ne) => {
      f = Math.min(f, rest.map(ns, -1));
      t = Math.max(t, rest.map(ne, 1));
    });

    // 서식(자간·장평·글자 크기 등)이나 문단 속성만 바꾼 단계는 위치가 그대로라 맵이 비어 있다. 그 단계의 범위로 잡는다
    const s = tr.steps[i] as any;
    if (!s) return;
    let a: number | null = null;
    let b: number | null = null;
    if (typeof s.from === 'number' && typeof s.to === 'number') [a, b] = [s.from, s.to];
    else if (typeof s.pos === 'number') [a, b] = [s.pos, s.pos + 1];
    if (a == null || b == null) return;
    const after = tr.mapping.slice(i);
    f = Math.min(f, after.map(a, -1));
    t = Math.max(t, after.map(b, 1));
  });
  return f <= t ? [f, t] : null;
}

/** 범위를 감싸는 글 덩어리들의 보정을 새로 한다 */
function refresh(set: DecorationSet, doc: PMNode, range: [number, number]): DecorationSet {
  const size = doc.content.size;
  let from = Math.max(0, Math.min(size, range[0]));
  let to = Math.max(from, Math.min(size, range[1]));
  // 범위가 걸친 글 덩어리 전체로 넓힌다
  doc.nodesBetween(Math.max(0, from - 1), Math.min(size, to + 1), (node, pos) => {
    if (!node.isTextblock) return true;
    from = Math.min(from, pos);
    to = Math.max(to, pos + node.nodeSize);
    return false;
  });
  const out: Decoration[] = [];
  decosIn(doc, from, to, out);
  // find 는 범위에 닿기만 한 이웃 것도 돌려주므로 안에 든 것만 지운다
  const old = set.find(from, to).filter((d) => d.from >= from && d.to <= to);
  return set.remove(old).add(doc, out);
}

export const HwpMetrics = Extension.create<object, { enabled: boolean; bodyW: (() => number | null) | null }>({
  name: 'hwpMetrics',

  addStorage() {
    return { enabled: false, bodyW: null };
  },

  addProseMirrorPlugins() {
    const storage = this.storage;
    return [
      new Plugin<HState>({
        key: hwpMetricsKey,
        state: {
          init: () => ({ decos: DecorationSet.empty, pending: null }),
          apply(tr, value, _old, state) {
            if (!storage.enabled) return value.decos === DecorationSet.empty ? value : { decos: DecorationSet.empty, pending: null };
            // 이 문서의 본문 폭 (한 줄에 들어가는 문단인지 볼 때 쓴다)
            bodyWidthPx = typeof storage.bodyW === 'function' ? storage.bodyW() : null;
            const meta = tr.getMeta(hwpMetricsKey) as 'all' | 'pending' | undefined;
            if (meta === 'all') return { decos: buildAll(state.doc), pending: null };
            let { decos, pending } = value;
            if (tr.docChanged) {
              decos = decos.map(tr.mapping, tr.doc);
              if (pending) pending = [tr.mapping.map(pending[0], -1), tr.mapping.map(pending[1], 1)];
              const r = changedRange(tr);
              // 처음 내용을 넣을 때(문서 전체가 바뀜)는 통째로
              if (r && r[0] <= 0 && r[1] >= tr.doc.content.size) return { decos: buildAll(tr.doc), pending: null };
              if (r) {
                // 한글 조합 중에는 글자 묶음의 꾸밈을 바꾸면 조합이 깨지므로, 끝난 뒤에 한다
                if (tr.getMeta('composition')) pending = pending ? [Math.min(pending[0], r[0]), Math.max(pending[1], r[1])] : r;
                else decos = refresh(decos, tr.doc, r);
              }
            }
            if (meta === 'pending' && pending) {
              decos = refresh(decos, tr.doc, pending);
              pending = null;
            }
            return { decos, pending };
          },
        },
        props: {
          decorations(state) {
            return hwpMetricsKey.getState(state)?.decos;
          },
        },
        view(view) {
          // 글꼴이 새로 올라오면 폭이 바뀌므로 다시 잰다 (쪽 나누기도 같은 때 다시 돈다)
          const fonts: FontFaceSet | undefined = typeof document !== 'undefined' ? (document as any).fonts : undefined;
          const onFonts = () => {
            widthCache.clear();
            boxCache.clear();
            emCache.clear();
            if (storage.enabled && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(hwpMetricsKey, 'all').setMeta('addToHistory', false));
          };
          const onCompEnd = () =>
            setTimeout(() => {
              if (view.isDestroyed || view.composing || !hwpMetricsKey.getState(view.state)?.pending) return;
              view.dispatch(view.state.tr.setMeta(hwpMetricsKey, 'pending').setMeta('addToHistory', false));
            }, 0);
          fonts?.addEventListener('loadingdone', onFonts);
          view.dom.addEventListener('compositionend', onCompEnd);
          return {
            destroy() {
              fonts?.removeEventListener('loadingdone', onFonts);
              view.dom.removeEventListener('compositionend', onCompEnd);
            },
          };
        },
      }),
    ];
  },
});
