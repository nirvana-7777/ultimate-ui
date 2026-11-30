import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { cacheConfig, fetchRemoteConfig, installConfig, readCachedConfig } from '@/lib/bootstrap';
import { clearServerUrl, getServerUrl, normalizeServerUrl, setServerUrl } from '@/lib/platform';

type Phase = 'loading' | 'setup' | 'ready';

function describeError(e: unknown, url: string): string {
  if ((e as Error)?.name === 'AbortError') return `Zeitüberschreitung: ${url} antwortet nicht`;
  return `Verbindung zu ${url} fehlgeschlagen: ${(e as Error)?.message || 'unbekannter Fehler'}`;
}

/**
 * Android app only: asks for the Ultimate UI server address on first start,
 * loads its settings, and only then renders the app (children read the
 * settings synchronously while mounting).
 */
export function NativeGate({ children }: { children: ReactNode }) {
  // Known server with saved settings: start at once, refresh the settings in the background.
  const fromCache = useRef(false);
  const [phase, setPhase] = useState<Phase>(() => {
    const saved = getServerUrl();
    if (!saved) return 'setup';
    const cached = readCachedConfig(saved);
    if (!cached) return 'loading';
    installConfig(cached);
    fromCache.current = true;
    return 'ready';
  });
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState(() => getServerUrl() || 'http://');

  const connect = useCallback(async (url: string) => {
    setPhase('loading');
    setError(null);
    try {
      const cfg = await fetchRemoteConfig(url);
      setServerUrl(url);
      cacheConfig(url, cfg);
      installConfig(cfg);
      setPhase('ready');
    } catch (e) {
      setError(describeError(e, url));
      setPhase('setup');
    }
  }, []);

  useEffect(() => {
    const saved = getServerUrl();
    if (!saved) return;
    if (fromCache.current) {
      fetchRemoteConfig(saved)
        .then((cfg) => cacheConfig(saved, cfg))
        .catch(() => undefined); // keep the saved settings; the interface shows what is unreachable
    } else {
      void connect(saved);
    }
  }, [connect]);

  if (phase === 'ready') return <>{children}</>;

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    const url = normalizeServerUrl(input);
    if (!url) {
      setError('Ungültige Adresse, z. B. http://192.168.1.10:7779');
      return;
    }
    setInput(url);
    void connect(url);
  };

  return (
    <div className="native-gate">
      <form className="native-gate__card" onSubmit={submit}>
        <h2>Ultimate UI</h2>
        {phase === 'loading' ? (
          <p>Verbinde mit {getServerUrl() || input} …</p>
        ) : (
          <>
            <p>Adresse des Ultimate-UI-Servers (der Flask-Container, nicht das Backend):</p>
            <input
              className="form-input"
              type="url"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="http://192.168.1.10:7779"
            />
            {error && (
              <p className="native-gate__error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="btn-play">
              Verbinden
            </button>
          </>
        )}
      </form>
    </div>
  );
}

/** Config page card (app only): shows the saved server and lets the user change it. */
export function NativeServerCard() {
  const change = () => {
    clearServerUrl();
    window.location.reload();
  };
  return (
    <div className="native-server-card">
      <div>
        <strong>Server (App)</strong>
        <div className="native-server-card__url">{getServerUrl()}</div>
      </div>
      <button type="button" className="btn-reminder" onClick={change}>
        Server ändern
      </button>
    </div>
  );
}
