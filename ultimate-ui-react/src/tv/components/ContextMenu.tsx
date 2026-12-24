import { TvImage } from './TvImage';
import { useMemo, useState } from 'react';
import { ChannelLogo } from '@/components/epg/ChannelLogo';
import { lanePeople } from '@/lib/people';
import type { NativeTracks } from '@/lib/nativePlayer';
import type { TimedProgram } from '../data';
import { clamp } from '../format';
import { useRemote } from '../remote';
import { describeAudio, describeText } from '../tracks';
import type { TvChannel } from '../types';
import { AutoScrollText } from './AutoScrollText';
import { ProgramDetails } from './ChannelEpg';

/** What a recording or an event tells about itself (they have no programme of their own). */
export interface ContextInfo {
  title: string;
  subtitle?: string;
  description?: string;
}

interface Props {
  /** VOD: the title's main picture, shown above the description. */
  picture?: string;
  channel: TvChannel | null;
  /** The programme on screen (running programme of the channel, or the catchup programme). */
  item: TimedProgram | null;
  info: ContextInfo | null;
  /** null while the player has not reported its tracks yet. */
  tracks: NativeTracks | null;
  now: number;
  onSelectAudio(index: number): void;
  /** -1 = subtitles off. */
  onSelectText(index: number): void;
  onClose(): void;
}

type ChoiceKind = 'audio' | 'text';

interface Option {
  index: number;
  title: string;
  detail: string;
  /** This is what plays now. */
  active: boolean;
}

/**
 * Long OK while watching: the context menu, aligned right. The programme on top (picture, facts,
 * description, people). At the bottom one line each for the audio track (only when there is more
 * than one) and the subtitles (only when there are any), showing what is selected. OK on a line
 * opens its choices; OK on a choice applies it. Back or Right closes the menu (Back closes an open list first).
 */
export function ContextMenu({ picture, channel, item, info, tracks, now, onSelectAudio, onSelectText, onClose }: Props) {
  const people = useMemo(() => (item ? lanePeople(item.program) : []), [item]);

  const options = useMemo(() => {
    const audio: Option[] = [];
    const text: Option[] = [];
    if (tracks && tracks.audio.length > 1) {
      for (const t of tracks.audio) {
        const d = describeAudio(t);
        audio.push({ index: t.index, title: d.title, detail: d.detail, active: t.selected });
      }
    }
    if (tracks && tracks.text.length > 0) {
      const anyOn = tracks.textEnabled && tracks.text.some((t) => t.selected);
      text.push({ index: -1, title: 'Aus', detail: '', active: !anyOn });
      for (const t of tracks.text) {
        const d = describeText(t);
        text.push({ index: t.index, title: d.title, detail: d.detail, active: tracks.textEnabled && t.selected });
      }
    }
    return { audio, text };
  }, [tracks]);

  const kinds = (['audio', 'text'] as ChoiceKind[]).filter((k) => options[k].length > 0);
  const [focus, setFocus] = useState(0);
  const [open, setOpen] = useState<ChoiceKind | null>(null);
  const [pick, setPick] = useState(0);

  const focused = kinds[clamp(focus, 0, Math.max(0, kinds.length - 1))];
  const list = open ? options[open] : [];

  useRemote((e) => {
    if (open) {
      switch (e.key) {
        case 'up':
          setPick((p) => clamp(p - 1, 0, list.length - 1));
          break;
        case 'down':
          setPick((p) => clamp(p + 1, 0, list.length - 1));
          break;
        case 'ok': {
          const chosen = list[pick];
          if (chosen && !chosen.active) {
            if (open === 'audio') onSelectAudio(chosen.index);
            else onSelectText(chosen.index);
          }
          setOpen(null);
          break;
        }
        case 'back':
        case 'left':
          setOpen(null);
          break;
        default:
          break;
      }
      return true;
    }
    switch (e.key) {
      case 'up':
        setFocus((f) => clamp(f - 1, 0, kinds.length - 1));
        break;
      case 'down':
        setFocus((f) => clamp(f + 1, 0, kinds.length - 1));
        break;
      case 'ok':
        if (focused) {
          setPick(Math.max(0, options[focused].findIndex((o) => o.active)));
          setOpen(focused);
        }
        break;
      case 'back':
      case 'right':
      case 'menu':
        onClose();
        break;
      default:
        break;
    }
    return true;
  }, { holds: ['left'] });

  const current = (k: ChoiceKind) => options[k].find((o) => o.active) ?? options[k][0];
  const heading = item?.program.title ?? info?.title ?? channel?.display_name ?? '';

  return (
    <div className="tv-ctx" role="dialog" aria-label="Optionen">
      <div className="tv-ctx__head">
        {channel && <ChannelLogo name={channel.display_name} url={channel.icon_url} size={48} />}
        <div className="tv-ctx__headtext">
          <div className="tv-ctx__title">{heading}</div>
          {channel && item && <div className="tv-ctx__channel">{channel.display_name}</div>}
          {!item && info?.subtitle && <div className="tv-ctx__channel">{info.subtitle}</div>}
        </div>
      </div>

      <div className="tv-ctx__details">
        {channel && item ? (
          <ProgramDetails item={item} channel={channel} now={now} people={people} personIdx={null} />
        ) : (
          <div className="tv-ctx__plain">
            {picture && <TvImage key={picture} url={picture} widthRem={52} className="tv-ctx__pic" />}
            {info?.description ? (
              <AutoScrollText key={info.title} text={info.description} className="tv-details__scroll" />
            ) : (
              <div className="tv-ctx__none">Keine Programminformation</div>
            )}
          </div>
        )}
      </div>

      {kinds.length > 0 && (
        <div className="tv-ctx__choices">
          {kinds.map((k) => {
            const c = current(k);
            return (
              <div key={k} className={`tv-ctx__choice ${k === focused && !open ? 'is-selected' : ''}`} role="menuitem">
                <span>{k === 'audio' ? 'Audio' : 'Untertitel'}</span>
                <strong>
                  {c.title}
                  {c.detail && <small>{c.detail}</small>}
                </strong>
              </div>
            );
          })}
        </div>
      )}

      {open && (
        <div className="tv-ctx__picker" role="listbox">
          <div className="tv-ctx__section">{open === 'audio' ? 'Audio' : 'Untertitel'}</div>
          {pickWindow(list, pick).map(({ option, at }) => (
            <div
              key={option.index}
              className={`tv-ctx__row ${at === pick ? 'is-selected' : ''} ${option.active ? 'is-active' : ''}`}
              role="option"
              aria-selected={option.active}
            >
              <span className="tv-ctx__check">{option.active ? '✓' : ''}</span>
              <span className="tv-ctx__label">
                {option.title}
                {option.detail && <small>{option.detail}</small>}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const PICK_VISIBLE = 5;

/** The part of a long list that is drawn, kept around the selection. */
function pickWindow(list: Option[], sel: number): { option: Option; at: number }[] {
  const first = clamp(sel - Math.floor(PICK_VISIBLE / 2), 0, Math.max(0, list.length - PICK_VISIBLE));
  return list.slice(first, first + PICK_VISIBLE).map((option, i) => ({ option, at: first + i }));
}
