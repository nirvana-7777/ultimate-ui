import { useEffect, useRef } from 'react';
import { findBookmark, loadBookmarks, saveBookmark, MIN_POSITION, type BookmarkTarget } from '@/lib/bookmarks';
import type { TvBackend } from './backend';
import type { VodVideo } from './vod';

const POLL_MS = 5000;
/** Every 6th poll: 30 s. */
const SAVE_EVERY = 6;

/**
 * Resume and report the VOD video the TV plays. Starts when its first picture shows: seeks to the
 * saved position, then saves every 30 s, on pause, at the end and when the video is left.
 */
export function useTvBookmarks(
  backend: TvBackend,
  state: { vod?: VodVideo | null; status: string },
  fromStart: React.MutableRefObject<boolean>
) {
  const video = state.vod ?? null;
  const session = useRef<{ target: BookmarkTarget; position: number; duration: number; saved: number; done: boolean } | null>(null);
  const started = useRef(false);

  const flush = (leaving = false) => {
    const s = session.current;
    if (!s || s.done || s.position < MIN_POSITION || Math.abs(s.position - s.saved) < 3) return;
    s.saved = s.position;
    saveBookmark(s.target, s.position, s.duration, leaving);
  };

  // A new start (also retry) of a video, or leaving it.
  const loadingKey = video && state.status === 'loading' ? video : null;
  useEffect(() => {
    void loadBookmarks();
  }, []);
  useEffect(() => {
    if (loadingKey) {
      flush(); // retry after an error: keep where it broke off
      started.current = false;
      session.current = null;
    }
  }, [loadingKey]);
  useEffect(
    () => () => {
      flush();
      session.current = null;
      started.current = false;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [video]
  );

  useEffect(() => {
    if (!video) return;
    if (state.status === 'ended') {
      const s = session.current;
      if (s && !s.done) {
        s.done = true;
        saveBookmark(s.target, -1, s.duration);
      }
      return;
    }
    if (state.status !== 'playing' || started.current) return;
    started.current = true;
    const saved = fromStart.current ? 0 : (findBookmark(video.provider, video.id)?.position ?? 0);
    fromStart.current = false;
    if (saved) void backend.seekTo(saved * 1000).catch(() => undefined);
    session.current = {
      target: { provider: video.provider, id: video.id, title: video.name, durationSeconds: video.durationSeconds },
      position: 0,
      duration: video.durationSeconds ?? 0,
      saved: saved,
      done: false,
    };
  }, [backend, video, state.status, fromStart]);

  useEffect(() => {
    if (!video) return;
    let alive = true;
    let ticks = 0;
    let wasPlaying = true;
    const poll = () =>
      backend
        .status()
        .then((p) => {
          const s = session.current;
          if (!alive || !s) return;
          s.position = p.positionMs / 1000;
          if (p.durationMs > 0) s.duration = p.durationMs / 1000;
          if (++ticks % SAVE_EVERY === 0 || (wasPlaying && !p.playing)) flush();
          wasPlaying = p.playing;
        })
        .catch(() => undefined);
    const timer = window.setInterval(poll, POLL_MS);
    // Home button / standby: ask once more and send it off.
    const onHide = () => document.visibilityState === 'hidden' && flush(true);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onHide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend, video]);
}
