import { useEffect, useRef, useState } from 'react';
import { useRemote } from '../remote';
import type { PlaybackState } from '../data';
import type { TvChannel } from '../types';

const SPINNER_DELAY_MS = 3000;

/** True only after `active` has held for `ms`: quick channel changes never show a spinner. */
function useDelayed(active: boolean, ms: number): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!active) {
      setOn(false);
      return;
    }
    const t = setTimeout(() => setOn(true), ms);
    return () => clearTimeout(t);
  }, [active, ms]);
  return on;
}

/** Spinner only when a stream takes noticeably long, error text if it cannot play. */
export function VideoStatus({ state }: { state: PlaybackState }) {
  const waiting = state.status === 'loading' || state.status === 'buffering';
  const slow = useDelayed(waiting, SPINNER_DELAY_MS);
  if (waiting) {
    if (!slow) return null;
    return (
      <div className="tv-status" aria-live="polite">
        <div className="tv-spinner" />
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="tv-status" role="alert">
        <div className="tv-status__card">
          <strong>Wiedergabe nicht möglich</strong>
          <p>{state.error}</p>
          <small>OK zum Wiederholen · Kanal wechseln mit ▲ ▼</small>
        </div>
      </div>
    );
  }
  return null;
}

const COMMIT_MS = 1600;

/** Typing a channel number: jumps after a short pause or on OK. */
export function NumberEntry({
  digits,
  match,
  onDigit,
  onCommit,
  onCancel,
}: {
  digits: string;
  match: TvChannel | null;
  onDigit(d: number): void;
  onCommit(): void;
  onCancel(): void;
}) {
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  useEffect(() => {
    const t = setTimeout(() => commitRef.current(), COMMIT_MS);
    return () => clearTimeout(t);
  }, [digits]);

  useRemote((e) => {
    if (e.key === 'digit' && e.digit !== undefined) onDigit(e.digit);
    else if (e.key === 'ok') onCommit();
    else if (e.key === 'back') onCancel();
    return true;
  });

  return (
    <div className="tv-number">
      <div className="tv-number__digits">{digits}</div>
      <div className="tv-number__name">{match ? match.display_name : 'Kein Kanal mit dieser Nummer'}</div>
    </div>
  );
}
