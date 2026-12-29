import { useState } from 'react';
import { useRemote } from '../remote';
import { clamp } from '../format';

export type MainMenuTarget = 'channels' | 'favorites' | 'guide' | 'search' | 'events' | 'recordings' | 'vod' | 'bookmarks' | 'favs' | 'settings';

const ENTRIES: { id: MainMenuTarget; label: string; sub?: boolean }[] = [
  { id: 'channels', label: 'Kanäle' },
  { id: 'favorites', label: 'Lieblingssender', sub: true },
  { id: 'guide', label: 'Programmführer', sub: true },
  { id: 'search', label: 'Suche' },
  { id: 'events', label: 'Events' },
  { id: 'recordings', label: 'Aufnahmen' },
  { id: 'vod', label: 'VOD' },
  { id: 'bookmarks', label: 'Bookmarks' },
  { id: 'favs', label: 'Favoriten' },
  { id: 'settings', label: 'Einstellungen' },
];

/**
 * The one main menu (Menu key, or Left on the groups column): a column at the left edge like the
 * channel groups. Favourite channels and the programme guide hang under Channels, then Events, Recordings, VOD, Bookmarks and Favorites (series); Settings is always last.
 */
export function MainMenu({
  onSelect,
  onClose,
  fresh = false,
  update = false,
}: {
  onSelect(target: MainMenuTarget): void;
  onClose(): void;
  /** A favourite series has a new episode: Bookmarks and Favorites say so. */
  fresh?: boolean;
  /** A newer app version exists. */
  update?: boolean;
}) {
  const [sel, setSel] = useState(0);
  useRemote((e) => {
    if (e.key === 'up') setSel((s) => clamp(s - 1, 0, ENTRIES.length - 1));
    else if (e.key === 'down') setSel((s) => clamp(s + 1, 0, ENTRIES.length - 1));
    else if (e.key === 'ok' || e.key === 'right') onSelect(ENTRIES[sel].id);
    else if (e.key === 'back' || e.key === 'left' || e.key === 'menu') onClose();
    return true;
  });

  return (
    <div className="tv-panel tv-panel--menu" role="menu" aria-label="Hauptmenü">
      <div className="tv-panel__groups is-active">
        <div className="tv-panel__title">Menü</div>
        {ENTRIES.map((it, i) => (
          <div
            key={it.id}
            className={`tv-group tv-group--menu ${it.sub ? 'tv-group--sub' : ''} ${i === sel ? 'is-selected' : ''}`}
            role="menuitem"
          >
            <span>{it.label}</span>
            {fresh && (it.id === 'bookmarks' || it.id === 'favs') && <em className="tv-menu-new">Neu</em>}
            {update && it.id === 'settings' && <em className="tv-menu-new">Update</em>}
          </div>
        ))}
      </div>
    </div>
  );
}

export interface SettingsItem {
  label: string;
  /** Current value shown on the right (switches: An / Aus). */
  value?: string;
  /** OK and Right: next value. */
  action(): void;
  /** Left: previous value (items without it: Left returns to the main menu). */
  previous?(): void;
}

/** Deliberately small. Up/Down select, OK (or Right / Left for lists of values) changes, Back returns to the main menu. */
export function SettingsMenu({ items, onClose }: { items: SettingsItem[]; onClose(): void }) {
  const [sel, setSel] = useState(0);
  useRemote((e) => {
    if (e.key === 'up') setSel((s) => clamp(s - 1, 0, items.length - 1));
    else if (e.key === 'down') setSel((s) => clamp(s + 1, 0, items.length - 1));
    else if (e.key === 'ok' || e.key === 'right') items[sel]?.action();
    else if (e.key === 'left' && items[sel]?.previous) items[sel].previous?.();
    else if (e.key === 'back' || e.key === 'left') onClose();
    return true;
  }, { holds: ['left'] });

  return (
    <div className="tv-menu" role="dialog" aria-label="Einstellungen">
      <div className="tv-menu__card">
        <h2>Einstellungen</h2>
        {items.map((it, i) => (
          <div key={it.label} className={`tv-menu__item tv-menu__item--row ${i === sel ? 'is-selected' : ''}`}>
            <span>{it.label}</span>
            {it.value && <strong>{it.value}</strong>}
          </div>
        ))}
      </div>
    </div>
  );
}
