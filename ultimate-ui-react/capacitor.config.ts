import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.ultimate.player',
  appName: 'UltimatePlayer',
  // Output of `npm run build:android` (relative asset paths; the Flask build in ../src/static/dist is not used).
  webDir: 'dist-android',
  server: {
    androidScheme: 'https',
    // The Ultimate UI server is usually plain http on the LAN.
    cleartext: true,
  },
  android: {
    allowMixedContent: true,
  },
  plugins: {
    // Route fetch/XHR through Android's HTTP stack: no CORS (the Flask UI sends no CORS headers
    // by design) and response headers such as X-Kodi-Drm-Configs stay readable.
    CapacitorHttp: { enabled: true },
  },
};

export default config;
