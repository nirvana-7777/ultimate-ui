import { findBookmark, loadBookmarks, saveBookmark, MIN_POSITION, type BookmarkTarget } from '@/lib/bookmarks';

const SAVE_EVERY_MS = 30_000;

/**
 * Web player: where to start, and saving while it plays (every 30 s, on pause, at the end, on
 * leaving). The position is remembered from timeupdate, so it survives the player being torn down.
 */
export function trackProgress(video: HTMLVideoElement, target: BookmarkTarget) {
  let position = 0;
  let duration = 0;
  let saved = -1;
  let started = false;
  let timer: number | undefined;

  const save = (leaving = false) => {
    if (!started || position < MIN_POSITION || Math.abs(position - saved) < 3) return;
    saved = position;
    saveBookmark(target, position, duration, leaving);
  };
  const onTime = () => {
    position = video.currentTime;
    if (Number.isFinite(video.duration)) duration = video.duration;
  };
  const onPause = () => !video.ended && save();
  const onEnded = () => {
    saved = position;
    saveBookmark(target, -1, duration);
  };
  const onHide = () => save(true);

  return {
    /** Saved position in seconds, 0 = from the beginning. */
    async startAt(): Promise<number> {
      if (target.fromStart) return 0;
      // A slow list must not hold the picture back for long.
      await Promise.race([loadBookmarks(), new Promise((r) => setTimeout(r, 4000))]);
      return findBookmark(target.provider, target.id)?.position ?? 0;
    },
    start() {
      if (started) return;
      started = true;
      video.addEventListener('timeupdate', onTime);
      video.addEventListener('pause', onPause);
      video.addEventListener('ended', onEnded);
      window.addEventListener('pagehide', onHide);
      timer = window.setInterval(() => !video.paused && save(), SAVE_EVERY_MS);
    },
    stop() {
      if (!video.ended) save();
      started = false;
      window.clearInterval(timer);
      video.removeEventListener('timeupdate', onTime);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onEnded);
      window.removeEventListener('pagehide', onHide);
    },
  };
}
