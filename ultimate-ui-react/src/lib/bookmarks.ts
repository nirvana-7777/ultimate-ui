import { useEffect, useSyncExternalStore } from 'react';
import { api, ApiError, CSRF_HEADERS } from '@/lib/api';
import { apiUrl } from '@/lib/platform';
import { createLimiter } from '@/lib/limiter';
import { normalizeNode } from '@/tv/vod';

/**
 * Resume positions ("continue watching"), shared by web and TV. One list is loaded for everything:
 * cards only look their title up in it, so a progress bar never costs a request.
 */

export interface Bookmark {
  provider: string;
  id: string;
  position: number;
  duration?: number;
  title?: string;
  seriesTitle?: string;
  episodeName?: string;
  season?: number;
  episode?: number;
  image?: string;
  updated: number;
}

/** What a player needs to resume and report one title. */
export interface BookmarkTarget {
  provider: string;
  id: string;
  title?: string;
  durationSeconds?: number;
  /** Ignore the saved position. */
  fromStart?: boolean;
}

/** Below this nothing is saved: opening a title by mistake must not create an entry. */
export const MIN_POSITION = 10;
/** Same threshold as the backend's Bookmark model. */
const COMPLETED = 0.95;
const TTL_MS = 60_000;

interface State {
  items: Bookmark[];
  byKey: Map<string, Bookmark>;
  loading: boolean;
  loaded: boolean;
  error: string | null;
  failed: string[];
}

export const bookmarkKey = (provider: string, id: string) => `${provider}\u0000${id}`;

const index = (items: Bookmark[]) => new Map(items.map((b) => [bookmarkKey(b.provider, b.id), b]));

let state: State = { items: [], byKey: new Map(), loading: false, loaded: false, error: null, failed: [] };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
const setItems = (items: Bookmark[], patch: Partial<State> = {}) => set({ ...patch, items, byKey: index(items) });
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

let loadedAt = 0;
let inflight: Promise<void> | null = null;
/** Changes made while a list was on its way: the older answer must not undo them. */
const touched = new Map<string, Bookmark | null>();
/** Providers that answered "not supported": no further writes to them. */
const unsupported = new Set<string>();

// ------------------------------------------------------------- details cache

type Details = Pick<Bookmark, 'title' | 'image' | 'seriesTitle' | 'season' | 'episode' | 'duration'>;
const DETAILS_KEY = 'ultimate-ui.bookmarkDetails';
const DETAILS_MAX = 300;

const details = new Map<string, Details>(
  (() => {
    try {
      return JSON.parse(localStorage.getItem(DETAILS_KEY) ?? '[]') as [string, Details][];
    } catch {
      return [];
    }
  })()
);
let persistTimer: number | undefined;
function remember(key: string, d: Details) {
  details.delete(key);
  details.set(key, d);
  while (details.size > DETAILS_MAX) details.delete(details.keys().next().value!);
  window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(DETAILS_KEY, JSON.stringify([...details]));
    } catch {
      /* full or blocked: details are asked again next time */
    }
  }, 500);
}

const merge = (b: Bookmark, d: Details | undefined): Bookmark =>
  d
    ? {
        ...b,
        // The provider's own title wins: the looked-up one only fills a gap (it can name something else).
        title: b.title && b.title !== b.id ? b.title : (d.title ?? b.title),
        image: b.image ?? d.image,
        seriesTitle: b.seriesTitle ?? d.seriesTitle,
        season: b.season ?? d.season,
        episode: b.episode ?? d.episode,
        duration: b.duration ?? d.duration,
      }
    : b;

const limit = createLimiter(4);
const asked = new Set<string>();

/**
 * Picture and title of one entry. Providers report little more than the id (Magenta: no title,
 * RTL+: no picture), so the card asks the VOD tree once, when it is shown.
 */
export function enrichBookmark(b: Bookmark): void {
  const key = bookmarkKey(b.provider, b.id);
  if (asked.has(key) || details.has(key) || (b.image && b.title)) return;
  asked.add(key);
  const path = `/api/vod-tree/${encodeURIComponent(b.provider)}/${encodeURIComponent(b.id)}`;
  void limit(async () => {
    const data = await api.get<any>(path);
    const node = (Array.isArray(data?.entries) ? data.entries : [])
      .map((e: any) => normalizeNode(e, b.provider))
      .find((n: any) => n?.kind === 'item');
    if (!node || node.kind !== 'item') return;
    const d: Details = {
      title: node.name,
      image: node.logo,
      seriesTitle: node.seriesTitle,
      season: node.season,
      episode: node.episode,
      duration: node.durationSeconds,
    };
    remember(key, d);
    setItems(state.items.map((x) => (bookmarkKey(x.provider, x.id) === key ? merge(x, d) : x)));
  }).catch(() => undefined); // placeholder card; asked again after a reload
}

// ------------------------------------------------------------------ loading

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

