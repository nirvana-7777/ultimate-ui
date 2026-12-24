import {
  fetchVideo,
  loadAllEntries,
  seasonNumber,
  episodeTag,
  type VodCategoryNode,
  type VodNode,
  type VodVideo,
} from '@/tv/vod';

/**
 * Binge watching: which episode comes after the one that plays, and when to offer it.
 * Shared by the web player and the TV.
 */

/** The card shows up this long before the end of the episode and counts down to the automatic start. */
export const UP_NEXT_WINDOW_S = 30;
/** Shorter videos (clips, trailers, music videos) never queue anything. */
export const UP_NEXT_MIN_DURATION_S = 300;

/** What the player needs to show and start the next episode. */
export interface UpNextEntry {
  key: string;
  title: string;
  /** S02E05 · episode name */
  subtitle?: string;
  image?: string;
  description?: string;
  durationSeconds?: number;
  start(): void;
}

/** Asked once per playing video, shortly after it started. null = nothing follows. */
export type UpNextSource = () => Promise<UpNextEntry | null>;

/** Seconds until the end while the card is due, otherwise null. */
export function upNextCountdown(position: number, duration: number): number | null {
  if (!Number.isFinite(position) || !Number.isFinite(duration) || duration < UP_NEXT_MIN_DURATION_S) return null;
  const left = duration - position;
  return left > 0 && left <= UP_NEXT_WINDOW_S ? Math.ceil(left) : null;
}

// ------------------------------------------------------------------ ordering

interface Numbered {
  season?: number;
  episode?: number;
}

/**
 * The episode right after `cur` in `items`: the smallest (season, episode) that is larger. A list whose
 * entries carry no season numbers (a season folder) is compared by episode number alone.
 */
export function pickNext<T extends Numbered>(items: T[], cur: Numbered): T | undefined {
  if (!cur.episode) return undefined;
  const useSeason = items.some((i) => i.season);
  const rank = (e: Numbered) => (useSeason ? (e.season ?? 0) : 0) * 10_000 + (e.episode ?? 0);
  const here = rank(cur);
  let best: T | undefined;
  for (const it of items) {
    if (!it.episode) continue;
    const r = rank(it);
    if (r > here && (!best || r < rank(best))) best = it;
  }
  return best;
}

export const episodeRank = (e: Numbered) => (e.season ?? 0) * 10_000 + (e.episode ?? 0);

// ---------------------------------------------------------------- context

/**
 * Where an episode lives in the tree: the ids of its folders, nearest first (season, series).
 * Remembered when an episode is started from the tree, because a bookmark knows nothing about it.
 */
const CONTEXT_KEY = 'ultimate-ui.episodeContext';
const CONTEXT_MAX = 250;

const contexts = new Map<string, string[]>(
  (() => {
    try {
      return JSON.parse(localStorage.getItem(CONTEXT_KEY) ?? '[]') as [string, string[]][];
    } catch {
      return [];
    }
  })()
);
let persistTimer: number | undefined;
const ctxKey = (provider: string, id: string) => `${provider}\u0000${id}`;

export function rememberContext(provider: string, id: string, parents: string[]): void {
  const ids = parents.filter(Boolean).slice(0, 2);
  if (!ids.length) return;
  const key = ctxKey(provider, id);
  contexts.delete(key);
  contexts.set(key, ids);
  while (contexts.size > CONTEXT_MAX) contexts.delete(contexts.keys().next().value!);
  window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(CONTEXT_KEY, JSON.stringify([...contexts]));
    } catch {
      /* full or blocked: the context is searched again next time */
    }
  }, 500);
}

export const recallContext = (provider: string, id: string): string[] | undefined => contexts.get(ctxKey(provider, id));

const isVideo = (n: VodNode): n is VodVideo => n.kind === 'item';
const isSeason = (n: VodNode): n is VodCategoryNode => n.kind === 'category' && seasonNumber(n.name) !== undefined;

/** Parents found by looking, per session: a title without a findable place is not searched again. */
const discovered = new Map<string, string[] | null>();

/**
 * An episode started from somewhere without a tree (Bookmarks, Favorites): its series id leads to the
 * folder, if the provider's tree uses that id (directly or as "series:<id>"). Best effort, null when not found.
 */
