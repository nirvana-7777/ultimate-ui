import { useState } from 'react';
import type { Program } from '@/lib/types';
import { clamp, fmtMinutes, fmtRange, fmtTime } from '../format';
import type { TvEpg } from '../data';
import type { TvChannel } from '../types';
import { CatchupIcon } from './CatchupIcon';
import { TvImage } from './TvImage';

/** Must match .tv-banner__logo max-width in tv.css. */
const LOGO_WIDTH_REM = 18;

/** Logo on its own (no tile, no extra name); only a channel without a usable logo shows its name. */
function BannerLogo({ channel }: { channel: TvChannel }) {
  const [failed, setFailed] = useState(false);
  if (channel.icon_url && !failed) {
    return (
      <TvImage
        url={channel.icon_url}
        widthRem={LOGO_WIDTH_REM}
        className="tv-banner__logo"
        cache
        alt={channel.display_name}
        onFail={() => setFailed(true)}
      />
    );
  }
  return <div className="tv-banner__name">{channel.display_name}</div>;
}

interface Props {
  visible: boolean;
  channel: TvChannel | null;
  catchup: Program | null;
  favorite: boolean;
  epg: TvEpg;
  now: number;
}

/**
 * Bottom banner (on OK, Info, zapping): logo and name, the running programme with
 * progress, and what comes next. Live is the default and shows nothing special;
 * a playing catchup programme is marked with the catchup symbol.
 */
export function InfoBanner({ visible, channel, catchup, favorite, epg, now }: Props) {
  if (!channel) return null;
  const { now: cur, next } = epg.nowNext(channel, now);
  const pct = cur ? clamp(((now - cur.start) / (cur.end - cur.start)) * 100, 0, 100) : 0;

  return (
    <div className={`tv-banner ${visible ? 'is-visible' : ''}`}>
      <div className="tv-banner__channel">
        {/* keyed: a logo that failed once must not stay a text fallback for the next channel */}
        <BannerLogo key={channel.uid} channel={channel} />
      </div>

      <div className="tv-banner__body">
        {catchup ? (
          <>
            <div className="tv-banner__title">
              <span className="tv-badge tv-badge--icon">
                <CatchupIcon />
              </span>
              {catchup.title}
            </div>
            <div className="tv-banner__meta">{catchup.start_time_local ?? ''}</div>
          </>
        ) : (
          <>
            <div className="tv-banner__title">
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
