import { apiFetch } from './auth.js';
import { closeModal, confirmModal, openModal } from '../shared/components.js';
import { esc, toast } from '../shared/utils.js';
import type { StreamKey } from './types.js';

const INGEST_HOST = location.hostname;

interface SrtConfig {
  ingestPassphrase: string | null;
  pbkeylen: number;
}

const maskToken = (tok: string): string => '••••••••' + tok.slice(-4);

let keys: StreamKey[] = [];
let srtConfig: SrtConfig | null = null;
let lastRendered = '';
let onChange: () => void = () => {};

export function getStreamKeys(): StreamKey[] {
  return keys;
}

export function setOnChange(fn: () => void): void {
  onChange = fn;
}

export async function loadKeys(): Promise<void> {
  const [res, srtRes] = await Promise.all([
    apiFetch('/api/stream-keys'),
    apiFetch('/api/stream-keys/srt-config'),
  ]);
  if (!res) return;
  keys = await res.json();
  // srtConfig supplies the passphrase appended to the SRT ingest URL below;
  // the encryption toggle itself lives in the Settings tab (gh #208).
  srtConfig = srtRes && srtRes.ok ? await srtRes.json().catch(() => null) : null;
  // The admin reloads everything every 15 s. Re-rendering unchanged keys
  // collapses an open section and re-masks revealed keys, so only redraw when
  // something actually changed.
  const snapshot = JSON.stringify([keys, srtConfig]);
  if (snapshot === lastRendered) return;
  lastRendered = snapshot;
  renderKeys();
}

function renderKeys(): void {
  const container = document.getElementById('keys-list');
  if (!container) return;
  if (!keys.length) {
    container.innerHTML = '<div class="empty">No stream keys yet.</div>';
    return;
  }

  const proto = location.protocol === 'https:' ? 'https' : 'http';

  // Build every ingest URL from a token so the masked variant (issue #204)
  // reuses the exact same shape — only the embedded key differs.
  const urlsFor = (tok: string): Record<string, string> => ({
    key: tok,
    srt: `srt://${INGEST_HOST}:9999?streamid=default/live/${tok}`,
    rtmp: `rtmp://${INGEST_HOST}:1935/live`,
    whip: `${proto}://${INGEST_HOST}/live/${tok}?direction=whip`,
  });

  container.innerHTML = keys
    .map((k) => {
      const full = urlsFor(k.key_token);
      const masked = urlsFor(maskToken(k.key_token));

      // SRT ingest encryption (opt-in): when a passphrase is set, the raw srt://
      // ingest URL (9999) must carry it. The passphrase is masked like the key —
      // revealed and copied in full via data-full.
      const pbk = srtConfig?.pbkeylen ?? 16;
      const ingestPass = srtConfig?.ingestPassphrase || '';
      if (ingestPass) {
        full.srt += `&passphrase=${ingestPass}&pbkeylen=${pbk}`;
        masked.srt += `&passphrase=${maskToken(ingestPass)}&pbkeylen=${pbk}`;
      }

      // Rendered masked; the copy handler and Reveal toggle read data-full.
      const row = (label: string, field: string): string => `
        <div class="url-row">
          <span class="url-label">${esc(label)}</span>
          <input readonly class="url-input url-input-dense" data-full="${esc(full[field])}" data-masked="${esc(masked[field])}" value="${esc(masked[field])}">
        </div>`;

      const blocked = !!k.blocked;
      return `
      <div class="key-card" data-revealed="false">
        <div class="key-card-header">
          <div class="key-card-name">${esc(k.name)}</div>
          ${blocked ? '<span class="badge badge-ended">Blocked</span>' : ''}
          ${k.room_names ? `<div class="key-card-rooms">Used in: ${esc(k.room_names)}</div>` : ''}
          ${blocked ? `<button class="btn btn-sm btn-primary" data-action="unblock-key" data-id="${esc(k.id)}" title="Re-allow ingest for this key after a stream kick">Allow ingest</button>` : ''}
          <button class="btn btn-sm" data-action="reveal-key">Reveal</button>
          <button class="btn btn-sm btn-danger" data-action="delete-key" data-id="${esc(k.id)}">Delete</button>
        </div>
        <div class="key-card-body">
          ${row('Stream Key', 'key')}
          <details class="url-group" open>
            <summary>Streaming URLs (ingest)</summary>
            ${row('SRT', 'srt')}
            ${row('RTMP', 'rtmp')}
            ${row('WHIP', 'whip')}
          </details>
        </div>
      </div>`;
    })
    .join('');
}

function openKeyModal(): void {
  (document.getElementById('key-name') as HTMLInputElement).value = '';
  openModal('key-modal');
}

async function saveKey(): Promise<void> {
  const name = (document.getElementById('key-name') as HTMLInputElement).value.trim();
  if (!name) {
    toast('Name required');
    return;
  }
  const res = await apiFetch('/api/stream-keys', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
  if (!res || !res.ok) {
    toast('Failed to create key');
    return;
  }
  closeModal('key-modal');
  toast('Stream key created');
  onChange();
}

async function unblockKey(id: string): Promise<void> {
  const res = await apiFetch(`/api/stream-keys/${id}/unblock`, { method: 'POST' });
  if (res && res.ok) {
    toast('Ingest re-enabled');
    onChange();
  } else {
    toast('Failed to re-enable ingest');
  }
}

async function deleteKey(id: string): Promise<void> {
  if (
    !(await confirmModal({
      title: 'Delete Stream Key',
      message: 'Any encoder using this key will stop being able to ingest.',
      confirmLabel: 'Delete',
      danger: true,
    }))
  )
    return;
  const res = await apiFetch(`/api/stream-keys/${id}`, { method: 'DELETE' });
  if (res && res.ok) {
    toast('Key deleted');
    onChange();
  } else {
    toast('Delete failed');
  }
}

export function initStreamKeys(): void {
  document.getElementById('new-key-btn')?.addEventListener('click', openKeyModal);
  document
    .getElementById('key-modal-close')
    ?.addEventListener('click', () => closeModal('key-modal'));
  document
    .getElementById('key-modal-cancel')
    ?.addEventListener('click', () => closeModal('key-modal'));
  document.getElementById('key-modal-save')?.addEventListener('click', saveKey);
}

export function handleKeyAction(action: string, target: HTMLElement): void {
  if (action === 'delete-key') {
    const id = target.getAttribute('data-id') || '';
    void deleteKey(id);
    return;
  }
  if (action === 'unblock-key') {
    const id = target.getAttribute('data-id') || '';
    void unblockKey(id);
    return;
  }
  if (action === 'reveal-key') {
    // Toggle every masked field in this card (issue #204). Copy still yields
    // the full value regardless — the copy handler prefers data-full.
    const card = target.closest('.key-card') as HTMLElement | null;
    if (!card) return;
    const reveal = card.dataset.revealed !== 'true';
    card.dataset.revealed = String(reveal);
    card.querySelectorAll<HTMLInputElement>('input.url-input').forEach((inp) => {
      inp.value = (reveal ? inp.dataset.full : inp.dataset.masked) || '';
    });
    target.textContent = reveal ? 'Hide' : 'Reveal';
  }
}
