import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useRemote } from '../remote';
import { clamp } from '../format';
import { ProgressLine } from '@/components/vod/ProgressLine';
import {
  enrichBookmark,
  episodeLabel,
  headline,
  loadBookmarks,
  percentOf,
  remainingLabel,
  useBookmarks,
  type Bookmark,
} from '@/lib/bookmarks';
import { TvImage } from './TvImage';
import { useNewEpisodes, type NewEpisode } from '@/lib/favorites';
import type { TvProvider } from '../data';

/** Pictures and details only this far around the selection. */
const LANE_WINDOW = 2;
const CARD_WINDOW = 6;

/** Pseudo provider of the first lane: new episodes of favourite series. */
const NEW_LANE = '\u0000new';

type Entry = { kind: 'bookmark'; b: Bookmark } | { kind: 'new'; n: NewEpisode };
const entryKey = (e: Entry) => (e.kind === 'bookmark' ? `${e.b.provider}:${e.b.id}` : `new:${e.n.provider}:${e.n.id}`);

/** Selected lane (null = all providers) and card, kept by TvApp so Back from a video returns to the same place. */
export interface BookmarksNav {
  provider: string | null;
  sel: number;
}

/**
 * Started titles in horizontal lanes: new episodes of favourite series first (when there are any), then
 * all started titles, then one lane per provider. A lane keeps the order of the list as delivered (newest first).
 */
