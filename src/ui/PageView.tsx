import { useEffect, useLayoutEffect, useReducer, useRef } from 'react';
import { EditorContent } from '@tiptap/react';
import { TextSelection } from '@tiptap/pm/state';
import type { DocTab } from '../doc/docTab';
import type { PageSetup } from '../types';
import { useApp, usePinchZoom } from '../app/hooks';
import { computeGeom, geomFor, hfText, hfZones, PAGE_GAP, pageAtY, pageBackgroundStyle, pageHidesOf, pageNumStartsOf, pagePaintHtml, planPages, repeatHeadsHtml, stageWidth, type PageGeom , hfAt, pageNumAt, pageNumShown, pageNumHtml, pageNumStyle } from '../print';
import { sectionsKey } from '../editor/extensions/sections';
import { formatPageNumber, splitExt } from '../formats/common';
import { applyFormatPainter, insertImagesFromFiles } from '../app/commands';
import { viewState } from '../editor/viewState';
import { EN_LINE, FN_FONT_PX, FN_LINE, FN_SEP } from '../editor/extensions/pagination';
import { showContextMenu } from './ContextMenu';
import { platform } from '../platform';
import { hfRichHtml } from '../hfRich';
import { layoutTabsHtml } from '../editor/tabLayout';
import { LINE_NUM_FONT, LINE_NUM_PX, changeBarBoxes, changeBarsOf, lineMarksOf, lineNumberBoxes } from '../lineNumbers';

