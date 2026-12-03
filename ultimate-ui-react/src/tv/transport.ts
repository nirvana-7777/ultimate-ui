import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlayerStatus } from '@/lib/nativePlayer';
import type { TvBackend } from './backend';

export type TransportAction = 'rewind' | 'forward' | 'toggle' | 'stop';

/** Seek step by how fast the key is pressed: single presses are fine, held-down presses cover a film. */
const stepFor = (streak: number) => (streak >= 16 ? 120_000 : streak >= 8 ? 60_000 : streak >= 3 ? 30_000 : 10_000);
/** Presses closer together than this count as one run. */
const STREAK_GAP_MS = 700;
/** The seek itself is sent once the keys rest for this long; until then the bar shows the target. */
const COMMIT_MS = 400;
/** Moving the bar by hand (Up, then Left / Right) is applied on OK, or by itself after this pause. */
export const SCRUB_COMMIT_MS = 2500;
const FLASH_MS = 350;

/**
 * State of a catchup, recording or event that plays: position and duration polled from the
 * player, quick seeking (Left/Right pile up into one seek) and pause. Inactive while live.
 */
export function useTransport(backend: TvBackend, active: boolean, fast: boolean, resetKey: string) {
  const [status, setStatus] = useState<PlayerStatus | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const [flash, setFlash] = useState<TransportAction | null>(null);
  /** The progress bar has the focus: Left / Right move it, OK applies. */
  const [barFocus, setBarFocus] = useState(false);

  const statusRef = useRef<PlayerStatus | null>(null);
  statusRef.current = status;
  const seekState = useRef({ pos: null as number | null, lastAt: 0, streak: 0 });
  const commitTimer = useRef<number>();
  const flashTimer = useRef<number>();

  const flashButton = useCallback((action: TransportAction) => {
    setFlash(action);
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), FLASH_MS);
  }, []);

  // A different stream starts: forget everything about the previous one.
  useEffect(() => {
    window.clearTimeout(commitTimer.current);
    seekState.current = { pos: null, lastAt: 0, streak: 0 };
    setStatus(null);
    setTarget(null);
    setBarFocus(false);
  }, [resetKey]);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    const poll = () => {
      backend
        .status()
        .then((s) => alive && setStatus(s))
        .catch(() => undefined);
    };
    poll();
    const t = window.setInterval(poll, fast ? 500 : 2000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [backend, active, fast, resetKey]);

  useEffect(
    () => () => {
      window.clearTimeout(commitTimer.current);
      window.clearTimeout(flashTimer.current);
    },
    []
  );

  /** Sends the pending seek now (OK on the bar, or the pause after the last key) and releases the bar. */
  const commit = useCallback(() => {
    window.clearTimeout(commitTimer.current);
    setBarFocus(false);
    const st = seekState.current;
    const next = st.pos;
    if (next === null) return;
    void backend
      .seekTo(next)
      .catch(() => undefined)
      .finally(() => {
        st.pos = null;
        setTarget(null);
        setStatus((s) => (s ? { ...s, positionMs: next } : s));
      });
  }, [backend]);

  /** Drops the pending seek and releases the bar. */
  const cancel = useCallback(() => {
    window.clearTimeout(commitTimer.current);
    seekState.current.pos = null;
    setTarget(null);
    setBarFocus(false);
  }, []);

  /** Up: the progress bar takes the focus. False when the stream cannot seek. */
  const focusBar = useCallback((): boolean => {
    if (statusRef.current && !statusRef.current.seekable) return false;
    setBarFocus(true);
    return true;
  }, []);

  /** One step back (-1) or forward (+1). False when the stream cannot seek (e.g. a plain TS stream). */
  const seek = useCallback(
    (direction: 1 | -1, delayMs = COMMIT_MS): boolean => {
      const cur = statusRef.current;
      if (cur && !cur.seekable) return false;
      const st = seekState.current;
      const now = Date.now();
      st.streak = now - st.lastAt < STREAK_GAP_MS ? st.streak + 1 : 0;
      st.lastAt = now;
      const base = st.pos ?? cur?.positionMs ?? 0;
      let next = Math.max(0, base + direction * stepFor(st.streak));
      if (cur && cur.durationMs > 0) next = Math.min(next, cur.durationMs);
      st.pos = next;
      setTarget(next);
      flashButton(direction < 0 ? 'rewind' : 'forward');
      window.clearTimeout(commitTimer.current);
      commitTimer.current = window.setTimeout(commit, delayMs);
      return true;
    },
    [commit, flashButton]
  );

  /** Pause or resume; resolves true while playing. */
  const toggle = useCallback(async (): Promise<boolean> => {
    flashButton('toggle');
    try {
      const playing = await backend.playPause();
      setStatus((s) => (s ? { ...s, playing } : s));
      return playing;
    } catch {
      return statusRef.current?.playing ?? true;
    }
  }, [backend, flashButton]);

  return {
    status,
    /** Where the bar points: the seek target while seeking, otherwise the player's position. */
    positionMs: target ?? status?.positionMs ?? 0,
    flash,
    flashButton,
    barFocus,
    focusBar,
    commit,
    cancel,
    seek,
    toggle,
  };
}
