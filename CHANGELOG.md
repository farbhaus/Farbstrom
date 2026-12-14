# Changelog

What changed in each Farbstrom release, newest first. The GitHub Release for a
tag is made from its section here, so a tag without one is not published.
Releases up to v1.3.1 predate this file and exist only as tags.

## v1.4.0 — 2026-12-12

* **Admin dashboard.** The OME Logs panel can copy the last 5 minutes, 30 minutes, 1 hour or 8 hours of the log as plain text, at the panel's level filter.
* **Stream Keys.** The tab shows the stream key and its ingest URLs only. The playback URL buttons are gone, since SRT playback needs a signed, short-lived link; Farbplay's room-link playback is unchanged.
* Dependency updates: OvenPlayer 0.11.0, livekit-client 2.26.3, and Rust crates (including fixes for RUSTSEC advisories in serde_json and p521) and GitHub Actions.
