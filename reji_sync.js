/**
 * Cross-Device Broadcast Reji (Director's Control Room) Sync Bridge
 * - Instant 0ms Same-Device Desktop Multi-Window sync via BroadcastChannel API.
 * - Cross-Device Phone/Tablet/Desktop Internet sync via open-source PeerJS WebRTC DataChannel (MIT).
 * Zero backend server needed — works natively on static GitHub Pages!
 */

const CHANNEL_NAME = 'sitcomstage_reji_bus_v1';
const PEER_PREFIX = 'sitcomstage3d-reji-';

function randomRoomCode() {
  const num = 1000 + Math.floor(Math.random() * 9000);
  return `SITCOM-${num}`;
}

export class RejiSyncHost {
  constructor({ onCommand, onStatus }) {
    this.onCommand = onCommand || (() => {});
    this.onStatus = onStatus || (() => {});
    this.roomCode = randomRoomCode();
    this.bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL_NAME) : null;
    this.peer = null;
    this.conns = new Set();
    this.peerReady = false;

    if (this.bc) {
      this.bc.onmessage = (ev) => {
        if (ev.data && ev.data.type === 'REJI_CMD') {
          this.onCommand(ev.data.cmd, ev.data.payload);
        } else if (ev.data && ev.data.type === 'REJI_HELLO') {
          this.onStatus(`Desktop Reji Window Connected`);
        }
      };
    }
  }

  getRejiUrl() {
    const base = window.location.href.split('?')[0].replace(/index\.html$/, '');
    const prefix = base.endsWith('/') ? base : `${base}/`;
    return `${prefix}reji.html?room=${encodeURIComponent(this.roomCode)}`;
  }

  async enableRemoteWebRTC() {
    if (this.peerReady) return this.roomCode;
    this.onStatus('Opening WebRTC Reji Room…');
    try {
      const mod = await import('https://esm.sh/peerjs@1.5.4');
      const Peer = mod.Peer || mod.default;
      const peerId = `${PEER_PREFIX}${this.roomCode}`;
      this.peer = new Peer(peerId);

      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Peer signaling timeout')), 8000);
        this.peer.on('open', () => {
          clearTimeout(timer);
          this.peerReady = true;
          this.onStatus(`Reji Room LIVE: ${this.roomCode} (Ready for Phone/Desktop)`);
          resolve();
        });
        this.peer.on('error', (err) => {
          clearTimeout(timer);
          this.onStatus(`Reji local bus active (WebRTC note: ${err.type || err.message})`);
          resolve();
        });
      });

      this.peer.on('connection', (conn) => {
        this.conns.add(conn);
        conn.on('open', () => {
          this.onStatus(`Remote Reji Connected (${this.conns.size} device${this.conns.size > 1 ? 's' : ''})`);
        });
        conn.on('data', (msg) => {
          if (msg && msg.type === 'REJI_CMD') {
            this.onCommand(msg.cmd, msg.payload);
          }
        });
        conn.on('close', () => {
          this.conns.delete(conn);
          this.onStatus(`Reji Room ${this.roomCode} (${this.conns.size} remote)`);
        });
      });
    } catch (err) {
      this.onStatus(`Desktop BroadcastChannel Reji Active (Offline WebRTC: ${err.message})`);
    }
    return this.roomCode;
  }

  broadcastTelemetry(telemetry) {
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
  constructor({ roomCode, onTelemetry, onStatus }) {
    this.roomCode = (roomCode || '').trim().toUpperCase();
    this.onTelemetry = onTelemetry || (() => {});
    this.onStatus = onStatus || (() => {});
    this.bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL_NAME) : null;
    this.peer = null;
    this.conn = null;

    if (this.bc) {
      this.bc.onmessage = (ev) => {
        if (ev.data && ev.data.type === 'STUDIO_STATE') {
          this.onTelemetry(ev.data.state);
        }
      };
      this.bc.postMessage({ type: 'REJI_HELLO' });
    }
  }

  async connect(roomCode) {
    if (roomCode) this.roomCode = roomCode.trim().toUpperCase();
    if (!this.roomCode) {
      this.onStatus('Local Desktop Reji Bus Ready (enter Room ID for Phone-to-Desktop)');
      return;
    }
    this.onStatus(`Connecting WebRTC to ${this.roomCode}…`);
    try {
      const mod = await import('https://esm.sh/peerjs@1.5.4');
      const Peer = mod.Peer || mod.default;
      if (this.peer) this.peer.destroy();
      this.peer = new Peer();

      this.peer.on('open', () => {
        const targetId = `${PEER_PREFIX}${this.roomCode}`;
        this.conn = this.peer.connect(targetId, { reliable: true });
        this.conn.on('open', () => {
          this.onStatus(`CONNECTED TO STUDIO: ${this.roomCode}`);
        });
        this.conn.on('data', (msg) => {
          if (msg && msg.type === 'STUDIO_STATE') {
            this.onTelemetry(msg.state);
          }
        });
        this.conn.on('close', () => {
          this.onStatus(`Disconnected from ${this.roomCode}`);
        });
        this.conn.on('error', (err) => {
          this.onStatus(`Connection error: ${err.message}`);
        });
      });

      this.peer.on('error', (err) => {
        this.onStatus(`WebRTC error (${err.type || err.message}) — Desktop local link still active.`);
      });
    } catch (err) {
      this.onStatus(`Desktop local bus active (${err.message})`);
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
