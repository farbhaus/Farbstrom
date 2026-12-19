# CLAUDE.md

Guidance for Claude Code (claude.ai/code) when working in this repository.

## What this project is

Farbstrom is a private low-latency streaming platform for color-grading review sessions. It combines OvenMediaEngine (OME) for broadcast ingest/delivery, LiveKit for participant voice/video, and a Rust/Axum backend for the API and session management. The frontend is TypeScript compiled with `tsc` to plain ES modules (no bundler, no runtime npm deps).

Other docs: [`README.md`](README.md) (what it does), [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) (deploy, ingest, the Farbplay API, SRT encryption).

## Commands

### Backend (`backend/`)

```bash
cargo check                              # fast type check
cargo test                               # whole suite (unit + integration)
cargo test --test rooms_public_test join_creates_participant  # single test
RUST_LOG=debug cargo test -- --nocapture # tests with logs
cargo fmt
cargo clippy --all-targets -- -D warnings
cargo audit
cargo about generate about.hbs -o ../docs/THIRD_PARTY_NOTICES.md
watchexec -r -e rs -- cargo run          # hot reload (needs watchexec-cli)
```

### Frontend (`frontend/`)

```bash
npm install          # one-time
npm run watch        # vendor copy + tsc --watch
npm run typecheck    # CI gate
npm run build        # tsc + vendor.mjs → www/dist/
```

### Full stack (repo root)

Everything — Caddy, the backend, OME, LiveKit, Valkey — ships as **one** image (`farbhaus/farbstrom`) run by `supervisord`, as the single compose service `farbstrom`.

```bash
make dev                 # build from source + ./www mount (adds docker-compose.dev.yml)
make logs | status | down
docker compose up -d     # deploy hosts: base file only, pulls the published image (= make deploy)
./deploy.sh --update     # deploy hosts: pull the newest image and recreate
./deploy.sh your.domain  # one-command production deploy to a fresh VPS
```

`make update` also updates, but builds the frontend first, so it needs Node on the host.

### Releases

Use the `release` skill ([`.claude/skills/release/SKILL.md`](.claude/skills/release/SKILL.md)); "make a new release" runs it end to end. Written by hand: the version, which four files must state alike (`backend/Cargo.toml`, `backend/Cargo.lock`, `frontend/package.json`, `frontend/package-lock.json` — `./scripts/bump-version.sh X.Y.Z` writes them all), and a `## vX.Y.Z` section in [`CHANGELOG.md`](CHANGELOG.md).

`docker-single.yml` publishes **only on a `v*.*.*` tag**: `:vX.Y.Z`, `:vX.Y` and `:latest` (linux/amd64), then creates the GitHub Release from the changelog section. It refuses a tag that is not on `main`, disagrees with the version files, or has no changelog section. Pushes to `main` and PRs only build the image. It needs the repo secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`. Deploy hosts pin with `FARBSTROM_TAG` in `.env`.

`Cargo.toml`'s version reaches users: it is compiled in (`stream_backend::VERSION`), logged at startup, and put in the privacy page's footer (`routes::pages::serve_privacy`, replacing `<!--farbstrom-version-->`).

### Environment

`cp .env.example .env` and fill in the secrets (`openssl rand -hex 32`), or `./deploy.sh --init-env localhost`.

**Required** — `backend/src/config.rs` panics at startup if one is missing or too short:

| Var | Min | Purpose |
|---|---|---|
| `JWT_SECRET` | 32 | HMAC secret for admin JWTs |
| `OME_WEBHOOK_SECRET` | 32 | HMAC-SHA1 key for OME admission webhook verification |
| `OME_SIGNED_POLICY_SECRET` | 32 | HMAC-SHA1 key for SRT-playback tokens; OME reads the same var in `Server.xml`'s `<SignedPolicy>` |
| `OME_API_TOKEN` | 32 | Auth token for the OME REST API |
| `LIVEKIT_API_SECRET` | 32 | HMAC secret for LiveKit access tokens |
| `LIVEKIT_API_KEY` | — | Identifier; becomes the `iss` claim |
| `ADMIN_PASSWORD` | 12 | Bcrypt-hashed once at startup |

**Optional:**

| Var | Default | Purpose |
|---|---|---|
| `SITE_ADDRESS` | `localhost` | Caddy's site address: your domain for standalone TLS, or `:80` behind an external TLS proxy |
| `PUBLIC_HOST` | `$SITE_ADDRESS` | Browser-facing host. **Required** when `SITE_ADDRESS=:80` (a bare port is no hostname, so the backend panics) |
| `PUBLIC_ORIGIN` | `http://localhost:4001` | WebAuthn RP origin; must match the browser origin exactly. `entrypoint.sh` always sets it to `https://<PUBLIC_HOST>` |
| `LIVEKIT_URL` | `ws://localhost:7880` | WebSocket URL sent to browsers. `entrypoint.sh` always sets it to `wss://<PUBLIC_HOST>/livekit` |
| `WEB_BIND` | `0.0.0.0` | Host interface for the published HTTP/HTTPS ports. `127.0.0.1` behind a proxy — Docker bypasses ufw |
| `TRUSTED_PROXIES` | loopback only | Peers whose `X-Forwarded-For` Caddy believes. `private_ranges` behind a proxy, or every client shares one rate-limit bucket |
| `OME_ICE_ADDRESS` | `*`; `127.0.0.1` on localhost | ICE address OME advertises, ingest and playback. Set a LAN IP to push to a dev box from another machine |
| `SRT_PUBLIC_HOST` / `SRT_PUBLIC_PORT` | host of `PUBLIC_ORIGIN` / `9998` | SRT target returned by `/api/watch/:slug` |
| `SRT_LATENCY_MS` | `500` | SRT latency returned there. `.env.example` sets `120`, so deployments made from it use that |
| `PORT`, `DB_PATH`, `DATA_PATH` | `4001`, `/data/stream.db`, `/data` | Backend port, SQLite file, uploads and branding |
| `OME_API_URL` / `LIVEKIT_INTERNAL_URL` | `http://localhost:8081/v1` / `http://localhost:7880` | Upstream APIs. `http://` only: the backend's HTTP client has no TLS, and startup refuses anything else |
| `WEB_ROOT`, `OME_LOG_PATH` | `/www`, `/var/log/ovenmediaengine/ovenmediaengine.log` | Configurable for test fixtures; deployments never set them |
| `STREAM_DISABLE_RATE_LIMIT`, `STREAM_DISABLE_OME_RESTART` | unset | `1` in tests: no rate limiting; no `supervisorctl` shell-out |

