import { useEffect, useMemo, useRef, useState } from 'react';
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

interface Row {
  id: string;
  kind: 'audio' | 'text';
  index: number;
  title: string;
  detail: string;
  /** This is what plays now. */
  active: boolean;
}

/**
 * Long OK while watching: the context menu, aligned right. The programme on top (picture, facts,
 * description, people), below it the choices the player offers: audio track when there is more than
 * one, subtitles when there are any. Up/Down choose, OK applies, Back or Right closes.
 */
export function ContextMenu({ channel, item, info, tracks, now, onSelectAudio, onSelectText, onClose }: Props) {
  const people = useMemo(() => (item ? lanePeople(item.program) : []), [item]);

  const rows = useMemo<Row[]>(() => {
    if (!tracks) return [];
    const out: Row[] = [];
    if (tracks.audio.length > 1) {
      for (const t of tracks.audio) {
        const d = describeAudio(t);
        out.push({ id: `a${t.index}`, kind: 'audio', index: t.index, title: d.title, detail: d.detail, active: t.selected });
      }
    }
    if (tracks.text.length > 0) {
      out.push({ id: 't-off', kind: 'text', index: -1, title: 'Aus', detail: '', active: !tracks.textEnabled || !tracks.text.some((t) => t.selected) });
      for (const t of tracks.text) {
        const d = describeText(t);
        out.push({
          id: `t${t.index}`,
          kind: 'text',
          index: t.index,
          title: d.title,
          detail: d.detail,
          active: tracks.textEnabled && t.selected,
        });
      }
    }
    return out;
  }, [tracks]);

  // Start on what plays now (first audio track that is active), so OK does not change anything by accident.
  const [sel, setSel] = useState(0);
  const placed = useRef(false);
  useEffect(() => {
    if (placed.current || rows.length === 0) return;
    placed.current = true;
    const i = rows.findIndex((r) => r.kind === 'audio' && r.active);
    setSel(i >= 0 ? i : 0);
  }, [rows]);

  const selected = rows[clamp(sel, 0, Math.max(0, rows.length - 1))];
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' });
  }, [sel, rows]);

  useRemote((e) => {
    switch (e.key) {
      case 'up':
        setSel((s) => clamp(s - 1, 0, Math.max(0, rows.length - 1)));
        break;
      case 'down':
        setSel((s) => clamp(s + 1, 0, Math.max(0, rows.length - 1)));
        break;
      case 'ok':
        if (selected) {
          if (selected.kind === 'audio') onSelectAudio(selected.index);
          else onSelectText(selected.index);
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
  });

  const audioRows = rows.filter((r) => r.kind === 'audio');
  const textRows = rows.filter((r) => r.kind === 'text');
  const renderRow = (r: Row) => (
    <div key={r.id} className={`tv-ctx__row ${r === selected ? 'is-selected' : ''} ${r.active ? 'is-active' : ''}`} role="menuitemradio" aria-checked={r.active}>
      <span className="tv-ctx__check">{r.active ? '✓' : ''}</span>
      <span className="tv-ctx__label">
        {r.title}
        {r.detail && <small>{r.detail}</small>}
      </span>
    </div>
  );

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

      <div className="tv-ctx__body">
        <div className="tv-ctx__details">
          {channel && item ? (
            <ProgramDetails item={item} channel={channel} now={now} people={people} personIdx={null} />
          ) : (
            <div className="tv-ctx__plain">
              {info?.description ? (
                <AutoScrollText key={info.title} text={info.description} className="tv-details__scroll" />
              ) : (
                <div className="tv-ctx__none">Keine Programminformation</div>
              )}
            </div>
          )}
        </div>

        <div className="tv-ctx__options" ref={listRef}>
          {!tracks && <div className="tv-ctx__none">Spuren werden gelesen …</div>}
          {tracks && rows.length === 0 && <div className="tv-ctx__none">Keine weiteren Audiospuren oder Untertitel</div>}
          {audioRows.length > 0 && (
            <>
              <div className="tv-ctx__section">Audio</div>
              {audioRows.map(renderRow)}
            </>
          )}
          {textRows.length > 0 && (
            <>
              <div className="tv-ctx__section">Untertitel</div>
              {textRows.map(renderRow)}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
