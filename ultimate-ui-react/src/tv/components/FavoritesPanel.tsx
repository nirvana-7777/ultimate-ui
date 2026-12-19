import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useRemote } from '../remote';
import { clamp } from '../format';
import { loadFavorites, useFavorites, useNewEpisodes, type Favorite, type NewEpisode } from '@/lib/favorites';
import { TvImage } from './TvImage';
import { ProviderLogo, ProviderMark } from './ProviderMark';
import type { TvProvider } from '../data';

const LANE_WINDOW = 2;
const CARD_WINDOW = 6;

/** Selected lane (null = all providers) and card, kept by TvApp so Back from a video returns to the same place. */
export interface FavoritesNav {
  provider: string | null;
  sel: number;
}

/**
 * Saved series and titles in horizontal lanes: all of them first, then one lane per provider. A series with
 * a new episode wears the label Neu and plays that episode; any other opens the series in the VOD tree.
 */
export function FavoritesPanel({
  providers,
  store,
  onOpenNew,
  onOpenNode,
  onRemove,
  onMainMenu,
  onClose,
}: {
  providers: TvProvider[];
  store: MutableRefObject<FavoritesNav>;
  onOpenNew(n: NewEpisode): void;
  onOpenNode(f: Favorite): void;
  onRemove(f: Favorite): void;
  onMainMenu(): void;
  onClose(): void;
}) {
  const { items, loading, loaded, error, failed } = useFavorites();
  const fresh = useNewEpisodes();
  const newById = useMemo(() => new Map(fresh.map((n) => [`${n.provider}\u0000${n.favoriteId}`, n])), [fresh]);
  const byKey = useMemo(() => new Map(providers.map((p) => [p.key, p])), [providers]);
  const nameOf = (id: string) => byKey.get(id)?.label ?? id;
  const [nav, setNav] = useState(store.current);
  store.current = nav;
  const columns = useRef(new Map<string | null, number>());

  useEffect(() => {
    void loadFavorites(true);
  }, []);

  // Series with a new episode first, then the newest favourites.
  const sorted = useMemo(
    () => items.slice().sort((a, b) => Number(newById.has(`${b.provider}\u0000${b.id}`)) - Number(newById.has(`${a.provider}\u0000${a.id}`))),
    [items, newById]
  );
  const lanes = useMemo(
    () => [
      { provider: null as string | null, list: sorted },
      ...[...new Set(sorted.map((f) => f.provider))].sort().map((p) => ({ provider: p as string | null, list: sorted.filter((f) => f.provider === p) })),
    ],
    [sorted]
  );
  const row = Math.max(0, lanes.findIndex((l) => l.provider === nav.provider));
  const lane = lanes[row];
  const sel = clamp(nav.sel, 0, Math.max(0, lane.list.length - 1));
  const current: Favorite | undefined = lane.list[sel];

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
      case 'playPause': {
        const news = current ? newById.get(`${current.provider}\u0000${current.id}`) : undefined;
        if (current && news) onOpenNew(news);
        else if (current) onOpenNode(current);
        else if (error) void loadFavorites(true);
        break;
      }
      case 'okLong':
        if (current) onRemove(current);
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
    card?.closest('section')?.scrollIntoView({ block: 'nearest' });
  }, [row, sel, items.length]);

  return (
    <div className="tv-panel tv-bookmarks" role="dialog" aria-label="Favoriten">
      <div className="tv-bookmarks__head">
        <div className="tv-bookmarks__title">Favoriten</div>
        <div className="tv-bookmarks__hint">OK: öffnen (bei Neu: ansehen), OK halten: entfernen</div>
      </div>
      {failed.length > 0 && <div className="tv-bookmarks__note">Nicht erreichbar: {failed.map(nameOf).join(', ')}</div>}
      {items.length === 0 ? (
        <div className="tv-vod__state">
          {!loaded && loading ? (
            <div className="tv-spinner tv-vod__spin" />
          ) : (
            <span>
              {error && !loaded ? `${error} (OK: erneut versuchen)` : 'Noch keine Favoriten – im VOD-Baum OK halten auf einer Serie'}
            </span>
          )}
        </div>
      ) : (
        <div className="tv-bookmarks__lanes" ref={scroller}>
          {lanes.map((l, r) => (
            <section key={l.provider ?? ''} className="tv-bookmarks__lane">
              <h3>
                {l.provider && byKey.get(l.provider)?.logo && (
                  <ProviderLogo key={l.provider} provider={byKey.get(l.provider)!} className="tv-bookmarks__logo" />
                )}
                <span>{l.provider ? nameOf(l.provider) : 'Alle Provider'}</span>
              </h3>
              <div className="tv-bookmarks__row">
                {l.list.map((f, i) => (
                  <FavCard
                    key={`${f.provider}:${f.id}`}
                    f={f}
                    news={newById.get(`${f.provider}\u0000${f.id}`)}
                    provider={byKey.get(f.provider)}
                    selected={r === row && i === sel}
                    near={Math.abs(r - row) <= LANE_WINDOW && Math.abs(i - (r === row ? sel : 0)) <= CARD_WINDOW}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function FavCard({ f, news, provider, selected, near }: { f: Favorite; news?: NewEpisode; provider?: TvProvider; selected: boolean; near: boolean }) {
  const [broken, setBroken] = useState(false);
  const title = f.seriesTitle ?? f.title ?? f.id;
  const image = f.image ?? news?.image;
  const tag = news?.season && news.episode ? `S${String(news.season).padStart(2, '0')}E${String(news.episode).padStart(2, '0')}` : undefined;
  const sub = news ? [tag, news.title].filter(Boolean).join(' · ') : '';
  return (
    <div className={`tv-bm ${selected ? 'is-selected' : ''}`}>
      <div className="tv-bm__pic">
        {image && near && !broken ? (
          <TvImage key={image} url={image} widthRem={26} minPx={480} onFail={() => setBroken(true)} />
        ) : (
          <span>{title.charAt(0).toUpperCase()}</span>
        )}
        {news && <span className="tv-bm__new">Neu</span>}
      </div>
      <div className="tv-bm__title">{title}</div>
      <div className="tv-bm__sub">
        {sub}
        {sub && ' · '}
        <ProviderMark provider={provider} id={f.provider} />
      </div>
    </div>
  );
}
