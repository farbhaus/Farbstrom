import { apiFetch, fetchPreviewToken } from './auth.js';
import { closeModal, confirmModal, openModal } from '../shared/components.js';
import {
  esc,
  fmtBytesPerSecAsBits,
  fmtBitsPerSec,
  fmtBytes,
  fmtDuration,
  fmtSourceIp,
  fmtUptime,
  pctClass,
  toast,
} from '../shared/utils.js';
import { FALLBACK_PLAYLIST, unplayableViaWebrtc } from '../shared/codecs.js';
import type {
  MetricsResponse,
  OmeData,
  OmeLogCopyResponse,
  OmeLogLine,
  OmeLogsResponse,
  OmeTrack,
} from './types.js';

let metricsData: MetricsResponse | null = null;
let omeData: OmeData | null = null;
let dashTickerId: ReturnType<typeof setInterval> | null = null;
let previewPlayer: OvenPlayerInstance | null = null;

let getActiveTab: () => string = () => '';
let onStreamKicked: () => void = () => {};

export function configureDashboard(opts: {
  getActiveTab: () => string;
  onStreamKicked: () => void;
}): void {
  getActiveTab = opts.getActiveTab;
  onStreamKicked = opts.onStreamKicked;
}

export async function loadDashboard(): Promise<void> {
  const res = await apiFetch('/api/admin/metrics');
  if (!res || !res.ok) return;
  metricsData = await res.json();
  renderDashboard();
}

export async function loadOme(): Promise<void> {
  const res = await apiFetch('/api/ome/status');
  if (!res) return;
  omeData = await res.json();
  if (getActiveTab() === 'ome') renderOme();
}

export function startDashboardTicker(): void {
  if (dashTickerId) return;
  let tick = 0;
  dashTickerId = setInterval(() => {
    if (getActiveTab() !== 'ome') return;
    void loadDashboard();
    // Refresh OME stream list every 3rd tick (~4.5s) — heavier query.
    if (tick % 3 === 0) {
      void loadOme();
      if (omeLogsOpen()) void loadOmeLogs();
    }
    tick++;
  }, 1500);
}

export function stopDashboardTicker(): void {
  if (dashTickerId) {
    clearInterval(dashTickerId);
    dashTickerId = null;
  }
}

