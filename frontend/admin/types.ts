// Shapes returned by the Rust backend. Kept in sync by hand with the
// route handlers in backend/src/routes/. snake_case fields come straight
// from the SQLite `row_to_json` helper; camelCase fields are explicit
// JSON objects assembled in the route handler.

export type RoomStatus = 'live' | 'idle' | 'ended' | 'scheduled';
export type DeliveryMode = 'webrtc' | 'llhls' | 'srt';

export interface Room {
  id: string;
  slug: string;
  name: string;
  status: RoomStatus;
  delivery_mode: DeliveryMode;
  waiting_room: boolean | number;
  noise_reduction: boolean | number;
  echo_cancellation: boolean | number;
  push_to_talk: boolean | number;
  starts_at: string | null;
  expires_at: string | null;
  // 1 when the room has a password (SQLite boolean). The hash itself never
  // leaves the server.
  has_password: number;
  presenter_key: string;
  stream_key_id: string | null;
  stream_key_name: string | null;
}

export interface StreamKey {
  id: string;
  name: string;
  /** The ingest credential — encoders only, never handed to a viewer. */
  key_token: string;
  /** The name OME publishes this key's stream under. */
  playback_id: string;
  blocked?: boolean | number;
  room_names?: string;
}

export interface Participant {
  id: string;
  name: string;
  role?: string;
}

export interface AssignedRoom {
  id: string;
  name?: string;
  slug?: string;
}

export interface FileEntry {
  id: string;
  name: string;
  mime: string;
  size: number;
  createdAt: string;
  assignedRooms?: AssignedRoom[];
}

export interface StorageBucket {
  prefix: string;
  count: number;
  bytes: number;
}

export interface StorageStats {
  totalBytes: number;
  totalCount: number;
  byMime?: StorageBucket[];
}

export interface BrandingResponse {
  hasLogo: boolean;
  hasBg: boolean;
  hasFavicon: boolean;
  siteName?: string;
  colors?: Record<string, string>;
}

export interface MetricsResponse {
  cpu: { percent: number; cores?: number[] };
  memory: {
    percent: number;
    total_bytes: number;
    used_bytes: number;
    buffers_bytes: number;
    cached_bytes: number;
  };
  network: { interface: string; rx_bps: number; tx_bps: number };
  loadavg?: [number, number, number];
  uptime_secs?: number;
}

export interface OmeTrack {
  type: 'Video' | 'Audio';
  video?: { codec: string; width: number; height: number; framerate: number; bitrateLatest: number };
  audio?: { codec: string; samplerate: number; channel: number; bitrateLatest: number };
}

export interface OmeStreamInput {
  tracks?: OmeTrack[];
  sourceType?: string;
  sourceUrl?: string;
  createdTime?: string;
}

export interface OmeStream {
  name: string;
  key_name?: string;
  room_name?: string;
  detail?: { input?: OmeStreamInput };
}

export interface OmeData {
  error?: string;
  streams: OmeStream[];
}

export interface EnterRoomResponse {
  participantId: string;
  token: string;
  slug: string;
  deliveryMode: DeliveryMode;
  playbackId?: string | null;
}

export type TabId = 'rooms' | 'keys' | 'files' | 'ome' | 'branding' | 'settings';

export interface PasskeyInfo {
  id: string;
  label: string;
  created_at: string;
  last_used_at: string | null;
}

export interface SettingsStatus {
  passwordIsCustom: boolean;
  totpEnabled: boolean;
  passkeys: PasskeyInfo[];
}

export interface AuthMethods {
  totpEnabled: boolean;
  passkeyEnabled: boolean;
}

/** `GET /api/admin/ome-logs` (gh #261). `ts` is OME's own display string. */
export interface OmeLogLine {
  ts: string | null;
  level: 'D' | 'I' | 'W' | 'E' | 'C' | null;
  tag: string | null;
  msg: string;
}

export interface OmeLogsResponse {
  /** False when the log file is absent, e.g. a backend run outside the container. */
  available: boolean;
  lines: OmeLogLine[];
}

/** `GET /api/admin/ome-logs/copy?minutes=&level=`: the span as raw log text. */
export interface OmeLogCopyResponse {
  available: boolean;
  text: string;
  lines: number;
  /** OME timestamp of the first line copied. */
  first: string | null;
  /** False when the log does not reach back to the start of the span. */
  complete: boolean;
}
