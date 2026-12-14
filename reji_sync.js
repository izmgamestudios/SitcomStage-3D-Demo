/**
 * Cross-Device Broadcast Reji (Director's Control Room) Sync Bridge v2
 * - Instant 0ms Same-Device Desktop/Mobile Tab sync via BroadcastChannel API.
 * - Hardened Cross-Device Phone/Tablet/Desktop sync via PeerJS WebRTC DataChannel (MIT)
 *   with public STUN ICE servers, automatic reconnect, room persistence, and invite link helpers.
 */

const CHANNEL_NAME = 'sitcomstage_reji_bus_v2';
const PEER_PREFIX = 'sitcomstage3d-reji-v2-';
const STORAGE_ROOM_KEY = 'sitcomstage3d_room_code';

const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ],
};

export function sanitizeRoomCode(raw) {
  const clean = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 18);
  return clean;
}

export function randomRoomCode() {
  const num = 1000 + Math.floor(Math.random() * 9000);
  return `SITCOM-${num}`;
}

function getInitialRoomCode() {
  try {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = sanitizeRoomCode(params.get('room'));
    if (fromUrl) {
      sessionStorage.setItem(STORAGE_ROOM_KEY, fromUrl);
      return fromUrl;
    }
    const saved = sanitizeRoomCode(sessionStorage.getItem(STORAGE_ROOM_KEY));
    if (saved) return saved;
  } catch {
    // Ignore storage/URL access errors
  }
  const fresh = randomRoomCode();
  try { sessionStorage.setItem(STORAGE_ROOM_KEY, fresh); } catch {}
  return fresh;
}

let cachedPeerCtor = null;
async function loadPeerConstructor() {
  if (cachedPeerCtor) return cachedPeerCtor;
  const mod = await import('https://esm.sh/peerjs@1.5.4');
  cachedPeerCtor = mod.Peer || mod.default;
  return cachedPeerCtor;
}

export class RejiSyncHost {
  constructor({ onCommand, onStatus, onConnectionCount }) {
    this.onCommand = onCommand || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onConnectionCount = onConnectionCount || (() => {});
    this.roomCode = getInitialRoomCode();
    this.bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL_NAME) : null;
    this.peer = null;
    this.conns = new Set();
    this.peerReady = false;
    this.connecting = false;
    this.lastTelemetry = null;
    this.localRejiSeen = false;

