# Deploying & running Farbstrom

Operations reference for self-hosting Farbstrom. For what it does, see the
[README](../README.md); the user manual is at **<https://docs.farbhaus.pt/farbstrom/>**.

## Architecture

```mermaid
flowchart TB
    Encoder["Encoder<br/>OBS · hardware"]
    Browser["Browser<br/>OvenPlayer · LiveKit SDK · WebSocket"]
    Farbplay["Farbplay<br/>native SRT viewer"]

    subgraph host["Single container — farbhaus/farbstrom (supervisord)"]
        Caddy["Caddy<br/>TLS + routing"]
        Backend["backend<br/>Rust/Axum + SQLite"]
        OME["OvenMediaEngine"]
        LK["LiveKit<br/>SFU"]
        Valkey[("Valkey")]
    end

    Encoder -->|"SRT · RTMP"| OME
    Encoder -->|WHIP| Caddy
    Browser -->|HTTPS / WSS| Caddy
    Farbplay -->|HTTPS / WSS| Caddy
    OME -->|SRT| Farbplay

    Caddy -->|"/live/*"| OME
    Caddy -->|"/livekit/rtc*"| LK
    Caddy -->|"API · WS · static"| Backend

    OME -->|admission webhook| Backend
    Backend -->|REST API| OME
    Backend -->|RoomService| LK
    LK --- Valkey
```

Everything ships as **one image**. Five processes run under `supervisord` and reach each other over `localhost`; Caddy owns the single TLS origin and routes by path.

