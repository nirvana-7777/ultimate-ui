import { useEffect, useSyncExternalStore } from 'react';
import { api } from '@/lib/api';
import { createLimiter } from '@/lib/limiter';
import { episodeRank } from '@/lib/upNext';
import { loadAllEntries, seasonNumber, type VodVideo } from '@/tv/vod';

/**
 * Favourites: series and titles the viewer wants to keep, kept by the Ultimate Backend (shared with
 * every client). Shared by web and TV.
 *
 * New episodes: the backend does not report them, so every favourite series is looked at now and then
 * (its newest episode, at most every few hours). What was the newest one when the favourite was first
 * seen (or last watched) is the baseline; anything above it is "Neu". The baseline lives in this
 * browser / on this TV only.
 */

export interface Favorite {
  provider: string;
  id: string;
  type: 'PROGRAM' | 'CLIP';
  title?: string;
  seriesTitle?: string;
  image?: string;
  added: number;
}

/** What a client sends when it adds one. */
export interface FavoriteTarget {
  provider: string;
  id: string;
  type?: 'PROGRAM' | 'CLIP';
  title?: string;
  seriesTitle?: string;
  image?: string;
}

/** The newest episode of a favourite series, enough to draw a card and start it. */
export interface Latest {
  id: string;
  title: string;
  seriesTitle?: string;
  season?: number;
  episode?: number;
  image?: string;
  description?: string;
  durationSeconds?: number;
  rank: number;
  /** Folders of the episode, nearest first (season, series): what the queue needs to go on from it. */
  parents: string[];
}

export interface NewEpisode extends Latest {
  provider: string;
  /** Id of the favourite this belongs to. */
  favoriteId: string;
}

interface Scan {
  baseline: number;
  latest: Latest | null;
  checkedAt: number;
}

const TTL_MS = 60_000;
const SCAN_TTL_MS = 6 * 3_600_000;
const SCAN_KEY = 'ultimate-ui.favoriteScan';

interface State {
  items: Favorite[];
  loading: boolean;
  loaded: boolean;
  error: string | null;
  failed: string[];
  /** Bumped when the scan results change. */
  scans: number;
}

export const favoriteKey = (provider: string, id: string) => `${provider}\u0000${id}`;

let state: State = { items: [], loading: false, loaded: false, error: null, failed: [], scans: 0 };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

// ------------------------------------------------------------------- scans

const scanned = new Map<string, Scan>(
  (() => {
    try {
      return Object.entries(JSON.parse(localStorage.getItem(SCAN_KEY) ?? '{}') as Record<string, Scan>);
    } catch {
      return [];
    }
  })()
);
let persistTimer: number | undefined;
function persistScans() {
  window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(SCAN_KEY, JSON.stringify(Object.fromEntries(scanned)));
    } catch {
      /* full or blocked: the baseline is set again at the next look */
    }
  }, 500);
  set({ scans: state.scans + 1 });
}

const limit = createLimiter(2);
const scanning = new Set<string>();

async function newestEpisode(f: Favorite): Promise<Latest | null> {
  const top = await loadAllEntries({ provider: f.provider, contentId: f.id }, 8);
  let videos = top.filter((n): n is VodVideo => n.kind === 'item');
  let parents = [f.id];
  const seasons = top
    .filter((n) => n.kind === 'category' && seasonNumber(n.name) !== undefined)
    .sort((a, b) => seasonNumber(b.name)! - seasonNumber(a.name)!);
  // The newest season can still be empty (announced): then the one before it.
  for (const season of seasons.slice(0, 2)) {
    const seasonId = (season as { id: string }).id;
    const kids = (await loadAllEntries({ provider: f.provider, contentId: seasonId }, 8)).filter(
      (n): n is VodVideo => n.kind === 'item'
    );
    if (kids.some((v) => v.episode)) {
      videos = kids;
      parents = [seasonId, f.id];
      break;
    }
  }
  const best = videos
    .filter((v) => v.episode)
    .sort((a, b) => episodeRank(b) - episodeRank(a))[0];
  if (!best) return null;
  return {
    id: best.id,
    title: best.name,
    seriesTitle: best.seriesTitle ?? f.seriesTitle ?? f.title,
    season: best.season,
    episode: best.episode,
    image: best.logo ?? f.image,
    description: best.description,
    durationSeconds: best.durationSeconds,
    rank: episodeRank(best),
    parents,
  };
}