export function PageView({ tab, active, hidden = false }: { tab: DocTab; active: boolean; hidden?: boolean }) {
  const app = useApp();
  const [, force] = useReducer((x: number) => x + 1, 0);
  const wsRef = useRef<HTMLDivElement>(null);
  usePinchZoom(wsRef, { anchorSelector: '.stage' });
  const stageRef = useRef<HTMLDivElement>(null);
  useEffect(() => tab.subscribe(force), [tab]);

  const g: PageGeom = computeGeom(tab.settings, PAGE_GAP);
  const zoom = app.zoom;
  const pageCount = Math.max(1, tab.layout.pageCount);
  // 구역마다 용지가 다를 수 있다: 무대 폭은 가장 넓은 용지, 쪽은 저마다의 크기로 무대 가운데에
  const W = stageWidth(tab.settings, tab.editor.state.doc);
  const plans = planPages(tab.settings, pageCount, tab.layout.pageSetups, W, PAGE_GAP, tab.layout.pageHfs, pageNumStartsOf(tab));
  const lastPlan = plans[plans.length - 1];
  const stageH = lastPlan.top + lastPlan.g.H;
  /** 편집기(문서 용지의 본문 칸) 왼쪽 */
  const hostLeft = (W - g.W) / 2 + g.ml;

  // 페이지 기하 정보를 페이지네이션 엔진에, 구역 용지의 본문 자리를 구역 확장에 전달
  useLayoutEffect(() => {
    const storage = tab.editor.storage.pagination;
    const s = tab.settings;
    const resolve = (p: PageSetup) => {
      const x = geomFor(s, p, PAGE_GAP);
      return { pageHeight: x.H, gap: x.gap, contentHeight: x.contentH, contentWidth: x.contentW, mt: x.mt, columns: p.columns || null };
    };
    const geo = { pageHeight: g.H, gap: g.gap, contentHeight: g.contentH, contentWidth: g.contentW, mt: g.mt, columns: s.page.columns || null, resolve, rest: s.firstPage ? s.page : null };
    const prev = storage.geometry;
    const secStore = tab.editor.storage.sections;
    const secKey = W + '|' + JSON.stringify(s.page);
    let changed = false;
    if (secStore && secStore.key !== secKey) {
      secStore.key = secKey;
      secStore.shiftOf = (p: PageSetup) => {
        const x = geomFor(s, p, PAGE_GAP);
        const left = (W - x.W) / 2 + x.ml;
        return { dl: left - hostLeft, dr: hostLeft + g.contentW - (left + x.contentW) };
      };
      tab.editor.view.dispatch(tab.editor.state.tr.setMeta(sectionsKey, true).setMeta('addToHistory', false));
      changed = true;
    }
    if (!prev || prev.pageHeight !== geo.pageHeight || prev.contentHeight !== geo.contentHeight || prev.contentWidth !== geo.contentWidth || prev.gap !== geo.gap || prev.mt !== geo.mt || JSON.stringify(prev.columns || null) !== JSON.stringify(geo.columns) || JSON.stringify(prev.rest || null) !== JSON.stringify(geo.rest)) {
      storage.geometry = geo;
      changed = true;
    } else storage.geometry = { ...prev, resolve, rest: geo.rest };
    if (changed) storage.schedule();
  });

  useEffect(() => {
    if (active) viewState.zoom = zoom;
  }, [active, zoom]);

  useEffect(() => {
    if (!active) return;
    // 탭 전환 시 필요한 만큼만 다시 배치하고 보던 스크롤 자리로 돌아간다
    tab.editor.storage.pagination.refresh();
    if (wsRef.current && tab.scrollTop) wsRef.current.scrollTop = tab.scrollTop;
  }, [active, tab]);

  // 화면 맞춤 / 쪽 이동
  useEffect(() => {
    if (!active) return;
    const onFit = (e: Event) => {
      const mode = (e as CustomEvent).detail as 'width' | 'page';
      const ws = wsRef.current;
      if (!ws) return;
      const zw = (ws.clientWidth - 60) / W;
      const zh = (ws.clientHeight - 50) / g.H;
      app.setZoom(mode === 'width' ? zw : Math.min(zw, zh), mode);
    };
    const onStep = (e: Event) => {
      const step = (e as CustomEvent).detail as number;
      const ws = wsRef.current;
      if (!ws) return;
      let cur = 0;
      while (cur + 1 < plans.length && 24 + plans[cur + 1].top * zoom - 8 <= ws.scrollTop + 1) cur++;
      const target = Math.max(0, Math.min(pageCount - 1, cur + step));
      scrollToPage(target, true);
    };
    const onGoto = (e: Event) => scrollToPage(((e as CustomEvent).detail as number) - 1, true);
    window.addEventListener('kite:fit', onFit);
    window.addEventListener('kite:page-step', onStep);
    window.addEventListener('kite:goto-page', onGoto);
    return () => {
      window.removeEventListener('kite:fit', onFit);
      window.removeEventListener('kite:page-step', onStep);
      window.removeEventListener('kite:goto-page', onGoto);
    };
  });

  // 창 크기 변경 시 맞춤 유지
  useEffect(() => {
    if (!active || app.zoomMode === 'custom') return;
    const ws = wsRef.current;
    if (!ws) return;
    const ro = new ResizeObserver(() => window.dispatchEvent(new CustomEvent('kite:fit', { detail: app.zoomMode })));
    ro.observe(ws);
    return () => ro.disconnect();
  }, [active, app.zoomMode]);

  const scrollToPage = (k: number, moveCaret: boolean) => {
    const ws = wsRef.current;
    if (!ws) return;
    const pageTop = (plans[k] || plans[0]).top;
    ws.scrollTop = 24 + pageTop * zoom - 8;
    if (moveCaret) {
      const pos = tab.layout.pageStarts[k];
      if (pos != null) {
        try {
          const $p = tab.editor.state.doc.resolve(Math.min(pos + 1, tab.editor.state.doc.content.size));
          tab.editor.view.dispatch(tab.editor.state.tr.setSelection(TextSelection.near($p)));
          tab.editor.commands.focus();
          ws.scrollTop = 24 + pageTop * zoom - 8;
        } catch {
          /* 무시 */
        }
      }
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey) {
      e.preventDefault();
      app.setZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
    }
  };

  // 여백/빈 곳 클릭 → 가까운 위치로 커서 이동
  const onStageMouseDown = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('.ProseMirror') || target.closest('.hf-zone') || target.closest('.fn-area')) return;
    if (e.button !== 0) return;
    e.preventDefault();
    const view = tab.editor.view;
    const rect = view.dom.getBoundingClientRect();
    const x = Math.min(Math.max(e.clientX, rect.left + 2), rect.right - 2);
    const y = Math.min(Math.max(e.clientY, rect.top + 2), rect.bottom - 2);
    const hit = view.posAtCoords({ left: x, top: y });
    if (hit) {
      try {
        view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(hit.pos))));
      } catch {
        /* 무시 */
      }
    }
    view.focus();
  };

  const onDrop = async (e: React.DragEvent) => {
    const files = Array.from(e.dataTransfer.files || []);
    if (!files.length) return;
    e.preventDefault();
    e.stopPropagation();
    const imgs = files.filter((f) => f.type.startsWith('image/'));
    const docs = files.filter((f) => !f.type.startsWith('image/'));
    if (imgs.length) {
      const hit = tab.editor.view.posAtCoords({ left: e.clientX, top: e.clientY });
      if (hit) tab.editor.commands.setTextSelection(hit.pos);
      insertImagesFromFiles(await Promise.all(imgs.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) }))));
    }
    for (const f of docs) {
      const [, ext] = splitExt(f.name);
      if (!/^(hwp|hwpx|docx|doc|pdf|md|markdown|txt|html?)$/.test(ext)) continue;
      await app.openData(f.name, new Uint8Array(await f.arrayBuffer()), platform.droppedFilePath(f));
    }
  };

  const s = tab.settings;
  const total = pageNumAt(s, pageCount - 1);

  const pages = [];
  const chrome = [];
  // 줄 번호: 쪽 나누기가 끝난 화면에서 줄 자리를 잰다 (켜진 문서만)
  const lineMarks = s.lineNumbers ? lineMarksOf(tab) : [];
  // 변경 막대: 변경 내용(넣음·지움)이 있는 줄의 왼쪽 여백
  const bars = changeBarsOf(tab);
  // 쪽마다 감출 것 (한글의 감추기)
  const hides = pageHidesOf(tab);
  for (let k = 0; k < pageCount; k++) {
    const pl = plans[k];
    const g = pl.g;
    const top = pl.top;
    const left = pl.left;
    const z = hfZones(pl.settings, g);
    // 쪽 테두리/배경·바탕쪽: 용지와, 용지를 덮는 쪽 경계 가리개에 같은 그림을 깐다
    const hide = hides.get(k) || '';
    const paint = pagePaintHtml(pl.settings, g, k, hide, pageCount);
    const next = plans[k + 1];
    const nextPaint = next ? pagePaintHtml(next.settings, next.g, k + 1, hides.get(k + 1) || '', pageCount) : '';
    pages.push(
      <div key={k} className="paper" style={{ top, left, width: g.W, height: g.H, ...(pageBackgroundStyle(s, k) || {}) }}>
        {paint && <div className="pg-paint-host" dangerouslySetInnerHTML={{ __html: paint }} />}
        <Corners g={g} />
      </div>,
    );
    // 쪽 경계 가리개 (본문 끝 → 다음 쪽 본문 시작). 다음 쪽의 용지가 다를 수 있다
    const maskTop = top + g.mt + g.contentH;
    // 표 줄이 본문 끝 아래로 나온 쪽(한글처럼 글이 다 들어간 줄은 넘기지 않는다): 그 높이만큼은 가리지 않는다
    const over = Math.min(g.mb, Math.max(0, ...(tab.layout.overs || []).filter((o) => o.page === k).map((o) => o.h)));
    chrome.push(
      <div key={'m' + k} className="mask" style={{ top: maskTop, width: W, height: next ? next.top + next.g.mt - maskTop : g.mb }}>
        <div className="m-paper" style={{ top: over, left, width: g.W, height: g.mb - over, ...(pageBackgroundStyle(s, k, g.mt + g.contentH + over) || {}) }}>
          {paint && <div className="pg-paint-host" style={{ top: -(g.mt + g.contentH + over) }} dangerouslySetInnerHTML={{ __html: paint }} />}
        </div>
        {next && <div className="m-gap" style={{ top: g.mb, height: g.gap }} />}
        {next && (
          <div className="m-paper" style={{ top: next.top - maskTop, left: next.left, width: next.g.W, height: next.g.mt, ...(pageBackgroundStyle(s, k + 1) || {}) }}>
            {nextPaint && <div className="pg-paint-host" dangerouslySetInnerHTML={{ __html: nextPaint }} />}
          </div>
        )}
      </div>,
    );
    // 이 쪽의 설정 (구역마다 다른 머리말·꼬리말·쪽 번호를 담은 것)
    const ps = pl.settings;
    const num = pageNumAt(ps, k);
    const hfStyle = (align: string): React.CSSProperties => ({
      left: left + g.ml,
      width: g.contentW,
      justifyContent: align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center',
    });
    // 표·그림이 든 머리말/꼬리말은 한글처럼 영역 위쪽부터 모양 그대로 그린다
    // 첫 쪽 감추기 (표지): 영역은 그대로 두고(두 번 눌러 편집) 내용만 그리지 않는다
    // 이 쪽의 머리말·꼬리말 (짝수 쪽, 시작 쪽, 첫 쪽 감추기). 없는 쪽도 영역은 둔다 (두 번 눌러 편집)
    const hd = hide.includes('h') ? null : hfAt(ps, 'header', k);
    const ft = hide.includes('f') ? null : hfAt(ps, 'footer', k);
    const hRich = hd ? hfRichHtml(hd) : null;
    const fRich = ft ? hfRichHtml(ft) : null;
    const rich = (html: string) => <div className={'kdoc-content hf-rich' + (ps.hwpMetrics ? ' hwp-metrics' : '')} dangerouslySetInnerHTML={{ __html: layoutTabsHtml(hfText(html, num, total, ps.pageNumber.format), g.contentW) }} />;
    chrome.push(
      <div
        key={'h' + k}
        className={'hf-zone' + (hd?.text || hRich ? '' : ' empty') + (hRich ? ' rich' : '')}
        data-hint="머리말 (두 번 누르면 편집)"
        style={{ ...hfStyle((hd || ps.header).align), top: top + z.header.top, height: z.header.height, alignItems: hRich && hd?.valign === 'bottom' ? 'flex-end' : hRich && hd?.valign === 'middle' ? 'center' : 'flex-start' }}
        onDoubleClick={() => app.openDialog('headerFooter', { tab: 'header' })}
      >
        {hRich ? rich(hRich) : hd?.text ? hfText(hd.text, num, total, ps.pageNumber.format) : ''}
      </div>,
      <div
        key={'f' + k}
        className={'hf-zone' + (ft?.text || fRich ? '' : ' empty') + (fRich ? ' rich' : '')}
        data-hint="꼬리말 (두 번 누르면 편집)"
        style={{ ...hfStyle((ft || ps.footer).align), top: top + z.footer.top, height: z.footer.height, alignItems: fRich ? (ft?.valign === 'bottom' ? 'flex-end' : ft?.valign === 'middle' ? 'center' : 'flex-start') : 'flex-end' }}
        onDoubleClick={() => app.openDialog('headerFooter', { tab: 'footer' })}
      >
        {fRich ? rich(fRich) : ft?.text ? hfText(ft.text, num, total, ps.pageNumber.format) : ''}
      </div>,
    );
    if (pageNumShown(ps, k) && !hide.includes('n')) {
      const [v, h] = ps.pageNumber.pos.split('-');
      const zz = v === 'top' ? z.header : z.footer;
      chrome.push(
        <div
          key={'n' + k}
          className="page-num"
          style={{
            top: top + zz.top,
            height: zz.height,
            left: left + g.ml,
            width: g.contentW,
            display: 'flex',
            alignItems: v === 'top' ? 'flex-start' : 'flex-end',
            justifyContent: h === 'left' ? 'flex-start' : h === 'right' ? 'flex-end' : 'center',
          }}
        >
          <span style={pageNumStyle(ps, v === 'top')} dangerouslySetInnerHTML={{ __html: pageNumHtml(ps, num) }} />
        </div>,
      );
    }
    // 표가 이어지는 쪽 맨 위의 제목 줄 (쪽 나누기가 비워 둔 자리)
    if (tab.layout.repeats?.some((r) => r.page === k) || tab.layout.cuts?.some((c) => c.page === k || c.page === k - 1) || tab.layout.colLines?.some((c) => c.page === k)) {
      chrome.push(<div key={'rh' + k} className="pg-repeat-layer" style={{ position: 'absolute', left, top, width: g.W, height: g.H, pointerEvents: 'none' }} dangerouslySetInnerHTML={{ __html: repeatHeadsHtml(tab, g, k) }} />);
    }
    const fns = tab.layout.footnotes.filter((f) => f.page === k);
    if (fns.length) {
      chrome.push(
        <div key={'fn' + k} className="fn-area" style={{ left: left + g.ml, width: g.contentW, top: top + g.mt + g.contentH, transform: 'translateY(-100%)', fontSize: FN_FONT_PX, lineHeight: FN_LINE }}>
          <div className="fn-sep" style={{ height: FN_SEP }} />
          {fns.map((f) => (
            <div key={f.num} className="fn-item" title="두 번 누르면 각주 편집" onDoubleClick={() => app.openDialog('footnote', { pos: findFootnotePos(tab, f.num), text: f.text })}>
              {f.num}) {f.text}
            </div>
          ))}
        </div>,
      );
    }
    const ens = (tab.layout.endnotes || []).filter((f) => f.page === k);
    if (ens.length) {
      chrome.push(
        <div key={'en' + k} className="en-area" style={{ left: left + g.ml, width: g.contentW, top: top + g.mt, fontSize: FN_FONT_PX, lineHeight: EN_LINE }}>
          {ens.map((f) => (
            <div key={f.num} className="en-item" style={{ top: f.y }} title="두 번 누르면 미주 편집" onDoubleClick={() => app.openDialog('footnote', { pos: findFootnotePos(tab, f.num, 'end'), text: f.text, kind: 'end' })}>
              {f.num}) {f.text}
            </div>
          ))}
        </div>,
      );
    }
    if (s.lineNumbers)
      for (const b of lineNumberBoxes(lineMarks, g, k, s.lineNumbers))
        chrome.push(
          <div key={`ln${k}-${b.n}-${b.top}`} className="line-num" style={{ left: left + b.left, top: top + b.top, width: b.width, height: b.height, lineHeight: b.height + 'px', fontFamily: LINE_NUM_FONT, fontSize: LINE_NUM_PX }}>
            {b.n}
          </div>,
        );
    for (const b of changeBarBoxes(bars, g, k)) chrome.push(<div key={`cb${k}-${b.top}`} className="change-bar" style={{ left: left + b.left, top: top + b.top, height: b.height, borderLeftColor: b.color }} />);
    chrome.push(
      <div key={'l' + k} className="page-label" style={{ top: top + 4 }}>
        {k + 1}
      </div>,
    );
  }

  return (
    <div
      className={'workspace' + (active ? '' : ' hidden-doc') + (hidden ? ' mp-hidden' : '') + (tab.settings.fixedLines ? ' fixed-lines' : '') + (tab.settings.hwpMetrics ? ' hwp-metrics' : '')}
      data-doc={tab.id}
      ref={wsRef}
      onWheel={onWheel}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
      onScroll={() => window.dispatchEvent(new Event('kite:scroll'))}
    >
      <div className="stage-wrap" style={{ width: W * zoom, height: stageH * zoom + 64 }}>
        <div className="stage" ref={stageRef} style={{ width: W, height: stageH, transform: `scale(${zoom})`, ['--k-hair' as any]: `${(1 / (zoom || 1)).toFixed(3)}px` }} onMouseDown={onStageMouseDown}>
          {/* 쪽 수가 바뀌면 용지·쪽 장식 묶음을 새로 만든다: 형제 앞에 수천 개를 하나씩 끼우면 React 가 끼울 때마다
              뒤 형제를 끝까지 훑어(getHostSibling) 쪽 수의 제곱만큼 걸린다 (1만 6천 쪽 문서) */}
          <div className="pages-layer" key={'p' + pageCount}>
            {pages}
          </div>
          <div
            className="editor-host"
            style={{ left: hostLeft, top: g.mt, width: g.contentW }}
            onMouseUp={() => app.painter && setTimeout(applyFormatPainter, 0)}
            onContextMenu={(e) => {
              e.preventDefault();
              showContextMenu(e.clientX, e.clientY, tab);
            }}
          >
            <EditorContent editor={tab.editor} style={{ minHeight: lastPlan.contentTop + lastPlan.g.contentH }} />
          </div>
          <div className="chrome-layer" key={'c' + pageCount}>
            {chrome}
          </div>
        </div>
      </div>
    </div>
  );
}

