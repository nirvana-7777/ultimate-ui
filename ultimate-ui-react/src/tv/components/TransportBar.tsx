import type { ReactNode } from 'react';
import type { PlayerStatus } from '@/lib/nativePlayer';
import { clamp, fmtClock } from '../format';
import type { TransportAction } from '../transport';
import type { TvChannel } from '../types';
import { CatchupIcon } from './CatchupIcon';
import { TvImage } from './TvImage';

export type TransportKind = 'catchup' | 'recording' | 'event' | 'vod';

interface Props {
  visible: boolean;
  kind: TransportKind;
  title: string;
  meta: string;
  /** Channel logo (catchup only; a recording or an event has no channel of its own here). */
  channel: TvChannel | null;
  status: PlayerStatus | null;
  positionMs: number;
  flash: TransportAction | null;
  /** The progress bar has the focus (Up): Left / Right move it. */
  scrubbing: boolean;
}

const KIND_LABEL: Record<TransportKind, string> = { catchup: '', recording: 'Aufnahme', event: 'Event', vod: 'VOD' };

const Icon = ({ children }: { children: ReactNode }) => (
  <svg className="tv-transport__icon" viewBox="0 0 24 24" aria-hidden="true">
    {children}
  </svg>
);

const StopIcon = () => (
  <Icon>
    <rect x="6" y="6" width="12" height="12" rx="1.5" />
  </Icon>
);
const PlayIcon = () => (
  <Icon>
    <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" />
  </Icon>
);
const PauseIcon = () => (
  <Icon>
    <rect x="6" y="5" width="4.2" height="14" rx="1.2" />
    <rect x="13.8" y="5" width="4.2" height="14" rx="1.2" />
  </Icon>
);
const RewindIcon = () => (
  <Icon>
    <path d="M11.5 6.2v11.6a.8.8 0 0 1-1.25.66L2.6 12.66a.8.8 0 0 1 0-1.32l7.65-5.8a.8.8 0 0 1 1.25.66z" />
    <path d="M21 6.2v11.6a.8.8 0 0 1-1.25.66l-7.65-5.8a.8.8 0 0 1 0-1.32l7.65-5.8A.8.8 0 0 1 21 6.2z" />
  </Icon>
);
const ForwardIcon = () => (
  <Icon>
    <path d="M12.5 6.2v11.6a.8.8 0 0 0 1.25.66l7.65-5.8a.8.8 0 0 0 0-1.32l-7.65-5.8a.8.8 0 0 0-1.25.66z" />
    <path d="M3 6.2v11.6a.8.8 0 0 0 1.25.66l7.65-5.8a.8.8 0 0 0 0-1.32l-7.65-5.8A.8.8 0 0 0 3 6.2z" />
  </Icon>
);

/**
 * Bottom bar for everything that is not live: catchup, recordings and events. What is playing,
 * where we are in it, and the four controls. The remote drives it directly (Left / Right seek,
 * OK pauses, Stop and Back return to live), the buttons light up to show what was pressed.
 */
export function TransportBar({ visible, kind, title, meta, channel, status, positionMs, flash, scrubbing }: Props) {
  const duration = status && status.durationMs > 0 ? status.durationMs : 0;
  const pct = duration ? clamp((positionMs / duration) * 100, 0, 100) : 0;
  const playing = status?.playing ?? true;
  const canSeek = status ? status.seekable : true;
  const label = KIND_LABEL[kind];

  const button = (action: TransportAction, name: string, icon: ReactNode, opts: { primary?: boolean; dim?: boolean } = {}) => (
    <div
      className={[
        'tv-transport__btn',
        opts.primary ? 'is-primary' : '',
        opts.dim ? 'is-dim' : '',
        flash === action ? 'is-pressed' : '',
      ].join(' ')}
      role="img"
      aria-label={name}
    >
      {icon}
    </div>
  );

  return (
    <div className={`tv-transport ${visible ? 'is-visible' : ''}`} aria-hidden={!visible}>
      <div className="tv-transport__info">
        {channel?.icon_url && <TvImage key={channel.uid} url={channel.icon_url} widthRem={9} className="tv-transport__logo" cache alt={channel.display_name} />}
        <div className="tv-transport__text">
          <div className="tv-transport__title">
            {kind === 'catchup' ? (
              <span className="tv-badge tv-badge--icon">
                <CatchupIcon />
              </span>
            ) : (
              <span className={`tv-badge ${kind === 'recording' ? 'tv-badge--rec' : 'tv-badge--live'}`}>{label}</span>
            )}
            <span className="tv-transport__name">{title}</span>
          </div>
          {meta && <div className="tv-transport__meta">{meta}</div>}
        </div>
        {!playing && <div className="tv-transport__paused">Pause</div>}
      </div>

      <div className={`tv-transport__progress ${scrubbing ? 'is-scrubbing' : ''}`}>
        <span className="tv-transport__time">{fmtClock(positionMs)}</span>
        <div className="tv-transport__track">
          <div className="tv-transport__fill" style={{ width: `${pct}%` }} />
          {duration > 0 && <div className="tv-transport__knob" style={{ left: `${pct}%` }} />}
        </div>
        <span className="tv-transport__time">{duration ? `-${fmtClock(Math.max(0, duration - positionMs))}` : '—'}</span>
      </div>

      <div className="tv-transport__controls">
        {button('rewind', 'Zurückspulen', <RewindIcon />, { dim: !canSeek })}
        {button('toggle', playing ? 'Pause' : 'Wiedergabe', playing ? <PauseIcon /> : <PlayIcon />, { primary: true })}
        {button('stop', 'Stopp', <StopIcon />)}
        {button('forward', 'Vorspulen', <ForwardIcon />, { dim: !canSeek })}
      </div>
    </div>
  );
}
