import { useState } from 'react';
import { useUpdate } from '@/lib/update';

/** Phone / tablet. Renders nothing in the browser or when the app is current. */
export function UpdateBanner() {
  const { info, busy, install } = useUpdate();
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState('');
  if (!info?.available || hidden) return null;
  return (
    <div
      role="status"
      style={{ position: 'fixed', left: 12, right: 12, bottom: 'calc(12px + env(safe-area-inset-bottom, 0px))',
        zIndex: 1000, display: 'flex', gap: 12, alignItems: 'center', padding: 12, borderRadius: 10,
        background: '#1f1b3a', color: '#fff' }}
    >
      <span style={{ flex: 1 }}>{error || `Version ${info.latest} verfügbar`}</span>
      <button disabled={busy} onClick={() => { setError(''); install(info).catch((e: Error) => setError(e.message)); }}>
        {busy ? 'Lädt…' : 'Aktualisieren'}
      </button>
      <button onClick={() => setHidden(true)}>Später</button>
    </div>
  );
}