function Corners({ g }: { g: PageGeom }) {
  const L = 14;
  const x0 = g.ml;
  const x1 = g.W - g.mr;
  const y0 = g.mt;
  const y1 = g.H - g.mb;
  const st = (x: number, y: number, bl: string): React.CSSProperties => ({ left: x, top: y, width: L, height: L, borderWidth: bl });
  return (
    <>
      <div className="corner" style={st(x0 - L, y0 - L, '0 1px 1px 0')} />
      <div className="corner" style={st(x1, y0 - L, '0 0 1px 1px')} />
      <div className="corner" style={st(x0 - L, y1, '1px 1px 0 0')} />
      <div className="corner" style={st(x1, y1, '1px 0 0 1px')} />
    </>
  );
}

function findFootnotePos(tab: DocTab, num: number, kind: 'end' | null = null): number | null {
  let i = 0;
  let found: number | null = null;
  tab.editor.state.doc.descendants((n, pos) => {
    if (found != null) return false;
    if (n.type.name === 'footnote' && (n.attrs.kind === 'end') === (kind === 'end')) {
      i++;
      if (i === num) found = pos;
    }
    return true;
  });
  return found;
}

/** 현재 커서가 있는 쪽 (1부터) */
export function caretPage(tab: DocTab): number {
  try {
    const view = tab.editor.view;
    const c = view.coordsAtPos(view.state.selection.head);
    const r = view.dom.getBoundingClientRect();
    const plans = planPages(tab.settings, tab.layout.pageCount, tab.layout.pageSetups, stageWidth(tab.settings, tab.editor.state.doc), PAGE_GAP, tab.layout.pageHfs, pageNumStartsOf(tab));
    const y = (c.top - r.top) / (viewState.zoom || 1);
    return Math.max(1, Math.min(tab.layout.pageCount, pageAtY(plans, y) + 1));
  } catch {
    return 1;
  }
}
