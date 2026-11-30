import type { BackendConfig } from '@/lib/api';

/**
 * In the browser Flask embeds the SPA settings as window.__ULTIMATE_CONFIG__
 * (templates/spa.html). The Android app has no template, so it loads the same
 * data from GET /api/ui-config before the app is mounted.
 */
export async function fetchRemoteConfig(serverUrl: string, timeoutMs = 8000): Promise<BackendConfig> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${serverUrl}/api/ui-config`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const cfg = await resp.json();
    if (!cfg || typeof cfg !== 'object' || !cfg.ultimate_backend) {
      throw new Error('Antwort ist keine Ultimate-UI-Konfiguration');
    }
    return cfg as BackendConfig;
  } finally {
    clearTimeout(timer);
  }
}

export function installConfig(cfg: BackendConfig): void {
  (window as unknown as { __ULTIMATE_CONFIG__?: BackendConfig }).__ULTIMATE_CONFIG__ = cfg;
}

const CONFIG_KEY = 'ultimate.ui.config.v1';

/**
 * The settings of the last successful connection to this server. The app starts
 * from them at once and refreshes them in the background (a changed setting applies
 * from the next start), so a slow or sleeping server does not hold up the start.
 */
export function readCachedConfig(serverUrl: string): BackendConfig | null {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as { server?: string; config?: BackendConfig };
    return s.server === serverUrl && s.config && s.config.ultimate_backend ? s.config : null;
  } catch {
    return null;
  }
}

export function cacheConfig(serverUrl: string, config: BackendConfig): void {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify({ server: serverUrl, config }));
  } catch {
    /* storage unavailable: the next start just asks the server again */
  }
}