function setText(id: string, text: string): void {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function renderDashboard(): void {
  if (!metricsData) return;
  const { cpu, memory, network, loadavg, uptime_secs } = metricsData;

  // CPU
  const cpuPct = cpu.percent || 0;
  setText('stat-cpu-value', cpuPct.toFixed(1) + '%');
  const cpuBar = document.getElementById('stat-cpu-bar') as HTMLElement | null;
  if (cpuBar) {
    cpuBar.style.width = Math.min(100, cpuPct) + '%';
    cpuBar.className = 'stat-bar-fill ' + pctClass(cpuPct);
  }
  const coresEl = document.getElementById('stat-cpu-cores');
  if (coresEl) {
    const cores = cpu.cores || [];
    coresEl.innerHTML = cores
      .map(
        (p, i) => `
        <div class="cpu-core">
          <div class="cpu-core-label"><span>${i}</span><span>${p.toFixed(0)}%</span></div>
          <div class="stat-bar stat-bar-tight"><div class="stat-bar-fill ${pctClass(p)}" style="width:${Math.min(100, p)}%"></div></div>
        </div>`,
      )
      .join('');
  }

  // Memory
  const memPct = memory.percent || 0;
  setText('stat-mem-value', memPct.toFixed(1) + '%');
  setText(
    'stat-mem-sub',
    `${fmtBytes(memory.used_bytes)} used · ${fmtBytes(memory.cached_bytes)} cache · ${fmtBytes(memory.total_bytes)} total`,
  );
  const total = memory.total_bytes || 1;
  const setSeg = (id: string, bytes: number) => {
    const el = document.getElementById(id);
    if (el) (el as HTMLElement).style.width = ((bytes / total) * 100).toFixed(2) + '%';
  };
  setSeg('stat-mem-seg-used', memory.used_bytes);
  setSeg('stat-mem-seg-buffers', memory.buffers_bytes);
  setSeg('stat-mem-seg-cached', memory.cached_bytes);

  // Network
  setText('stat-net-iface', network.interface || '');
  setText('stat-net-rx', fmtBytesPerSecAsBits(network.rx_bps));
  setText('stat-net-tx', fmtBytesPerSecAsBits(network.tx_bps));

  // Load avg + uptime
  if (loadavg && loadavg.length === 3) {
    setText(
      'stat-load-value',
      `${loadavg[0].toFixed(2)} / ${loadavg[1].toFixed(2)} / ${loadavg[2].toFixed(2)}`,
    );
  }
  setText('dash-uptime', uptime_secs ? fmtDuration(uptime_secs) : '');
}

// Codecs that reach OME but not every viewer. AV1 is the only one worth
// flagging here: Safari has no software decoder for it (M3-or-later hardware
// only), so it plays fine for the operator and black for most of the room.
//
// H.265 deliberately isn't flagged. It plays in Chrome and Safari, which is the
// normal case for this product, so warning on every H.265 ingest was crying
// wolf — and the viewer now pre-flights codec support per browser and says so
// itself (`findUnplayableCodec` in frontend/viewer/player.ts), which is both
// more accurate and shown to the person actually affected.
function browserCodecWarning(codec: string): string {
  const c = codec.toLowerCase();
  if (c.includes('av1')) {
    return 'AV1 ingest — Safari needs M3-or-later hardware to decode this; most Macs will show no video.';
  }
  return '';
}

// OME's codec names, as the fourcc the shared support checks understand.
const OME_CODEC_FOURCC: Readonly<Record<string, string>> = { H264: 'avc1', H265: 'hvc1', AV1: 'av01', VP8: 'vp08' };

// A stream carrying a second video track has an H.264 fallback (OME's
// `fallback` playlist, ome/origin_conf/Server.xml). Preview that instead when
// this browser's WebRTC can't take the main picture's codec — the dashboard
// preview is WebRTC first, and Firefox has no H.265 there.
function previewNeedsFallback(videoTracks: readonly OmeTrack[]): boolean {
  if (videoTracks.length < 2) return false;
  const fourcc = OME_CODEC_FOURCC[videoTracks[0]?.video?.codec ?? ''];
  return !!fourcc && unplayableViaWebrtc([fourcc]) !== null;
}

function renderOme(): void {
  const container = document.getElementById('ome-list');
  if (!container) return;

  if (!omeData) {
    container.innerHTML = '<div class="empty">Loading…</div>';
    return;
  }
  if (omeData.error) {
    container.innerHTML = `<div class="empty">OME unavailable — ${esc(omeData.error)}</div>`;
    return;
  }

  const { streams } = omeData;

  if (!streams.length) {
    container.innerHTML = '<div class="empty">No streams currently live.</div>';
    return;
  }

  container.innerHTML = streams
    .map((s) => {
      const input = s.detail?.input || {};
      const tracks = input.tracks || [];
      // Every video track, in OME's order: the first is the main picture, a
      // second one the H.264 fallback an encoder sent beside it.
      const vTracks = tracks.filter((t) => t.type === 'Video');
      const aTrack = tracks.find((t) => t.type === 'Audio');
      const v = vTracks[0]?.video;
      const fb = vTracks[1]?.video;
      const a = aTrack?.audio;

      const describe = (t: NonNullable<OmeTrack['video']>): string =>
        `${t.codec} · ${t.width}×${t.height} · ${Math.round(t.framerate)}fps · ${fmtBitsPerSec(t.bitrateLatest)}`;
      const videoStr = v ? describe(v) : '—';
      const fallbackPreview = previewNeedsFallback(vTracks);
      // Farbstrom passes video through untouched, so the ingest codec is what
      // every viewer's browser has to decode. Two of them can't be relied on:
      // Safari ships no AV1 software decoder (needs M3-or-later hardware), and
      // HEVC decoding is hardware-gated nearly everywhere. Flag it here so an
      // operator finds out before the room does. (The viewer detects the same
      // condition on its own for LL-HLS and says so instead of showing black.)
      const codecWarning = v ? browserCodecWarning(v.codec) : '';
      const audioStr = a
        ? `${a.codec} · ${Math.round(a.samplerate / 1000)}kHz · ${a.channel}ch · ${fmtBitsPerSec(a.bitrateLatest)}`
        : '—';

      const sourceType = input.sourceType || '?';
      const sourceIp = fmtSourceIp(input.sourceUrl);
      const uptime = input.createdTime ? fmtUptime(input.createdTime) : '';
      const meta = [uptime ? `Live ${uptime}` : '', sourceIp ? `from ${esc(sourceIp)}` : '']
        .filter(Boolean)
        .join(' · ');

      const displayName = s.key_name || (s.name.length > 16 ? s.name.slice(0, 16) + '…' : s.name);

      return `
      <div class="stream-card">
        <div class="stream-card-header">
          <div class="stream-live-dot"></div>
          <div class="stream-card-info">
            <div class="stream-card-name">${esc(displayName)}</div>
            <div class="stream-card-room">${
              s.room_name
                ? `Room: ${esc(s.room_name)}`
                : '<span style="color:var(--faint)">No room assigned</span>'
            }</div>
          </div>
          <span class="badge badge-source">${esc(sourceType)}</span>
          <button class="btn btn-sm" data-action="preview-stream" data-name="${esc(s.name)}" data-label="${esc(s.key_name || s.room_name || displayName)}"${fallbackPreview ? ' data-fallback="1" title="Previews the H.264 fallback: this browser can\'t play the main picture"' : ''}>Preview</button>
          <button class="btn btn-sm btn-danger" data-action="kick-stream" data-name="${esc(s.name)}" data-label="${esc(s.key_name || s.room_name || displayName)}">Kick</button>
        </div>
        <div class="stream-card-body">
          <div class="stream-stat"><span class="stat-label">Video</span><span>${videoStr}</span></div>
          ${fb ? `<div class="stream-stat"><span class="stat-label">Fallback</span><span>${describe(fb)}</span></div>` : ''}
          <div class="stream-stat"><span class="stat-label">Audio</span><span>${audioStr}</span></div>
        </div>
        ${codecWarning ? `<div class="stream-meta" style="color:var(--danger)">${esc(codecWarning)}</div>` : ''}
        ${meta ? `<div class="stream-meta">${meta}</div>` : ''}
      </div>`;
    })
    .join('');
}

// Live-stream preview lightbox (issue #204). `name` is the OME stream name —
// the key's playback id, which OME publishes under — and `label` the
// human-friendly key/room name for the title. Playback is admission-gated, so
// both sources carry a preview token. WebRTC first with an LLHLS fallback so
// it plays regardless of the room's mode.
async function openStreamPreview(name: string, label: string, fallback: boolean): Promise<void> {
  const host = location.host;
  const proto = location.protocol === 'https:' ? 'https' : 'http';
  const wsproto = location.protocol === 'https:' ? 'wss' : 'ws';
  const token = await fetchPreviewToken();
  if (!token) {
    toast('Could not start the preview');
    return;
  }
  const apt = `apt=${encodeURIComponent(token)}`;
  closeStreamPreview();
  openModal('stream-preview-modal');
  const titleEl = document.getElementById('stream-preview-title');
  if (titleEl) titleEl.textContent = label ? `Stream Preview — ${label}` : 'Stream Preview';
  previewPlayer = OvenPlayer.create('stream-preview-player', {
    autoStart: true,
    autoFallback: true,
    mute: true,
    sources: fallback
      ? [
          { type: 'webrtc', file: `${wsproto}://${host}/live/${name}/${FALLBACK_PLAYLIST}?${apt}` },
          { type: 'll-hls', file: `${proto}://${host}/live/${name}/${FALLBACK_PLAYLIST}.m3u8?${apt}` },
        ]
      : [
          { type: 'webrtc', file: `${wsproto}://${host}/live/${name}?${apt}` },
          { type: 'll-hls', file: `${proto}://${host}/live/${name}/llhls.m3u8?${apt}` },
        ],
    webrtcConfig: { timeoutMaxRetry: 3, connectionTimeout: 8000 },
    hlsConfig: { liveSyncDuration: 1, liveMaxLatencyDuration: 2, maxLiveSyncPlaybackRate: 1 },
  });
}

function closeStreamPreview(): void {
  if (previewPlayer) {
    try {
      previewPlayer.remove();
    } catch {
      /* player already torn down */
    }
    previewPlayer = null;
  }
  const container = document.getElementById('stream-preview-player');
  if (container) container.innerHTML = '';
  closeModal('stream-preview-modal');
}

async function kickStream(name: string, label: string): Promise<void> {
  if (
    !(await confirmModal({
      title: 'Kick Stream',
      message: `Kick stream "${label || name}"?\nThis disconnects the encoder and blocks the key from reconnecting. Re-enable it later with "Allow ingest" in the Streamkeys tab.`,
      confirmLabel: 'Kick',
      danger: true,
    }))
  )
    return;
  const res = await apiFetch(`/api/ome/streams/${encodeURIComponent(name)}`, { method: 'DELETE' });
  if (res && res.ok) {
    toast('Stream kicked');
    void loadOme();
    onStreamKicked();
  } else {
    toast('Kick failed');
  }
}

export function renderOmeIfReady(): void {
  if (omeData) renderOme();
}

// ---- OME log tail (gh #261) ----

const LOGS_PREF_KEY = 'admin_ome_logs';
type LogsPref = { open: boolean; level: string };

function readLogsPref(): LogsPref {
  try {
    const p = JSON.parse(localStorage.getItem(LOGS_PREF_KEY) || '{}') as Partial<LogsPref>;
    return { open: p.open === true, level: typeof p.level === 'string' ? p.level : 'all' };
  } catch {
    return { open: false, level: 'all' };
  }
}

function saveLogsPref(): void {
  const pref: LogsPref = { open: omeLogsOpen(), level: logsLevel() };
  try {
    localStorage.setItem(LOGS_PREF_KEY, JSON.stringify(pref));
  } catch {
    // Storage blocked — the panel just forgets its state next visit.
  }
}

function omeLogsOpen(): boolean {
  return (document.getElementById('ome-logs') as HTMLDetailsElement | null)?.open === true;
}

function logsLevel(): string {
  return (document.getElementById('ome-logs-level') as HTMLSelectElement | null)?.value || 'all';
}

export async function loadOmeLogs(): Promise<void> {
  let res: Response | null;
  try {
    res = await apiFetch(`/api/admin/ome-logs?level=${encodeURIComponent(logsLevel())}`);
  } catch {
    logsMessage('Could not load OME logs');
    return;
  }
  if (!res) return; // 401: apiFetch is already signing out.
  // A backend without this route answers with the SPA fallback — HTML under a
  // 200 — so `ok` alone is not enough; the parse has to be allowed to fail.
  let data: OmeLogsResponse | null = null;
  if (res.ok) {
    try {
      data = (await res.json()) as OmeLogsResponse;
    } catch {
      data = null;
    }
  }
  if (!data) {
    logsMessage('Could not load OME logs');
    return;
  }
  renderOmeLogs(data);
}

function logsMessage(text: string): void {
  const empty = document.createElement('div');
  empty.className = 'empty';
  empty.textContent = text;
  document.getElementById('ome-logs-body')?.replaceChildren(empty);
}

function span(cls: string, text: string): HTMLSpanElement {
  const s = document.createElement('span');
  s.className = cls;
  s.textContent = text;
  return s;
}

function logRow(l: OmeLogLine): HTMLDivElement {
  const row = document.createElement('div');
  // An unparsed line continues the entry above it (OME's HTTP dumps, mostly).
  row.className = l.level ? `log-line lvl-${l.level}` : 'log-line log-cont';
  // textContent throughout: lines carry client-supplied stream names and IPs.
  if (l.ts) row.append(span('log-ts', l.ts), ' ');
  if (l.level) row.append(span(`log-lvl lvl-${l.level}`, l.level), ' ');
  if (l.tag) row.append(span('log-tag', l.tag), ' ');
  row.append(l.msg);
  return row;
}

function renderOmeLogs(data: OmeLogsResponse): void {
  const body = document.getElementById('ome-logs-body');
  if (!body) return;
  // Follow the tail only if the admin hasn't scrolled up to read something.
  const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 8;

  if (!data.available || data.lines.length === 0) {
    logsMessage(data.available ? 'No matching log lines' : 'No OME log file');
    return;
  }
  body.replaceChildren(...data.lines.map(logRow));
  if (atBottom) body.scrollTop = body.scrollHeight;
}

// A failure the admin is told about in plain words; anything else is a
// clipboard refusal.
class CopyRefused extends Error {}

/// Copy the chosen span of the log to the clipboard. The text is fetched after
/// the click, so it is handed to the clipboard as a promise: Safari refuses a
/// clipboard write that starts after an await outlasts the click's user
/// activation, and a ClipboardItem built inside the click keeps it.
async function copyOmeLogs(btn: HTMLButtonElement): Promise<void> {
  const select = document.getElementById('ome-logs-span') as HTMLSelectElement | null;
  const minutes = select?.value || '5';
  const span = select?.selectedOptions[0]?.textContent?.toLowerCase() || 'span';
  let result: OmeLogCopyResponse | null = null;

  const fetchText = async (): Promise<string> => {
    const res = await apiFetch(
      `/api/admin/ome-logs/copy?minutes=${encodeURIComponent(minutes)}&level=${encodeURIComponent(logsLevel())}`,
    );
    if (!res) throw new CopyRefused(''); // 401: apiFetch is already signing out.
    const data = res.ok ? ((await res.json().catch(() => null)) as OmeLogCopyResponse | null) : null;
    if (!data) throw new CopyRefused('Could not load OME logs');
    if (!data.available) throw new CopyRefused('No OME log file');
    if (data.lines === 0) throw new CopyRefused(`No log lines in the ${span}`);
    result = data;
    return data.text;
  };

  btn.disabled = true;
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      const blob = fetchText().then((t) => new Blob([t], { type: 'text/plain' }));
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
    } else {
      await navigator.clipboard.writeText(await fetchText());
    }
  } catch (e) {
    if (e instanceof CopyRefused) {
      if (e.message) toast(e.message);
    } else {
      toast('Could not copy the logs');
    }
    return;
  } finally {
    btn.disabled = false;
  }
  const r = result as OmeLogCopyResponse | null;
  if (!r) return;
  const n = `${r.lines} ${r.lines === 1 ? 'line' : 'lines'}`;
  toast(r.complete || !r.first ? `Copied ${n}` : `Copied ${n}, from ${r.first} UTC`);
}

