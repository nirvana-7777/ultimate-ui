import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useRemote } from '../remote';
import { clamp } from '../format';
import { ProgressLine } from '@/components/vod/ProgressLine';
import {
  enrichBookmark,
  episodeLabel,
  loadBookmarks,
  percentOf,
  remainingLabel,
  useBookmarks,
  type Bookmark,
} from '@/lib/bookmarks';
import { TvImage } from './TvImage';

const COLUMNS = 4;
/** Pictures and details only this many rows around the selection. */
const ROW_WINDOW = 2;

/** Provider filter and selection, kept by TvApp so Back from a video returns to the same place. */
export interface BookmarksNav {
  provider: string | null;
  sel: number;
}

/** Started titles as a grid, newest first; the provider filter sits above it. */
export function BookmarksPanel({
  store,
  onOpen,
  onMainMenu,
  onClose,
}: {
  store: MutableRefObject<BookmarksNav>;
  onOpen(b: Bookmark): void;
  onMainMenu(): void;
  onClose(): void;
}) {
  const { items, loading, loaded, error, failed } = useBookmarks();
  const [nav, setNav] = useState(store.current);
  /** The focus is on the provider filter. */
  const [onFilter, setOnFilter] = useState(false);
  store.current = nav;

  useEffect(() => {
    void loadBookmarks(true);
  }, []);

  const providers = useMemo(() => [null, ...[...new Set(items.map((b) => b.provider))].sort()], [items]);
  const provider = providers.includes(nav.provider) ? nav.provider : null;
  const list = useMemo(() => (provider ? items.filter((b) => b.provider === provider) : items), [items, provider]);
  const sel = clamp(nav.sel, 0, Math.max(0, list.length - 1));
  const row = Math.floor(sel / COLUMNS);

  const move = (to: number) => setNav((n) => ({ ...n, sel: clamp(to, 0, Math.max(0, list.length - 1)) }));
  const filter = (delta: number) => {
    const i = clamp(providers.indexOf(provider) + delta, 0, providers.length - 1);
    setNav({ provider: providers[i], sel: 0 });
  };

  useRemote((e) => {
    switch (e.key) {
      case 'back':
        onClose();
        break;
      case 'menu':
        onMainMenu();
        break;
      case 'left':
        if (onFilter) {
          if (provider === null) onMainMenu();
          else filter(-1);
        } else if (sel % COLUMNS === 0) onMainMenu();
        else move(sel - 1);
        break;
      case 'right':
        if (onFilter) filter(1);
        else move(sel + 1);
        break;
      case 'up':
        if (row === 0) setOnFilter(true);
        else move(sel - COLUMNS);
        break;
      case 'down':
        if (onFilter) setOnFilter(false);
        else move(sel + COLUMNS);
        break;
      case 'ok':
      case 'playPause':
        if (onFilter) setOnFilter(false);
        else if (list[sel]) onOpen(list[sel]);
        else if (error) void loadBookmarks(true);
        break;
      default:
        break;
    }
    return true;
  });

  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    grid.current?.querySelector(`[data-idx="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel, list.length]);

  return (
    <div className="tv-panel tv-bookmarks" role="dialog" aria-label="Bookmarks">
      <div className="tv-bookmarks__head">
        <div className="tv-bookmarks__title">Bookmarks</div>
        <div className="tv-bookmarks__chips">
          {providers.map((p) => (
            <span
              key={p ?? ''}
              className={`tv-bookmarks__chip ${p === provider ? 'is-active' : ''} ${onFilter && p === provider ? 'is-selected' : ''}`}
            >
              {p ?? 'Alle'}
            </span>
          ))}
        </div>
      </div>
      {failed.length > 0 && <div className="tv-bookmarks__note">Nicht erreichbar: {failed.join(', ')}</div>}
      {list.length === 0 ? (
        <div className="tv-vod__state">
          {!loaded && loading ? (
            <div className="tv-spinner tv-vod__spin" />
          ) : (
            <span>{error && !loaded ? `${error} (OK: erneut versuchen)` : 'Nichts angefangen'}</span>
          )}
        </div>
      ) : (
        <div className="tv-bookmarks__grid" ref={grid}>
          {list.map((b, i) => (
            <Card
              key={`${b.provider}:${b.id}`}
              b={b}
              index={i}
              selected={!onFilter && i === sel}
              near={Math.abs(Math.floor(i / COLUMNS) - row) <= ROW_WINDOW}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function Card({ b, index, selected, near }: { b: Bookmark; index: number; selected: boolean; near: boolean }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    if (near) enrichBookmark(b);
  }, [near, b]);
  const title = b.seriesTitle ?? b.title ?? b.id;
  const sub = [episodeLabel(b), remainingLabel(b), b.provider].filter(Boolean).join(' · ');
  return (
    <div className={`tv-bm ${selected ? 'is-selected' : ''}`} data-idx={index}>
      <div className="tv-bm__pic">
        {b.image && near && !broken ? (
          <TvImage key={b.image} url={b.image} widthRem={26} minPx={480} onFail={() => setBroken(true)} />
        ) : (
          <span>{title.charAt(0).toUpperCase()}</span>
        )}
        <ProgressLine percent={percentOf(b)} />
      </div>
      <div className="tv-bm__title">{title}</div>
      <div className="tv-bm__sub">{sub}</div>
    </div>
  );
}
