import { useEffect, useRef, type RefObject } from 'react';

interface Options {
  /** Swipe right: go one level up (timeline → channels → providers). */
  onBack: () => void;
  /** Swipe left: go one level down again (only where there is something to go to). */
  onForward: () => void;
  /** Gestures are only wanted while the drill-down layout is active. */
  mediaQuery?: string;
}

const MIN_DISTANCE = 64; // px horizontally
const DIRECTION_RATIO = 1.5; // clearly more horizontal than vertical
const MAX_DURATION = 700; // ms; slower drags are scrolling/selecting, not swiping
const EDGE_GUARD = 24; // px; browsers use the screen edges for their own back/forward swipe

/** Things that must keep their own horizontal gestures or input. */
const IGNORE = 'input, textarea, select, video, .floating-player, [role="dialog"], [data-no-swipe]';

function insideHorizontalScroller(target: EventTarget | null, root: HTMLElement): boolean {
  let el = target instanceof HTMLElement ? target : null;
  while (el && el !== root) {
    if (el.scrollWidth > el.clientWidth + 1) {
      const ox = getComputedStyle(el).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
    el = el.parentElement;
  }
  return false;
}

/**
 * Horizontal swipe navigation for the EPG drill-down on touch devices.
 * Does nothing on wide screens, in horizontally scrollable lanes (e.g. the person
 * lane), in inputs, the player or dialogs, and near the screen edges.
 */
export function useSwipeNavigation(
  ref: RefObject<HTMLElement>,
  { onBack, onForward, mediaQuery = '(max-width: 900px)' }: Options
) {
  const handlers = useRef({ onBack, onForward });
  handlers.current = { onBack, onForward };

  useEffect(() => {
    const root = ref.current;
    if (!root) return;

    let start: { x: number; y: number; t: number } | null = null;

    const onStart = (e: TouchEvent) => {
      start = null;
      if (e.touches.length !== 1) return;
      if (!window.matchMedia(mediaQuery).matches) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest(IGNORE)) return;
      const t = e.touches[0];
      if (t.clientX < EDGE_GUARD || t.clientX > window.innerWidth - EDGE_GUARD) return;
      if (insideHorizontalScroller(e.target, root)) return;
      start = { x: t.clientX, y: t.clientY, t: Date.now() };
    };

    const onEnd = (e: TouchEvent) => {
      if (!start) return;
      const s = start;
      start = null;
      const t = e.changedTouches[0];
      if (!t) return;
      const dx = t.clientX - s.x;
      const dy = t.clientY - s.y;
      if (Date.now() - s.t > MAX_DURATION) return;
      if (Math.abs(dx) < MIN_DISTANCE || Math.abs(dx) < Math.abs(dy) * DIRECTION_RATIO) return;
      if (window.getSelection()?.toString()) return; // user is selecting text
      if (dx > 0) handlers.current.onBack();
      else handlers.current.onForward();
    };

    const onCancel = () => {
      start = null;
    };

    root.addEventListener('touchstart', onStart, { passive: true });
    root.addEventListener('touchend', onEnd, { passive: true });
    root.addEventListener('touchcancel', onCancel, { passive: true });
    return () => {
      root.removeEventListener('touchstart', onStart);
      root.removeEventListener('touchend', onEnd);
      root.removeEventListener('touchcancel', onCancel);
    };
  }, [ref, mediaQuery]);
}
