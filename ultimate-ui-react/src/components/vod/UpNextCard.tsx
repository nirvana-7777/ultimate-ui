import type { UpNextEntry } from '@/lib/upNext';

interface Props {
  entry: UpNextEntry;
  /** Seconds until the current episode ends and this one starts. */
  secondsLeft: number;
  onStart(): void;
  onDismiss(): void;
}

/** Small card over the lower right corner of the video: what comes next, and when. */
export function UpNextCard({ entry, secondsLeft, onStart, onDismiss }: Props) {
  return (
    <div className="upnext" role="group" aria-label="Nächste Folge">
      {entry.image && (
        <img className="upnext-pic" src={entry.image} alt="" referrerPolicy="no-referrer" onError={(e) => (e.currentTarget.style.display = 'none')} />
      )}
      <div className="upnext-body">
        <div className="upnext-kicker">Nächste Folge in {secondsLeft} s</div>
        <div className="upnext-title">{entry.title}</div>
        {entry.subtitle && <div className="upnext-sub">{entry.subtitle}</div>}
        <div className="upnext-actions">
          <button type="button" className="upnext-go" onClick={onStart}>
            Jetzt starten
          </button>
          <button type="button" onClick={onDismiss}>
            Abbrechen
          </button>
        </div>
      </div>
    </div>
  );
}