function scanFavorite(f: Favorite): void {
  const key = favoriteKey(f.provider, f.id);
  const old = scanned.get(key);
  if (f.type !== 'PROGRAM' || scanning.has(key) || (old && Date.now() - old.checkedAt < SCAN_TTL_MS)) return;
  scanning.add(key);
  void limit(async () => {
    try {
      const latest = await newestEpisode(f);
      // First look: whatever is there now is not new.
      scanned.set(key, { baseline: old?.baseline ?? latest?.rank ?? 0, latest, checkedAt: Date.now() });
    } catch {
      // Not a node of the tree, or the provider is down: ask again after the usual pause.
      scanned.set(key, { baseline: old?.baseline ?? 0, latest: old?.latest ?? null, checkedAt: Date.now() });
    } finally {
      scanning.delete(key);
      persistScans();
    }
  });
}

/** Looks at every favourite series whose last look is old. Cheap to call often. */
export function scanFavorites(): void {
  state.items.forEach(scanFavorite);
}

/** The viewer saw this episode (started it): it is no longer new. */
export function acknowledgeEpisode(provider: string, episodeId: string): void {
  let changed = false;
  for (const f of state.items) {
    if (f.provider !== provider) continue;
    const scan = scanned.get(favoriteKey(f.provider, f.id));
    if (scan?.latest && scan.latest.id === episodeId && scan.latest.rank > scan.baseline) {
      scan.baseline = scan.latest.rank;
      changed = true;
    }
  }
  if (changed) persistScans();
}

/** "Seen": clears the Neu label of one favourite without playing anything. */
export function markFavoriteSeen(provider: string, id: string): void {
  const scan = scanned.get(favoriteKey(provider, id));
  if (!scan?.latest || scan.latest.rank <= scan.baseline) return;
  scan.baseline = scan.latest.rank;
  persistScans();
}

export function newEpisodes(): NewEpisode[] {
  const out: NewEpisode[] = [];
  for (const f of state.items) {
    const scan = scanned.get(favoriteKey(f.provider, f.id));
    if (scan?.latest && scan.latest.rank > scan.baseline) out.push({ ...scan.latest, provider: f.provider, favoriteId: f.id });
  }
  return out;
}

// ----------------------------------------------------------------- loading

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

function parse(r: any): Favorite | null {
  const provider = str(r?.Provider);
  const id = str(r?.ContentId);
  const type = str(r?.FavoriteType)?.toUpperCase();
  // Live channels and events have their own places (channel favourites live on the device).
  if (!provider || !id || (type !== 'PROGRAM' && type !== 'CLIP')) return null;
  return {
    provider,
    id,
    type,
    title: str(r.Title),
    seriesTitle: str(r.SeriesTitle),
    image: str(r.ThumbnailUrl),
    added: Date.parse(r.CreatedAt) || 0,
  };
}

let loadedAt = 0;
let inflight: Promise<void> | null = null;
/** Adds and removals made while a list was on its way: the older answer must not undo them. */
const touched = new Map<string, Favorite | null>();

