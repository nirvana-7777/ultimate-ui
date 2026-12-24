import { useMemo, useState } from 'react';
import { useEvents } from '@/hooks/useEvents';
import { EVENT_STATE_LABEL, compareEvents, eventState, formatEventTime, type EventItem, type EventState } from '@/lib/events';
import { formatDuration } from '@/lib/vod';
import { clamp } from '../format';
import { useClock, type TvProvider } from '../data';
import { useRemote } from '../remote';
import { AutoScrollText } from './AutoScrollText';
import { TvImage } from './TvImage';

const VISIBLE = 9;
const GROUPS_VISIBLE = 11;
const PIC_WIDTH_REM = 44;

const wrap = (i: number, delta: number, n: number) => (n <= 0 ? 0 : (((i + delta) % n) + n) % n);

interface Row {
  item: EventItem;
  state: EventState;
}

interface Props {
  providers: TvProvider[];
  /** Events marked as paid (pay-per-view ...) are only listed when this is on. */
  showPaid: boolean;
  onPlay(item: EventItem): void;
  onMainMenu(): void;
  onClose(): void;
}

/**
 * Events (sports, concerts, ...), built like the recordings: groups ("Alle Events", "Live", "Geplant",
 * then the providers that have events), the events of the selected group, and the details with a Play
 * button. Same logic as the web page: events of all providers, status derived from start/end (live
 * first, then upcoming, finished last), only a live event can be played.
 * It opens on the groups. Right/OK goes into the list, OK on a live event plays it,
 * Left goes back to the groups and from there to the main menu.
 */
