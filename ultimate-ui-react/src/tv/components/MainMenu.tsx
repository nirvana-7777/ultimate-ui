import { useState } from 'react';
import { useRemote } from '../remote';
import { clamp } from '../format';

export type MainMenuTarget = 'channels' | 'recordings' | 'vod' | 'settings';

const ENTRIES: { id: MainMenuTarget; label: string }[] = [
  { id: 'channels', label: 'Kanäle' },
  { id: 'recordings', label: 'Aufnahmen' },
  { id: 'vod', label: 'VOD' },
  { id: 'settings', label: 'Einstellungen' },
];

/** Main menu: Channels, Recordings, VOD, Settings (always last). Opens with Left in the groups column. */
export function MainMenu({ onSelect, onClose }: { onSelect(target: MainMenuTarget): void; onClose(): void }) {
  const [sel, setSel] = useState(0);
  useRemote((e) => {
    if (e.key === 'up') setSel((s) => clamp(s - 1, 0, ENTRIES.length - 1));
    else if (e.key === 'down') setSel((s) => clamp(s + 1, 0, ENTRIES.length - 1));
    else if (e.key === 'ok' || e.key === 'right') onSelect(ENTRIES[sel].id);
    else if (e.key === 'back' || e.key === 'left') onClose();
    return true;
  });

  return (
    <div className="tv-menu" role="menu" aria-label="Hauptmenü">
      <div className="tv-menu__card">
        <h2>Hauptmenü</h2>
        {ENTRIES.map((it, i) => (
          <div key={it.id} className={`tv-menu__item ${i === sel ? 'is-selected' : ''}`} role="menuitem">
            {it.label}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Deliberately small: one switch for now. OK toggles, Back returns to the main menu. */
export function SettingsMenu({
  subtitles,
  onSubtitles,
  onClose,
}: {
  subtitles: boolean;
  onSubtitles(on: boolean): void;
  onClose(): void;
}) {
  useRemote((e) => {
    if (e.key === 'ok') onSubtitles(!subtitles);
    else if (e.key === 'back' || e.key === 'left') onClose();
    return true;
  });

  return (
    <div className="tv-menu" role="dialog" aria-label="Einstellungen">
      <div className="tv-menu__card">
        <h2>Einstellungen</h2>
        <div className="tv-menu__item is-selected tv-menu__item--row" role="switch" aria-checked={subtitles}>
          <span>Untertitel</span>
          <strong>{subtitles ? 'An' : 'Aus'}</strong>
        </div>
      </div>
    </div>
  );
}
