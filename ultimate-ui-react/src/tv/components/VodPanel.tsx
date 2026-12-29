import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { ApiError } from '@/lib/api';
import { clamp } from '../format';
import { useRemote } from '../remote';
import type { TvProvider } from '../data';
import {
  cachedVodPage,
  childRef,
  durationLabel,
  episodeTag,
  loadVodPage,
  peekSingle,
  singleOf,
  refKey,
  sortVodEntries,
  type NodeRef,
  type VodCategoryNode,
  type VodNode,
  type VodPageResult,
  type VodVideo,
} from '../vod';
import { availability, communityLabel, creditText, tierLabel, vodTechLabels } from '@/lib/vodMeta';
import { findBookmark, useProgress } from '@/lib/bookmarks';
import { findFavorite, useIsFavorite } from '@/lib/favorites';
import { ProgressLine } from '@/components/vod/ProgressLine';
import { AutoScrollText } from './AutoScrollText';
import { TvImage, imageSrc } from './TvImage';

/** Pictures are only requested this far around the selection (the list can be long). */
const IMAGE_WINDOW = 8;
/** The next page is requested when the selection gets this close to the end. */
const PREFETCH_AHEAD = 6;
const PREVIEW_DELAY_MS = 220;
const POSTER_REM = 20.6;
/** How many steps channel +/- jump. */
const PAGE_STEP = 4;
const MAX_CRUMBS = 4;

// ------------------------------------------------------------------ state

/** One list of the tree: the providers, or the children of a node. */
interface Level {
  title: string;
  /** null for the provider list. */
  ref: NodeRef | null;
  entries: VodNode[];
  cursor: string | null;
  total: number | null;
  sel: number;
  status: 'loading' | 'ready' | 'error';
  error?: string;
  more: boolean;
}

/** Where the viewer is in the tree. Kept by TvApp, so Back from a video returns to the same place. */
export interface VodNav {
  levels: Level[];
  focus: number;
}

const loadingLevel = (title: string, ref: NodeRef | null): Level => ({
  title,
  ref,
  entries: [],
  cursor: null,
  total: null,
  sel: 0,
  status: 'loading',
  more: false,
});

const readyLevel = (title: string, ref: NodeRef | null, page: VodPageResult): Level => ({
  title,
  ref,
  entries: page.entries,
  cursor: page.nextCursor,
  total: page.total,
  sel: 0,
  status: 'ready',
  more: false,
});

/** A level that already has its first page when it is in the cache (previews fill it), else one that loads. */
function levelOf(node: VodNode): Level {
  const ref = childRef(node);
  const cached = ref ? cachedVodPage(ref) : null;
  return cached ? readyLevel(node.name, ref, cached) : loadingLevel(node.name, ref);
}

/** A list with videos in it gets the large cards; one with only categories stays a plain list. */
/**
 * A list gets the large cards when it holds a video, or a category that has a description
 * (seasons, collections ...). Then every entry of the list gets the same card, so sizes match.
 * Categories without a description (genre folders, providers without season texts) stay compact.
 */
const isRich = (level: Level | undefined) =>
  !!level && level.entries.some((e) => e.kind === 'item' || (e.kind === 'category' && !!e.description));

/** A nav that opens straight on one node (a favourite): provider list and provider root load behind it, Left goes up through them. */
export function deepLinkNav(providers: TvProvider[], provider: string, id: string, title: string): VodNav {
  const label = providers.find((p) => p.key === provider)?.label ?? provider;
  return {
    levels: [loadingLevel('VOD', null), loadingLevel(label, { provider, contentId: '' }), loadingLevel(title, { provider, contentId: id })],
    focus: 2,
  };
}

/** Ids of the folders a video is in, nearest first (season, series): where the next episode is found. */
const parentsOf = (levels: Level[], focus: number): string[] =>
  levels
    .slice(1, focus + 1)
    .reverse()
    .map((l) => l.ref?.contentId ?? '')
    .filter(Boolean)
    .slice(0, 2);

const wrap = (i: number, delta: number, n: number) => (n <= 0 ? 0 : (((i + delta) % n) + n) % n);

