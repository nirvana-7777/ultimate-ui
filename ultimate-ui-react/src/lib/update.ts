import { useCallback, useEffect, useState } from 'react';
import { isNative, registerNativePlugin } from '@/lib/platform';
import { whenPicture } from '@/lib/pictureGate';

const URL_DEFAULT =
  (import.meta as unknown as { env: Record<string, string | undefined> }).env.VITE_UPDATE_URL ||
  'https://github.com/nirvana-7777/ultimate-ui/releases/latest/download/version.json';

export interface UpdateInfo {
  current: string;
  latest: string;
  available: boolean;
  apkUrl: string;
  sha256: string;
}

interface UpdatePlugin {
  check(o: { url: string }): Promise<UpdateInfo>;
  install(o: { url: string; sha256: string }): Promise<void>;
}

let plugin: UpdatePlugin | null | undefined;
const updater = () => {
  if (plugin === undefined) plugin = registerNativePlugin<UpdatePlugin>('AppUpdate');
  return plugin;
};

const DAY = 24 * 60 * 60 * 1000;

/** Native app only. Checks on start (network at most once a day); errors stay silent unless the user asked. */
export function useUpdate() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [busy, setBusy] = useState(false);

  const check = useCallback(async () => {
    const p = isNative() ? updater() : null;
    if (!p) return null;
    const result = await p.check({ url: URL_DEFAULT });
    setInfo(result);
    try {
      localStorage.setItem('update', JSON.stringify({ at: Date.now(), result }));
    } catch { /* storage full or blocked */ }
    return result;
  }, []);

  useEffect(() => {
    if (!isNative()) return;
    try {
      const saved = JSON.parse(localStorage.getItem('update') || 'null');
      // A cached "available" is re-checked: the update may have been installed since.
      if (saved && !saved.result.available && Date.now() - saved.at < DAY) {
        setInfo(saved.result);
        return;
      }
    } catch { /* check again */ }
    whenPicture().then(check).catch(() => undefined);
  }, [check]);

  const install = useCallback(async (u: UpdateInfo) => {
    setBusy(true);
    try {
      await updater()?.install({ url: u.apkUrl, sha256: u.sha256 });
    } finally {
      setBusy(false);
    }
  }, []);

  return { info, busy, check, install };
}
