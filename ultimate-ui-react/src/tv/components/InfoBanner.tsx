import { ChannelLogo } from '@/components/epg/ChannelLogo';
import type { Program } from '@/lib/types';
import { clamp, fmtMinutes, fmtRange, fmtTime } from '../format';
import type { TvEpg, PlaybackStatus } from '../data';
import type { TvChannel } from '../types';

interface Props {
  visible: boolean;
  channel: TvChannel | null;
  catchup: Program | null;
  status: PlaybackStatus;
  favorite: boolean;
  epg: TvEpg;
  now: number;
}

/** Bottom banner shown when zapping or on Info: channel, now (with progress) and next. */
export function InfoBanner({ visible, channel, catchup, status, favorite, epg, now }: Props) {
  if (!channel) return null;
  const { now: cur, next } = epg.nowNext(channel, now);
  const pct = cur ? clamp(((now - cur.start) / (cur.end - cur.start)) * 100, 0, 100) : 0;

  return (
    <div className={`tv-banner ${visible ? 'is-visible' : ''}`}>
      <div className="tv-banner__channel">
        <span className="tv-banner__num">{channel.number}</span>
        <ChannelLogo name={channel.display_name} url={channel.icon_url} size={72} />
        <div className="tv-banner__name">{channel.display_name}</div>
      </div>

      <div className="tv-banner__body">
        {catchup ? (
          <>
            <div className="tv-banner__title">
              <span className="tv-badge tv-badge--catchup">Catchup</span> {catchup.title}
            </div>
            <div className="tv-banner__meta">{catchup.start_time_local ?? ''}</div>
          </>
        ) : (
          <>
            <div className="tv-banner__title">
              {status !== 'error' && <span className="tv-badge tv-badge--live">Live</span>}
              {cur ? cur.program.title : 'Keine Programminformation'}
              {favorite && <span className="tv-row__fav"> ★</span>}
            </div>
            {cur && (
              <>
                <div className="tv-banner__meta">
                  {fmtRange(cur.start, cur.end)} · noch {fmtMinutes(cur.end - now)}
                </div>
                <div className="tv-bar tv-bar--wide">
                  <div className="tv-bar__fill" style={{ width: `${pct}%` }} />
                </div>
              </>
            )}
            {next && (
              <div className="tv-banner__next">
                Danach {fmtTime(next.start)} · {next.program.title}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
