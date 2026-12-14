# Unreleased - Local recordings (web, Android TV)

- New optional service ultimate-recording: set `RECORDING_SERVICE_URL` (and `RECORDING_SERVICE_PUBLIC_URL` if the browser
  cannot reach that URL) and the Recordings tab gets a "Lokal" source next to "Cloud". Flask forwards an allow-list of
  routes under `/api/local-recordings/` (recordings, timers, `timers/plan`, `timers/<id>/stop`); a missing URL still
  answers 501.
- Timer dialog: when the service is configured, "Aufnehmen bei" chooses Lokal or Provider-Cloud (last choice is
  remembered, local is the default). Local timers have the modes Automatisch (catchup, otherwise live), Catchup holen
  and Live aufnehmen; Vor-/Nachlauf only applies to live. The dialog asks the service what it would do
  (`timers/plan`) and shows mode, reason and time; rejections (protected stream, capture conflict, programme longer than
  the catchup window) appear before saving and block the button. Editing a local timer replaces it (delete, then create).
- EPG: programmes with a local timer are marked like cloud timers; deleting goes to the timer's own source.
- Local recordings can be deleted and downloaded (MPEG-TS file, for VLC/Kodi). They play and seek in the browser through
  the service's byte-range HLS index (`index.m3u8`, needs ultimate-recording with the M5 index) - the raw .ts file is not
  played directly any more. Resume position and thumbnails do not exist
  for local recordings.
- Android TV: with `RECORDING_SERVICE_URL` set, "Aufnehmen" on a programme plans a local timer first (mode Automatisch: catchup,
  otherwise live, with 2 min before and 5 min after for live captures); if the service refuses it (protected stream,
  capture conflict, programme longer than the catchup window) the provider's cloud timer is tried, and only if that is not
  possible either does the local reason appear in the notice. The notice says "lokal geplant" when it went to the service.
  The recordings list shows cloud and local recordings together (local ones are tagged "Lokal") and plays both; local
  recordings play from the service's byte-range index, so `RECORDING_SERVICE_PUBLIC_URL` must be an address the TV can
  reach. Local timeshift is not available on Android yet: the native player asks for its timeshift stream up front, which
  would start a buffering session at every channel change.
