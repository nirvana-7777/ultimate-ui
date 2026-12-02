import { useEffect } from 'react';

/** Already requested this session; the browser's HTTP cache holds the result. */
const requested = new Set<string>();
const MAX_REMEMBERED = 1500;

/**
 * Loads images in the background so they are in the browser cache when the details need them.
 * Starts only after the selection has rested for `idleMs` (the selected programme's own images
 * come first), loads a few at a time, in the given order, and gives up the rest of the list as
 * soon as the list changes (the selection moved on). Failures are ignored.
 */
export function usePreloadImages(urls: string[], idleMs = 600, concurrency = 2): void {
  const key = urls.join('\n');
  useEffect(() => {
    const queue = urls.filter((u) => u && !requested.has(u));
    if (queue.length === 0) return;
    let alive = true;
    let active = 0;

    const pump = () => {
      while (alive && active < concurrency && queue.length > 0) {
        const url = queue.shift()!;
        if (requested.size > MAX_REMEMBERED) requested.clear();
        requested.add(url);
        active++;
        const img = new Image();
        img.decoding = 'async';
        const done = () => {
          active--;
          pump();
        };
        img.onload = done;
        img.onerror = done;
        img.src = url;
      }
    };

    const timer = window.setTimeout(pump, idleMs);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, idleMs, concurrency]);
}
