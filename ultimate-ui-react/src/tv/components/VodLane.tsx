import { useEffect, useRef, useState } from 'react';
import { useProgress } from '@/lib/bookmarks';
import { currentOf, foldersOf } from '@/lib/upNext';
import type { TvProvider } from '../data';
import { clamp } from '../format';
import { useRemote } from '../remote';
import {
  durationLabel,
  episodeTag,
  loadVodPage,
  peekSingle,
  sortVodEntries,
  type VodNode,
  type VodPageResult,
  type VodVideo,
} from '../vod';
import { Lane, type LaneCard } from './Lanes';
import type { VodNav } from './VodPanel';

/** Pages read in one go while looking for the entry the focus should be on. */
const SEEK_PAGES = 8;
/** The next page is requested when the selection gets this close to an end. */
const PREFETCH = 4;

interface Folder {
  id: string;
  entries: VodNode[];
  cursor: string | null;
  status: 'loading' | 'ready' | 'error';
}

/** The tree lists the newest episode first; side by side they read better from the first one on. */
function laneOrder(entries: VodNode[]): VodNode[] {
  const sorted = sortVodEntries(entries);
  const isEpisode = (n: VodNode) => n.kind === 'item' && n.episode !== undefined;
  const episodes = sorted.filter(isEpisode).reverse();
  let next = 0;
  return sorted.map((n) => (isEpisode(n) ? episodes[next++] : n));
}

const merge = (entries: VodNode[], page: VodPageResult) => {
  const known = new Set(entries.map((e) => e.key));
  return laneOrder([...entries, ...page.entries.filter((e) => !known.has(e.key))]);
};

/**
 * The folder trail (root first, '' = the provider's root) of a video whose nearest folders are
 * `parents`: what lies above them is taken from a trail seen before (this lane, the VOD tree).
 */
function trailOf(parents: string[], known: string[][]): string[] {
  const own = [...parents].reverse();
  for (const trail of known) {
    const at = trail.indexOf(own[0]);
    if (at >= 0) return [...trail.slice(0, at), ...own];
  }
  return ['', ...own];
}

function Progress({ provider, id }: { provider: string; id: string }) {
  const percent = useProgress(provider, id);
  return percent ? (
    <div className="tv-card__progress">
      <div style={{ width: `${clamp(percent, 0, 100)}%` }} />
    </div>
  ) : null;
}

function cardOf(node: VodNode, playing: VodVideo): LaneCard {
  const video = node.kind === 'item' ? node : null;
  const tag = video ? episodeTag(video) : undefined;
  const facts = video
    ? [video.key === playing.key ? 'Läuft gerade' : undefined, durationLabel(video.durationSeconds), video.year]
    : [node.kind === 'category' && node.childCount ? `${node.childCount} Einträge` : 'Ordner'];
  return {
    key: node.key,
    picture: node.logo,
    fallback: node.name,
    provider: node.provider,
    title: node.name,
    sub: facts.filter(Boolean).join(' · '),
    corner: tag && <span className="tv-card__tag">{tag}</span>,
    bar: video && <Progress provider={video.provider} id={video.id} />,
  };
}

interface Props {
  playing: VodVideo;
  providers: TvProvider[];
  /** Where the VOD tree was left: its folders (and their names) lead further up. */
  nav: VodNav | null;
  lastPath: string[];
  /** path: the folders of the picked video, root first. */
  onPlay(item: VodVideo, path: string[]): void;
  onClose(): void;
}

/**
 * Long Down during a video: the other entries of its folder (episodes of the season, titles of the
 * category), the playing one in the middle. Down goes one folder higher, Up into the focused one.
 */