- Local timeshift (web): channels whose provider keeps no seekable window get pause and rewind from ultimate-recording
  when the stream is unprotected (the provider's own window always wins). Plain live is unchanged; only when the
  viewer pauses (or rewinds) does the UI start a session at the service, which mirrors the stream from that moment
  on, and the player continues from the same wall-clock time on the service's manifest (HLS or DASH). Rewinding
  reaches back to the pause (plus what the origin playlist still held), not further. "Live" returns to the origin's
  stream and ends the session (it lingers for the service's grace period); closing the player or switching channel
  ends it too. Nothing is buffered before the first pause. Not on Android (native player) and not for DRM streams.
  Flask forwards `sessions` (create, status, heartbeat, leave) to the service.
- Needs ultimate-recording with `UR_CORS_ORIGINS` set to this UI's origin and `UR_PUBLIC_URL` reachable from the browser.

# Timeshift and Restart (web)

- Live TV can be paused and rewound when the provider keeps a seekable window (Magenta2: 4 h). Plain live playback
  is unchanged; only when the viewer pauses (the player's own pause button) or uses the new bar under the video
  (−5 min, −30 s, +30 s, Live) the same player loads the provider's DVR-window stream and continues at the same
  wall-clock time. Pausing keeps the picture paused. The bar shows the distance to the live edge.
- Restart: the running programme of a catchup channel gets a "Restart" button (programme details). It plays the
  programme from its start through the existing catchup route; the scheduled end is still ahead, so the stream
  follows the live edge.
- Uses the new backend fields `timeshift_seconds` / `timeshift_manifest_url` of `/channels/<id>/manifest` and
  `/manifest/url?timeshift=true` for encrypted streams. Needs the matching backend patch.
- Android TV: Play/Pause, Rewind (or a second OK while the banner shows) on a live channel with a provider window swaps
  to the DVR-window stream at the same wall-clock time (paused for Pause). From then on the transport bar works like
  for catchup (Left/Right seek, OK pause) and shows the time of day and the distance to live ("LIVE" near the edge);
  Back or Stop return to plain live. Needs an app build with the updated NativePlayer plugin (status fields
  `epochMs` / `liveOffsetMs`, `embeddedPlay` start position); older builds answer with a hint instead.
- Restart on encrypted channels no longer uses the `events` route (it resolved the EPG event id as a playback id,
  which for a running programme is not the programme from its start). It plays the origin's `begin=` manifest via
  `/manifest/url?start_time=&end_time=` with the channel's license info; the console logs the URL (`[restart] playing`).
- Restart now starts at the beginning of the programme: the origin's manifest already begins there
  (`begin=` without `end` gives a dynamic manifest whose window starts at the programme start, verified with curl), but
  players start dynamic streams at the live edge. Web seeks to the start of the seek range, Android to the window start.
- Android TV Restart: the programme details of the running programme (channel list, right column) show a "Von vorn"
  button. Right from the list focuses it, OK plays the programme from its start (catchup route with the end still
  ahead; encrypted channels use the origin's begin= URL). The player is moved to the window start if it still lands
  near the live edge; Back returns to live as for catchup. Not in the programme guide grid yet.
- Android phone: the full-screen player keeps playing plain live; the timeshift stream travels along and the player
  swaps to it when the viewer pauses or seeks back, continuing at the same time.

# Unreleased - VOD details from the backend (web + Android TV)

- New shared `lib/vodMeta.ts` (the VOD counterpart of `programMeta.ts`): folds the new backend attributes
  (`original_title`, `long_description`, `*_details` people with portraits, `countries`, `community_rating`,
  `is_kids_content`, `available_from/until`, `video_qualities`, `audio_formats`, `media_tracks`, `copyright`,
  `Pricing.required_tiers`) into one tolerant shape. Empty fields are not shown.
- Same building blocks as the channel EPG: person lane (`lib/people.ts` now takes any credits source, programmes and
  VOD alike), tech labels (HD, Dolby Digital, Ton: DE/EN, UT), FSK badge, long description.
- Web: the movie modal loads the backend details after opening (`/api/vod-tree/<provider>/<id>`, no new route) and adds
  original title, person lane, tags, community score, subscription tier, availability and copyright.
- Android TV: the VOD card shows original title, kids/community tags, a facts line (country, quality, sound, tier)
  and the availability window; credits come from the structured people.

# Unreleased - Android app: ExoPlayer, server setup, Android TV

## Android TV (Live TV)
- Same APK as the phone app (LEANBACK launcher + banner). On a TV the app starts its own interface (`src/tv/`,
  loaded on demand); web and phone keep the normal UI. `?tv=1` shows the TV interface in a browser for development
  (no video there), `?tv=0` forces it off.
- Video is ExoPlayer in a native view behind the transparent WebView, so the whole interface is HTML/CSS drawn over
  the picture: channel panel (groups: favourites, recently watched, all, per provider; now + progress), info banner,
  programme guide with the running channel in a corner preview, zapping (up/down, CH+/CH-), number entry, last
  channel, favourites (long OK / yellow / red), catchup from the guide.
- Remote keys the WebView does not deliver (CH+/-, Guide, Info, Menu, Back, colour keys) are forwarded by
  `MainActivity` as plugin event `tvKey`. Not covered yet: VOD.
- Behaviour: Left opens the channel list (channels only), Left again the groups, Right on the list opens the guide;
  short OK shows the info banner; choosing the channel that is already playing only shows the banner; no channel
  numbers or key legend on screen; catchup is shown by a symbol; the loading spinner only appears after 3 s.
- Android TV navigation: Right while watching jumps straight back to the previously watched channel. There is one
  main menu (Menu key, or Left on the groups column), drawn as a column like the groups: Channels, under it
  Favourites and Programme guide, then Recordings, VOD and Settings (always last). The old options menu is gone:
  the channel list refreshes itself in the background (every 6 h and after the TV woke up), the app exits with
  Back twice, Info a second time shows the decoder info, "Server ändern" moved to Settings.
- Settings (TV) are minimal: Subtitles, off by default (before, ExoPlayer showed them whenever the stream marked a
  track as default), plus "Server ändern" in the app. The choice is stored on the device and sent to the native
  player (`setSubtitlesEnabled`).
- Recordings (TV): the EPG details of a future programme get a "Aufnehmen" button (OK; also in the guide) that plans
  a one-shot timer through the provider's timer types; with a timer set the button says so and OK deletes it, and
  the programme list marks it with "Rec". Recordings in the main menu: groups ("Alle Aufnahmen", then the providers
  that have recordings), the recordings of the group, details with a Play button. Back leaves a recording and
  returns to the channel. Not yet: resume position, deleting recordings, VOD.
- Events (TV): new main menu entry "Events" between Channels (with Favourites / Programme guide) and Recordings. Same logic
  as the web page: events of all providers, status derived from start/end (live first, then upcoming, finished last),
  only a live event can be played. Built like Recordings: groups ("Alle Events", "Live", "Geplant", then the
  providers that have events), the events of the group, details with logo, tags and a Play button. Back leaves an
  event and returns to the channel.
- Android TV launcher entry (LEANBACK_LAUNCHER) and a 320x180 banner, so the app shows as a TV tile, not a square icon.


## Added
- Android TV playback controls: catchup, recordings and events get a transport bar instead of the info banner (what
  plays, position / remaining time, progress with knob, Stop / Rewind / Play-Pause / Forward). Left / Right (and the
  remote's rewind / fast-forward keys) seek; presses in quick succession pile up into one seek and the step grows
  (10 s, 30 s, 1 min, 2 min); OK and the play/pause key pause (the bar stays while paused); Stop and Back return to
  the live channel (Back on a catchup now does too). Button order: Rewind, Play/Pause, Stop, Forward. Up puts the
  focus on the progress bar: Left / Right then move it (steps grow with fast presses), OK applies, or it applies by
  itself after a short pause; Down or Back cancels. While a catchup / recording plays, Up focuses the bar and Down
  shows the bar (zapping stays on channel up / down); live keeps Up / Down, Left / Right as before.
  Native: `playerStatus`, `embeddedPlayPause`, `embeddedSeekTo`.
- Android TV context menu (long OK, live or not): programme details as in the channel list, at the
  bottom one line each for audio (only with more than one track) and subtitles (only if the stream has any), showing
  the current choice; OK on a line opens its list, OK on an entry applies it, Back closes the list. A choice applies to the
  running stream only; the next stream starts with the settings again. Native: `getTracks`, `selectAudioTrack`,
  `selectTextTrack`. Long OK no longer toggles the favourite while watching (red / yellow still do; long OK in the
  channel list and the guide is unchanged).
- Android TV settings: "Bevorzugte Sprache" and "Audioqualität" (automatic / stereo / surround AC-3), applied to
  every stream by ExoPlayer (preferred audio language; max. 2 channels, or AC-3 / E-AC-3 first). Native:
  `setAudioPreferences`.
- Favourite star in the channel list and the guide is smaller.
- Android (Capacitor) build: `npm run android:sync` in `ultimate-ui-react/` builds the SPA with relative asset
  paths into `dist-android/` (`vite build --mode android`) and copies it into `android/`. The Flask build
  (`npm run build`, `src/static/dist`) is unchanged.
- First start asks for the address of the Ultimate UI server (the Flask container) and stores it on the device;
  Configuration shows it with a "Server ändern" button. The settings Flask embeds for browsers are loaded from the
  new `GET /api/ui-config` before the app is mounted.
- Playback in the app uses ExoPlayer (Media3) in a full-screen native activity: DASH, HLS and MPEG-TS, Widevine with
  the license server and headers from `X-Kodi-Drm-Configs`. The browser keeps using Shaka; Shaka is not loaded in
  the app.
- Catchup download in the app uses Android's DownloadManager.

## Notes
- `CapacitorHttp` is enabled: fetch/XHR run through Android's HTTP stack, so no CORS is needed and the Flask CSRF
  model stays as it is. Plain-http servers are allowed (`usesCleartextTraffic`).
- `manifest_headers` / `segment_headers` from `.../manifest/url` are still not used. The native player already
  accepts a `headers` map; it only has to be filled from there.
- `ultimate_backend.public_url` (or `url`) must be reachable from the phone, not a Docker hostname.

# 2.6.0 - Events tab

## Added
- New tab **Events** right of EPG (`/events`): one-time live/scheduled broadcasts (sports, concerts, ...) of all
  providers or of one provider (provider select, like Recordings). The backend has one route per provider
  (`GET /api/providers/<provider>/events`), so "all providers" fans out; a provider that fails is listed in the
  count line and does not hide the others.
- Filter Alle / Live / Geplant, free-text search (title, subtitle, channel, competition, discipline, venue).
  Live events first, then upcoming by start time, finished/cancelled last.
- Live events have a Play button. Playback uses the same two-step lookup as live, catchup and recordings
  (`.../events/<id>/manifest`, DRM streams from `.../manifest/url`).
- Flask proxy `GET /api/events/<provider>` (validated provider, optional ISO 8601 `start_time` / `end_time`
  forwarded to the backend) and `UltimateBackendClient.list_events()`.

## Notes
- The status is derived from start/end in the browser: the backend computes LIVE/ENDED when the Event object is
  built, which can be long before the list is shown. CANCELLED always comes from the backend.
- `Event.to_dict()` currently emits only the `Content` fields plus StartTime, EndTime, Status and DurationMinutes.
  Subtitle, OriginalName, Competition, Venue, Gender, Discipline, AgeCategory, MasterEvent and Channel are read by
  the UI as soon as the backend serialises them (PascalCase or snake_case).
- `useFanOut` is now exported from `hooks/useRecordings.ts` and shared with `useEvents`.

# 2.5.5 - Unproxied DRM stream via /manifest/url

## Fixed
- 2.5.4 asked `.../manifest/original` for the unproxied stream. The right route is `.../manifest/url`, which
  answers `{"manifest_url": "...", "manifest_headers": {}, "segment_headers": {}}`. The UI now reads `manifest_url`
  from it (live, catchup events, recordings, VOD) and hands it to Shaka together with the license info of the
  first `.../manifest` call. `manifest_headers` / `segment_headers` are not used yet.

# 2.5.4 - Country flags, unproxied DRM streams

## Changed
- EPG: the country of a programme is shown as flags (`https://flagcdn.com/16x12/<code>.png`, 2x variant for
  sharp screens). Comma separated values (`us, de`) show all flags; `uk` is mapped to `gb`. Values that are not
  a two-letter code, or flags that fail to load, stay as text.
- DRM streams: when the first manifest call carries `X-Kodi-Drm-Configs`, the UI calls the same route with
  `/original` appended and gives Shaka that unproxied URL together with the license info of the first call.
  This applies to
  - live (`/channels/{id}/manifest/original`),
  - catchup of encrypted channels (`/events/{epg_event_id}/manifest/original`; falls back to the catchup
    template URL if the event route fails),
  - recordings (`/recordings/{id}/manifest/original`),
  - VOD (`/vod/{id}/manifest/original`): encrypted movies and episodes now get a Play button
    (provider = first provider of the title / the episode's provider).
  If `/original` is not available the proxied URL from the first call is used (console warning).
- New `services/manifestService.ts` holds the shared two-step lookup.

## Note
- Flags are loaded from flagcdn.com by the browser, so the browser contacts that host.

# 2.5.3 - Recordings buttons by state, instant switch after timer delete

## Changed
- Recordings tab: a recording that is not finished yet (scheduled or running) shows **Update** and delete
  instead of Play; a finished one shows **Play** and delete. Failed recordings only offer delete.
  Update looks up the matching timer of the provider (same title, start closest to the recording time)
  and opens the timer dialog; if no timer is found a hint is shown.
- Timers now carry their channel uid (`ClientChannelUid`), used when a timer is updated from the Recordings tab.
- EPG: after **Delete Timer** the programme switches back to "Aufnehmen" immediately (the timer is removed
  locally instead of waiting for a reload).

# 2.5.2 - Cast with character names, timer buttons in the EPG

## Fixed
- "Besetzung" showed `[object Object]` because the EPG now sends actors as objects
  (`{name, character_name, id}`). They are shown as `Kaley Cuoco-Sweeting (Penny), Jim Parsons (Sheldon Cooper), ...`;
  plain string lists still work.

## Changed
- Programmes that already have a timer no longer offer "Aufnehmen". Their details show **Update Timer** and
  **Delete Timer** instead (update opens the timer dialog with the programme, delete asks for confirmation).
  A small ⏺ marks such programmes in the list.
- The EPG loads the active timers of the selected provider and matches them to programmes by `epg_event_id`
  (fallback: same title and start within a minute). Finished or aborted timers are ignored.

# 2.5.1 - Timers use the provider's epg_event_id

## Fixed
- Creating a timer from the EPG sent `ultimate_epg_id` (or the row id) as `epg_event_id`. It now sends the
  real `epg_event_id` of the programme; `ultimate_epg_id` goes only to `epg_uid` (when numeric).
- The EPG server can return two rows for one broadcast: the detailed one (actors, plot, ...) and a thin
  provider-event row that carries `epg_event_id`. They were shown as duplicates and the id never reached the
  detailed row. Rows with the same title and a start within 2 minutes are now merged into the richest row
  and missing fields (above all `epg_event_id`) are filled in. Back-to-back episodes stay separate.
- `epg_event_id` is read from the EPG response (`Program.epg_event_id`), shown as "Event-ID" in the programme
  details, and read from timers (`TimerItem.epgEventId`).

## Changed
- Programmes without an event id get a manual (start/end) timer type first, with a hint in the dialog;
  EPG-based types are used only if the provider has no manual one.
- Deleting a timer also sends the timer's `epg_event_id` (DELETE `/api/timers/<provider>/<index>?epg_event_id=...`,
  forwarded to the backend as query parameter; omitted when the timer has none).
- `RecordingBackend.updateTimer()` (PUT `/api/timers/<provider>/<index>`) added; it sends the same body as create.

# 2.5.0 - Recordings tab

## Added
- New **Recordings** tab (`/recordings`): cloud recordings of the providers (list per provider or all
  providers, search, status, resume bar), play in the floating player (DRM header like live streams) and
  delete at the provider. Second view **Timer**: list (optionally including finished ones) and delete.
- **Aufnehmen** button on upcoming/live programmes in the EPG opens a dialog: timer type of the provider,
  margins, priority and lifetime according to the type's attributes. The EPG id is sent as `epg_event_id`
  (and `epg_uid` when numeric).
- Flask proxy `/api/recordings/<provider>[/<id>]` and `/api/timers/<provider>[/types|/<index>]` to the
  Ultimate Backend; timer bodies are reduced to the known fields.
- Local recordings are prepared, not implemented: `RecordingBackend` interface with a `localRecordings` stub
  (`LOCAL_RECORDINGS_ENABLED` in `recordingsService.ts`) and `/api/local-recordings` answering 501.

## Changed
- Upstream errors of the Ultimate Backend show `error: message` when both are present.

# 2.4.0 - VOD tab

## Added
- New **VOD** tab (`/vod`) for the library of the VOD crawler service: movie / series switch, provider filter,
  title search, "Kostenpflichtige" toggle (rent/buy/subscription content is hidden by default, like in the
  crawler), poster grid with infinite scroll, detail dialog (plot, genre, cast, director, price/access badge,
  trailer) and, for series, seasons with episode list.
- Play in the floating player for items with a clear, static `manifest_url`. DRM-protected items and dynamic
  (session/script) manifests are marked and not played in the browser.
- Sync status of the crawler plus a "Sync" button (all providers, or only the selected one); lists reload when a
  running sync finishes.
- Config page: VOD Crawler URL / timeout with connection test. Environment: `VOD_CRAWLER_URL`,
  `VOD_CRAWLER_TIMEOUT` (default `http://localhost:7888`).
- Flask proxy `/api/vod/{status,movies,shows,shows/<id>/episodes,sync}` and `/api/test/vod-crawler`. Parameters
  are validated; upstream errors never leak hostnames.

## Fixed
- VOD page: two effects returned a value instead of nothing, which crashed the app with "i is not a function" when leaving the tab.

## Crawler side (optional)
- `GET /api/library/movies` gets a `q` parameter (title search). Without it the search box only filters what is
  already loaded; the UI works either way.

# 2.3.7 - Show all EPG attributes

## Changed
- Program details show every attribute the EPG server returns: subtitle / `episode_name`, description / `plot`,
  category, DVB genre (`genre` / `genre_dvb`, as German label), year, country, duration, season + episode
  (`season_num` / `episode_num` as plain numbers or XMLTV-NS, `season_number` / `episode_number`), rating (FSK),
  Regie, Moderation (`presenters`), Besetzung, Drehbuch (`writers`), Produktion (`producers`), Sprache (`language`),
  image (`icon_url` / `icon` / `thumbnail_url`) and `ultimate_epg_id`. The year is `year`, else `production_year`.
- Empty values (`""`, `0`, `null`, empty lists) are not rendered at all; the "Keine Beschreibung verfügbar."
  placeholder is gone.
- Directors/actors may arrive as a string or a list.

# 2.3.6 - DRM config parsing

## Fixed
- A `X-Kodi-Drm-Configs` header without any license server (placeholder config on unencrypted
  streams) is treated as "no DRM" instead of showing "keinen nutzbaren Lizenzserver".

# 2.3.5 - DRM error handling

## Changed
- DRM errors are shown in the player and as a toast. Shaka 6020 (MISSING_EME_SUPPORT) is explained:
  Widevine/EME needs HTTPS or localhost; DRM streams on an insecure page stop with a clear message.
- Streams without a DRM header are played as clear streams (`manifest.dash.ignoreDrmInfo`), even if the
  MPD carries ContentProtection tags.
- Dependency-Check suppression is passed with an absolute path (`/github/workspace/...`).

# 2.3.4 - DRM robustness, catchup Play gate

## Security
- OWASP Dependency-Check failed on picomatch 4.0.7 (GHSA-fc5q-39xc-vjpf, ReDoS, CVSS 7.5). The advisory
  covers every released version, so no upgrade fixes it. picomatch is dev-only build tooling (vite),
  not shipped. Added `dependency-check-suppressions.xml` (expires 2026-12-15) and passed it to the
  dependency-check step.

## Changed
- Catchup **Play** is shown whenever the browser has a backend URL: `public_url`, else `url`
  (same fallback live playback already used). Before, it was hidden unless `public_url` was set.
- A DRM header that is empty (`{}`), undecodable or without a usable license server no longer blocks
  playback: a warning is shown and the stream is played without DRM.
- Player error for category-6 (DRM) errors shows the Shaka error code and no longer guesses the cause.

# 2.3.3 - Play / Download buttons, DRM playback

## Changed
- Buttons in the programme detail: **Play** (live and catchup) and **Download** (catchup). Both use the
  look of the former "Live ansehen" button; Download has the catchup (violet) colour. The channel-list
  play button's tooltip is "Play" as well.

## Added
- **DRM playback.** The manifest response of DRM-protected streams carries `X-Kodi-Drm-Configs`
  (base64 JSON, Kodi style: `server_url`, `req_headers`, `req_data`). The UI decodes it
  (`src/lib/drm.ts`) and hands Shaka the license server plus the license request headers (e.g. `CID`;
  `User-Agent` cannot be set by a browser and is skipped). Unencrypted streams have no header and
  play as before. Only `req_data = {CHA-RAW}` (raw challenge) is supported; anything else is logged.
- Manifest cache entries now expire after 5 minutes (the license token in the header is time limited).
- A DRM failure is shown in the player ("Lizenz/Widevine nicht verfuegbar") instead of failing silently.

## Backend requirement
- A browser can only read a cross-origin response header that is listed in
  `Access-Control-Expose-Headers`. The Ultimate Backend currently exposes only
  `Content-Length, Content-Range`; add `X-Kodi-Drm-Configs, X-Kodi-Stream-Format` there, otherwise
  encrypted streams cannot get their license config (the player then says so).

# 2.3.0 - tabs navigation, 3-column EPG, container fix

## Fixed
- **`Control server error: [Errno 13] Permission denied: '/home/ultimate'` on start.** gunicorn >= 25
  opens a control socket under `$HOME/.gunicorn/`; the `ultimate` user has no home directory. The
  Dockerfile now starts gunicorn with `--no-control-socket` (we never use `gunicornc`).
- **First click on "Live ansehen" wiped the page (player invisible, stream playing in the background).** The lazy shaka chunk imported `./index.js` while the page loads the entry as `index.js?v=<hash>`; the browser treated them as two modules and ran the whole app a second time, mounting a second React app over `#root`. The shared CommonJS helpers now live in their own chunk (`vite.config.ts` `manualChunks`) so lazy chunks no longer import the entry, and `main.tsx` refuses a second mount.
- **`crypto.randomUUID is not a function` broke DASH playback over plain HTTP.** `randomUUID` only exists in secure contexts; shaka-player calls it from its video event handlers and in `load()`. A small polyfill (`src/lib/polyfills.ts`, imported first in `main.tsx`) now provides it via `getRandomValues`.
- **Player started paused for DASH/HLS streams.** The shaka path never called `video.play()` after `load()`; it now does (if the browser refuses unmuted autoplay, e.g. Safari after the async manifest fetch, it retries muted; unmute via the controls).
- **"Kein Stream verfügbar" when clicking "Live ansehen" (no request sent).** The channel list from the
  mapping endpoint carries no `StreamUrl` for providers like magenta2, so the click was rejected before any
  request. Live playback now resolves the stream via `GET /api/providers/<p>/channels/<id>/manifest` on the
  public backend URL and prefers `manifest_url` (DASH/HLS); `ts_stream_url` is only the last resort. Live
  programs in the timeline use the same resolution. The toast now only appears if the manifest cannot be
  fetched either, says why (no backend URL vs. manifest not reachable) and the console logs the reason.
- **`verify-build.sh` failed: "user-facing string present: Keine Kanäle verfügbar".** The channel
  column's empty state said only "Keine Kanäle", but the reviewed set-5 checklist (and therefore
  the CI grep) expects the full phrase. The title is now "Keine Kanäle verfügbar" and the
  committed `src/static/dist` bundle was rebuilt accordingly.

## Changed
- **Navigation is a tab bar in the header** instead of a 280 px sidebar. WebEPG status and clock moved
  to the header's right side. On phones the tabs collapse to icons (active tab keeps its label).
- **EPG page is a 3-column browser:** Provider -> Channels -> Programme.
  - Channels show what is on right now (loaded lazily for visible rows only) and have a search box.
  - The programme column is one continuous list with inline, sticky day headers. It scrolls without
    limit into the past and the future (one day is fetched at a time; an end is declared after
    3 consecutive empty days). Rows show basics; the selected row expands in place with the full
    information and the play / catchup / download actions.
  - Selection lives in the URL (`/?provider=zdf&channel=123`) and is remembered for a bare `/`.
  - Below 900 px the columns become a drill-down (one column at a time, back buttons).
- Removed: card grid, "Alle EPG Kanaele" aggregate view, day-by-day navigation, program details
  modal (incl. its placeholder "Erinnerung setzen" button), `useEPG`, and the CSS only they used.

# Earlier: what changed relative to the files you originally sent

Layout: your `src/app.py`, `config.py`, `api_client.py`, `__init__.py`, `Dockerfile`,
`docker-compose.yml`, `config.yaml`, `requirements*.txt`, README were taken over; the Jinja
page templates were replaced by the React SPA (`src/templates/spa.html`).

## Bugs found while wiring the SPA to your backend (all fixed, all covered by tests)

1. **Backend outages looked like "no data".** `api_client` returned `[]`/`{}` on any error, so
   the SPA's error banner could never appear. Clients now raise `UpstreamError` → HTTP 502/504.
   Only monitoring helpers stay tolerant.
2. **"Auf Standard zurücksetzen" did nothing.** `POST /config/reset` did not exist (the SPA
   called it and reloaded anyway). Implemented.
3. **Saved settings were lost or ignored:** `retention_days` was never persisted;
   player `autoplay/muted/default_volume` were dropped by your `/config` handler; unknown
   sections in config.yaml were wiped on every UI save (save now merges).
4. **Multi-worker config drift:** gunicorn ran 4 workers but a UI save updated only one.
   Every worker now re-reads config.yaml when its mtime changes.
5. **Environment variables silently beat UI saves** (your compose set `UI_THEME=dark`,
   `UI_REFRESH_INTERVAL=300` – so `config.yaml` values were ignored). The UI now warns;
   compose no longer hard-codes them. Empty env vars are ignored.
6. **Theme setting had no effect in the SPA** (ThemeProvider only read localStorage).
7. `POST /api/providers` answered `201 null` when WebEPG failed.
8. Route params were interpolated unencoded into upstream URLs (`%3F` could inject a query
   string; `..` could traverse). Now percent-encoded / rejected.
9. `?page=abc` and similar produced 500s; now 400.
10. Duplicate `/static/<path>` route (dead code), `send_from_directory("static")` relative to
    the CWD, hard-coded default `SECRET_KEY` (unused) – removed. The Jinja filters (`format_time`,
    `format_datetime`, `truncate_filter`, `time_diff_filter`) and `inject_config` are kept unchanged
    for existing tests, although `spa.html` does not use them.

## Security / hardening
CSRF header on all mutating requests, server-side validation of every setting, generic error
messages to the browser, atomic config writes (keeps file mode), `X-Content-Type-Options`/
`X-Frame-Options`/`Referrer-Policy`, immutable caching for hashed assets, download length cap and
http(s)-only check on the manifest template.

## Dependencies
Frontend: `vite` 5.4 → 7.3.8 and `@vitejs/plugin-react` → 4.7.0 (8 vite dev-server advisories, one CVSS 10.0, fail
OWASP Dependency-Check at `--failOnCVSS 7`; they never shipped in the image, but they blocked the pipeline).
Your pins had **27 known advisories** (Flask 2.3.3, Werkzeug 3.0.1, requests 2.31.0, gunicorn 21.2.0,
python-dotenv 1.0.0). Now pinned to current releases (pip-audit clean on 2026-11-14);
`python-dotenv` removed from runtime (never imported).

## Docker
* Node build stage added (SPA is built in the image); node 22 instead of EOL 20.
* Removed `gcc/g++/libpq-dev` (nothing to compile), `PYTHONPATH=/app/src` (made `src/config.py`
  importable as top-level `config`), obsolete `FLASK_APP/FLASK_ENV`.
* Fixed uid 10001; workers 2 × 8 threads (gthread) instead of 4 × 2.
* **Compose:** the `./static` and `./templates` bind mounts would have hidden the built SPA;
  `ULTIMATE_BACKEND_URL` pointed at the UI's own port (7779); ports `7777:7777` vs
  `SERVER_PORT=3000` disagreed; nginx mounted files that did not exist; webepg/backend
  placeholder images could not be pulled. Compose now only defines the UI (+ optional nginx
  profile); WebEPG/Ultimate Backend run in their own stacks.
* `config/config.yaml` is shipped as `config.example.yaml` so extracting the zip cannot
  overwrite a live config.

## Removed / not carried over
Legacy Jinja pages (`base/epg_display/config/providers/monitoring/epg_mapping.html`) and their
`static/js|css` (superseded by the SPA); the stale `flask/` patch fragments, `Dockerfile.example`
and a stale duplicate `spa.html` from the previous zip; README claims that had no implementation
(Prometheus `/metrics`, OpenTelemetry, Kubernetes manifests, `docker-compose.prod.yml`).
The old config page had controls (cache, log level, show icons/descriptions, import/export)
that the backend never persisted; they are not in the SPA.

## Applying this zip to an existing checkout
Copy over: `src/`, `ultimate-ui-react/`, `Dockerfile`, `docker-compose.yml`, `requirements*.txt`, `.dockerignore`,
`nginx/`, `.github/`, and the new `tests/spa/`. Merge by hand if you already have them: `pyproject.toml`
(isort needs `profile = "black"`), `.flake8`. Do **not** overwrite your own `tests/` files (the zip no longer
contains `tests/conftest.py` or `pytest.ini`) or `config/config.yaml`.
If you extracted the *previous* zip: delete the copies it put directly into `tests/`
(`test_app_pages_and_config.py`, `test_app_proxy.py`, `test_config_and_client.py`,
`test_template_filters.py`) – they now live in `tests/spa/`, and a leftover `tests/conftest.py` of mine would
shadow yours (`git checkout -- tests/conftest.py` restores it).

## Porting old tests
| Old test expectation | Now |
|---|---|
| client `get_channels/get_providers/get_channel_programs/create_channel_alias/...` returns `[]`/`None` on HTTP or connection errors | raises `UpstreamError` → `with pytest.raises(UpstreamError):` |
| route test accepts `[200, 500]` when WebEPG is unreachable | `[200, 502]` (504 on timeout) |
| POST/PUT/DELETE without extra header | needs `X-Requested-With`; in the test client fixture: `client.environ_base["HTTP_X_REQUESTED_WITH"] = "pytest"` |
| `POST /config` with form data | JSON body (`client.post("/config", json={...})`), validated server-side |
| tests of the Jinja pages (`/epg`, `config.html` structure, `<link>`/`<script>` tags in `base.html`) | pages are the SPA now (`/epg` redirects to `/`); see `tests/spa/test_app_pages_and_config.py` – delete the old template tests |
| `Config()` without a path | unchanged: defaults + env only (a first version of the rewrite wrongly loaded `./config/config.yaml`; fixed + regression test) |

## GitHub workflows (`.github/`)
Adapted from the ones you sent; `actionlint` is clean, the lint chain and the smoke-test assertions were run locally.
* **docker.yml** – `file: ./docker/Dockerfile` → `./Dockerfile` (the old path does not exist); the image was
  never pushed for `v*` tags (condition only matched branches) – fixed via a `PUBLISH` env; Python matrix
  3.9/3.10 removed (the pinned requests/gunicorn/click/urllib3 need ≥ 3.10; now 3.11 + 3.12); Node 18 (EOL) → 22;
  the legacy `eslint/htmlhint/stylelint` job on `src/static/js|css` replaced by typecheck + build + `verify-build.sh` +
  `npm audit --omit=dev`; duplicate CodeQL job removed (it ran twice and wrote to the same SARIF category as
  `codeql.yml`); `safety check … || true` (never failed, and Safety now needs an account) → blocking `pip-audit`;
  Bandit now blocks on medium+; the container smoke test now also checks the baked-in SPA bundle, the CSRF guard,
  that a dead WebEPG yields a 502, and that the container is not root; blind `sleep`s → wait loops; deploy runs the
  container as the owner of `/opt/ultimate-ui/config` (the image user is now uid 10001, which would otherwise break
  saving settings on an existing host), drops the obsolete `FLASK_ENV` and unused logs mount, and supports a
  pinned `DEPLOY_KNOWN_HOSTS` instead of always `StrictHostKeyChecking=no`; `codecov-action@v3` → v5 (actionlint:
  runner too old); concurrency group added.
* **codeql.yml** – `javascript` → `javascript-typescript`, `build-mode: none` (no Autobuild needed), v3 → v4.
* **release.yml** – `git describe` returned the tag being released (empty changelog; also needs full history) and the
  `git log` text was injected into `$GITHUB_ENV` with a fixed `EOF` delimiter and into a shell script/JSON body
  (command injection via commit subjects) → now GitHub's generated notes only; added `permissions: contents: write`;
  tag must equal the package versions; quick start used port 5000 → 7779 with the config mount; Docker Hub description
  update used an access token as `JWT` (rejected by the API) → `peter-evans/dockerhub-description`; `action-gh-release` v1 → v2.
* **dependabot.yml** – added the `npm` ecosystem for `ultimate-ui-react/` (frontend was unmonitored) and grouped minor/patch PRs.
* **pyproject.toml** (new) – `isort` needs `profile = "black"` or it fights black; also holds black/mypy settings.
* Dev tools bumped: pytest 9.0.3, black 26.10.1 (advisories), `python-dotenv` dropped; code reformatted accordingly.

## Verified vs. not verified
Verified: `tsc`, production build + `verify-build.sh` (vite 7.3.8), 56 pytest tests (also alongside a simulated foreign `tests/conftest.py`), flake8/black, clean
`pip install` + `pip check` + `pip-audit` from `requirements.txt`, and a headless-Chromium run
against gunicorn (2 workers) with fake WebEPG/Ultimate Backend: EPG renders, config save/validation/
reset, theme, multi-worker reload, error banner when WebEPG is down, no JS errors.
**Not verified (CI will be the first real run):** the workflows on GitHub itself, `docker build`/`compose up` (no Docker in my sandbox), Python 3.11 (tests ran on
3.12), real streams in the player (shaka), a real WebEPG/Ultimate Backend.