const sameRef = (a: NodeRef | null, b: NodeRef | null) => (a && b ? refKey(a) === refKey(b) : a === b);

const messageOf = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Konnte nicht geladen werden');

/** Why the provider list is empty: real errors first, else how many providers said "no VOD". */
function diagnosis(providers: TvProvider[], notFound: number, failed: string[]): string {
  const lines = failed.slice(0, 8);
  if (failed.length > lines.length) lines.push(`… und ${failed.length - lines.length} weitere`);
  if (notFound) {
    lines.push(
      notFound === providers.length
        ? `Alle ${notFound} Provider antworten mit 404 – läuft der UI-Server mit der Route /api/vod-tree?`
        : `${notFound} von ${providers.length} Providern ohne VOD (404)`
    );
  }
  if (!providers.length) lines.push('Keine Provider im Katalog');
  return lines.join('\n');
}

// ------------------------------------------------------------------ panel

interface Props {
  providers: TvProvider[];
  /** Survives the panel: playing a video closes it, Back from the video opens it again where it was. */
  store: MutableRefObject<VodNav | null>;
  /** parents: the folders the video was started from, nearest first. */
  onPlay(item: VodVideo, parents: string[]): void;
  onOptions(item: VodVideo): void;
  /** Long OK on a folder or a video without a saved position: add it to the favourites or take it out. */
  onFavorite(node: VodCategoryNode | VodVideo): void;
  onMainMenu(): void;
  onClose(): void;
}

/**
 * VOD, navigated like the channel list but straight on the backend's tree: providers, then the
 * levels below them. Only two lists are visible at a time, the current level and the one behind the
 * selected entry (a preview that loads while you browse). A level with videos is the right-most
 * list and shows them as large cards (picture, title, facts, description), scrolled vertically.
 *
 * Right / OK opens a category, OK on a video plays it. Left / Back goes up one level (at the
 * top: the main menu / closes the panel).
 */