export function loadFavorites(force = false): Promise<void> {
  if (inflight) return inflight;
  if (!force && state.loaded && Date.now() - loadedAt < TTL_MS) return Promise.resolve();
  touched.clear();
  set({ loading: true });
  inflight = api
    .get<{ favorites: any[]; failed: string[] }>('/api/favorites')
    .then((data) => {
      const map = new Map<string, Favorite>();
      (data.favorites ?? []).forEach((r) => {
        const f = parse(r);
        if (f) map.set(favoriteKey(f.provider, f.id), f);
      });
      touched.forEach((f, key) => (f ? map.set(key, f) : map.delete(key)));
      loadedAt = Date.now();
      set({
        items: [...map.values()].sort((a, b) => b.added - a.added),
        loading: false,
        loaded: true,
        error: null,
        failed: data.failed ?? [],
      });
      scanFavorites();
    })
    .catch((e) => set({ loading: false, error: (e as Error).message }))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export const findFavorite = (provider: string, id: string) =>
  state.items.find((f) => f.provider === provider && f.id === id);

// ----------------------------------------------------------------- changes

const seg = encodeURIComponent;

/** Saves a favourite. Throws a readable error; the list is then as before. */
export async function addFavorite(t: FavoriteTarget): Promise<void> {
  const fav: Favorite = {
    provider: t.provider,
    id: t.id,
    type: t.type ?? 'PROGRAM',
    title: t.title,
    seriesTitle: t.seriesTitle,
    image: t.image,
    added: Date.now(),
  };
  const key = favoriteKey(t.provider, t.id);
  const before = state.items;
  touched.set(key, fav);
  set({ items: [fav, ...before.filter((f) => favoriteKey(f.provider, f.id) !== key)] });
  try {
    await api.post(`/api/favorites/${seg(t.provider)}/${seg(t.id)}`, {
      favorite_type: fav.type,
      title: t.title,
      series_title: t.seriesTitle,
      thumbnail_url: t.image,
    });
    scanFavorite(fav);
  } catch (e) {
    touched.delete(key);
    set({ items: before });
    throw new Error(failureText(e, t.provider));
  }
}

export async function removeFavorite(provider: string, id: string): Promise<void> {
  const key = favoriteKey(provider, id);
  const before = state.items;
  touched.set(key, null);
  set({ items: before.filter((f) => favoriteKey(f.provider, f.id) !== key) });
  try {
    await api.delete(`/api/favorites/${seg(provider)}/${seg(id)}`);
    scanned.delete(key);
    persistScans();
  } catch (e) {
    touched.delete(key);
    set({ items: before });
    throw new Error(failureText(e, provider));
  }
}

/** Adds or removes; resolves true when the title is a favourite afterwards. */
export async function toggleFavorite(t: FavoriteTarget): Promise<boolean> {
  if (findFavorite(t.provider, t.id)) {
    await removeFavorite(t.provider, t.id);
    return false;
  }
  await addFavorite(t);
  return true;
}

function failureText(e: unknown, provider: string): string {
  const status = (e as { status?: number })?.status;
  if (status === 501) return `${provider} unterstützt keine Favoriten`;
  return (e as Error)?.message || 'Favorit konnte nicht gespeichert werden';
}

// ------------------------------------------------------------------- hooks

/** The favourites without asking the backend (whoever shows them has loaded them, or does it later). */
function useFavoriteState() {
  return useSyncExternalStore(subscribe, () => state);
}

export function useFavorites() {
  const snapshot = useFavoriteState();
  useEffect(() => {
    void loadFavorites();
  }, []);
  return snapshot;
}

/** Favourite or not, for one title. Re-renders only when this answer changes. */
export function useIsFavorite(provider: string | undefined, id: string | undefined): boolean {
  useEffect(() => {
    void loadFavorites();
  }, []);
  return useSyncExternalStore(subscribe, () => !!provider && !!id && !!findFavorite(provider, id));
}

/**
 * Episodes of favourite series that came after the viewer last saw the series.
 * autoload false: only reads what is there (the TV loads the favourites a little after it started).
 */
export function useNewEpisodes(autoload = true): NewEpisode[] {
  const snapshot = useFavoriteState();
  useEffect(() => {
    if (autoload) void loadFavorites();
  }, [autoload]);
  void snapshot.scans;
  return newEpisodes();
}

/** Does this favourite have a new episode? (Cheap: a lookup in the scan results.) */
export function useHasNew(provider: string, id: string): boolean {
  useSyncExternalStore(subscribe, () => state.scans);
  const scan = scanned.get(favoriteKey(provider, id));
  return !!scan?.latest && scan.latest.rank > scan.baseline;
}
