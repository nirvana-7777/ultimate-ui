import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { upNextCountdown, type UpNextEntry, type UpNextSource } from '@/lib/upNext';
import type { TvBackend } from './backend';

const POLL_MS = 1000;
/** The next episode is looked up once the video has run this long. */
const ASK_AFTER_S = 5;

/**
 * Binge watching on the TV. While an episode plays, the player is polled every second: shortly after the
 * start the next episode is looked up (source), in its last seconds the card is due, and when the
 * episode ends TvApp takes the entry and starts it.
 */
export function useTvUpNext(
  backend: TvBackend,
  /** Identity of the playing video, null when none plays. */
  key: string | null,
  playing: boolean,
  source: MutableRefObject<UpNextSource | null>
) {
  const [entry, setEntry] = useState<UpNextEntry | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const entryRef = useRef<UpNextEntry | null>(null);
  const dismissed = useRef(false);
  const askedFor = useRef<string | null>(null);

  // Another video: forget the previous one's next episode.
  useEffect(() => {
    entryRef.current = null;
    dismissed.current = false;
    askedFor.current = null;
    setEntry(null);
    setLeft(null);
  }, [key]);

  useEffect(() => {
    if (!key || !playing || !source.current) return;
    let alive = true;
    const poll = () =>
      backend
        .status()
        .then((p) => {
          if (!alive) return;
          const position = p.positionMs / 1000;
          const duration = p.durationMs / 1000;
          const src = source.current;
          if (src && askedFor.current !== key && position >= ASK_AFTER_S) {
            askedFor.current = key;
            src()
              .then((e) => {
                // Still the same video?
                if (!e || askedFor.current !== key) return;
                entryRef.current = e;
                setEntry(e);
              })
              .catch(() => undefined); // nothing follows
          }
          setLeft(entryRef.current && !dismissed.current ? upNextCountdown(position, duration) : null);
        })
        .catch(() => undefined);
    const timer = window.setInterval(poll, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [backend, key, playing, source]);

  /** The entry to start now (once); null when there is none or the viewer said no. */
  const take = useCallback((): UpNextEntry | null => {
    const e = entryRef.current;
    if (!e || dismissed.current) return null;
    dismissed.current = true;
    setLeft(null);
    return e;
  }, []);

  const dismiss = useCallback(() => {
    dismissed.current = true;
    setLeft(null);
  }, []);

  return { entry, secondsLeft: left, visible: left !== null && !!entry, take, dismiss };
}