## Architecture

Five processes in **one container** under `supervisord`, talking over `localhost`. Caddy owns the single TLS origin and routes by path.

```
Encoder (SRT 9999 / RTMP 1935 direct; WHIP via Caddy /live/*)
  └─→ OvenMediaEngine ── admission webhook → backend :4001 (HMAC-SHA1)
        ├─→ Browser (OvenPlayer, LL-HLS/WebRTC via Caddy /live/* → :3333)
        └─→ Farbplay (SRT 9998, signed streamid)

Browser — one origin, fronted by Caddy:
  ├─ /live/*          → OME :3333
  ├─ /livekit/rtc*    → LiveKit :7880 (nothing else of 7880 is proxied)
  └─ everything else  → backend :4001 — /api/*, /ws/room/:slug, /admin/, /watch/:slug, /
```

Start order is supervisord **priority**: Valkey → backend → OME + LiveKit → Caddy, so the webhook is up before OME accepts ingests (and admission is fail-closed: no backend, no streaming). Caddy/OME/LiveKit run as root (privileged ports / TURN); the backend (`app`) and Valkey drop privileges. `entrypoint.sh` generates `livekit.yaml`, chowns `/data` and derives the browser-facing URLs. The [`Caddyfile`](caddy/Caddyfile), [`supervisord.conf`](supervisord.conf) and [`Server.xml`](ome/origin_conf/Server.xml) are baked into the image.

## Backend structure (`backend/src/`)