function initOmeLogs(): void {
  const details = document.getElementById('ome-logs') as HTMLDetailsElement | null;
  const level = document.getElementById('ome-logs-level') as HTMLSelectElement | null;
  if (!details || !level) return;

  const pref = readLogsPref();
  if ([...level.options].some((o) => o.value === pref.level)) level.value = pref.level;
  details.open = pref.open;

  details.addEventListener('toggle', () => {
    saveLogsPref();
    if (details.open) void loadOmeLogs();
  });
  level.addEventListener('change', () => {
    saveLogsPref();
    // A new filter is a new view: jump to its newest line.
    const body = document.getElementById('ome-logs-body');
    if (body) body.scrollTop = body.scrollHeight;
    void loadOmeLogs();
  });
  document.getElementById('ome-logs-refresh')?.addEventListener('click', () => void loadOmeLogs());
  const copyBtn = document.getElementById('ome-logs-copy') as HTMLButtonElement | null;
  copyBtn?.addEventListener('click', () => void copyOmeLogs(copyBtn));
}

export function initDashboard(): void {
  document.getElementById('ome-refresh-btn')?.addEventListener('click', () => void loadOme());
  initOmeLogs();
  document
    .getElementById('stream-preview-close')
    ?.addEventListener('click', closeStreamPreview);
  document
    .getElementById('stream-preview-dismiss')
    ?.addEventListener('click', closeStreamPreview);
}

export function handleDashboardAction(action: string, target: HTMLElement): void {
  const name = target.getAttribute('data-name') || '';
  const label = target.getAttribute('data-label') || '';
  if (action === 'kick-stream') {
    void kickStream(name, label);
  } else if (action === 'preview-stream') {
    void openStreamPreview(name, label, target.getAttribute('data-fallback') === '1');
  }
}
