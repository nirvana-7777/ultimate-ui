import { useEffect, useRef } from 'react';

/** Pause before scrolling starts, at the end and after jumping back to the top (ms). */
const WAIT_MS = 2000;
/** Overflow up to this (rem) still counts as "fits". */
const FIT_TOLERANCE_REM = 0.3;
/** Scroll speed in rem per second (1 rem = 1/120 of the screen width). */
const SPEED_REM_PER_S = 2.4;

interface Props {
  text: string;
  /** Class of the text window: it must limit the height and clip (overflow: hidden). */
  className?: string;
}

/**
 * Text in a fixed-height window. When it does not fit, it waits 2 s, scrolls to the end,
 * waits 2 s, jumps back to the top, waits 2 s and starts again. Short texts stay still.
 * Key it by the programme: the cycle restarts from the top whenever the text changes.
 *
 * The window itself is scrolled (scrollTop) instead of moving a child with a transform:
 * there is no extra compositing layer that an old TV WebView could leave behind.
 */
export function AutoScrollText({ text, className }: Props) {
  const ref = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true;
    let timer = 0;
    let raf = 0;

    const wait = (fn: () => void) => {
      timer = window.setTimeout(() => alive && fn(), WAIT_MS);
    };

    const scroll = () => {
      // Measured each round: the window can change size (it gives way to the people row).
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const max = el.scrollHeight - el.clientHeight;
      // A few pixels of overflow are only the leading of the last line (or rounding of the
      // flex height): everything is readable, so nothing scrolls.
      if (max <= FIT_TOLERANCE_REM * rem) return wait(scroll);
      const speed = SPEED_REM_PER_S * rem;
      let pos = el.scrollTop;
      let last = performance.now();
      const step = (now: number) => {
        if (!alive) return;
        pos = Math.min(max, pos + ((now - last) / 1000) * speed);
        last = now;
        el.scrollTop = pos;
        if (pos >= max) {
          wait(() => {
            el.scrollTop = 0;
            wait(scroll);
          });
          return;
        }
        raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    };

    el.scrollTop = 0;
    wait(scroll);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
      el.scrollTop = 0;
    };
  }, [text]);

  return (
    <p ref={ref} className={className}>
      {text}
    </p>
  );
}
