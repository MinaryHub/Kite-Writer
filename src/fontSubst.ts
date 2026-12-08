/**
 * 문서가 적어 둔 대체 글꼴.
 * 한글은 문서를 저장할 때 그 컴퓨터에 없던 글꼴마다 대신 그린 글꼴을 함께 적는다 (HWPX 의 substFont, HWP 글꼴 정보의
 * 대체 글꼴 — 예: '경기천년바탕 Regular' → '한컴바탕'). 그 글꼴이 이 컴퓨터에도 없으면 한글은 적힌 대체 글꼴로 그리므로,
 * Kite 도 기본 대체 글꼴(함초롬바탕)보다 먼저 그 글꼴을 쓴다: 영문·숫자·문장 부호의 폭이 글꼴마다 달라(한컴바탕의 '-' 는
 * 0.833em, 함초롬바탕은 0.55em) 같은 글꼴이어야 글자 자리가 맞는다.
 *
 * 읽기 모듈(formats)이 문서를 읽으며 채우고, fonts.ts 의 fontStack 이 본다. DOM 을 쓰지 않는다.
 */
export const fontSubst = new Map<string, string>();

/** 글꼴 이름 → 대체 글꼴 이름을 적어 둔다 (이름이 같거나 비면 무시) */
export function registerFontSubst(face: string, subst: string): void {
  const f = (face || '').trim();
  const s = (subst || '').trim();
  if (!f || !s || f === s || f.length > 80 || s.length > 80) return;
  fontSubst.set(f, s);
}
