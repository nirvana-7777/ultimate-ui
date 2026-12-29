import { useEffect, useMemo, useRef, useState } from 'react';
import { startSearch, useSearch, useSearchProviders, type SearchHits } from '@/lib/search';
import { clamp } from '../format';
import { useRemote } from '../remote';
import type { TvProvider } from '../data';
import type { VodNav } from './VodPanel';

interface Props {
  providers: TvProvider[];
  /** Shows one provider's hits in the VOD panel. */
  onOpen(nav: VodNav): void;
  onMainMenu(): void;
  onClose(): void;
}

/** Rows: the text field, the provider choice, then one row per provider with hits. */
export function SearchPanel({ providers, onOpen, onMainMenu, onClose }: Props) {
  const search = useSearch();
  const [text, setText] = useState(search.query);
  const [scope, setScope] = useState(search.scope);
  const [sel, setSel] = useState(search.results.length ? 2 : 0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const allKeys = useMemo(() => providers.map((p) => p.key), [providers]);
  /** null while the backend is being asked which providers can search. */
  const keys = useSearchProviders(allKeys);
  const info = (key: string) => providers.find((p) => p.key === key);
  const rows = search.results.filter((r) => r.status === 'error' || r.entries.length > 0);
  const pending = search.results.filter((r) => r.status === 'pending');
  const last = 1 + rows.length;

  useEffect(() => {
    list.current?.querySelector('.is-selected')?.scrollIntoView?.({ block: 'nearest' });
  }, [sel]);

  const submit = (nextScope = scope) => {
    input.current?.blur();
    if (keys) startSearch(text, keys, nextScope);
  };

  const cycleScope = (step: number) => {
    const choices = ['', ...(keys ?? [])];
    const next = choices[(choices.indexOf(scope) + step + choices.length) % choices.length];
    setScope(next);
  };

  const open = (hits: SearchHits) => {
    if (hits.status === 'error') {
      submit();
      return;
    }
    const found = rows.filter((r) => r.status === 'done');
    const entries = found.map((r) => ({
      kind: 'provider' as const,
      key: `p:${r.provider}`,
      provider: r.provider,
      name: info(r.provider)?.label ?? r.provider,
      logo: info(r.provider)?.logo,
      search: search.query,
    }));
    const at = found.findIndex((r) => r.provider === hits.provider);
    const base = { total: null, more: false, status: 'ready' as const };
    onOpen({
      levels: [
        { ...base, title: 'Suche', ref: null, entries, cursor: null, sel: at },
        {
          ...base,
          title: entries[at].name,
          ref: { provider: hits.provider, contentId: '', search: search.query },
          entries: hits.entries,
          cursor: hits.nextCursor,
          sel: 0,
        },
      ],
      focus: 1,
    });
  };

  useRemote((e) => {
    // While typing, the keyboard has the keys; only Back arrives here.
    if (document.activeElement === input.current) {
      if (e.key === 'back') input.current?.blur();
      return true;
    }
    if (e.key === 'up') setSel((s) => clamp(s - 1, 0, last));
    else if (e.key === 'down') setSel((s) => clamp(s + 1, 0, last));
    else if (e.key === 'back') onClose();
    else if (e.key === 'menu') onMainMenu();
    else if (sel === 1 && (e.key === 'left' || e.key === 'right')) cycleScope(e.key === 'left' ? -1 : 1);
    else if (e.key === 'left') onMainMenu();
    else if (e.key === 'ok') {
      if (sel === 0) input.current?.focus();
      else if (sel === 1) submit();
      else if (rows[sel - 2]) open(rows[sel - 2]);
    }
    return true;
  });

  const status = !search.query
    ? 'Suchbegriff eingeben'
    : pending.length
      ? `Warte noch auf ${pending.length} von ${search.results.length} Providern …`
      : rows.length
        ? ''
        : 'Keine Treffer';

  return (
    <div className="tv-menu" role="dialog" aria-label="Suche">
      <div className="tv-menu__card tv-search" ref={list}>
        <h2>Suche</h2>
        <div className={`tv-menu__item ${sel === 0 ? 'is-selected' : ''}`}>
          <input
            ref={input}
            className="tv-search__input"
            type="search"
            enterKeyHint="search"
            value={text}
            placeholder="Titel …"
            aria-label="Suchbegriff"
            onChange={(ev) => setText(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter') {
                ev.preventDefault();
                submit();
                setSel(2);
              } else if (ev.key === 'ArrowDown' || ev.key === 'Escape') {
                ev.preventDefault();
                input.current?.blur();
                if (ev.key === 'ArrowDown') setSel(1);
              }
            }}
          />
        </div>
        <div className={`tv-menu__item tv-menu__item--row ${sel === 1 ? 'is-selected' : ''}`}>
          <span>Suchen in</span>
          <strong>‹ {scope ? (info(scope)?.label ?? scope) : 'Alle Provider'} ›</strong>
        </div>
        {rows.map((r, i) => (
          <div key={r.provider} className={`tv-menu__item tv-menu__item--row ${sel === i + 2 ? 'is-selected' : ''}`}>
            <span>{info(r.provider)?.label ?? r.provider}</span>
            <strong>{r.status === 'error' ? `${r.error} · OK: erneut` : `${r.entries.length}${r.nextCursor ? '+' : ''} Treffer`}</strong>
          </div>
        ))}
        {status && <div className="tv-search__status">{status}</div>}
      </div>
    </div>
  );
}
