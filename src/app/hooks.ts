import { useEffect, useReducer, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { Editor } from '@tiptap/react';
import { app } from './controller';

/** 앱 상태 변경 시 다시 그리기 */
export function useApp() {
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => app.subscribe(force), []);
  return app;
}

export interface PinchZoomOptions {
  /** 현재 배율 읽기 (기본: app.zoom) */
  getZoom?: () => number;
  /** 배율 적용 (pinching=true 동안은 저장·여러 쪽 전환을 미룬다) */
  setZoom?: (z: number, pinching: boolean) => void;
  /** 두 손가락을 뗐을 때 마무리 (기본: app.finishPinchZoom) */
  onEnd?: (startZoom: number) => void;
  /** 배율이 적용되는 안쪽 틀 선택자 (이 틀 기준으로 두 손가락 가운데 지점을 고정한다) */
  anchorSelector?: string;
  /** 활성 여부 (모달처럼 열렸을 때만 붙이는 경우) */
  enabled?: boolean;
}

let zoomHudEl: HTMLDivElement | null = null;
let zoomHudTimer: ReturnType<typeof setTimeout> | null = null;

function showZoomHud(zoom: number, fadeAfter = false) {
  if (typeof document === 'undefined') return;
  if (!zoomHudEl || !zoomHudEl.isConnected) {
    zoomHudEl = document.createElement('div');
    zoomHudEl.className = 'zoom-hud';
    document.body.appendChild(zoomHudEl);
  }
  zoomHudEl.textContent = `${Math.round(zoom * 100)}%`;
  zoomHudEl.classList.add('show');
  if (zoomHudTimer) {
    clearTimeout(zoomHudTimer);
    zoomHudTimer = null;
  }
  if (fadeAfter) {
    zoomHudTimer = setTimeout(() => {
      zoomHudEl?.classList.remove('show');
      zoomHudTimer = null;
    }, 650);
  }
}

/**
 * 두 손가락으로 벌리고 오므려 확대/축소 (터치 화면).
 * - 캡처 단계에서 non-passive 로 받아 편집기(ProseMirror)의 선택·스크롤·키보드 팝업과 부딪치지 않게 한다.
 * - 두 손가락 가운데 지점의 문서 좌표를 고정한 채 배율과 스크롤을 같은 프레임에 맞춘다.
 */
export function usePinchZoom(ref: RefObject<HTMLElement | null>, opts?: PinchZoomOptions) {
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const enabled = opts?.enabled ?? true;

  useEffect(() => {
    if (!enabled) return;
    const el = ref.current;
    if (!el) return;

    let active = false;
    let moved = false;
    let d0 = 0;
    let z0 = 1;
    let docX = 0;
    let docY = 0;
    let curMidX = 0;
    let curMidY = 0;
    let want = 1;
    let raf = 0;
    let suppressUntil = 0;
    let anchor: HTMLElement | null = null;

    const getZ = () => optsRef.current?.getZoom?.() ?? app.zoom;
    const setZ = (z: number, pinching: boolean) => {
      if (optsRef.current?.setZoom) optsRef.current.setZoom(z, pinching);
      else app.setZoom(z, 'custom', { pinching });
    };
    const endZ = (startZ: number) => {
      if (optsRef.current?.onEnd) optsRef.current.onEnd(startZ);
      else app.finishPinchZoom(startZ);
    };

    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const mid = (t: TouchList) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
    const findAnchor = () => {
      const sel = optsRef.current?.anchorSelector;
      return (sel ? el.querySelector<HTMLElement>(sel) : null) || (el.firstElementChild as HTMLElement | null);
    };

    const begin = (t: TouchList) => {
      const d = dist(t);
      if (d < 10) return false;
      d0 = d;
      z0 = getZ() || 1;
      want = z0;
      moved = false;
      const m = mid(t);
      curMidX = m.x;
      curMidY = m.y;
      anchor = findAnchor();
      if (anchor) {
        const r = anchor.getBoundingClientRect();
        docX = (m.x - r.left) / z0;
        docY = (m.y - r.top) / z0;
      }
      active = true;
      return true;
    };

    const applyFrame = () => {
      raf = 0;
      if (!active) return;
      flushSync(() => setZ(want, true));
      const zNow = getZ() || 1;
      showZoomHud(zNow);
      const a = anchor?.isConnected ? anchor : findAnchor();
      if (a) {
        const r = a.getBoundingClientRect();
        const dx = r.left + docX * zNow - curMidX;
        const dy = r.top + docY * zNow - curMidY;
        if (Math.abs(dx) > 0.5) el.scrollLeft += dx;
        if (Math.abs(dy) > 0.5) el.scrollTop += dy;
      }
    };

    const finish = () => {
      if (!active) return;
      if (raf) {
        cancelAnimationFrame(raf);
        applyFrame();
      }
      const didMove = moved;
      active = false;
      moved = false;
      d0 = 0;
      anchor = null;
      suppressUntil = performance.now() + 250;
      if (didMove) {
        endZ(z0);
        showZoomHud(getZ(), true);
      }
    };

    const onStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        begin(e.touches);
      } else if (active && e.touches.length > 2) {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
      }
    };

    const onMove = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      if (!active && !begin(e.touches)) return;
      const d = dist(e.touches);
      if (d < 10) return;
      moved = true;
      want = (z0 * d) / d0;
      const m = mid(e.touches);
      curMidX = m.x;
      curMidY = m.y;
      if (!raf) raf = requestAnimationFrame(applyFrame);
    };

    const onEnd = (e: TouchEvent) => {
      if (active) {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        if (e.touches.length < 2) finish();
      } else if (e.touches.length === 0 && performance.now() < suppressUntil) {
        // 두 손가락 중 하나를 조금 늦게 뗄 때 남은 손가락이 편집기를 눌러 키보드가 올라오지 않게
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
      }
    };

    const suppress = (e: MouseEvent) => {
      if (performance.now() < suppressUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    el.addEventListener('touchstart', onStart, { passive: false, capture: true });
    el.addEventListener('touchmove', onMove, { passive: false, capture: true });
    el.addEventListener('touchend', onEnd, { passive: false, capture: true });
    el.addEventListener('touchcancel', onEnd, { passive: false, capture: true });
    el.addEventListener('mousedown', suppress, true);
    el.addEventListener('click', suppress, true);
    return () => {
      el.removeEventListener('touchstart', onStart, true);
      el.removeEventListener('touchmove', onMove, true);
      el.removeEventListener('touchend', onEnd, true);
      el.removeEventListener('touchcancel', onEnd, true);
      el.removeEventListener('mousedown', suppress, true);
      el.removeEventListener('click', suppress, true);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [ref, enabled]);
}

/** 편집기 트랜잭션마다(프레임당 1회) 다시 그리기 */
export function useEditorTick(editor: Editor | null | undefined) {
  const [tick, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    if (!editor) return;
    let raf = 0;
    const h = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        force();
      });
    };
    editor.on('transaction', h);
    editor.on('focus', h);
    return () => {
      editor.off('transaction', h);
      editor.off('focus', h);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [editor]);
  return tick;
}