| Process | Purpose |
|---|---|
| Caddy | TLS and routing: `/live/*` → OME, `/livekit/rtc*` → LiveKit signalling, everything else → backend |
| OvenMediaEngine | Broadcast ingest (SRT / RTMP / WHIP) and delivery (WebRTC / LL-HLS, SRT for Farbplay) |
| backend | Rust/[Axum](https://github.com/tokio-rs/axum): API, WebSocket hub, static files, SQLite (WAL) |
| LiveKit | SFU for the participants' call |
| Valkey | Required by LiveKit |

The [Dockerfile](../Dockerfile) compiles the backend and the TypeScript frontend, so deploy hosts need neither the source nor a build toolchain.

## Production deployment

On a **fresh VPS where only Farbstrom runs**, no git clone needed:

```bash
curl -fsSL https://raw.githubusercontent.com/farbhaus/Farbstrom/main/install.sh | bash -s -- stream.yourdomain.com
```

`install.sh` fetches `docker-compose.yml`, `.env.example` and `deploy.sh` into `/opt/farbstrom` and runs `deploy.sh` with everything after `--`. From a checkout, run it directly: `sudo ./deploy.sh stream.yourdomain.com`.

`deploy.sh` installs missing prerequisites (Docker + Compose, openssl), generates `.env` with all secrets, opens the firewall, pulls the image, starts it, waits for its healthcheck, and prints the admin password once. Caddy gets the Let's Encrypt certificate.

**Before running:**
- Point DNS for `stream.yourdomain.com` at the VPS (Let's Encrypt needs it).
- Run as root or with `sudo`.
- Prerequisites install through apt; on other distros install Docker and openssl first.

**Re-running is safe**: an existing `.env` is reused and secrets are not rotated.

| Flag | Effect |
|---|---|
| `--update` | Pull the newest image and recreate. To roll back, set `FARBSTROM_TAG=vX.Y.Z` in `.env` first. |
| `--behind-proxy HOST` | Run behind an external TLS proxy (below): sets the `.env` values, serves plain HTTP on `127.0.0.1:8880`, and skips the firewall and the 80/443 check. |
| `--init-env [HOST]` | Write `.env` and exit without starting anything. |
| `--regenerate` | Rewrite `.env` from scratch (rotates secrets). |
| `--yes` | Skip confirmation prompts. |

**Ports** (opened through ufw/firewalld when active): tcp `80 443 1935 3478 7881`, udp `443 9999 9998 10000-10009 50000-50100`. Keep the last range narrow: Docker writes an iptables rule per port, and a wide range makes `docker compose up/down` take minutes.

### Configuring `.env` by hand

`cp .env.example .env` and fill in the secrets. The backend refuses to start (`FATAL:`) if one is missing or too short:

| Var | Min | Value |
|---|---|---|
| `JWT_SECRET`, `OME_WEBHOOK_SECRET`, `OME_SIGNED_POLICY_SECRET`, `OME_API_TOKEN`, `LIVEKIT_API_SECRET` | 32 chars | `openssl rand -hex 32` each |
| `LIVEKIT_API_KEY` | — | any identifier |
| `ADMIN_PASSWORD` | 12 chars | your choice |

Then set the one address: `SITE_ADDRESS=stream.yourdomain.com`. `entrypoint.sh` derives `PUBLIC_ORIGIN` and `LIVEKIT_URL` from it. In `.env` values, double any `$` (`$$`), or Compose expands it. Start with `docker compose up -d`.

### Behind an existing reverse proxy

`./deploy.sh --behind-proxy stream.yourdomain.com` sets these; by hand:

```bash
SITE_ADDRESS=:80                    # plain HTTP, no TLS in the container
PUBLIC_HOST=stream.yourdomain.com   # required here: ":80" is no hostname
HTTP_PORT=8880                      # keep clear of the proxy's :80/:443
HTTPS_PORT=8444
WEB_BIND=127.0.0.1                  # Docker bypasses ufw; otherwise the plain-HTTP port is public
TRUSTED_PROXIES=private_ranges      # believe the proxy's X-Forwarded-For, or every client shares one
                                    # rate-limit bucket and one person's typos lock everyone out
```

Point the proxy at `127.0.0.1:8880`, with WebSockets enabled, and have it *set* `X-Forwarded-For` from the connecting client, as Caddy's `reverse_proxy` does. The other ports above still have to reach the host directly.

**Post-quantum key exchange.** Your proxy also decides whether HTTPS uses X25519MLKEM768, which the container's own Caddy does by default. It matters beyond the pages, because `/api/watch` hands Farbplay the SRT passphrase over it. Use Caddy 2.10+, or nginx built against OpenSSL 3.5+. With OpenSSL 3.5+, this should print `Negotiated TLS1.3 group: X25519MLKEM768`:

```bash
openssl s_client -connect stream.yourdomain.com:443 -groups X25519MLKEM768:X25519 </dev/null
```

## Local development

To just run it, use the same script:

```bash
sudo ./deploy.sh localhost
```

On linux/amd64 this pulls the published image; on ARM (Apple Silicon) it builds from source. Caddy uses its own self-signed CA, so the browser warns once. Use `localhost`, not an IP: passkeys need a hostname.

To work on the code:

```bash
./deploy.sh --init-env localhost             # once: write .env
make dev                                     # build from source, mount ./www, start
cd frontend && npm install && npm run watch  # rebuild www/dist/ on every .ts save
```

`make dev` adds `docker-compose.dev.yml`, so a browser refresh picks up frontend changes. Backend and config changes need another `make dev`. The overlay is never merged automatically: a plain `docker compose up -d` always runs the published image. `*_TAG` lines in `.env` override the component versions `make dev` builds with.

Backend tests: `cd backend && cargo test`.

## Ingest protocols

| Protocol | Port | Notes |
|---|---|---|
| SRT | `9999/udp` | Primary. `srt://<host>:9999?streamid=default/live/<STREAM_KEY>`, plus `&passphrase=<p>&pbkeylen=32` when ingest encryption is on |
| RTMP | `1935/tcp` | `rtmp://<host>:1935/live`, stream name = stream key |
| WHIP | `443/tcp` (media on `10000-10009/udp`) | OBS 30+. `https://<host>/live/<STREAM_KEY>?direction=whip` |

The admin **Stream Keys** tab shows these filled in.

**Codecs.** Video is passed through untouched, so every viewer's browser must decode what the encoder sends. H.264 is the safe default. H.265 plays in Farbplay, and in Chrome and Safari with hardware decoding, but not in Firefox. AV1 is experimental, works over WHIP and enhanced RTMP only (not SRT), and needs an M3 or later for Safari; the dashboard flags it, and a viewer that can't decode it gets a message.

**H.264 browser fallback.** An encoder may send an 8-bit H.264 beside its HEVC in the same SRT stream, on a higher video PID (Farbcode: HEVC `0x101`, AAC `0x102`, H.264 `0x103`). Browsers that can't decode the HEVC play the H.264, shown by a dashed border on the LIVE badge and an "8-bit fallback" badge in the connection stats. There is nothing to configure on the server. The fallback is fixed for the SRT session, and Farbplay receives both video tracks.

## Farbplay room links

[Farbplay] opens a room link rather than a raw SRT URL, and goes through the same password, waiting room and kick as a browser:

1. **Join** — `POST /api/public/rooms/<slug>/join {name, password?}` → `{participant_id, token, admitted, …}`.
2. **Wait** — if not admitted, listen on the SSE stream `GET /api/public/rooms/<slug>/waiting/events/<pid>?token=` for `admitted`.
3. **Play** — `GET /api/watch/<slug>?participantId=<pid>&token=<token>` returns the SRT target:

```jsonc
{
  "srt": { "host": "stream.example.com", "port": 9998,
           "streamid": "default/live/<playback_id>?policy=<b64url>&signature=<b64url-hmac>",
           "latency": 500,                    // SRT_LATENCY_MS
           // only when playback encryption is on; set both on the socket before connecting:
           "passphrase": "<10-79 chars>", "pbkeylen": 32 },
  "ttlSeconds": 30,
  "title": "Project X"
}
```

- The streamid is signed with `OME_SIGNED_POLICY_SECRET` and expires after 30 s, checked at connect, so fetch a new one on every (re)connect. OME rejects an unsigned streamid, so there is no static SRT playback URL. Percent-encode it inside `srt://…?streamid=`, or its own `?policy=…&signature=…` is read as SRT options.
- Missing credentials, or a participant who is kicked or not yet admitted → **403**. Unknown participant, wrong token or slug, ended or expired room, or no stream key → **404**.
- `kicked` and `room_ended` arrive on the same SSE stream; the client must disconnect itself. A kicked viewer can't reconnect.
- `<playback_id>` is not the ingest key: OME publishes each stream under a separate id, so no viewer can push to the room.

**Pointer sharing (optional).** A native client that also joins `/ws/room/<slug>` identifies itself in the auth frame, so the roster lists it under Farbplay:

```jsonc
{ "type": "auth", "participantId": "…", "token": "…", "client": "farbplay" }
```

Any other `client` value is ignored, and without it the client is listed as a browser participant. Clients with no WebSocket are still listed through their SSE connection.

## SRT encryption

Both SRT legs are unencrypted by default. Turn on AES-256 in the admin **Settings** tab, one checkbox per leg:

| Leg | When | Client side |
|---|---|---|
| **Playback** (server → Farbplay, `9998`) | Recommended: it crosses the public internet | Farbplay reads the passphrase from `/api/watch` |
| **Ingest** (encoder → server, `9999`) | Optional on a trusted network | Copy the new URL from the Stream Keys tab into each encoder |

**Apply between sessions.** It restarts OME, which drops every stream for a few seconds, and clients on the changed leg must reconnect with the passphrase.

The passphrase is generated and stored in the database; there is no `.env` setting. It is one per leg, not per room, and it protects the media on the wire, not access.

An encoder set up with the older `pbkeylen=16` URL keeps working, but may stay on AES-128: its own setting wins if it sets `SRTO_SENDER`, the server's 32 otherwise. Paste the new URL from the Stream Keys tab to be sure of AES-256.

## Keyboard shortcuts

On the room page, ignored while typing in a text field. The room's **?** button shows the same list.

| Key | Action |
|---|---|
| `A` | Camera |
| `S` | Microphone |
| `D` | Pointer *(focus view only)* |
| `X` | Focus view |
| `V` | Participant strip *(focus view only)* |
| `C` | Chat |
| `W` | Scopes *(when there is a picture to measure)* |
| `M` | Mute the stream |
| `F` | Fullscreen |

With **push-to-talk** on (Device Settings), hold `S` or the mic button to talk.

## Repository layout

```
backend/                  Rust/Axum backend
frontend/                 TypeScript sources (tsc only, no bundler)
www/                      HTML/CSS, plus compiled JS in dist/
ome/  caddy/              OvenMediaEngine and Caddy config, baked into the image
Dockerfile                Builds everything into the single image
entrypoint.sh             Runtime: derives URLs, writes livekit.yaml, starts supervisord
supervisord.conf          Process users, start order, secret scoping
docker-compose.yml        Deploy (published image)
docker-compose.dev.yml    Dev overlay (source build + ./www mount)
deploy.sh  install.sh     Production deploy and its no-checkout bootstrap
Makefile                  make deploy / dev / update / logs / status / down
.env.example              Every setting, documented inline
```

[Farbplay]: https://docs.farbhaus.pt/farbstrom/rooms/farbplay