async function discoverContext(cur: Current): Promise<string[] | undefined> {
  const key = ctxKey(cur.provider, cur.id);
  if (discovered.has(key)) return discovered.get(key) ?? undefined;
  let found: string[] | undefined;
  try {
    const seriesId = cur.seriesId ?? (await fetchVideo(cur.provider, cur.id))?.seriesId;
    if (seriesId) {
      for (const candidate of [seriesId, `series:${seriesId}`]) {
        let entries: VodNode[];
        try {
          entries = await loadAllEntries({ provider: cur.provider, contentId: candidate }, 8);
        } catch {
          continue; // not a node of this provider's tree
        }
        if (entries.some((n) => isVideo(n) && n.id === cur.id)) {
          found = [candidate];
          break;
        }
        const seasons = entries
          .filter(isSeason)
          .sort((a, b) => Number(seasonNumber(b.name) === cur.season) - Number(seasonNumber(a.name) === cur.season));
        for (const season of seasons.slice(0, 6)) {
          const kids = await loadAllEntries({ provider: cur.provider, contentId: season.id }, 8).catch(() => []);
          if (kids.some((n) => isVideo(n) && n.id === cur.id)) {
            found = [season.id, candidate];
            break;
          }
        }
        if (found) break;
      }
    }
  } catch {
    /* nothing to find */
  }
  discovered.set(key, found ?? null);
  if (found) rememberContext(cur.provider, cur.id, found);
  return found;
}

/** The folders of a video, nearest first: remembered from the tree, else looked up through its series. */
export async function foldersOf(cur: Current): Promise<string[] | undefined> {
  const known = recallContext(cur.provider, cur.id);
  return known?.length ? known : discoverContext(cur);
}

// ------------------------------------------------------------------- tree

/** The episode that plays now, as far as it is known. */
export interface Current {
  provider: string;
  id: string;
  season?: number;
  episode?: number;
  seriesId?: string;
}

export interface TreeEpisode {
  video: VodVideo;
  parents: string[];
}

/** The next episode of the same season, else the first one of the next season. null when the series ends here. */
export async function nextInTree(cur: Current, known?: string[]): Promise<TreeEpisode | null> {
  if (!cur.episode) return null; // a film, or a video without a number: nothing follows
  let parents = known?.length ? known : recallContext(cur.provider, cur.id);
  if (!parents?.length) parents = await discoverContext(cur);
  if (!parents?.length) return null;
  const [near, far] = parents;

  const siblings = (await loadAllEntries({ provider: cur.provider, contentId: near })).filter(isVideo);
  const same = pickNext(siblings, cur);
  if (same) return { video: same, parents };
  if (!far) return null;

  const seasons = (await loadAllEntries({ provider: cur.provider, contentId: far }))
    .filter(isSeason)
    .sort((a, b) => seasonNumber(a.name)! - seasonNumber(b.name)!);
  const at = seasons.findIndex((s) => s.id === near);
  const following =
    at >= 0 ? seasons[at + 1] : seasons.find((s) => seasonNumber(s.name)! > (cur.season ?? 0));
  if (!following) return null;
  const first = (await loadAllEntries({ provider: cur.provider, contentId: following.id }))
    .filter(isVideo)
    .filter((v) => v.episode)
    .sort((a, b) => episodeRank(a) - episodeRank(b))[0];
  return first ? { video: first, parents: [following.id, far] } : null;
}

export function entryOf(video: VodVideo, start: () => void): UpNextEntry {
  return {
    key: `${video.provider}:${video.id}`,
    title: video.name,
    subtitle: [video.seriesTitle, episodeTag(video)].filter(Boolean).join(' · ') || undefined,
    image: video.logo,
    description: video.description,
    durationSeconds: video.durationSeconds,
    start,
  };
}

/**
 * The source for an episode played from the tree (or found through its series id). `start` plays the
 * episode it is given: the caller makes it queue its own successor, one episode after the other.
 */
export function treeQueue(
  cur: Current,
  parents: string[] | undefined,
  start: (video: VodVideo, parents: string[]) => void
): UpNextSource {
  return async () => {
    const next = await nextInTree(cur, parents);
    if (!next) return null;
    return entryOf(next.video, () => {
      rememberContext(next.video.provider, next.video.id, next.parents);
      start(next.video, next.parents);
    });
  };
}

/** What a played video tells about itself, for the queue. */
export const currentOf = (v: Pick<VodVideo, 'provider' | 'id' | 'season' | 'episode' | 'seriesId'>): Current => ({
  provider: v.provider,
  id: v.id,
  season: v.season,
  episode: v.episode,
  seriesId: v.seriesId,
});
