//! OvenMediaEngine log tail for the admin dashboard (GitHub #261).
//!
//! OME's REST API has no log endpoint, so this reads OME's own file sink
//! (`<Path>` in the image's `origin_conf/Logger.xml`). The file is root-owned
//! but world-readable, so the unprivileged backend can tail it as-is.
//!
//! Lines carry stream names, which are the ingest stream keys, and client IPs.
//! That is fine behind `AdminAuth` — the admin sees both elsewhere — but this
//! must never be exposed on a public route.

use axum::{
    extract::{Query, State},
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{Read, Seek, SeekFrom};
use std::sync::Arc;

use crate::auth::AdminAuth;
use crate::error::AppError;
use crate::state::AppState;

/// How much of the end of the file is read. The file runs to megabytes; a
/// dashboard only ever wants the recent past, and a filtered view that finds
/// fewer matches than asked for in this window simply shows fewer.
const TAIL_BYTES: u64 = 256 * 1024;
const DEFAULT_LINES: usize = 200;
const MAX_LINES: usize = 1000;

/// The copy button's longest window, and the most of the file it will read
/// back from the end to cover one. A window the cap cuts short is reported as
/// incomplete rather than silently trimmed.
const COPY_MAX_MINUTES: u64 = 8 * 60;
const COPY_MAX_BYTES: u64 = 16 * 1024 * 1024;
const COPY_CHUNK: u64 = 256 * 1024;

#[derive(Deserialize)]
struct LogQuery {
    lines: Option<usize>,
    level: Option<String>,
}

#[derive(Deserialize)]
struct CopyQuery {
    minutes: u64,
    level: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct LogLine {
    /// OME's own timestamp, passed through as display text. It is the
    /// container's local time (UTC) with no zone, so it is not a wire
    /// timestamp in the `time::now_ms` sense and is never parsed.
    pub ts: Option<String>,
    /// `D`, `I`, `W`, `E` or `C`; `None` for a line that doesn't parse.
    pub level: Option<String>,
    pub tag: Option<String>,
    pub msg: String,
}

/// Parse `[2026-10-08 09:09:43.187] W [thread:728] Tag | file.cpp:183  | msg`.
/// Anything else (a continuation line, a banner) comes back as a bare message.
pub fn parse_line(line: &str) -> LogLine {
    let bare = || LogLine {
        ts: None,
        level: None,
        tag: None,
        msg: line.to_string(),
    };
    let Some(rest) = line.strip_prefix('[') else {
        return bare();
    };
    let Some((ts, rest)) = rest.split_once("] ") else {
        return bare();
    };
    let mut chars = rest.chars();
    let level = match chars.next() {
        Some(c @ ('D' | 'I' | 'W' | 'E' | 'C')) => c,
        _ => return bare(),
    };
    // Skip " [thread] ".
    let Some(rest) = chars.as_str().strip_prefix(" [") else {
        return bare();
    };
    let Some((_thread, rest)) = rest.split_once("] ") else {
        return bare();
    };
    // The message is last and may itself contain '|', so split at most twice.
    let mut parts = rest.splitn(3, '|').map(str::trim);
    let (tag, msg) = match (parts.next(), parts.next(), parts.next()) {
        (Some(tag), Some(_location), Some(msg)) => (tag, msg),
        _ => return bare(),
    };
    LogLine {
        ts: Some(ts.to_string()),
        level: Some(level.to_string()),
        tag: Some(tag.to_string()),
        msg: msg.to_string(),
    }
}

fn passes(level: Option<&str>, filter: &str) -> bool {
    match filter {
        "warn" => matches!(level, Some("W" | "E" | "C")),
        "error" => matches!(level, Some("E" | "C")),
        _ => true,
    }
}

/// The last `max` lines of `text` that pass `filter`. An unparsed line is
/// judged by the level of the line it continues, so a multi-line error is not
/// cut down to its first line by the Error filter.
pub fn select(text: &str, filter: &str, max: usize) -> Vec<LogLine> {
    let mut out = Vec::new();
    let mut current: Option<String> = None;
    for raw in text.lines() {
        if raw.is_empty() {
            continue;
        }
        let line = parse_line(raw);
        if line.level.is_some() {
            current = line.level.clone();
        }
        if passes(current.as_deref(), filter) {
            out.push(line);
        }
    }
    let skip = out.len().saturating_sub(max);
    out.split_off(skip)
}

/// `YYYY-MM-DD HH:MM:SS` in UTC for a Unix time, the same fixed-width shape as
/// the start of OME's timestamps, so the two compare as strings.
pub fn utc_stamp(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let secs = unix_secs % 86_400;
    // Days since 1970-01-01 to a civil date (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}",
        secs / 3_600,
        secs / 60 % 60,
        secs % 60
    )
}

/// True when a parsed line is older than `cutoff`. Only the seconds part of
/// OME's timestamp is compared; it has the same shape as `utc_stamp`.
fn before(line: &LogLine, cutoff: &str) -> bool {
    line.ts
        .as_deref()
        .is_some_and(|ts| ts.get(..19).unwrap_or(ts) < cutoff)
}

/// What the copy button gets: the raw lines from `cutoff` onward that pass
/// `filter`, in OME's own format.
#[derive(Debug, PartialEq)]
pub struct Window {
    pub text: String,
    pub lines: usize,
    /// Timestamp of the first line copied.
    pub first: Option<String>,
    /// False when `text` holds no line older than `cutoff`, so the window may
    /// reach back further than the text does (the file starts later, or the
    /// read cap was hit).
    pub complete: bool,
}

pub fn window(text: &str, cutoff: &str, filter: &str) -> Window {
    let mut out: Vec<&str> = Vec::new();
    let mut first = None;
    let mut complete = false;
    let mut inside = false;
    let mut current: Option<String> = None;
    for raw in text.lines() {
        if raw.is_empty() {
            continue;
        }
        let line = parse_line(raw);
        if line.level.is_some() {
            current = line.level.clone();
            if before(&line, cutoff) {
                complete = true;
            } else {
                inside = true;
            }
        }
        // A continuation belongs to the entry above it, so one ahead of the
        // first line in the window is left out with that entry.
        if inside && passes(current.as_deref(), filter) {
            if first.is_none() {
                first = line.ts.clone();
            }
            out.push(raw);
        }
    }
    Window {
        lines: out.len(),
        text: out.join("\n"),
        first,
        complete,
    }
}

/// The end of the file, read back in chunks until one starts before `cutoff`
/// or `COPY_MAX_BYTES` is read, starting on a line boundary. `Ok(None)` when
/// the file does not exist.
fn read_since(path: &str, cutoff: &str) -> std::io::Result<Option<String>> {
    let mut file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let len = file.metadata()?.len();
    let floor = len.saturating_sub(COPY_MAX_BYTES);
    let mut start = len;
    let mut chunks: Vec<Vec<u8>> = Vec::new();
    while start > floor {
        let from = start.saturating_sub(COPY_CHUNK).max(floor);
        let mut buf = vec![0; (start - from) as usize];
        file.seek(SeekFrom::Start(from))?;
        file.read_exact(&mut buf)?;
        start = from;
        // Lines are in time order, so the chunk's first whole line that
        // parses says whether it reaches back past the cutoff.
        let text = String::from_utf8_lossy(&buf);
        let whole = if start > 0 {
            text.split_once('\n').map_or("", |(_, rest)| rest)
        } else {
            &text
        };
        let older = whole
            .lines()
            .map(parse_line)
            .find(|l| l.level.is_some())
            .is_some_and(|l| before(&l, cutoff));
        chunks.push(buf);
        if older {
            break;
        }
    }
    chunks.reverse();
    let buf = chunks.concat();
    let text = String::from_utf8_lossy(&buf);
    let text = match (start > 0, text.find('\n')) {
        (true, Some(i)) => text[i + 1..].to_string(),
        (true, None) => String::new(),
        (false, _) => text.into_owned(),
    };
    Ok(Some(text))
}

/// The text of the file's last `TAIL_BYTES`, starting on a line boundary.
/// `Ok(None)` when the file does not exist (e.g. a dev backend outside the
/// container).
fn read_tail(path: &str) -> std::io::Result<Option<String>> {
    let mut file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let len = file.metadata()?.len();
    let start = len.saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::with_capacity((len - start) as usize);
    file.read_to_end(&mut buf)?;
    let text = String::from_utf8_lossy(&buf);
    // A mid-file start almost certainly lands inside a line; drop that
    // fragment rather than show it as a garbled bare message.
    let text = match (start > 0, text.find('\n')) {
        (true, Some(i)) => text[i + 1..].to_string(),
        (true, None) => String::new(),
        (false, _) => text.into_owned(),
    };
    Ok(Some(text))
}

async fn get_logs(
    _auth: AdminAuth,
    State(state): State<Arc<AppState>>,
    Query(q): Query<LogQuery>,
) -> Result<Json<Value>, AppError> {
    let filter = q.level.unwrap_or_else(|| "all".into());
    if !matches!(filter.as_str(), "all" | "warn" | "error") {
        return Err(AppError::BadRequest(
            "level must be all, warn or error".into(),
        ));
    }
    let max = q.lines.unwrap_or(DEFAULT_LINES).clamp(1, MAX_LINES);

    let path = state.config.ome_log_path.clone();
    let tail = tokio::task::spawn_blocking(move || read_tail(&path))
        .await
        .map_err(|e| AppError::Internal(format!("ome log task: {e}")))?
        .map_err(|e| AppError::Internal(format!("read ome log: {e}")))?;

    Ok(Json(match tail {
        Some(text) => json!({ "available": true, "lines": select(&text, &filter, max) }),
        None => json!({ "available": false, "lines": [] }),
    }))
}

// GET /copy?minutes=&level= — the last `minutes` of the log as plain text, for
// the dashboard's Copy button. OME stamps lines in the container's local time,
// which is UTC (nothing sets TZ in the image), so the cutoff is computed in UTC.
async fn copy_logs(
    _auth: AdminAuth,
    State(state): State<Arc<AppState>>,
    Query(q): Query<CopyQuery>,
) -> Result<Json<Value>, AppError> {
    let filter = q.level.unwrap_or_else(|| "all".into());
    if !matches!(filter.as_str(), "all" | "warn" | "error") {
        return Err(AppError::BadRequest(
            "level must be all, warn or error".into(),
        ));
    }
    if !(1..=COPY_MAX_MINUTES).contains(&q.minutes) {
        return Err(AppError::BadRequest(format!(
            "minutes must be 1 to {COPY_MAX_MINUTES}"
        )));
    }
    let now = crate::time::now_ms() / 1000;
    let cutoff = utc_stamp(now.saturating_sub(q.minutes * 60));

    let path = state.config.ome_log_path.clone();
    let got = tokio::task::spawn_blocking(move || {
        read_since(&path, &cutoff).map(|t| t.map(|t| window(&t, &cutoff, &filter)))
    })
    .await
    .map_err(|e| AppError::Internal(format!("ome log task: {e}")))?
    .map_err(|e| AppError::Internal(format!("read ome log: {e}")))?;

    Ok(Json(match got {
        Some(w) => json!({
            "available": true,
            "text": w.text,
            "lines": w.lines,
            "first": w.first,
            "complete": w.complete,
        }),
        None => {
            json!({ "available": false, "text": "", "lines": 0, "first": null, "complete": false })
        }
    }))
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/", get(get_logs))
        .route("/copy", get(copy_logs))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_an_ome_line() {
        let l = parse_line(
            "[2026-10-08 09:09:43.187] W [SPRtcSig-t3333:728] Publisher | publisher.cpp:183  | Could not pull | stream",
        );
        assert_eq!(l.ts.as_deref(), Some("2026-10-08 09:09:43.187"));
        assert_eq!(l.level.as_deref(), Some("W"));
        assert_eq!(l.tag.as_deref(), Some("Publisher"));
        assert_eq!(l.msg, "Could not pull | stream");
    }

    #[test]
    fn unparsed_lines_are_bare_messages() {
        for raw in [
            "  continuation",
            "[no close bracket",
            "[ts] X [t] A | b | c",
        ] {
            let l = parse_line(raw);
            assert_eq!(l.level, None);
            assert_eq!(l.msg, raw);
        }
    }

    #[test]
    fn continuation_inherits_the_previous_level() {
        let text = "[t] E [x] A | f:1 | boom\n  detail\n[t] I [x] A | f:1 | fine\n  more\n";
        let got = select(text, "error", 10);
        assert_eq!(got.len(), 2);
        assert_eq!(got[1].msg, "  detail");
    }

    #[test]
    fn keeps_the_last_lines() {
        let text = "[t] I [x] A | f:1 | 1\n[t] I [x] A | f:1 | 2\n[t] I [x] A | f:1 | 3\n";
        let got: Vec<_> = select(text, "all", 2).into_iter().map(|l| l.msg).collect();
        assert_eq!(got, ["2", "3"]);
    }

    #[test]
    fn utc_stamp_formats_civil_time() {
        assert_eq!(utc_stamp(0), "1970-01-01 00:00:00");
        // 2026-12-11 14:05:09 UTC.
        assert_eq!(utc_stamp(1_796_997_909), "2026-12-11 14:05:09");
        // Leap day.
        assert_eq!(utc_stamp(1_709_164_800), "2024-02-29 00:00:00");
    }

    const LOG: &str = "\
[2026-12-11 09:59:59.900] I [x] A | f:1 | old
  old detail
[2026-12-11 10:00:00.000] W [x] A | f:1 | edge
  edge detail
[2026-12-11 10:30:00.000] I [x] A | f:1 | later
[2026-12-11 10:31:00.000] E [x] A | f:1 | boom
";

    #[test]
    fn window_starts_at_the_cutoff() {
        let w = window(LOG, "2026-12-11 10:00:00", "all");
        assert_eq!(w.lines, 4);
        assert!(w.text.starts_with("[2026-12-11 10:00:00.000] W"));
        assert!(w.text.contains("  edge detail"));
        assert!(!w.text.contains("old"));
        assert_eq!(w.first.as_deref(), Some("2026-12-11 10:00:00.000"));
        assert!(w.complete);
    }

    #[test]
    fn window_keeps_raw_lines_and_filters_by_level() {
        let w = window(LOG, "2026-12-11 10:00:00", "warn");
        assert_eq!(
            w.text,
            "[2026-12-11 10:00:00.000] W [x] A | f:1 | edge\n  edge detail\n[2026-12-11 10:31:00.000] E [x] A | f:1 | boom"
        );
    }

    #[test]
    fn window_older_than_the_text_is_incomplete() {
        let w = window(LOG, "2026-12-11 09:00:00", "all");
        assert_eq!(w.lines, 6);
        assert!(!w.complete);
        assert_eq!(w.first.as_deref(), Some("2026-12-11 09:59:59.900"));
    }

    #[test]
    fn window_after_the_last_line_is_empty() {
        let w = window(LOG, "2026-12-11 11:00:00", "all");
        assert_eq!(w.lines, 0);
        assert_eq!(w.text, "");
        assert!(w.complete);
    }

    #[test]
    fn read_since_stops_at_the_cutoff_chunk() {
        let dir = std::env::temp_dir().join(format!("ome-log-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("ome.log");
        // Two chunks' worth of lines an hour old, then one fresh line.
        let filler =
            "[2026-12-11 09:00:00.000] I [x] A | f:1 | ".to_string() + &"x".repeat(100) + "\n";
        let mut text = filler.repeat((2 * COPY_CHUNK as usize) / filler.len() + 1);
        text.push_str("[2026-12-11 10:00:00.000] I [x] A | f:1 | fresh\n");
        std::fs::write(&path, &text).unwrap();

        let got = read_since(path.to_str().unwrap(), "2026-12-11 09:30:00")
            .unwrap()
            .unwrap();
        // One chunk was enough, and it starts on a whole line.
        assert!(got.len() < COPY_CHUNK as usize);
        assert!(got.starts_with("[2026-12-11 09:00:00.000]"));
        let w = window(&got, "2026-12-11 09:30:00", "all");
        assert_eq!(w.lines, 1);
        assert!(w.complete);

        // A cutoff before the file reads all of it, and says so.
        let all = read_since(path.to_str().unwrap(), "2026-12-11 08:00:00")
            .unwrap()
            .unwrap();
        assert_eq!(all, text);
        assert!(!window(&all, "2026-12-11 08:00:00", "all").complete);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn read_since_without_a_file_is_none() {
        assert!(read_since("/nonexistent/ome.log", "2026-12-11 09:00:00")
            .unwrap()
            .is_none());
    }
}