    if (this.bc) {
      this.bc.onmessage = (ev) => {
        const msg = ev.data;
        if (!msg) return;
        if (msg.type === 'REJI_CMD') {
          this.onCommand(msg.cmd, msg.payload);
        } else if (msg.type === 'REJI_HELLO' || msg.type === 'REJI_JOIN') {
          this.localRejiSeen = true;
          this.onStatus(`Room ${this.roomCode} · Local Reji Connected`);
          this._notifyCount();
          if (this.lastTelemetry) this.broadcastTelemetry(this.lastTelemetry);
        }
      };
    }
  }

  _notifyCount() {
    const count = this.conns.size + (this.localRejiSeen ? 1 : 0);
    this.onConnectionCount(count, this.roomCode);
  }

  getBasePrefix() {
    const u = new URL(window.location.href);
    const path = u.pathname.replace(/index\.html$/i, '').replace(/reji\.html$/i, '');
    const normalized = path.endsWith('/') ? path : `${path}/`;
    return `${u.origin}${normalized}`;
  }

  getRejiUrl() {
    return `${this.getBasePrefix()}reji.html?room=${encodeURIComponent(this.roomCode)}`;
  }

  getStudioUrl() {
    return `${this.getBasePrefix()}index.html?room=${encodeURIComponent(this.roomCode)}`;
  }

  async setRoomCode(newCode) {
    const clean = sanitizeRoomCode(newCode) || randomRoomCode();
    if (clean === this.roomCode && this.peerReady) return this.roomCode;
    this.roomCode = clean;
    try { sessionStorage.setItem(STORAGE_ROOM_KEY, clean); } catch {}

    // Reset existing PeerJS connection cleanly before re-opening new room
    for (const c of this.conns) {
      try { c.close(); } catch {}
    }
    this.conns.clear();
    if (this.peer) {
      try { this.peer.destroy(); } catch {}
      this.peer = null;
    }
    this.peerReady = false;
    this.connecting = false;
    this._notifyCount();
    return this.enableRemoteWebRTC();
  }

  async regenerateRoom() {
    return this.setRoomCode(randomRoomCode());
  }

  async enableRemoteWebRTC() {
    if (this.peerReady || this.connecting) return this.roomCode;
    this.connecting = true;
    this.onStatus(`Opening Room ${this.roomCode}…`);
    try {
      const Peer = await loadPeerConstructor();
      const peerId = `${PEER_PREFIX}${this.roomCode}`;
      this.peer = new Peer(peerId, { config: ICE_CONFIG, debug: 0 });

      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        const timer = setTimeout(() => {
          this.onStatus(`Local Bus Active · Room ${this.roomCode} (WebRTC retrying…)`);
          finish();
        }, 7000);

        this.peer.on('open', () => {
          clearTimeout(timer);
          this.peerReady = true;
          this.onStatus(`LIVE Room: ${this.roomCode} — Ready for Phone & Desktop`);
          this._notifyCount();
          finish();
        });

        this.peer.on('error', (err) => {
          clearTimeout(timer);
          if (err.type === 'unavailable-id') {
            // Room ID already in use on signaling server — switch to a fresh room automatically
            const fresh = randomRoomCode();
            this.roomCode = fresh;
            try { sessionStorage.setItem(STORAGE_ROOM_KEY, fresh); } catch {}
            this.onStatus(`Room ID busy — switched to ${fresh}`);
            this.peerReady = false;
            this.connecting = false;
            try { this.peer.destroy(); } catch {}
            this.peer = null;
            finish();
            setTimeout(() => this.enableRemoteWebRTC(), 350);
            return;
          }
          this.onStatus(`Local Bus Active (${err.type || err.message})`);
          finish();
        });

        this.peer.on('disconnected', () => {
          if (this.peer && !this.peer.destroyed) {
            this.onStatus(`Reconnecting Room ${this.roomCode}…`);
            try { this.peer.reconnect(); } catch {}
          }
        });
      });

      if (this.peer) {
        this.peer.on('connection', (conn) => {
          this.conns.add(conn);
          conn.on('open', () => {
            this.onStatus(`Connected: ${this.conns.size} remote device${this.conns.size > 1 ? 's' : ''} (${this.roomCode})`);
            this._notifyCount();
            if (this.lastTelemetry) {
              try { conn.send({ type: 'STUDIO_STATE', room: this.roomCode, state: this.lastTelemetry }); } catch {}
            }
          });
          conn.on('data', (msg) => {
            if (!msg) return;
            if (msg.type === 'REJI_CMD') {
              this.onCommand(msg.cmd, msg.payload);
            } else if (msg.type === 'REJI_PING') {
              try { conn.send({ type: 'REJI_PONG', ts: msg.ts, room: this.roomCode }); } catch {}
            } else if (msg.type === 'REJI_JOIN' && this.lastTelemetry) {
              try { conn.send({ type: 'STUDIO_STATE', room: this.roomCode, state: this.lastTelemetry }); } catch {}
            }
          });
          conn.on('close', () => {
            this.conns.delete(conn);
            this._notifyCount();
            this.onStatus(`LIVE Room: ${this.roomCode} (${this.conns.size} remote)`);
          });
          conn.on('error', () => {
            this.conns.delete(conn);
            this._notifyCount();
          });
        });
      }
    } catch (err) {
      this.onStatus(`Local Desktop Bus Active (${err.message})`);
    } finally {
      this.connecting = false;
    }
    return this.roomCode;
  }

  broadcastTelemetry(telemetry) {
    this.lastTelemetry = telemetry;
    const packet = { type: 'STUDIO_STATE', room: this.roomCode, state: telemetry };
    if (this.bc) {
      try { this.bc.postMessage(packet); } catch {}
    }
    for (const conn of this.conns) {
      if (conn.open) {
        try { conn.send(packet); } catch {}
      }
    }
  }
}

export class RejiSyncRemote {
  constructor({ roomCode, onTelemetry, onStatus, onConnectionState }) {
    this.roomCode = sanitizeRoomCode(roomCode);
    if (this.roomCode) {
      try { sessionStorage.setItem(STORAGE_ROOM_KEY, this.roomCode); } catch {}
    }
    this.onTelemetry = onTelemetry || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onConnectionState = onConnectionState || (() => {});
    this.bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL_NAME) : null;
    this.peer = null;
    this.conn = null;
    this.retryCount = 0;
    this.maxRetries = 5;
    this.retryTimer = null;
    this.localConnected = false;