export function VodLane({ playing, providers, nav, lastPath, onPlay, onClose }: Props) {
  const provider = playing.provider;
  const [where, setWhere] = useState<{ path: string[]; depth: number } | null>(null);
  const [unknown, setUnknown] = useState(false);
  const [folder, setFolder] = useState<Folder | null>(null);
  const [retry, setRetry] = useState(0);
  const [selKey, setSelKey] = useState<string | null>(null);
  /** Selection per folder, so that Up returns to where one came from. */
  const chosen = useRef(new Map<string, string>());
  const fetching = useRef(false);

  const [names] = useState(() => {
    const map = new Map<string, string>([['', providers.find((p) => p.key === provider)?.label ?? provider]]);
    for (const l of nav?.levels ?? []) if (l.ref?.provider === provider && l.ref.contentId) map.set(l.ref.contentId, l.title);
    return map;
  });

  // ---- where the playing video lives

  useEffect(() => {
    let alive = true;
    const tree = (nav?.levels ?? []).slice(1, (nav?.focus ?? 0) + 1).filter((l) => l.ref?.provider === provider);
    void foldersOf(currentOf(playing))
      .catch(() => undefined)
      .then((parents) => {
        if (!alive) return;
        if (!parents?.length) return setUnknown(true);
        const path = trailOf(parents, [lastPath, tree.map((l) => l.ref!.contentId)]);
        setWhere({ path, depth: path.length - 1 });
      });
    return () => {
      alive = false;
    };
    // The lane is keyed by the video: this runs once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- the folder on screen

  const id = where ? where.path[where.depth] : null;

  useEffect(() => {
    if (!where || id === null) return;
    let alive = true;
    const below = where.path[where.depth + 1];
    const target = chosen.current.get(id) ?? (below ? `c:${below}` : playing.key);
    setSelKey(target);
    setFolder({ id, entries: [], cursor: null, status: 'loading' });
    fetching.current = true;
    void (async () => {
      let entries: VodNode[] = [];
      let cursor: string | null = null;
      try {
        for (let i = 0; i < SEEK_PAGES; i++) {
          const page: VodPageResult = await loadVodPage({ provider, contentId: id }, cursor);
          entries = merge(entries, page);
          cursor = page.nextCursor;
          if (!cursor || entries.some((e) => e.key === target)) break;
        }
      } catch {
        if (alive) setFolder({ id, entries: [], cursor: null, status: 'error' });
        return;
      }
      if (!alive) return;
      for (const e of entries) if (e.kind === 'category') names.set(e.id, e.name);
      if (!entries.some((e) => e.key === target)) setSelKey(entries[0]?.key ?? null);
      fetching.current = false;
      setFolder({ id, entries, cursor, status: 'ready' });
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, retry]);

  const ready = folder && folder.id === id ? folder : null;
  const entries = ready?.entries ?? [];
  const idx = Math.max(0, entries.findIndex((e) => e.key === selKey));
  const node = entries[idx];

  useEffect(() => {
    if (!ready?.cursor || fetching.current) return;
    if (idx >= PREFETCH && idx < ready.entries.length - PREFETCH) return;
    fetching.current = true;
    const { id: at, cursor } = ready;
    loadVodPage({ provider, contentId: at }, cursor)
      .then((page) => setFolder((f) => (f?.id === at ? { ...f, entries: merge(f.entries, page), cursor: page.nextCursor } : f)))
      // A failing page stops the paging instead of asking again and again.
      .catch(() => setFolder((f) => (f?.id === at ? { ...f, cursor: null } : f)))
      .finally(() => {
        fetching.current = false;
      });
  }, [ready, idx, provider]);

  // ---- keys

  /** What is selected right now, for answers that arrive later; null once the lane is gone. */
  const current = useRef<string | null>(null);
  current.current = node?.key ?? null;
  useEffect(
    () => () => {
      current.current = null;
    },
    []
  );

  const select = (key: string) => {
    if (id !== null) chosen.current.set(id, key);
    setSelKey(key);
  };

  /** Up and OK: a folder that stands for one movie is that movie, any other folder is entered. */
  const open = (play: boolean) => {
    if (!node || !where || id === null) return;
    const path = where.path.slice(0, where.depth + 1);
    if (node.kind === 'item') {
      if (!play) return;
      if (node.key === playing.key) onClose();
      else onPlay(node, path);
    } else if (node.kind === 'category') {
      const target = node;
      peekSingle(target)
        .catch(() => null)
        .then((movie) => {
          if (current.current !== target.key) return;
          if (movie) {
            if (!play) return;
            if (movie.key === playing.key) onClose();
            else onPlay(movie, path);
            return;
          }
          chosen.current.set(id, target.key);
          setWhere({ path: [...path, target.id], depth: path.length });
        });
    }
  };

  useRemote((e) => {
    if (e.key === 'back') onClose();
    else if (!where) {
      if (e.key === 'up' || e.key === 'down') onClose();
    } else if (e.key === 'left' || e.key === 'right') {
      const next = entries[clamp(idx + (e.key === 'left' ? -1 : 1), 0, entries.length - 1)];
      if (next) select(next.key);
    } else if (e.key === 'down') {
      if (where.depth > 0) setWhere({ ...where, depth: where.depth - 1 });
    } else if (e.key === 'up') open(false);
    else if (e.key === 'ok') {
      if (ready?.status === 'error') setRetry((n) => n + 1);
      else open(true);
    }
    return true;
  });

  if (!ready || ready.status !== 'ready' || !entries.length) {
    const note = unknown
      ? 'Zu diesem Video ist kein Ordner bekannt'
      : ready?.status === 'error'
        ? 'Konnte nicht geladen werden · OK Erneut versuchen'
        : ready?.status === 'ready'
          ? 'Keine Einträge'
          : 'Wird geladen …';
    return (
      <div className="tv-lane">
        <div className="tv-lane__note">{note}</div>
      </div>
    );
  }

  const title = names.get(ready.id) ?? playing.seriesTitle;
  return (
    <Lane
      cards={entries.map((n) => cardOf(n, playing))}
      sel={idx}
      centered
      providers={providers}
      label={title ?? 'VOD'}
      head={
        <>
          <b>{title}</b>
          <span>
            {where && where.depth > 0 ? '↓ Eine Ebene höher · ' : ''}
            {node?.kind === 'category' ? '↑ Öffnen' : 'OK Abspielen'}
          </span>
        </>
      }
    />
  );
}
