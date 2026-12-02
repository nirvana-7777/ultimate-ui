import { useEffect, useRef } from 'react';

/** Pause before scrolling starts, at the end and after jumping back to the top (ms). */
const WAIT_MS = 2000;
/** Scroll speed in rem per second (1 rem = 1/120 of the screen width). */
const SPEED_REM_PER_S = 2.4;

interface Props {
  text: string;
  /** Class of the window: it must limit the height (max-height) and clip (overflow: hidden). */
  className?: string;
}

/**
 * Text in a fixed-height window. When it does not fit, it waits 2 s, scrolls to the end,
 * waits 2 s, jumps back to the top, waits 2 s and starts again. Short texts stay still.
 * Key it by the programme: the cycle restarts from the top whenever the text changes.
 */
export function AutoScrollText({ text, className }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const outer = box.current;
    const el = inner.current;
    if (!outer || !el) return;
    let alive = true;
    let timer = 0;
    let raf = 0;

    const setPos = (px: number) => {
      el.style.transform = px === 0 ? '' : `translate3d(0, ${-px}px, 0)`;
    };
    const wait = (fn: () => void) => {
      timer = window.setTimeout(() => alive && fn(), WAIT_MS);
    };

    const scroll = () => {
      // Measured each round: fonts or layout may have changed since the last one.
      const max = el.offsetHeight - outer.clientHeight;
      if (max <= 1) return wait(scroll);
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const speed = SPEED_REM_PER_S * rem;
      let pos = 0;
      let last = performance.now();
      const step = (now: number) => {
        if (!alive) return;
        pos = Math.min(max, pos + ((now - last) / 1000) * speed);
        last = now;
        setPos(pos);
        if (pos >= max) {
          wait(() => {
            setPos(0);
            wait(scroll);
          });
          return;
        }
        raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    };

    setPos(0);
    wait(scroll);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
      setPos(0);
    };
  }, [text]);

  return (
    <div ref={box} className={className}>
      <p ref={inner}>{text}</p>
    </div>
  );
}
