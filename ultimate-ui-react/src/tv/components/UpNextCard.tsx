import { useState } from 'react';
import type { UpNextEntry } from '@/lib/upNext';
import { TvImage } from './TvImage';

/**
 * Lower right corner: the next episode and the seconds until it starts. OK starts it right away,
 * Down keeps the current one playing and cancels the automatic start.
 */
export function UpNextCard({ entry, secondsLeft, raised }: { entry: UpNextEntry; secondsLeft: number; raised: boolean }) {
  const [broken, setBroken] = useState(false);
  return (
    <div className={`tv-upnext ${raised ? 'is-raised' : ''}`} role="status" aria-live="polite">
      {entry.image && !broken && (
        <div className="tv-upnext__pic">
          <TvImage key={entry.image} url={entry.image} widthRem={16} minPx={320} onFail={() => setBroken(true)} />
        </div>
      )}
      <div className="tv-upnext__body">
        <div className="tv-upnext__kicker">Nächste Folge in {secondsLeft} s</div>
        <div className="tv-upnext__title">{entry.title}</div>
        {entry.subtitle && <div className="tv-upnext__sub">{entry.subtitle}</div>}
        <div className="tv-upnext__hint">
          <b>OK</b> Jetzt starten · <b>▼</b> Abbrechen
        </div>
      </div>
    </div>
  );
}