    if (this.bc) {
      this.bc.onmessage = (ev) => {
        const msg = ev.data;
        if (msg && msg.type === 'STUDIO_STATE') {
          if (!this.localConnected) {
            this.localConnected = true;
            if (!this.roomCode && msg.room) this.roomCode = msg.room;
            this.onConnectionState('local', this.roomCode);
            this.onStatus(`CONNECTED (Same-Device Bus) · Room ${msg.room || this.roomCode}`);
          }
          this.onTelemetry(msg.state);
        }
      };
      this.bc.postMessage({ type: 'REJI_HELLO' });
    }
  }

  getStudioUrl() {
    const u = new URL(window.location.href);
    const path = u.pathname.replace(/reji\.html$/i, '').replace(/index\.html$/i, '');
    const normalized = path.endsWith('/') ? path : `${path}/`;
    const q = this.roomCode ? `?room=${encodeURIComponent(this.roomCode)}` : '';
    return `${u.origin}${normalized}index.html${q}`;
  }

  async connect(roomCode, isRetry = false) {
    clearTimeout(this.retryTimer);
    if (roomCode !== undefined) {
      this.roomCode = sanitizeRoomCode(roomCode);
      this.retryCount = 0;
    }
    if (!this.roomCode) {
      this.onStatus('Local Bus Ready — enter Room ID (e.g. SITCOM-1234) for Phone-to-Desktop');
      this.onConnectionState(this.localConnected ? 'local' : 'idle', '');
      return;
    }
    try { sessionStorage.setItem(STORAGE_ROOM_KEY, this.roomCode); } catch {}

    this.onConnectionState('connecting', this.roomCode);
    this.onStatus(isRetry
      ? `Retrying Room ${this.roomCode} (${this.retryCount}/${this.maxRetries})…`
      : `Connecting to Studio Room ${this.roomCode}…`
    );

    try {
      const Peer = await loadPeerConstructor();
      if (this.peer) {
        try { this.peer.destroy(); } catch {}
        this.peer = null;
      }
      this.peer = new Peer(undefined, { config: ICE_CONFIG, debug: 0 });

      this.peer.on('open', () => {
        const targetId = `${PEER_PREFIX}${this.roomCode}`;
        this.conn = this.peer.connect(targetId, { reliable: true });

        const openTimeout = setTimeout(() => {
          if (!this.conn || !this.conn.open) {
            this._scheduleRetry('Waiting for Studio host…');
          }
        }, 6500);

        this.conn.on('open', () => {
          clearTimeout(openTimeout);
          this.retryCount = 0;
          this.onConnectionState('webrtc', this.roomCode);
          this.onStatus(`CONNECTED LIVE (WebRTC) · ${this.roomCode}`);
          try { this.conn.send({ type: 'REJI_JOIN' }); } catch {}
        });

        this.conn.on('data', (msg) => {
          if (msg && msg.type === 'STUDIO_STATE') {
            this.onTelemetry(msg.state);
          }
        });

        this.conn.on('close', () => {
          clearTimeout(openTimeout);
          this.onConnectionState(this.localConnected ? 'local' : 'disconnected', this.roomCode);
          this._scheduleRetry(`Disconnected from ${this.roomCode}`);
        });

        this.conn.on('error', (err) => {
          clearTimeout(openTimeout);
          this._scheduleRetry(`Link note: ${err.message || err.type}`);
        });
      });

      this.peer.on('error', (err) => {
        if (err.type === 'peer-unavailable') {
          this._scheduleRetry(`Studio Room ${this.roomCode} not open yet`);
        } else {
          this.onStatus(`WebRTC note (${err.type || err.message}) — Local bus still active.`);
          this.onConnectionState(this.localConnected ? 'local' : 'error', this.roomCode);
        }
      });
    } catch (err) {
      this.onStatus(`Local bus active (${err.message})`);
      this.onConnectionState(this.localConnected ? 'local' : 'error', this.roomCode);
    }
  }

  _scheduleRetry(reason) {
    if (this.localConnected) {
      this.onStatus(`CONNECTED (Local Bus) · ${this.roomCode}`);
      this.onConnectionState('local', this.roomCode);
      return;
    }
    if (this.retryCount < this.maxRetries) {
      this.retryCount++;
      this.onStatus(`${reason} — auto-retrying (${this.retryCount}/${this.maxRetries})…`);
      this.retryTimer = setTimeout(() => this.connect(undefined, true), 2200);
    } else {
      this.onStatus(`${reason}. Verify Studio is open on ${this.roomCode} & tap Connect.`);
      this.onConnectionState('error', this.roomCode);
    }
  }

  send(cmd, payload = {}) {
    const packet = { type: 'REJI_CMD', cmd, payload };
    if (this.bc) {
      try { this.bc.postMessage(packet); } catch {}
    }
    if (this.conn && this.conn.open) {
      try { this.conn.send(packet); } catch {}
    }
  }
}