function parse(r: any): Bookmark | null {
  const provider = str(r?.Provider);
  const id = str(r?.ContentId);
  if (!provider || !id || r.IsCompleted) return null;
  const b: Bookmark = {
    provider,
    id,
    position: num(r.PositionSeconds) ?? 0,
    duration: num(r.DurationSeconds),
    title: str(r.Title),
    seriesTitle: str(r.SeriesTitle),
    episodeName: str(r.EpisodeName),
    season: num(r.SeasonNumber),
    episode: num(r.EpisodeNumber),
    image: str(r.ThumbnailUrl),
    updated: Date.parse(r.LastUpdated) || 0,
  };
  return merge(b, details.get(bookmarkKey(provider, id)));
}

export function loadBookmarks(force = false): Promise<void> {
  if (inflight) return inflight;
  if (!force && state.loaded && Date.now() - loadedAt < TTL_MS) return Promise.resolve();
  touched.clear();
  set({ loading: true });
  inflight = api
    .get<{ bookmarks: any[]; failed: string[] }>('/api/bookmarks')
    .then((data) => {
      const map = index((data.bookmarks ?? []).map(parse).filter((b): b is Bookmark => !!b));
      touched.forEach((b, key) => (b ? map.set(key, b) : map.delete(key)));
      loadedAt = Date.now();
      const items = [...map.values()].sort((a, b) => b.updated - a.updated);
      setItems(items, { loading: false, loaded: true, error: null, failed: data.failed ?? [] });
    })
    .catch((e) => set({ loading: false, error: (e as Error).message }))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function findBookmark(providers: string | string[], id: string): Bookmark | undefined {
  for (const p of Array.isArray(providers) ? providers : [providers]) {
    const b = state.byKey.get(bookmarkKey(p, id));
    if (b) return b;
  }
  return undefined;
}

export const percentOf = (b: Bookmark | undefined): number | undefined =>
  b?.duration ? Math.min(100, Math.max(2, Math.round((b.position / b.duration) * 100))) : undefined;

// ------------------------------------------------------------------ changes

function apply(key: string, next: Bookmark | null) {
  touched.set(key, next);
  const rest = state.items.filter((x) => bookmarkKey(x.provider, x.id) !== key);
  setItems(next ? [next, ...rest] : rest);
}

/** Saves where the viewer is. position -1 = watched to the end. */
export function saveBookmark(t: BookmarkTarget, position: number, duration?: number, leaving = false): void {
  const dur = Math.round(duration || t.durationSeconds || 0) || undefined;
  let pos = Math.round(position);
  if (pos >= 0 && pos < MIN_POSITION) return;
  if (pos >= 0 && dur && pos >= dur * COMPLETED) pos = -1;
  if (unsupported.has(t.provider) || t.id.includes('/')) return;

  const key = bookmarkKey(t.provider, t.id);
  const old = state.byKey.get(key);
  apply(
    key,
    pos < 0
      ? null
      : merge(
          { ...old, provider: t.provider, id: t.id, title: old?.title ?? t.title, position: pos, duration: dur, updated: Date.now() },
          details.get(key)
        )
  );

  // keepalive: the request survives a closing tab.
  void fetch(apiUrl(`/api/bookmarks/${encodeURIComponent(t.provider)}/${encodeURIComponent(t.id)}`), {
    method: 'POST',
    credentials: 'same-origin',
    keepalive: leaving,
    headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS },
    body: JSON.stringify({ position_seconds: pos, duration_seconds: dur, title: t.title }),
  })
    .then((r) => {
      if (r.status === 501) unsupported.add(t.provider);
      else if (!r.ok) console.warn('[bookmarks] not saved: HTTP', r.status);
    })
    .catch((e) => console.warn('[bookmarks] not saved', e));
}

/** Removes one entry at the provider. Throws a readable error; the entry then stays. */
export async function removeBookmark(provider: string, id: string): Promise<void> {
  try {
    await api.delete(`/api/bookmarks/${encodeURIComponent(provider)}/${encodeURIComponent(id)}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 501) throw new Error(`${provider} unterstützt das Entfernen nicht`);
    throw e;
  }
  apply(bookmarkKey(provider, id), null);
}

// -------------------------------------------------------------------- hooks

export function useBookmarks() {
  const snapshot = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    void loadBookmarks();
  }, []);
  return snapshot;
}

/** Progress of one title in percent. Re-renders only when this number changes. */
export function useProgress(providers: string | string[], id: string): number | undefined {
  useEffect(() => {
    void loadBookmarks();
  }, []);
  return useSyncExternalStore(subscribe, () => percentOf(findBookmark(providers, id)));
}

// ------------------------------------------------------------------ display

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mm = String(Math.floor(s / 60) % 60).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${mm}:${ss}`;
}

export const remainingLabel = (b: Bookmark) =>
  b.duration ? `noch ${Math.max(1, Math.round((b.duration - b.position) / 60))} Min` : `bei ${clock(b.position)}`;

/** The one name of an entry, the same on the card, in the dialog and in the player. */
export const headline = (b: Bookmark) => b.seriesTitle ?? b.title ?? b.id;

export const episodeLabel = (b: Bookmark) =>
  [b.season && b.episode ? `S${String(b.season).padStart(2, '0')}E${String(b.episode).padStart(2, '0')}` : undefined, b.episodeName]
    .filter(Boolean)
    .join(' · ');