export function VodPanel({ providers, store, onPlay, onOptions, onFavorite, onMainMenu, onClose }: Props) {
  const [nav, setNav] = useState<VodNav>(
    () => store.current ?? { levels: [loadingLevel('VOD', null)], focus: 0 }
  );
  const [preview, setPreview] = useState<{ key: string; level: Level } | null>(null);

  useEffect(() => {
    store.current = nav;
  }, [nav, store]);

  const { levels, focus } = nav;
  const cur = levels[focus];
  const rich = isRich(cur);
  const selNode: VodNode | undefined = cur.entries[cur.sel];

  /** Applies a change to one level, unless the level at that position is not the one the change was made for. */
  const patch = useCallback((index: number, ref: NodeRef | null, fn: (l: Level) => Level) => {
    setNav((n) => {
      const l = n.levels[index];
      if (!l || !sameRef(l.ref, ref)) return n;
      return { ...n, levels: n.levels.map((x, i) => (i === index ? fn(x) : x)) };
    });
  }, []);

  // ---- providers: only those that answer with VOD content are listed (as they answer)

  useEffect(() => {
    if (levels[0].status !== 'loading') return;
    let alive = true;
    const found = new Map<string, VodNode>();
    const failed: string[] = [];
    let notFound = 0;
    let pending = providers.length;
    const publish = (done: boolean) => {
      if (!alive) return;
      const entries = providers.map((p) => found.get(p.key)).filter((x): x is VodNode => !!x);
      setNav((n) => ({
        ...n,
        levels: n.levels.map((l, i) =>
          i === 0
            ? {
                ...l,
                entries,
                status: done ? 'ready' : 'loading',
                // Nothing found: say why (every provider's failure), not just that it is empty.
                error: done && entries.length === 0 ? diagnosis(providers, notFound, failed) : undefined,
              }
            : l
        ),
      }));
    };
    if (pending === 0) publish(true);
    for (const p of providers) {
      loadVodPage({ provider: p.key, contentId: '' })
        .then((page) => {
          if (page.entries.length) found.set(p.key, { kind: 'provider', key: `p:${p.key}`, provider: p.key, name: p.label, logo: p.logo });
        })
        .catch((e) => {
          // 404 is how a provider without VOD answers: not worth a line.
          if (e instanceof ApiError && e.status === 404) notFound += 1;
          else failed.push(`${p.label}: ${messageOf(e)}`);
        })
        .finally(() => {
          pending -= 1;
          publish(pending === 0);
        });
    }
    return () => {
      alive = false;
    };
    // Runs once per opening: the provider list is the first thing the panel needs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- a level the viewer entered before its page had arrived

  const curRefKey = cur.ref ? refKey(cur.ref) : '';
  useEffect(() => {
    if (cur.status !== 'loading' || !cur.ref) return;
    let alive = true;
    const ref = cur.ref;
    const at = focus;
    loadVodPage(ref)
      .then((page) => alive && patch(at, ref, (l) => ({ ...readyLevel(l.title, ref, page), sel: l.sel })))
      .catch((e) => alive && patch(at, ref, (l) => ({ ...l, status: 'error', error: messageOf(e) })));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, cur.status, curRefKey]);

  // ---- more pages while the selection nears the end

  useEffect(() => {
    if (cur.status !== 'ready' || !cur.ref || !cur.cursor || cur.more) return;
    if (cur.sel < cur.entries.length - PREFETCH_AHEAD) return;
    const ref = cur.ref;
    const cursor = cur.cursor;
    const at = focus;
    patch(at, ref, (l) => ({ ...l, more: true }));
    loadVodPage(ref, cursor)
      .then((page) =>
        patch(at, ref, (l) => {
          const known = new Set(l.entries.map((e) => e.key));
          // A later page can hold an earlier season: sort the whole list, the selection stays on its entry.
          const all = [...l.entries, ...page.entries.filter((e) => !known.has(e.key))];
          const entries = ref.search ? all : sortVodEntries(all);
          const selKey = l.entries[l.sel]?.key;
          const sel = selKey ? entries.findIndex((e) => e.key === selKey) : -1;
          return {
            ...l,
            entries,
            sel: sel >= 0 ? sel : l.sel,
            cursor: page.nextCursor,
            total: page.total ?? l.total,
            more: false,
          };
        })
      )
      // A failing page stops the paging instead of asking again and again.
      .catch(() => patch(at, ref, (l) => ({ ...l, cursor: null, more: false })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, cur.sel, cur.entries.length, cur.cursor, cur.more, cur.status]);

  // ---- preview: the children of the selected entry (not for a list that already shows videos)

  const previewRef = !rich ? childRef(selNode) : null;
  const previewKey = previewRef ? refKey(previewRef) : null;
  useEffect(() => {
    if (!previewRef || !selNode || !previewKey) {
      setPreview(null);
      return;
    }
    const title = selNode.name;
    const cached = cachedVodPage(previewRef);
    if (cached) {
      setPreview({ key: previewKey, level: readyLevel(title, previewRef, cached) });
      return;
    }
    setPreview({ key: previewKey, level: loadingLevel(title, previewRef) });
    let alive = true;
    // Holding Down must not fire a request per entry: only the one the selection rests on is asked for.
    const timer = window.setTimeout(() => {
      loadVodPage(previewRef)
        .then((page) => alive && setPreview({ key: previewKey, level: readyLevel(title, previewRef, page) }))
        .catch((e) => alive && setPreview({ key: previewKey, level: { ...loadingLevel(title, previewRef), status: 'error', error: messageOf(e) } }));
    }, PREVIEW_DELAY_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey]);

  const shownPreview = preview && preview.key === previewKey ? preview.level : null;

  // ---- keys

  const moveSel = useCallback((delta: number) => {
    setNav((n) => {
      const l = n.levels[n.focus];
      const len = l.entries.length;
      if (!len) return n;
      // A list that is fully loaded wraps around; one that still has pages stops at its ends.
      const sel = Math.abs(delta) === 1 && !l.cursor ? wrap(l.sel, delta, len) : clamp(l.sel + delta, 0, len - 1);
      if (sel === l.sel) return n;
      return { ...n, levels: n.levels.map((x, i) => (i === n.focus ? { ...x, sel } : x)) };
    });
  }, []);

  const up = useCallback(() => {
    setNav((n) => (n.focus > 0 ? { levels: n.levels.slice(0, n.focus), focus: n.focus - 1 } : n));
  }, []);

  const enter = useCallback(() => {
    if (cur.status === 'error') {
      setNav((n) => ({ ...n, levels: n.levels.map((x, i) => (i === n.focus ? { ...x, status: 'loading', error: undefined } : x)) }));
      return;
    }
    if (!selNode || !childRef(selNode)) return;
    const child = levelOf(selNode);
    setNav((n) => ({ levels: [...n.levels.slice(0, n.focus + 1), child], focus: n.focus + 1 }));
  }, [cur.status, selNode]);

  const selVideo = selNode?.kind === 'item' ? selNode : selNode?.kind === 'category' ? singleOf(selNode) : null;

  // What is selected right now, for answers that arrive later.
  const selKey = useRef(selNode?.key);
  selKey.current = selNode?.key;

  useRemote((e) => {
    switch (e.key) {
      case 'back':
        if (focus > 0) up();
        else onClose();
        break;
      case 'menu':
        onMainMenu();
        break;
      case 'left':
        if (focus > 0) up();
        else onMainMenu();
        break;
      case 'right':
        // A movie has no further level. Not looked into yet? Find out first, enter only if it is a folder.
        if (selNode?.kind === 'category') {
          const node = selNode;
          peekSingle(node)
            .catch(() => null)
            .then((movie) => {
              if (!movie && selKey.current === node.key) enter();
            });
        } else enter();
        break;
      case 'ok':
      case 'playPause':
        if (selVideo) onPlay(selVideo, parentsOf(levels, focus));
        else if (e.key === 'ok') enter();
        break;
      case 'okLong':
        // A started video has its resume options; everything else can become a favourite.
        if (selVideo && findBookmark(selVideo.provider, selVideo.id)) onOptions(selVideo);
        else if (selNode?.kind === 'item') onFavorite(selNode);
        else if (selNode?.kind === 'category') {
          // A folder holding one movie stands for that movie: the backend keeps the movie's id.
          const node = selNode;
          if (findFavorite(node.provider, node.id)) onFavorite(node);
          else
            peekSingle(node)
              .catch(() => null)
              .then((movie) => onFavorite(movie ?? node));
        }
        break;
      case 'up':
        moveSel(-1);
        break;
      case 'down':
        moveSel(1);
        break;
      case 'channelUp':
        moveSel(-PAGE_STEP);
        break;
      case 'channelDown':
        moveSel(PAGE_STEP);
        break;
      default:
        break;
    }
    return true;
  }, { holds: ['left'] });

  // ---- what is shown: the focused level and its neighbour

  /** A list of videos is always the right-hand list; the level it belongs to stays on the left. */
  const left = rich ? levels[focus - 1] ?? cur : cur;
  const right = rich ? cur : shownPreview;
  const rightRich = isRich(right ?? undefined);

  const crumbs = useMemo(() => {
    const trail = levels.slice(1, focus + 1).map((l) => l.title);
    const cut = trail.length > MAX_CRUMBS;
    return { cut, trail: cut ? trail.slice(-MAX_CRUMBS) : trail };
  }, [levels, focus]);

  const count = cur.entries.length
    ? `${cur.sel + 1} / ${cur.total && cur.total >= cur.entries.length ? cur.total : cur.entries.length}${cur.total ? '' : cur.cursor ? '+' : ''}`
    : '';

  return (
    <div className={`tv-panel tv-vod ${rightRich ? 'is-rich' : ''}`} role="dialog" aria-label="VOD">
      <div className="tv-vod__head">
        <div className="tv-vod__crumbs">
          <b>{levels[0].title}</b>
          {crumbs.cut && <span> › …</span>}
          {crumbs.trail.map((t, i) => (
            <span key={`${i}:${t}`}>
              {' › '}
              {i === crumbs.trail.length - 1 ? <b>{t}</b> : t}
            </span>
          ))}
        </div>
        {count && <div className="tv-vod__count">{count}</div>}
      </div>

      <div className="tv-vod__cols">
        <div className={`tv-vod__col tv-vod__col--left ${rich ? '' : 'is-active'}`}>
          <LevelList key={`L:${left.ref ? refKey(left.ref) : 'providers'}`} level={left} wide={false} active={!rich} />
        </div>
        <div className={`tv-vod__col tv-vod__col--right ${rich ? 'is-active' : ''}`}>
          {right && (
            <div className="tv-vod__fade" key={`R:${right.ref ? refKey(right.ref) : ''}`}>
              <LevelList level={right} wide={rightRich} active={rich} showSel={rich} />
            </div>
          )}
        </div>
      </div>

      <div className="tv-vod__hint">
        {selNode?.kind === 'item' ? (
          <>
            <b>OK</b> Abspielen · <b>OK halten</b> Favorit · <b>←</b> Zurück · <b>Menü</b> Hauptmenü
          </>
        ) : (
          <>
            <b>OK</b> / <b>→</b> Öffnen · {selNode?.kind === 'category' && <><b>OK halten</b> Favorit · </>}<b>←</b> {focus > 0 ? 'Zurück' : 'Hauptmenü'}
          </>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ lists

/** Keeps the selected entry in the middle of the list (jumps when the list has just appeared). */
function useCenterScroll(box: React.RefObject<HTMLDivElement>, sel: number, count: number) {
  const first = useRef(true);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const row = el.querySelector<HTMLElement>(`[data-idx="${sel}"]`);
    if (!row) return;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    const top = clamp(row.offsetTop - (el.clientHeight - row.offsetHeight) / 2, 0, max);
    if (typeof el.scrollTo === 'function') el.scrollTo({ top, behavior: first.current ? 'auto' : 'smooth' });
    else el.scrollTop = top;
    first.current = false;
  }, [box, sel, count]);
}

interface ListProps {
  level: Level;
  /** Large cards for videos (only the right-hand list). */
  wide: boolean;
  /** This list has the focus. */
  active: boolean;
  /** Shows the selection even without focus (the left list always does). */
  showSel?: boolean;
}

function LevelList({ level, wide, active, showSel = true }: ListProps) {
  const box = useRef<HTMLDivElement>(null);
  useCenterScroll(box, level.sel, level.entries.length);

  if (level.status === 'loading' && level.entries.length === 0) {
    return (
      <div className="tv-vod__state">
        <div className="tv-spinner tv-vod__spin" />
        <span>Wird geladen …</span>
      </div>
    );
  }
  if (level.status === 'error') {
    return (
      <div className="tv-vod__state">
        <span>{level.error ?? 'Konnte nicht geladen werden'}</span>
        {active && (
          <span className="tv-vod__retry">
            <b>OK</b> Erneut versuchen
          </span>
        )}
      </div>
    );
  }
  if (level.entries.length === 0) {
    return (
      <div className="tv-vod__state">
        <span>{level.ref ? 'Keine Einträge' : 'Keine VOD-Inhalte bei den Providern gefunden'}</span>
        {level.error && <span className="tv-vod__retry tv-vod__errors">{level.error}</span>}
      </div>
    );
  }

  return (
    <div className="tv-vod__scroll" ref={box}>
      {level.entries.map((node, i) => {
        const selected = showSel && i === level.sel;
        // In a list with videos, categories get the same large card (picture included) so the sizes match.
        return wide && (node.kind === 'item' || node.kind === 'category') ? (
          <VodCard key={node.key} index={i} item={node} selected={selected} near={Math.abs(i - level.sel) <= IMAGE_WINDOW} />
        ) : (
          <VodRow key={node.key} index={i} node={node} selected={selected} near={Math.abs(i - level.sel) <= IMAGE_WINDOW} />
        );
      })}
      {level.status === 'loading' && <div className="tv-vod__more">Wird geladen …</div>}
      {level.more && <div className="tv-vod__more">Weitere werden geladen …</div>}
    </div>
  );
}

/** Small star behind the name of a favourite. movieId: the single movie a folder stands for. */
function FavStar({ provider, id, movieId }: { provider: string; id: string; movieId?: string }) {
  const own = useIsFavorite(provider, id);
  const movie = useIsFavorite(provider, movieId);
  return own || movie ? (
    <span className="tv-fav-star" role="img" aria-label="Favorit">
      ★
    </span>
  ) : null;
}

const FolderIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="tv-vod-row__glyph">
    <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h4l2 2.2h7A2.5 2.5 0 0 1 21 8.7v8.8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5z" />
  </svg>
);

const PlayIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="tv-vod-row__glyph">
    <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" />
  </svg>
);

/** Compact line: provider, category, or a video in a narrow list. */
function VodRow({ node, index, selected, near }: { node: VodNode; index: number; selected: boolean; near: boolean }) {
  const [failed, setFailed] = useState(false);
  const logo = node.logo;
  const sub =
    node.kind === 'category'
      ? node.childCount
        ? `${node.childCount}`
        : undefined
      : node.kind === 'item'
        ? [episodeTag(node), durationLabel(node.durationSeconds)].filter(Boolean).join(' · ')
        : undefined;
  return (
    <div className={`tv-vod-row ${selected ? 'is-selected' : ''}`} data-idx={index}>
      <div className="tv-vod-row__icon">
        {logo && near && !failed ? (
          <TvImage key={logo} url={logo} widthRem={4.4} minPx={96} onFail={() => setFailed(true)} />
        ) : node.kind === 'item' ? (
          <PlayIcon />
        ) : (
          <FolderIcon />
        )}
      </div>
      <span className="tv-vod-row__name">{node.name}</span>
      {node.kind !== 'provider' && (
        <FavStar provider={node.provider} id={node.id} movieId={node.kind === 'category' ? singleOf(node)?.id : undefined} />
      )}
      {sub && <span className="tv-vod-row__sub">{sub}</span>}
      {node.kind !== 'item' && <span className="tv-vod-row__chev">›</span>}
    </div>
  );
}

/** Large card: picture on the left, title, facts and description on the right. Videos and categories share it. */
function VodCard({ item, index, selected, near }: { item: VodVideo | VodCategoryNode; index: number; selected: boolean; near: boolean }) {
  const [single, setSingle] = useState(() => (item.kind === 'category' ? singleOf(item) : null));
  useEffect(() => {
    if (!near || item.kind !== 'category') return;
    let gone = false;
    peekSingle(item)
      .then((v) => !gone && setSingle(v))
      .catch(() => undefined); // stays an ordinary folder
    return () => {
      gone = true;
    };
  }, [item, near]);
  const video = item.kind === 'item' ? item : single;
  const progress = useProgress(item.provider, video?.id ?? item.id);
  const tag = video ? episodeTag(video) : undefined;
  const duration = video ? durationLabel(video.durationSeconds) : undefined;
  const genres = video ? video.genres.slice(0, 3).join(' · ') : '';
  const meta = video?.meta;
  const logo = meta?.art.clearlogo ?? (item.kind === 'category' ? item.clearlogo : undefined);
  // Second line, like the programme tags of the EPG: origin, picture/sound, how long it stays.
  const facts = meta ? [...meta.countries.slice(0, 2), ...vodTechLabels(meta), tierLabel(meta)].filter(Boolean).join(' · ') : '';
  const avail = meta ? availability(meta) : null;
  // The selected card also tells who made it, in the description that scrolls by itself.
  const credits = meta ? creditText(meta) : '';
  const text = item.description ?? video?.description ?? '';
  const full = selected && credits ? (text ? `${text}\n\n${credits}` : credits) : text;

  return (
    <div className={`tv-vod-card ${selected ? 'is-selected' : ''} ${video?.seriesTitle ? 'has-eyebrow' : ''}`} data-idx={index}>
      <div className="tv-vod-card__pic">
        <Poster key={video?.logo ?? item.logo} url={video?.logo ?? item.logo} title={item.name} near={near} folder={!video} />
        {video && <ProgressLine percent={progress} />}
        {near && logo && video && !video.seriesTitle && !tag && (
          <TvImage key={logo} url={logo} widthRem={14} className="tv-vod-card__movielogo" />
        )}
        {tag && <span className="tv-vod-card__chip tv-vod-card__chip--tag">{tag}</span>}
        {duration && <span className="tv-vod-card__chip tv-vod-card__chip--time">{duration}</span>}
        {!video && (
          <span className="tv-vod-card__chip tv-vod-card__chip--folder" aria-hidden="true">
            <FolderIcon />
          </span>
        )}
      </div>
      <div className="tv-vod-card__body">
        {video?.seriesTitle && (
          <div className="tv-vod-card__eyebrow">
            <LogoOrText url={logo} text={video.seriesTitle} />
          </div>
        )}
        <div className="tv-vod-card__titlerow">
          <div className="tv-vod-card__title">
            {/* The logo stands for the name of a show; movies carry it on the picture, episodes keep their title. */}
            {!video && item.kind === 'category' && !item.childCount ? (
              <LogoOrText url={logo} text={item.name} />
            ) : (
              item.name
            )}
          </div>
          <FavStar provider={item.provider} id={item.id} movieId={single?.id} />
        </div>
        {meta?.originalTitle && <div className="tv-vod-card__orig">{meta.originalTitle}</div>}
        <div className="tv-vod-card__meta">
          {video?.year && <span>{video.year}</span>}
          {video?.rating && <span className="tv-tag">{video.rating}</span>}
          {meta?.kids && <span className="tv-tag">Kinder</span>}
          {meta && communityLabel(meta) && <span>{communityLabel(meta)}</span>}
          {genres && <span className="tv-vod-card__genres">{genres}</span>}
          {video?.free && <span className="tv-tag">Gratis</span>}
          {video?.paid && <span className="tv-tag">Kostenpflichtig</span>}
          {!video && item.kind === 'category' && item.childCount ? <span>{item.childCount} Einträge</span> : null}
        </div>
        {(facts || avail) && (
          <div className="tv-vod-card__facts">
            {facts && <span className="tv-vod-card__facts-text">{facts}</span>}
            {avail && <span className={avail.soon ? 'is-soon' : ''}>{avail.text}</span>}
          </div>
        )}
        {full &&
          (selected ? (
            <AutoScrollText key={item.key} text={full} className="tv-vod-card__desc is-scroll" />
          ) : (
            <p className="tv-vod-card__desc">{full}</p>
          ))}
      </div>
    </div>
  );
}

/** The clearlogo in place of a name; the name itself when there is none or it does not load. */
function LogoOrText({ url, text }: { url?: string; text: string }) {
  const [bad, setBad] = useState<string>();
  if (!url || url === bad) return <>{text}</>;
  return <TvImage key={url} url={url} widthRem={18} alt={text} className="tv-vod-card__logo" onFail={() => setBad(url)} />;
}

/**
 * The picture. Landscape pictures fill the frame; portrait posters are shown whole over a blurred copy
 * of themselves instead of being cropped to a strip.
 */
function Poster({ url, title, near, folder = false }: { url?: string; title: string; near: boolean; folder?: boolean }) {
  const [portrait, setPortrait] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!url || failed || !near) {
    return (
      <div className="tv-vod-card__ph">{folder ? <FolderIcon /> : <span>{title.trim().charAt(0).toUpperCase()}</span>}</div>
    );
  }
  return (
    <>
      {portrait && (
        <div
          className="tv-vod-card__blur"
          style={{ backgroundImage: `url("${imageSrc(url, POSTER_REM, 480).replace(/"/g, '%22')}")` }}
        />
      )}
      <TvImage
        key={url}
        url={url}
        widthRem={POSTER_REM}
        minPx={480}
        className={portrait ? 'is-portrait' : ''}
        onLoad={(img) => setPortrait(img.naturalHeight > img.naturalWidth * 1.1)}
        onFail={() => setFailed(true)}
      />
    </>
  );
}
