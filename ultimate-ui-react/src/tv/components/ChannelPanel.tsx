import { useEffect, useState } from 'react';
import { ChannelLogo } from '@/components/epg/ChannelLogo';
import { useRemote } from '../remote';
import { clamp, fmtTime } from '../format';
import type { TvEpg } from '../data';
import type { TvChannel, TvGroup } from '../types';

const VISIBLE = 9;

interface Props {
  groups: TvGroup[];
  initialGroupId: string;
  currentUid: string | null;
  favorites: string[];
  epg: TvEpg;
  now: number;
  onPlay(channel: TvChannel, groupId: string): void;
  onToggleFavorite(channel: TvChannel): void;
  onGuide(): void;
  onClose(): void;
}

/**
 * Channel list (TiviMate style). It opens with the channels only; Left once more
 * slides the groups in, Right goes back to the channels, and Right on the
 * channels opens the programme guide.
 */
export function ChannelPanel({
  groups,
  initialGroupId,
  currentUid,
  favorites,
  epg,
  now,
  onPlay,
  onToggleFavorite,
  onGuide,
  onClose,
}: Props) {
  const [gIdx, setGIdx] = useState(() => Math.max(0, groups.findIndex((g) => g.id === initialGroupId)));
  const [cIdx, setCIdx] = useState(() => {
    const g = groups.find((x) => x.id === initialGroupId) ?? groups[0];
    return Math.max(0, g?.channels.findIndex((c) => c.uid === currentUid) ?? 0);
  });
  const [showGroups, setShowGroups] = useState(false);

  const group = groups[clamp(gIdx, 0, groups.length - 1)];
  const channels = group?.channels ?? [];
  const sel = clamp(cIdx, 0, Math.max(0, channels.length - 1));
  const first = clamp(sel - 4, 0, Math.max(0, channels.length - VISIBLE));
  const visible = channels.slice(first, first + VISIBLE);

  // Load "now" for the rows on screen (plus the next page, so paging is instant).
  useEffect(() => {
    channels.slice(first, first + VISIBLE * 2).forEach((c) => epg.request(c));
  }, [channels, first, epg]);

  useRemote((e) => {
    switch (e.key) {
      case 'back':
        onClose();
        break;
      case 'guide':
        onGuide();
        break;
      case 'left':
        setShowGroups(true);
        break;
      case 'right':
        if (showGroups) setShowGroups(false);
        else onGuide();
        break;
      case 'up':
        if (showGroups) {
          setGIdx(clamp(gIdx - 1, 0, groups.length - 1));
          setCIdx(0);
        } else setCIdx(clamp(sel - 1, 0, channels.length - 1));
        break;
      case 'down':
        if (showGroups) {
          setGIdx(clamp(gIdx + 1, 0, groups.length - 1));
          setCIdx(0);
        } else setCIdx(clamp(sel + 1, 0, channels.length - 1));
        break;
      case 'channelUp':
        setCIdx(clamp(sel - VISIBLE, 0, channels.length - 1));
        break;
      case 'channelDown':
        setCIdx(clamp(sel + VISIBLE, 0, channels.length - 1));
        break;
      case 'ok':
        if (showGroups) setShowGroups(false);
        else if (channels[sel]) onPlay(channels[sel], group.id);
        break;
      case 'okLong':
      case 'menu':
      case 'yellow':
        if (!showGroups && channels[sel]) onToggleFavorite(channels[sel]);
        break;
      default:
        break;
    }
    return true;
  });

  return (
    <div className={`tv-panel ${showGroups ? 'has-groups' : ''}`} role="dialog" aria-label="Senderliste">
      {showGroups && (
        <div className="tv-panel__groups is-active">
          {groups.map((g, i) => (
            <div key={g.id} className={`tv-group ${i === gIdx ? 'is-selected' : ''}`}>
              <span>{g.label}</span>
              <small>{g.channels.length}</small>
            </div>
          ))}
        </div>
      )}

      <div className={`tv-panel__list ${showGroups ? '' : 'is-active'}`}>
        <div className="tv-panel__title">
          {group?.label} <small>{sel + 1} / {channels.length}</small>
        </div>
        {visible.map((c, i) => {
          const idx = first + i;
          const { now: cur } = epg.nowNext(c, now);
          const pct = cur ? clamp(((now - cur.start) / (cur.end - cur.start)) * 100, 0, 100) : 0;
          return (
            <div
              key={c.uid}
              className={`tv-row ${idx === sel ? 'is-selected' : ''} ${c.uid === currentUid ? 'is-current' : ''}`}
            >
              <ChannelLogo name={c.display_name} url={c.icon_url} size={48} />
              <div className="tv-row__text">
                <div className="tv-row__name">
                  {c.display_name}
                  {favorites.includes(c.uid) && <span className="tv-row__fav" aria-label="Favorit">★</span>}
                </div>
                <div className="tv-row__now">
                  {cur ? `${fmtTime(cur.start)}  ${cur.program.title}` : epg.programs(c) ? '—' : ' '}
                </div>
                <div className="tv-bar">
                  <div className="tv-bar__fill" style={{ width: `${pct}%` }} />
                </div>
              </div>
            </div>
          );
        })}
        {channels.length === 0 && <div className="tv-empty">Keine Kanäle in dieser Gruppe</div>}
      </div>
    </div>
  );
}