export function BookmarksPanel({
  providers,
  store,
  onOpen,
  onOptions,
  onOpenNew,
  onSeenNew,
  onMainMenu,
  onClose,
}: {
  providers: TvProvider[];
  store: MutableRefObject<BookmarksNav>;
  onOpen(b: Bookmark): void;
  onOptions(b: Bookmark): void;
  /** OK on a new episode: play it. */
  onOpenNew(n: NewEpisode): void;
  /** Long OK on a new episode: mark it as seen. */
  onSeenNew(n: NewEpisode): void;
  onMainMenu(): void;
  onClose(): void;
}) {
  const { items, loading, loaded, error, failed } = useBookmarks();
  const fresh = useNewEpisodes();
  /** Provider id ("magenta2", "RTLPlus") -> its name and logo. */
  const byKey = useMemo(() => new Map(providers.map((p) => [p.key, p])), [providers]);
  const nameOf = (id: string) => byKey.get(id)?.label ?? id;
  const [nav, setNav] = useState(store.current);
  store.current = nav;
  /** Where each lane was left. */
  const columns = useRef(new Map<string | null, number>());

  useEffect(() => {
    void loadBookmarks(true);
  }, []);

  const lanes = useMemo(() => {
    const started: Entry[] = items.map((b) => ({ kind: 'bookmark', b }));
    return [
      ...(fresh.length ? [{ provider: NEW_LANE as string | null, list: fresh.map((n): Entry => ({ kind: 'new', n })) }] : []),
      { provider: null as string | null, list: started },
      ...[...new Set(items.map((b) => b.provider))]
        .sort()
        .map((p) => ({ provider: p as string | null, list: started.filter((e) => e.kind === 'bookmark' && e.b.provider === p) })),
    ];
  }, [items, fresh]);
  const row = Math.max(0, lanes.findIndex((l) => l.provider === nav.provider));
  const lane = lanes[row];
  const sel = clamp(nav.sel, 0, Math.max(0, lane.list.length - 1));
  const current: Entry | undefined = lane.list[sel];

  const move = (to: number) => setNav({ provider: lane.provider, sel: clamp(to, 0, Math.max(0, lane.list.length - 1)) });
  const switchLane = (delta: number) => {
    const next = lanes[clamp(row + delta, 0, lanes.length - 1)];
    if (next === lane) return;
    columns.current.set(lane.provider, sel);
    setNav({ provider: next.provider, sel: columns.current.get(next.provider) ?? 0 });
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
        if (sel === 0) onMainMenu();
        else move(sel - 1);
        break;
      case 'right':
        move(sel + 1);
        break;
      case 'up':
        switchLane(-1);
        break;
      case 'down':
        switchLane(1);
        break;
      case 'ok':
      case 'playPause':
        if (current?.kind === 'bookmark') onOpen(current.b);
        else if (current) onOpenNew(current.n);
        else if (error) void loadBookmarks(true);
        break;
      case 'okLong':
        if (current?.kind === 'bookmark') onOptions(current.b);
        else if (current) onSeenNew(current.n);
        break;
      default:
        break;
    }
    return true;
  });

  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const card = scroller.current?.querySelector('.tv-bm.is-selected');
    card?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    card?.closest('section')?.scrollIntoView({ block: 'nearest' }); // keeps the lane's name in view
  }, [row, sel, items.length]);

  return (
    <div className="tv-panel tv-bookmarks" role="dialog" aria-label="Bookmarks">
      <div className="tv-bookmarks__head">
        <div className="tv-bookmarks__title">Bookmarks</div>
        <div className="tv-bookmarks__hint">OK: weiterschauen, OK halten: Optionen (bei Neuen: als gesehen markieren)</div>
      </div>
      {failed.length > 0 && <div className="tv-bookmarks__note">Nicht erreichbar: {failed.map(nameOf).join(', ')}</div>}
      {items.length === 0 && fresh.length === 0 ? (
        <div className="tv-vod__state">
          {!loaded && loading ? (
            <div className="tv-spinner tv-vod__spin" />
          ) : (
            <span>{error && !loaded ? `${error} (OK: erneut versuchen)` : 'Nichts angefangen'}</span>
          )}
        </div>
      ) : (
        <div className="tv-bookmarks__lanes" ref={scroller}>
          {lanes.map((l, r) => (
            <section key={l.provider ?? ''} className="tv-bookmarks__lane">
              <h3>
                {l.provider && l.provider !== NEW_LANE && byKey.get(l.provider)?.logo && (
                  <ProviderLogo key={l.provider} provider={byKey.get(l.provider)!} className="tv-bookmarks__logo" />
                )}
                <span>{l.provider === NEW_LANE ? 'Neue Folgen deiner Favoriten' : l.provider ? nameOf(l.provider) : 'Alle Provider'}</span>
              </h3>
              <div className="tv-bookmarks__row">
                {l.list.map((entry, i) => {
                  const selected = r === row && i === sel;
                  const near = Math.abs(r - row) <= LANE_WINDOW && Math.abs(i - (r === row ? sel : 0)) <= CARD_WINDOW;
                  return entry.kind === 'bookmark' ? (
                    <Card key={entryKey(entry)} b={entry.b} provider={byKey.get(entry.b.provider)} selected={selected} near={near} />
                  ) : (
                    <NewCard key={entryKey(entry)} n={entry.n} provider={byKey.get(entry.n.provider)} selected={selected} near={near} />
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

/** The provider's logo; if it cannot be loaded nothing is drawn (the name stands next to it or replaces it). */
function ProviderLogo({ provider, className }: { provider: TvProvider; className: string }) {
  const [failed, setFailed] = useState(false);
  if (!provider.logo || failed) return null;
  return <TvImage url={provider.logo} widthRem={6} minPx={96} cache className={className} onFail={() => setFailed(true)} />;
}

function Card({ b, provider, selected, near }: { b: Bookmark; provider?: TvProvider; selected: boolean; near: boolean }) {
  const [broken, setBroken] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);
  useEffect(() => {
    if (near) enrichBookmark(b);
  }, [near, b]);
  const title = headline(b);
  const sub = [episodeLabel(b), remainingLabel(b)].filter(Boolean).join(' · ');
  const providerName = provider?.label ?? b.provider;
  return (
    <div className={`tv-bm ${selected ? 'is-selected' : ''}`}>
      <div className="tv-bm__pic">
        {b.image && near && !broken ? (
          <TvImage key={b.image} url={b.image} widthRem={26} minPx={480} onFail={() => setBroken(true)} />
        ) : (
          <span>{title.charAt(0).toUpperCase()}</span>
        )}
        <ProgressLine percent={percentOf(b)} />
      </div>
      <div className="tv-bm__title">{title}</div>
      <div className="tv-bm__sub">
        {sub}
        {sub && ' · '}
        {/* Logo as tall as the text; without a (loadable) logo the provider's name stands there. */}
        {provider?.logo && !logoFailed ? (
          <TvImage
            key={provider.logo}
            url={provider.logo}
            widthRem={4}
            minPx={64}
            cache
            alt={providerName}
            className="tv-bm__logo"
            onFail={() => setLogoFailed(true)}
          />
        ) : (
          providerName
        )}
      </div>
    </div>
  );
}

/** A new episode of a favourite series: picture with the label Neu, series and episode below. */
function NewCard({ n, provider, selected, near }: { n: NewEpisode; provider?: TvProvider; selected: boolean; near: boolean }) {
  const [broken, setBroken] = useState(false);
  const title = n.seriesTitle ?? n.title;
  const tag = n.season && n.episode ? `S${String(n.season).padStart(2, '0')}E${String(n.episode).padStart(2, '0')}` : undefined;
  const sub = [tag, n.seriesTitle ? n.title : undefined].filter(Boolean).join(' · ');
  return (
    <div className={`tv-bm ${selected ? 'is-selected' : ''}`}>
      <div className="tv-bm__pic">
        {n.image && near && !broken ? (
          <TvImage key={n.image} url={n.image} widthRem={26} minPx={480} onFail={() => setBroken(true)} />
        ) : (
          <span>{title.charAt(0).toUpperCase()}</span>
        )}
        <span className="tv-bm__new">Neu</span>
      </div>
      <div className="tv-bm__title">{title}</div>
      <div className="tv-bm__sub">
        {sub}
        {sub && ' · '}
        {provider?.label ?? n.provider}
      </div>
    </div>
  );
}