export function EventsPanel({ providers, showPaid, onPlay, onMainMenu, onClose }: Props) {
  const events = useEvents(null, providers, true);
  // Status is derived from start/end, so it moves on while the panel is open.
  const now = useClock(30_000);
  const [gIdx, setGIdx] = useState(0);
  const [rIdx, setRIdx] = useState(0);
  const [inList, setInList] = useState(false);

  const rows = useMemo<Row[]>(
    () =>
      events.items
        .filter((item) => showPaid || !item.paid)
        .sort((a, b) => compareEvents(a, b, now))
        .map((item) => ({ item, state: eventState(item, now) })),
    [events.items, now, showPaid]
  );

  const groups = useMemo(() => {
    const list = [{ id: 'all', label: 'Alle Events', rows }];
    const live = rows.filter((r) => r.state === 'live');
    if (live.length) list.push({ id: 'live', label: 'Live', rows: live });
    const upcoming = rows.filter((r) => r.state === 'upcoming');
    if (upcoming.length) list.push({ id: 'upcoming', label: 'Geplant', rows: upcoming });
    for (const p of providers) {
      const own = rows.filter((r) => r.item.provider === p.key);
      if (own.length) list.push({ id: `p:${p.key}`, label: p.label, rows: own });
    }
    return list;
  }, [rows, providers]);

  const labelOf = (key: string) => providers.find((p) => p.key === key)?.label ?? key;

  const gSel = clamp(gIdx, 0, groups.length - 1);
  const group = groups[gSel];
  const items = group.rows;
  const sel = clamp(rIdx, 0, Math.max(0, items.length - 1));
  const first = clamp(sel - 4, 0, Math.max(0, items.length - VISIBLE));
  const visible = items.slice(first, first + VISIBLE);
  const gFirst = clamp(gSel - Math.floor(GROUPS_VISIBLE / 2), 0, Math.max(0, groups.length - GROUPS_VISIBLE));
  const visibleGroups = groups.slice(gFirst, gFirst + GROUPS_VISIBLE);
  const current = items[sel];

  useRemote((e) => {
    switch (e.key) {
      case 'back':
        onClose();
        break;
      case 'menu':
        onMainMenu();
        break;
      case 'left':
        if (inList) setInList(false);
        else onMainMenu();
        break;
      case 'right':
        if (!inList && items.length) setInList(true);
        break;
      case 'up':
      case 'down': {
        const d = e.key === 'up' ? -1 : 1;
        if (inList) setRIdx(wrap(sel, d, items.length));
        else {
          setGIdx(wrap(gSel, d, groups.length));
          setRIdx(0);
        }
        break;
      }
      case 'channelUp':
        if (inList) setRIdx(clamp(sel - VISIBLE, 0, items.length - 1));
        break;
      case 'channelDown':
        if (inList) setRIdx(clamp(sel + VISIBLE, 0, items.length - 1));
        break;
      case 'ok':
        if (!inList) {
          if (items.length) setInList(true);
        } else if (current) onPlay(current.item);
        break;
      default:
        break;
    }
    return true;
  }, { holds: ['left'] });

  const failedHint =
    events.failed.length > 0 && !events.error
      ? `${events.failed.length} Provider ohne Ergebnis: ${events.failed.map((f) => labelOf(f.provider)).join(', ')}`
      : null;

  return (
    <div className="tv-panel has-groups has-epg" role="dialog" aria-label="Events">
      <div className={`tv-panel__groups ${inList ? '' : 'is-active'}`}>
        {visibleGroups.map((g, i) => (
          <div key={g.id} className={`tv-group ${gFirst + i === gSel ? 'is-selected' : ''}`}>
            <span>{g.label}</span>
            <small>{g.rows.length}</small>
          </div>
        ))}
      </div>

      <div className={`tv-panel__list ${inList ? 'is-active' : ''}`}>
        <div className="tv-panel__title">
          {group.label}
          {items.length > 0 && (
            <small>
              {sel + 1} / {items.length}
            </small>
          )}
        </div>
        {visible.map(({ item, state }, i) => (
          <div key={item.key} className={`tv-row ${first + i === sel ? 'is-selected' : ''}`}>
            <div className="tv-row__text">
              <div className="tv-row__name">
                {state === 'live' && <span className="tv-rec-dot" aria-label="Live" />}
                {item.title}
              </div>
              <div className="tv-row__now">
                {[state === 'live' ? undefined : EVENT_STATE_LABEL[state], formatEventTime(item.start, item.end), item.channel]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
          </div>
        ))}
        {events.loading && items.length === 0 && <div className="tv-empty">Events werden geladen …</div>}
        {!events.loading && events.error && <div className="tv-empty">{events.error}</div>}
        {!events.loading && !events.error && items.length === 0 && <div className="tv-empty">Keine Events</div>}
        {!events.loading && failedHint && items.length > 0 && <div className="tv-empty">{failedHint}</div>}
      </div>

      <EventDetails row={current} providerLabel={current ? labelOf(current.item.provider) : ''} />
    </div>
  );
}

function EventDetails({ row, providerLabel }: { row?: Row; providerLabel: string }) {
  if (!row) return <aside className="tv-details" />;
  const { item, state } = row;
  const playable = state === 'live';
  const tags = [
    EVENT_STATE_LABEL[state],
    item.genre,
    item.competition,
    item.discipline,
    item.venue,
    item.gender,
    item.ageCategory,
    item.masterEvent,
  ].filter((t, i, all): t is string => !!t && all.indexOf(t) === i);
  const meta = [
    providerLabel,
    item.channel,
    formatEventTime(item.start, item.end),
    formatDuration(item.durationMinutes ? item.durationMinutes * 60 : undefined),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <aside className="tv-details">
      {item.logo && (
        <div className="tv-details__pic">
          <TvImage key={item.logo} url={item.logo} widthRem={PIC_WIDTH_REM} alt="" />
        </div>
      )}
      <h2 className="tv-details__title">{item.title}</h2>
      {item.subtitle && <div className="tv-details__sub">{item.subtitle}</div>}
      <div className="tv-details__meta">{meta}</div>
      {tags.length > 0 && (
        <div className="tv-details__tags">
          {tags.map((t) => (
            <span key={t} className="tv-tag">
              {t}
            </span>
          ))}
        </div>
      )}
      {item.description && <AutoScrollText key={`desc-${item.key}`} text={item.description} className="tv-details__scroll" />}
      <div className={`tv-button ${playable ? '' : 'is-dim'}`}>▶ Abspielen</div>
      <div className="tv-details__hint">
        {playable ? 'OK in der Liste: Abspielen' : state === 'upcoming' ? 'Noch nicht gestartet' : 'Nicht abspielbar'}
      </div>
    </aside>
  );
}
