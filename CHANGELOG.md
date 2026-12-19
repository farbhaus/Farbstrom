# Changelog

What changed in each Farbstrom release, newest first. The GitHub Release for a
tag is made from its section here, so a tag without one is not published.
Releases up to v1.3.1 predate this file and exist only as tags.

## v1.5.0 — 2026-12-19

* **H.265 over WebRTC.** Streams from OBS and other encoders play at full frame rate in Chrome and Safari again. They had dropped to one picture per keyframe, about one a second. OME's ULPFEC error correction is now off; lost packets are still resent.
* **Security.** OvenMediaEngine 0.21.3 fixes a crash that could be triggered remotely through the published TURN port.
* **SRT encryption.** Both legs use AES-256, and newly generated passphrases are 64 characters. Existing passphrases are kept. Encoders still set to `pbkeylen=16` stay connected, some of them on AES-128 until changed to 32.
* **Privacy page.** The footer links to the source code.
* **Licences.** The image includes the licence texts of OvenMediaEngine, LiveKit, Caddy, Valkey and the browser player libraries.
* Dependency updates: OvenMediaEngine 0.21.3, LiveKit 1.14.1, Caddy 2.11.9, Valkey 9.1.5, OvenPlayer 0.11.1, hls.js 1.7.5, and Rust crates and GitHub Actions.

## v1.4.0 — 2026-12-12

* **Admin dashboard.** The OME Logs panel can copy the last 5 minutes, 30 minutes, 1 hour or 8 hours of the log as plain text, at the panel's level filter.
* **Stream Keys.** The tab shows the stream key and its ingest URLs only. The playback URL buttons are gone, since SRT playback needs a signed, short-lived link; Farbplay's room-link playback is unchanged.
* Dependency updates: OvenPlayer 0.11.0, livekit-client 2.26.3, and Rust crates (including fixes for RUSTSEC advisories in serde_json and p521) and GitHub Actions.
