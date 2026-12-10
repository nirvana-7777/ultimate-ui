/**
 * Pure helpers for timeshift playback (pause / rewind inside live TV).
 * Kept free of Shaka/DOM types so they can be reasoned about (and tested) on their own.
 */

/** Shaka's seekable range in seconds (presentation time). */
export interface SeekRange {
  start: number;
  end: number;
}

/**
 * The playhead of a live stream sits a few seconds behind the live edge
 * (suggestedPresentationDelay, ~16 s on Magenta2). Anything inside this
 * distance still counts as "live".
 */
export const NEAR_LIVE_SECONDS = 30;

export function clampToRange(time: number, range: SeekRange): number {
  return Math.min(Math.max(time, range.start), range.end);
}

/** Seconds the playhead is behind the live edge (never negative). */
export function lagBehindLive(currentTime: number, range: SeekRange): number {
  return Math.max(0, range.end - currentTime);
}

export function isNearLive(lagSeconds: number | null): boolean {
  return lagSeconds === null || lagSeconds <= NEAR_LIVE_SECONDS;
}

/** "−4:05" / "−1:02:03" (U+2212 minus, like the rest of the UI's time labels). */
export function formatLag(lagSeconds: number): string {
  const total = Math.max(0, Math.round(lagSeconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return `\u2212${h > 0 ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}

/**
 * Where to put the playhead after the timeshift manifest was loaded, so the
 * picture continues exactly where the plain live stream was.
 *
 * Preferred: wall-clock time. Shaka maps the playhead to a Date
 * (getPlayheadTimeAsDate); the same instant before the switch (savedAt) and
 * right after the load (loadedAt, together with currentTime) gives the shift
 * between both timelines. Fallback without dates: keep the distance to the
 * live edge. offsetSec is an extra jump (e.g. -300 for "5 min back").
 */
export function resumePosition(args: {
  savedAt: Date | null;
  loadedAt: Date | null;
  currentTime: number;
  behindLiveSeconds: number;
  range: SeekRange;
  offsetSec: number;
}): number {
  const { savedAt, loadedAt, currentTime, behindLiveSeconds, range, offsetSec } = args;
  const base =
    savedAt && loadedAt
      ? currentTime - (loadedAt.getTime() - savedAt.getTime()) / 1000
      : range.end - behindLiveSeconds;
  return clampToRange(base + offsetSec, range);
}

/**
 * startBehindLiveMs value for a stream that must start at the beginning of its window (restart of a
 * running programme): larger than any window, the native player clamps it to the window start.
 */
export const START_AT_WINDOW_START_MS = 24 * 60 * 60 * 1000;
