import { useMemo, useState } from 'react';
import { useRecordings } from '@/hooks/useRecordings';
import { localRecordingsEnabled } from '@/services/recordingsService';
import { RECORDING_STATUS_LABEL, formatSize, type RecordingItem } from '@/lib/recordings';
import { formatDuration } from '@/lib/vod';
import { clamp } from '../format';
import { useRemote } from '../remote';
import type { TvProvider } from '../data';
import { TvImage } from './TvImage';

const VISIBLE = 9;
const GROUPS_VISIBLE = 11;
const PIC_WIDTH_REM = 44;

const wrap = (i: number, delta: number, n: number) => (n <= 0 ? 0 : (((i + delta) % n) + n) % n);

const whenText = (d?: Date) =>
  d
    ? d.toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    : '';

const episodeTag = (r: RecordingItem) =>
  r.season || r.episode ? `S${String(r.season ?? 0).padStart(2, '0')}E${String(r.episode ?? 0).padStart(2, '0')}` : undefined;

interface Props {
  providers: TvProvider[];
  onPlay(item: RecordingItem): void;
  onMainMenu(): void;
  onClose(): void;
}

/**
 * Recordings, built like the channel list: groups ("Alle Aufnahmen", then the providers that have
 * recordings), the recordings of the selected group, and the details with a Play button.
 * It opens on the groups. Right/OK goes into the list, OK on a recording plays it,
 * Left goes back to the groups and from there to the main menu.
 */
export function RecordingsPanel({ providers, onPlay, onMainMenu, onClose }: Props) {
  const localOn = useMemo(() => localRecordingsEnabled(), []);
  const cloud = useRecordings('cloud', null, providers, true);
  const local = useRecordings('local', null, providers, localOn);
  // Cloud and local recordings in one list, newest first; an error only matters when nothing could be listed.
  const rec = useMemo(() => {
    const items = [...cloud.items, ...(localOn ? local.items : [])].sort(
      (a, b) => (b.recordedAt?.getTime() ?? 0) - (a.recordedAt?.getTime() ?? 0)
    );
    return {
      items,
      loading: cloud.loading || (localOn && local.loading),
      error: items.length ? null : cloud.error ?? (localOn ? local.error : null),
    };
  }, [cloud.items, cloud.loading, cloud.error, local.items, local.loading, local.error, localOn]);
  const [gIdx, setGIdx] = useState(0);
  const [rIdx, setRIdx] = useState(0);
  const [inList, setInList] = useState(false);

  const groups = useMemo(() => {
    const list = [{ id: 'all', label: 'Alle Aufnahmen', items: rec.items }];
    for (const p of providers) {
      const own = rec.items.filter((r) => r.provider === p.key);
      if (own.length) list.push({ id: `p:${p.key}`, label: p.label, items: own });
    }
    return list;
  }, [rec.items, providers]);

  const gSel = clamp(gIdx, 0, groups.length - 1);
  const group = groups[gSel];
  const items = group.items;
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
        } else if (current) onPlay(current);
        break;
      default:
        break;
    }
    return true;
  }, { holds: ['left'] });

  return (
    <div className="tv-panel has-groups has-epg" role="dialog" aria-label="Aufnahmen">
      <div className={`tv-panel__groups ${inList ? '' : 'is-active'}`}>
        {visibleGroups.map((g, i) => (
          <div key={g.id} className={`tv-group ${gFirst + i === gSel ? 'is-selected' : ''}`}>
            <span>{g.label}</span>
            <small>{g.items.length}</small>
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
        {visible.map((r, i) => (
          <div key={r.key} className={`tv-row ${first + i === sel ? 'is-selected' : ''}`}>
            <div className="tv-row__text">
              <div className="tv-row__name">
                {r.title}
                {r.playCount > 0 && <span className="tv-row__seen">✓</span>}
              </div>
              <div className="tv-row__now">{[episodeTag(r) ?? r.episodeName, whenText(r.recordedAt), r.source === 'local' ? 'Lokal' : undefined].filter(Boolean).join(' · ')}</div>
            </div>
          </div>
        ))}
        {rec.loading && items.length === 0 && <div className="tv-empty">Aufnahmen werden geladen …</div>}
        {!rec.loading && rec.error && <div className="tv-empty">{rec.error}</div>}
        {!rec.loading && !rec.error && items.length === 0 && <div className="tv-empty">Keine Aufnahmen</div>}
      </div>

      <RecordingDetails item={current} />
    </div>
  );
}

function RecordingDetails({ item }: { item?: RecordingItem }) {
  if (!item) return <aside className="tv-details" />;
  const playable = item.status === 'COMPLETED' || item.status === 'RECORDING';
  const tags = [episodeTag(item), RECORDING_STATUS_LABEL[item.status], item.playCount > 0 ? 'Gesehen' : undefined].filter(
    Boolean
  );
  const meta = [item.channelName, whenText(item.recordedAt), formatDuration(item.durationSeconds), formatSize(item.sizeInBytes)]
    .filter(Boolean)
    .join(' · ');
  return (
    <aside className="tv-details">
      {item.thumbnail && (
        <div className="tv-details__pic">
          <TvImage key={item.thumbnail} url={item.thumbnail} widthRem={PIC_WIDTH_REM} alt="" />
        </div>
      )}
      <h2 className="tv-details__title">{item.title}</h2>
      {item.episodeName && <div className="tv-details__sub">{item.episodeName}</div>}
      <div className="tv-details__meta">{meta}</div>
      {tags.length > 0 && (
        <div className="tv-details__tags">
          {tags.map((t) => (
            <span key={String(t)} className="tv-tag">
              {t}
            </span>
          ))}
        </div>
      )}
      {item.plot && <p className="tv-details__desc">{item.plot}</p>}
      <div className={`tv-button ${playable ? '' : 'is-dim'}`}>▶ Abspielen</div>
      <div className="tv-details__hint">{playable ? 'OK in der Liste: Abspielen' : 'Noch nicht abspielbar'}</div>
    </aside>
  );
}