- `main.rs` — startup: config, DB pool, background tasks. `lib.rs` re-exports the app for tests
- `app.rs` — `build_app(state)`: the **whole** router (API, WS, static, SPA fallback, layers), shared by `main.rs` and the tests. Anything mounted only in `main.rs` is untestable
- `config.rs` — `AppConfig::from_env`, fail-fast validation
- `state.rs` — `AppState` (Arc'd)
- `db.rs` — r2d2 SQLite pool (8 connections, WAL), schema bootstrap from `schema.sql`. Connection-scoped pragmas go in `with_init`
- `error.rs` — `AppError` → HTTP. `Internal` and `BadGateway` send a generic message and log the real one
- `events.rs` — typed WS event payloads
- `auth.rs` — `AdminAuth` (Bearer header only), admin token minting, and the files-only link token behind `AdminFileAccess` (`?ft=`)
- `jwt.rs` — HS256 sign/verify for the admin and LiveKit tokens; refuses any other `alg`
- `credentials.rs` — single-admin credentials: password resolver, TOTP, recovery codes, `verify_totp_or_recovery` (the one definition of "valid second factor"), WebAuthn RP
- `livekit.rs` — hand-rolled client (no official Rust SDK): access tokens + RoomService over HTTP
- `ws.rs` — WebSocket hub, per-room broadcast, per-connection limits
- `presence.rs` — presence for SRT (Farbplay) viewers, whose admission SSE is the heartbeat
- `playback.rs`, `signed_policy.rs`, `srt.rs` — browser playback admission; SRT streamid signing; SRT encryption state
- `tasks.rs` — background pollers: OME stream status, scheduled starts, room expiry, file cleanup
- `uploads.rs` — streams a multipart field to a temp file with a running SHA-256, size cap and free-space floor
- `time.rs` — `now_ms()`
- `routes/` — one file per resource. `routes/sql.rs` holds the shared SQL: **a new `rooms` column is added there, not in seven handlers** (projection and column names pair positionally; a unit test pins the length). Projections carry `has_password`, never `password_hash`

All queries use prepared statements with `?N` placeholders, never string interpolation.

## Frontend structure

Sources in `frontend/`, compiled to `www/dist/` (gitignored). Pages under `www/{admin,viewer,landing,privacy}/index.html` hold the markup, a page-specific `<style>`, and one `<script type="module" src="/dist/<page>/main.js">`. No inline scripts: the CSP is `script-src 'self'`.

- `admin/` — admin SPA. **A new `data-action` must be registered in `initDelegatedClicks()` in `main.ts`**, or the button silently does nothing
- `viewer/` — room page. **A new toolbar button must be added in `layout.ts`** to `TOOLBAR_EXTRA_IDS` (the mobile ⋯ sheet) and one of `LANDSCAPE_{LEFT,RIGHT}_IDS`, or it silently vanishes on mobile. A new single-key shortcut goes in `SHORTCUTS` (`shortcuts.ts`), which feeds both the key handler and the ? sheet
- `landing/`, `privacy/` — small page scripts
- `shared/` — `store.ts` (reactive store), `utils.ts` (API wrapper, toast, formatters), `components.ts` (modals), `branding.ts`, `timezone.ts` (zones via `Intl`), `codecs.ts` (can-this-browser-play-it checks, LL-HLS playlist parsing)

OvenPlayer, hls.js and the LiveKit client are classic `<script>` tags served from this origin: exact versions pinned in `frontend/package.json`, copied to `www/dist/vendor/` by `frontend/vendor.mjs`.

## Design system

Tokens in [`www/shared/tokens.css`](www/shared/tokens.css), components in `components.css`, utilities in `utils.css`. Admin Branding overrides `--bg/surface/text/accent/danger/green` at runtime with inline style on `:root`.

**`tokens.css` is the only file allowed raw values**; everything else references tokens. The one exception is `.btn-tab { border-radius: 0 }`. `./scripts/design-lint.sh` enforces this in CI (run it before pushing): it fails on a hardcoded radius, z-index, font-size, font-weight, letter-spacing or color outside `tokens.css`, on hardcoded radius/z-index/type in a `style=""` written by TypeScript (colors excepted — scopes draw in hex), and on undefined or unused tokens.

**Radii — by the element's role, never by eye:**

| Token | Value | Use for |
|---|---|---|
| `--r-inset` | 4px | micro-elements inside a control: swatches, tags, status badges |
| `--r-control` | 8px | buttons, inputs, selects, icon buttons, chips |
| `--r-card` | 12px | cards, panels, tiles, modals, toasts, toolbars, sheets |
| `--r-pill` | 999px | nav pills, count badges, progress bars |
| `--r-circle` | 50% | status dots, slider thumbs |

- Type is `--fs-2xs/xs/sm/base/md/lg/xl/2xl` (10/11/12/13/15/18/20/28px; body is `--fs-base`), weights `--fw-normal/semi/bold`. Round to the nearest step rather than adding one. Uppercase micro-labels are one recipe: `.label-micro` / `.label-micro-sm`.
- **Derived colors use `color-mix()` off a brandable base** (`--accent-tint`, `--text-hover`, …); a hardcoded tint freezes when an admin rebrands. `--media-bg` / `--on-media` are deliberately fixed.
- Z-index only from the `--z-*` scale (`--z-tile-*`, 5–8, is the stack inside a video tile). Extend the scale rather than inventing values.
- Buttons use `--bw-control` (1.5px); dividers and containers `--bw-hair` (1px).
- No `!important` in shared CSS. `.u-hidden` omits it so an inline `style.display` from JS still wins — and so it **cannot hide anything styled by an id selector**; use a state class instead.
- Descriptive hyphenated class names; no BEM, no CSS-in-JS. Page-specific CSS stays in the page; promote duplicates to `components.css`.
- Looping animations are guarded by `@media (prefers-reduced-motion: reduce)`.
- `.file-row` is admin's grid table row; `.shared-file` is the viewer's flex chip row. Two components, named differently on purpose.

## Key implementation details

**Roles**
- Admin: `POST /api/auth/login` (password → JWT). 7 days, or **90** with "trust this browser" (`trust: true`; the passkey login takes it too). Required for all `/api/rooms/*` mutations.
- Participant: `POST /api/public/rooms/:slug/join` → participant id + random 48-hex token (stored on the row, not a JWT): the pair the WS, file, status and playback paths all take.
- Presenter: the admin's "Enter Room" (`POST /api/rooms/:id/enter`), or the public join with the host link (`#role=presenter&pk=<presenter_key>`). Host-link sessions are marked `participants.via_host_link = 1`; rotating the link revokes exactly those, never the admin's own session.

**Presenter handoff.** "Enter Room" creates an admitted presenter; admin JS writes the session to `localStorage['_presession_{slug}']` and opens `/watch/{slug}`; the viewer moves it into `sessionStorage['viewer_session_{slug}']` and deletes it. (That key has no `viewer` prefix, unlike the others.)

**Browser storage.**
- `sessionStorage` (per tab): `viewer_session_{slug}`, `viewer_pass_{slug}`, `viewer_kicked_{slug}`. The kicked flag is set on `{type:'kicked'}` or WS close 1008 and checked before connecting; if it is lost, the hub re-expels on reconnect.
- `localStorage`: `viewer_name_{slug}`, device/audio/call preferences, `viewer_scopes`, the tour record, the admin's `stream_token`.
- A room password in a link is read from `#p=` (never sent to the server) or `?p=` (redacted from the log), and wiped from the address bar.
- **The privacy page (`www/privacy/index.html`) is the disclosure for all of this.** Anything new written to a cookie or browser storage goes there in the same commit. `farbstrom_tour` is the only cookie set anywhere.

**Rate limits** (`routes/rate_limit.rs`, per client IP): login 5/min; join and passkey ceremonies 30/min each, in separate buckets; the WS upgrade, waiting-room events, room info and participant uploads 60/min with a burst of 30 each. Inside a socket `ws.rs` caps each message kind: chat 10 then 2/s, pointer moves 60 then 40/s, `pointer:hide` and controls 20 then 10/s.

**Uploads**: 2.5 GB a file, 20 GB a room (`ROOM_UPLOAD_QUOTA`, drafts included), never below 4 GiB free on the data volume (checked as the file grows). An ended room takes none.

**Participant status.** `GET /api/public/rooms/:slug/status/:participantId?token=` → `{admitted, kicked, room_status, started, playback_id}`. `playback_id` is the room's stream as it is *now*, null unless admitted; resumed sessions and newly admitted joiners take it from here, because a waiting joiner holds no socket and misses `stream:assigned`. The SSE at `/waiting/events/:participantId` emits `admitted`, `kicked`, `room_ended`, `ping`; waiting clients run on it alone.

**Moderation.** Kick and mute are logged with `room_slug`, `actor_id`, `target_id`. A kick sets `is_kicked=1` and closes the WS first; a failing LiveKit `remove_participant` is retried once after 250 ms.

**Room tour** (`viewer/tour.ts`, #230). Shown once per browser, to participants only. The record is `localStorage['farbstrom_tour_v1']` **or** the `farbstrom_tour` cookie, written when the tour is *offered*, not slug-scoped. Steps (`buildSteps()`) name the selectors they spotlight, and a step with nothing visible is dropped. The tour never operates the room.

**OME logs panel** (#261). `GET /api/admin/ome-logs` tails the file at `OME_LOG_PATH` (OME has no log endpoint); `/copy?minutes=` returns 5 min – 8 h as raw text, reading back at most 16 MiB. The cutoff is UTC, the zone OME stamps in.

### Playback ids: viewers never get the ingest key

Each stream key has a random `playback_id`, and OME publishes the stream under it: the admission webhook answers an allowed ingest with `new_url`, renaming it. Join, Enter Room, `stream:assigned`, `/api/watch`, the status endpoint, the OME stream list, the poller and the stream kick all speak playback ids; `key_token` stays in the admin's Stream Keys tab. The webhook's ingest lookups go by `key_token`, because OME's callbacks carry the encoder's `url` beside `new_url`.

Browser playback is admission-gated (`<Publishers>webrtc,llhls</Publishers>`): allowed for an admitted, non-kicked participant of a running room on that stream (`participantId` + `token` in the playback URL's query) or an admin preview token (`apt`, 5 min, `GET /api/ome/playback-token`). OME asks once per session, so a kick refuses *new* sessions while one already playing runs on until it reconnects. From v0.21.3 each LL-HLS master-playlist request opens its own session, and one idle for 3 s closes, after which the player must request the master playlist again (upstream #2376, #2377; not measured here).

### Two versions of one stream: the H.264 browser fallback

An encoder can send an 8-bit H.264 beside its HEVC 10-bit in the **same** SRT stream (one MPEG-TS; Farbcode: HEVC PID 0x101, AAC 0x102, H.264 0x103). Browsers that decode the HEVC get it; the rest get the H.264. The OME side is documented at the `fallback` playlist in `Server.xml`. Measured on v0.21.0:

- **The H.264 PID must be the higher one.** OME numbers tracks in PID order and every default playlist serves index 0; the `fallback` playlist exposes index 1 at `/live/<pid>/fallback.m3u8` and `wss://…/live/<pid>/fallback`. It can't share a playlist with the HEVC: a mixed one hands an HEVC-capable Chrome the H.264.
- A single-track stream still answers on `fallback`, without video (empty LL-HLS master; audio-only WebRTC offer). The viewer asks WebRTC for it only after the LL-HLS probe has found a video codec in it.
- The webhook gates it like any playback URL; `webhook_test.rs` runs every gate over both playlists.
- **The viewer's choice** (`viewer/player.ts`, `shared/codecs.ts`): mount the main picture if its codec plays here, else the fallback, else the "can't decode" message. A browser that accepts the codec but can't decode it is caught by the **decode watchdog** (video bytes arriving, no frame decoded for twice the keyframe interval, min 5 s) and by decode errors (OvenPlayer 303/304, or a fatal hls.js `mediaError` — its provider reports *every* fatal error as 302).
- **It takes two startup failures, and the first restarts the main picture; a main picture that has decoded once is never abandoned.** Chrome and WebKit both hit fatal H.265 errors that a retry played through. A switch sticks until the stream changes or the viewer presses Resync. `#stream=fallback` forces it.
- The UI only hints: a dashed LIVE badge (`body.stream-fallback`) and an **8-bit fallback** badge in the stats panel.
- **Farbplay receives both video PIDs** (OME's SRT output muxes every track) and must lock to the HEVC one.
- **The track list is fixed for the SRT session**, so the fallback is on or off for a whole session.
- **A PID that is listed but has never carried data holds the whole stream**, HEVC included: encoders must list the H.264 PID only once it is producing. One that goes silent *later* leaves the main picture alone.

### Farbplay (native SRT viewer, #165)

`GET /api/watch/:slug?participantId=&token=` ([`routes/watch.rs`](backend/src/routes/watch.rs)) turns a room link into an SRT target. Farbplay joins like a browser (password checked there), waits on the admission SSE, then calls this endpoint, which returns `{srt: {host, port, streamid, latency}, ttlSeconds, title}` plus `passphrase`/`pbkeylen` when playback encryption is on. Kicked or not yet admitted, or missing credentials → **403**; unknown, wrong token/slug, ended, expired, or no stream key → **404**.

- The streamid is `default/live/<playback_id>?policy=…&signature=…`, signed by `signed_policy::sign_streamid`, valid 30 s and checked at connect only. **OME signs the `srt://`-prefixed URL**, so the HMAC covers `srt://default/live/…` although the client sends only the path.
- A kicked viewer can't reconnect; there is no server-side SRT sever, so the client disconnects on the SSE event.
- **Roster marker** (#227): Farbplay also opens a WS for pointers, with `"client": "farbplay"` in its auth frame. `ws.rs` whitelists it (`normalize_client`) and stores it **on the reconnect branch too**; `roster.ts` unions marked entries with the SSE-only list of older builds.

### Timezones (#263)

- `starts_at` / `expires_at` are stored as UTC `YYYY-MM-DD HH:MM:SS`.
- **The studio timezone** (Settings, `settings.timezone`, an IANA name) decides which clock admin times are entered and shown on, including the invite. It is public through `/:slug/info`, so the scheduled screen states the start in that zone plus a "Your time:" line when the guest's offset differs. Unset, admin uses the browser's zone.
- The picker lists one zone per clock (`pickerZones`), named by a city in `PICKER_CITIES`; a saved zone it doesn't offer is still shown and kept.
- No tz data ships: the backend checks only the name's shape, the browser resolves it through `Intl`. `wallToUtc` resolves DST edges as `new Date("YYYY-MM-DDTHH:MM")` does: a repeated time is the earlier instant, a skipped one moves forward.
- Chrome reports some zones by a legacy alias (`Asia/Calcutta`). Labels are the IANA name's last segment, not CLDR's display names.

## CI

`.github/workflows/ci.yml`, on push/PR to `main` and `dev`:
- **build** — `cargo fmt --check`, clippy, `cargo build --release`, `cargo test`.
- **audit** — `cargo audit`. An advisory with no fix is ignored in `backend/.cargo/audit.toml` with its reason (today one: RUSTSEC-2023-0071 in `rsa`, via webauthn-rs, which only verifies).
- **frontend** — Node 26: typecheck, build, `design-lint.sh`.

Workflows get a read-only `GITHUB_TOKEN` unless a job asks for more, and actions are pinned to commit SHAs. `dev` requires the three jobs to pass; `main` is unprotected.

`docs/THIRD_PARTY_NOTICES.md` is generated and **not** a gate: the image builds its own copy, and the `notices` job refreshes the repo's on release tags. A dependency bump needs no regenerate commit. It covers the Rust crates only: the `licenses` stage in the `Dockerfile` fetches the texts of OME, LiveKit, Caddy and Valkey at the pinned tags into `/usr/share/doc/farbstrom/licenses/`, and `vendor.mjs` copies the player libraries' into `www/dist/vendor/`.

## Updating pinned components

Dependabot covers `cargo` (majors too), `npm`, `github-actions` and the literal Docker `FROM` bases, into `dev`. Auto-merge takes patch and minor only, and **never the three player libraries**, which wait for a by-hand playback check.

**Dependabot cannot see the four component pins** (`ARG`s interpolated into `FROM`). Check them by hand, and change all three places together:

| Where | What it drives |
|---|---|
| [`Dockerfile`](Dockerfile) `ARG {OME,LIVEKIT,CADDY,VALKEY}_VERSION` | **the source of truth: what CI bakes into the published image** |
| [`docker-compose.dev.yml`](docker-compose.dev.yml) `args:` | `make dev`, via `*_TAG` from `.env` |
| [`.env.example`](.env.example) `*_TAG` | the documented defaults |

An existing local `.env` overrides the new defaults for `make dev`, so update its `*_TAG` lines too. `VALKEY_TAG` may carry an image suffix; the Dockerfile strips it.

**Player libraries** — bump with `npm install --save-exact`. The viewer loads all three, admin OvenPlayer and hls.js. OvenPlayer's `op-*` class names are load-bearing for the chrome-hiding CSS in `www/viewer/index.html` and have drifted before: diff them between the two tarballs (`npm pack ovenplayer@<version>`) and check that each one the CSS names still exists.

## Tests

**Two fixtures, and the difference matters** (`tests/common/mod.rs`). `test_app` builds only the `/api/*` half over a mock transport: right for HTTP handlers. `test_app_http` builds the whole app over a real port: the only way to reach the WS hub, static/SPA routes, response layers or `ConnectInfo`. A test on the wrong one can pass while exercising nothing.

Suites to know before writing overlapping ones: `db_integrity_test` (pragmas, cascades, timestamps), `file_visibility_test` (drafts, quota, shared rows, delete accounting, admin file links), `room_state_test` (ended/expired gates, kicked presenters, slugs), `room_promotion_test` (attaching and swapping keys), `scheduled_start_test`, `robustness_test` (validation), `ws_test` (the protocol surface), `ws_backpressure_test` (stalled readers, rejection), `app_routing_test` (cache headers, SPA fallback, JSON 404s, Open Graph), `webhook_test` (ingest and playback admission), `rate_limit_test` (every bucket, one function).

## Gotchas

Facts not derivable from reading the code. OME measurements marked v0.21.0 predate the current pin (v0.21.3).

**WebSocket hub**
- **A rejected socket's close frame must be *flushed*, not just queued.** Aborting the forwarding task drops it, and the client sees 1006 instead of the 1008 that `viewer/ws.ts` reads as "kicked or stale auth". `reject_socket` drops the last sender and awaits the task; that is only safe *before* registration in `WS_ROOMS`, which holds a clone of the sender.
- **The server ends a connection; it never asks.** A kick, host revocation or room end queues the frame and the close, then cancels the connection's `closer`. Waiting for the client to answer the close let a modified client carry on.
- **One live socket per participant.** A new one supersedes the old (close 1008 "Superseded"), and the disconnect timer is keyed to `conn_id`, so a late-dying old connection can't remove the participant.
- The reconnect branch reuses the `WsParticipant`, so anything read from the auth frame must be re-read there.
- **Event listeners must survive `RecvError::Lagged`** (channels hold 64). New listeners go through `spawn_listener`; `while let Ok(..) = rx.recv()` ends for good on the first lag.
- **A new client message type needs a bucket in `Limits::allow`**; unknown types pass free. Size it against what clients really send (pointer moves are throttled to 33 ms), and give anything a client must never lose, like `pointer:hide`, its own. Over-limit frames are dropped, never answered with a close: the viewer reads a 1008 as kicked.
- Frames over 16 KiB end the connection (`WS_MAX_MESSAGE`). The largest legitimate one is a 500-character chat message.
- The hub's maps are process-global (`WS_ROOMS`, `WS_ROOM_FOCUS`, `WS_ROOM_DISPLAY`, `presence::SSE_PRESENCE`): every WS test uses `common::unique_slug`.

**OME admission webhook**
- **OME sends `closing` for every session that ends, including ones it never let publish** (a refused duplicate encoder, a denied session). So a close is re-checked against OME's stream list 2 s later before the room is demoted.
- **Never call OME's REST API from inside the webhook handler.** OME is blocked on the reply, and the two stall until its 5 s timeout. Answer first, ask from a spawned task.

**Rate limiting**
- **Buckets are process-global** (`static OnceLock` configs), so rate-limit cases can't run in parallel: `rate_limit_test.rs` is one function in its own binary, apart from anything calling `test_app`, which disables limiting process-wide.
- The limiter takes the **first** `X-Forwarded-For` address, so Caddy sends exactly one, its own `{client_ip}` — only as good as `TRUSTED_PROXIES`. Misconfigured, everyone shares a bucket and five wrong passwords lock everyone out.

**Database**
- **`foreign_keys` is ON by accident of the bundled SQLite build.** `db.rs` restates it in `with_init`; without it every `ON DELETE CASCADE` is a silent no-op, and four delete paths depend on them. `db_integrity_test.rs` pins it.
- A pragma set on a connection pulled from the pool configures only that one of the 8.

**Wire timestamps**
- **Every timestamp sent to a browser is epoch milliseconds** (`crate::time::now_ms`); the viewer renders them through one `new Date(ts)`. Convert a stored `created_at` with `strftime('%s', …) * 1000`, which reads it as UTC; `new Date("YYYY-MM-DD HH:MM:SS")` would parse local time.

**Admin sessions and 2FA**
- **Admin JWTs carry a generation (`ver`).** A password change or "Sign out other devices" bumps `settings.admin_token_version`, and `AdminAuth` refuses older tokens. The DB row is authoritative; `AppState.admin_token_version` is a cache. `ver` is `#[serde(default)]`, so tokens minted before it read as generation 0.
- Both revoking endpoints return a replacement token, which the SPA adopts (`adoptReissuedToken`). "Sign out other devices" also takes the password, so a stolen token can't lock the operator out.
- **The session token never goes in a URL.** Thumbnails, previews and downloads carry `?ft=` instead (`GET /api/admin/files/link-token`): library files only, ten minutes, ended by a revocation. Downloads are an `<a download>` click, since a `window.open` after an await gets popup-blocked.
- **401 from an admin endpoint means only "this session is no longer valid"**: `apiFetch` signs the operator out on it. A wrong password submitted mid-session is `AppError::Forbidden` (403).
- **Removing 2FA needs the second factor** (recovery codes accepted), not just the password. `totp/setup` is refused while TOTP is on, because it rotates the secret.
- **Enrolling or removing a login factor re-proves the login** (`reauthenticate` in `admin_settings.rs`): password, plus a TOTP or recovery code while TOTP is on. A passkey is a full login of its own, so a session token alone must not add one.

**Files**
- **A participant upload is always a draft and never de-duplicated**: content-hash dedup would leak another room's filename and uploader. Only the admin library upload dedups.
- **One `session_files` row can serve several rooms** (`room_files`). Host delete detaches unless no other room has it, and blob unlinking recounts `stored_path` references.
- **Drafts (`is_shared = 0`) are hidden from every read path**, `download_file` included; only the uploader reaches their own.
- **A refused upload must be read before it is refused**, or hyper closes the connection and Caddy answers an empty **502**. Authenticated refusals drain up to 64 MiB first (`uploads::drain`, `discard_rest`); larger bodies still race, so the clients check sizes before sending. Never drain for an unauthenticated request, and never call `next_field()` on a refused field you haven't finished reading (multer skims the rest, uncounted).

**LiveKit**
- The `keys:` map in the generated `livekit.yaml` needs the **space after the colon**, else LiveKit boots with no auth and only logs "Could not parse keys". `entrypoint.sh` refuses to start without both LiveKit vars.
- **`DeleteRoom` checks `roomCreate`, not `roomAdmin`**; `RemoveParticipant` and `MutePublishedTrack` take `roomAdmin`.
- **Only `/livekit/rtc*` is proxied; the rest of `/livekit/*` is a 404**, and port 7880 is not published, because the RoomService API must not be reachable. A client version that needs another path has to be added in the [`Caddyfile`](caddy/Caddyfile). The block needs `header_up Host {upstream_hostport}`.
- **LiveKit refuses speaker selection on every Safari-based browser**, so `devices.ts` calls `setSinkId` on the remote `<audio>` elements itself. WebKit honours it only inside a user gesture, so the picker starts every element's call in the same tick; later elements are best effort. Whether a given Safari actually moves WebRTC audio is unmeasured (LiveKit's source says it does not) — the picker's **Test** button plays through the same path.
- **Changing capture constraints on a published mic means `restartTrack(opts)`**: `setMicrophoneEnabled(true, opts)` on an existing track ignores `opts`. Pass the current `deviceId`, or it jumps to the system default.
- **Never call `getUserMedia` for a kind that is already live**: Safari mutes the earlier track (WebKit 179363) and the participant goes silent.
- **A failed input switch leaves nothing capturing** (LiveKit stops the old track first), so `switchInput()` switches back on failure. `switchActiveDevice` can also resolve `false` without throwing: check the boolean.
- Saved devices are requested as an *ideal* `deviceId`, so an unplugged one falls back. Safari's ids change with website data, so the label is saved too and `restoreSavedInput()` re-finds the device by name.
- **Remote audio can be blocked by autoplay policy** when a saved preference joins the call without a click. `room.startAudio()` must run inside a gesture, so the viewer arms a one-shot listener on the next click/key.

**OvenPlayer**
- It does not bundle hls.js; without the separate script LL-HLS fails silently.
- Its UI is hidden in CSS through `.op-ui`, which holds the control bar, spinner, play button and message boxes.
- **Browser support over WebRTC** (measured on v0.21.0, real 1080p ingests): H.264 plays in Chrome, Safari and Firefox; H.265 (4:2:2 10-bit) in Chrome and Safari on Apple Silicon, not Firefox. So `deliveryMode` is a genuine per-room choice, not a codec workaround.
- **H.265 over LL-HLS in real Safari is untested.** OME packages it as `hvc1`, the form Safari needs, and Playwright WebKit and headless Chrome decode it, with intermittent fatal errors a retry plays through. Test before relying on it, and record the result here.
- **Safari 27.2 shows PQ HEVC over WebRTC as SDR, flat and grey** (measured 2026-11-18, macOS 27.2.1): its frames read `bt709` where Chrome reads `bt2020 / pq` off the same stream, so it is not the stream, OME or the transport. WebKit fixed a matching bug on trunk (324554); no release notes up to 27.3 beta mention it. The stats panel's **Colour** and **Display** rows show what reaches a client.

**WebRTC transport (OME)** — reasoning and measurements are in `Server.xml`'s two `<IceCandidates>` blocks.
- **Playback races direct UDP against the TCP relay** (`?transport=all`), and the viewer remounts with `transport=relay` if nothing plays within 6 s (sticky for the page). `all` must be in the **URL**: without it OvenPlayer forces a relay-only policy whenever OME offers a relay. `<DefaultTransport>relay</DefaultTransport>` catches sessions that don't ask.
- **`<TcpRelayForce>` must stay `false` for playback and ingest.** For playback it overrides `?transport`, putting every viewer behind their TCP stack. For ingest it breaks WHIP outright: OME withholds its real candidates, and OBS gets a `201`, then `Connecting` → `Failed` ~40 s later (obsproject/obs-studio#12790). That reads as a codec or firewall problem and is neither.
- **OME keeps the first pair the browser nominates**, whatever it selects later. Safari with iCloud Private Relay can complete ICE and DTLS over a UDP path that delivers no picture; only the 6 s fallback rescues it.
- The stats panel's Source row shows the path media *actually* arrives on (the candidate pair with the most bytes), not the requested one.
- **On a localhost stack Firefox shows its picture only after ~6 s**: it nominates nothing under `transport=all` there (measured 2026-11-18), then plays over the relay. On a real host it uses UDP.
- `OME_ICE_ADDRESS` feeds both `<IceCandidate>`s. On Docker Desktop `*` enumerates addresses unreachable from the Mac, hence `127.0.0.1` on localhost.
- **A local WHIP push needs Caddy's internal CA trusted**, or OBS fails on TLS before ICE: `docker cp farbstrom:/root/.local/share/caddy/pki/authorities/local/root.crt .`, then on macOS `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain root.crt`. `make dev` also publishes OME's `3333` as a TLS-free path: `http://localhost:3333/live/<key>?direction=whip`.
- Debugging: OME logs `nominated candidate` + `DTLS peer certificate verified` on success. A repeating `Added session`/`Removed session` with neither is an ICE failure, not codec or signalling.
- ffmpeg's `-f whip` can't test this server: it offers `a=setup:passive`, which OME rejects with a 500. Use OBS, or POST an `a=setup:actpass` offer with curl and read the candidates.
- A new ICE port means three edits: `Server.xml`, the `EXPOSE`/`ports:` entries, and `FW_TCP`/`FW_UDP` in [`deploy.sh`](deploy.sh).

**Codecs**
- Video is `<Bypass>true</Bypass>`, never transcoded: the ingest codec is what every viewer must decode, unless the encoder sends the H.264 fallback. Audio *is* transcoded (AAC for LL-HLS/SRT, Opus for WebRTC) unless it already matches.
- **AV1 is WHIP / enhanced-RTMP only**: SRT ingest is MPEG-TS, and OME's demuxer has no AV1. Two guards stop an undecodable stream looking like a black tile: the viewer's pre-flight (`unplayableViaMse` / `unplayableViaWebrtc`; codec only, no HEVC profile detail) and `browserCodecWarning()` on the dashboard.

**Viewer room layout — the stage is the background layer** (#248)
- **Only `#stage` takes flow space.** The top bar, toolbar, chat and call panels float over it. The pinned tile fills the stage with `object-fit: contain`: never crop the picture.
- **`--chrome-top` / `--chrome-bottom` are the safe band** everything must inset by; don't hardcode a clearance. Inset each floating box directly: padding on an ancestor does not inset an abspos child, and a percentage `max-height` resolves against the whole containing block, not the band.
- **`sizeStage()` measures `#stage`'s padding, which animates**, so layout switches use `reflowStage()`, never a single `requestAnimationFrame(sizeStage)` — that leaves tiles stacked until the next resize. The grid is sized in JS because CSS `aspect-ratio` is unreliable in flex containers, and `grid-auto-rows` is set explicitly because an auto row is circular. iOS rotation needs calls at 0/50/150/300/500 ms.
- **A tile's edge is a `box-shadow`, never a `border`, and its width is a multiple of 16px.** Either mistake leaves a ~1px black line beside the picture. Verify by measuring the pillarbox: it must be 0.
- **Pinned ↔ grid is one FLIP** (`morphStage()`); `body.stage-morphing` makes the padding change instant meanwhile.
- **`tile-in` is a once-per-tile entrance (`.has-entered`)**: switching `animation-name` from `none` back starts it again. `morphStage` marks tiles too, since a cancelled entrance can fire no event.
- Both floating panels step aside for fullscreen and return on exit, each with its own `…HiddenByFullscreen` flag so only a panel *we* closed is reopened.
- The landscape side pills split by meaning — left is you in the room, right is the picture — which also keeps them within one button of each other.
- A small phone in landscape matches the mobile **and** landscape breakpoints; the landscape block only overrides what it names, so the call panel sets both `left` and `right` there.
- The chrome fade is `opacity` + `visibility`, never `pointer-events` alone: a faded control must not be tabbable. `lockChrome()` is counted and returns a release function.
- The active-speaker ring is `box-shadow: inset`; the call panel clips anything outside the tile.
- Fullscreen targets `document.documentElement`. iPhone Safari has no element fullscreen and falls back to `webkitEnterFullscreen()` on the `<video>`.

**Colour accuracy of the picture**
- **Nothing that floats over the picture may carry `backdrop-filter`**: Firefox shifts the transfer function of everything beneath it (measured: 40% grey 102 → 114). The kill block is deliberately the **last** rule in the viewer stylesheet. Momentary scrims meant to obscure the picture are exempt.
- Chrome over the picture uses `--pill-bg-opaque`, not `--pill-bg`; `#scopes-window` too.
- **The pinned view is the colour-accurate one; the grid is thumbnails.** The pinned tile has no border, radius or animation. Judge colour pinned.
- What matters is contrast and luminance across the whole picture, not stray pixels: a rounded corner or a thin ring is chrome doing its job.
- To check that the UI doesn't touch the image, audit the live DOM — the `<video>`'s ancestors and every overlapping element — for `filter`, `opacity < 1`, `mix-blend-mode`, `backdrop-filter`, `mask` and translucent backgrounds, pinned and grid, scopes open. Don't enumerate selectors by hand.

**Scopes** (#229)
- One scope at a time: luma waveform, RGB parade, vectorscope (1–16×). SDR reads in Rec.709 / IRE, PQ in nits up to `HDR_TOP_NITS` (1000; no browser exposes the stream's mastering peak over WebRTC), HLG in signal percent, chosen by `detectFromColor(readFrameColour(video))` — the same reading as the stats panel. `drawHistogram` and `drawFalseColor` work but are not offered; adding them is one line in `PANELS`.
- **The button shows only when there is something to sample** (`scopesAvailable()`, #246), through a `no-scopes` class on `<body>`, because `layout.ts` re-parents the button. The shortcuts sheet and the tour read the same predicate.
- **HDR is sampled through WebGL**, because a 2D-canvas readback of HDR is tone-mapped differently per engine. `texImage2D` with `UNPACK_COLORSPACE_CONVERSION_WEBGL = NONE` returns the coded PQ values in Chrome and WebKit. Without WebGL the scope reads HDR as SDR rather than mislabelling it in nits. WebCodecs `copyTo()` can't replace it: WebRTC HEVC frames report `format: null`.
- The pinned TypeScript DOM lib has pre-HDR WebCodecs enums, so comparing against `'pq'` or `'bt2020'` is a compile error; `scope-color.ts` reads them as `string`. Canvas `colorSpace` accepts only `srgb` and `display-p3`.
- **The skin-tone line is derived from a reference skin RGB**, never by rotating the quoted 123°, which is defined in YUV, not Cb/Cr (that lands ~11° off). The 75% targets are computed through `chroma()` for the same reason.
- ARRI's false-colour zones are LogC *exposure* values; the `sdr` scale re-anchors them.
- Sizes in `scope-draw.ts` are CSS pixels × dpr; one device pixel is a hairline on HiDPI. Vectorscope points **round**, not truncate, or neutral jitters at high zoom.
- One `getImageData` per frame; `requestVideoFrameCallback` where it exists, throttled to 15 fps, idle when closed or hidden. The 1:1 / 1:2 / 1:4 sampling control scales less than pixel count suggests: the fixed cost is `blitTrace`.
- The window's height is derived from its width (`fitGeometry`) to hold 16:9, so `#scopes-body` carries no padding. Zoom magnifies the trace only.

**iOS Safari**
- `HTMLMediaElement.volume` is read-only, so the slider is hidden on mobile.
- The viewport meta needs `maximum-scale=1.0, user-scalable=no` to prevent auto-zoom on rotation.

**SRT playback (SignedPolicy)** — measured on a real ingest (#226)
- **It is all-or-nothing per publisher**: an *unsigned* streamid is rejected like a forged one (`There is no signature key(signature) in url`), so no static SRT playback URL can exist.
- **Percent-encode the streamid** inside `srt://…?streamid=`, or its own `?policy=…&signature=…` is read as SRT socket options. OME decodes it.
- The signature covers the whole path: a playlist segment can't be added to or stripped from a signed streamid.

**SRT encryption** (#208)
- Toggled in admin **Settings** (`POST /api/stream-keys/srt-encryption` `{ingest, playback}`), one Apply for both independent legs. **The DB is the sole source of truth** (`srt_{ingest,playback}_enabled` / `_passphrase`), never `.env`. Passphrases are 64 hex chars (32 from older versions; a stored one is never regenerated).
- `pbkeylen` is 32, AES-256 (`srt::PBKEYLEN`). An encoder still on 16 keeps working: on a mismatch the caller's length wins if it sets `SRTO_SENDER` (AES-128), the listener's otherwise (AES-256) — measured on both legs, v0.21.0 and v0.21.3.
- **Applying restarts OME**, because it reads the passphrase only at startup: every stream drops briefly and the changed leg is a hard cutover. The backend writes `<data>/srt.env` and runs `supervisorctl restart ome` over the supervisor socket (`chown=app:app`); the `ome_start.sh` wrapper reads the file, then starts OME.
- **`srt.env` is parsed, never sourced**: the wrapper runs as root and the file belongs to the unprivileged backend. It takes only the two hex passphrases and `SRT_PBKEYLEN`. The backend still writes `export` lines, so an older image reads it after a rollback.
- It is per-port, not per-stream, and protects the wire, not access.
- On a cold boot the wrapper waits up to ~10 s for `srt.env`, then starts unencrypted; that is safe because ingest admission is fail-closed while the backend is down.

**Docker**
- **`docker restart` does not pick up code or config changes**; rebuild with `make dev` (tagged `farbstrom:dev`, never the published name). Only `./www` is live, through the dev overlay's bind mount.
- `$` in `.env` values must be doubled (`$$`).
- The backend is built against a newer glibc than it runs on (bookworm 2.36 → Ubuntu 22.04's 2.35); the final stage runs `ldd` and fails the build on a missing symbol version.
- `supervisord.conf` strips backend-only secrets from the other four processes with `env -u`; add any new one to all four lists.
- Persist the `caddy_data` volume: it holds the internal CA and the Let's Encrypt certs (rate-limited to reissue).
- Keep the RTC range narrow (50000-50100): Docker writes an iptables rule per port.
- **Docker Desktop (macOS) can get a stuck UDP port that no container can bind, and logs nothing.** An SRT ingest never connects, and OME shows no `The SRT client has connected`. Diagnose with `netstat -an -p udp | grep '\.9999 '`. Recreating the container does not clear it; only restarting Docker Desktop does.
