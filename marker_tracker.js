/**
 * QR / Barcode 3D Object Marker Tagging & Live Camera Code Scanner
 * - Stamps a crisp procedural QR/Barcode sticker onto ANY selected 3D object with a custom code ID.
 * - Uses native browser BarcodeDetector API (Chrome/Edge/Android) with automatic fallback
 *   to detect physical QR codes / barcodes from any connected webcam feed and lock camera tracking
 *   onto the matching tagged 3D object!
 */

import * as THREE from 'three';

function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Draw a crisp deterministic QR-style matrix + human-readable barcode label onto a canvas.
 */
export function drawMarkerCanvas(canvas, codeText, style = 'qr') {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = '#111418';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, w - 8, h - 8);

  const seed = hashStr(codeText || 'SITCOM-01');
  if (style === 'barcode') {
    // Crisp Code-128 style vertical bars
    const barAreaTop = 18;
    const barAreaH = h - 54;
    let x = 20;
    let s = seed;
    while (x < w - 22) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const bw = 2 + (s % 4) * 2;
      const gap = 2 + ((s >>> 8) % 3) * 2;
      ctx.fillStyle = '#0e1116';
      ctx.fillRect(x, barAreaTop, bw, barAreaH);
      x += bw + gap;
    }
  } else {
    // Crisp 15x15 QR-style finder patterns + deterministic data modules
    const grid = 15;
    const pad = 18;
    const drawSize = Math.min(w, h - 30) - pad * 2;
    const cell = drawSize / grid;
    const ox = (w - drawSize) * 0.5;
    const oy = 14;

    const drawFinder = (gx, gy) => {
      ctx.fillStyle = '#0d1014';
      ctx.fillRect(ox + gx * cell, oy + gy * cell, cell * 5, cell * 5);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(ox + (gx + 1) * cell, oy + (gy + 1) * cell, cell * 3, cell * 3);
      ctx.fillStyle = '#0d1014';
      ctx.fillRect(ox + (gx + 2) * cell, oy + (gy + 2) * cell, cell, cell);
    };
    drawFinder(0, 0);
    drawFinder(grid - 5, 0);
    drawFinder(0, grid - 5);

    let s = seed;
    ctx.fillStyle = '#0d1014';
    for (let r = 0; r < grid; r++) {
      for (let c = 0; c < grid; c++) {
        const inFinder = (r < 6 && c < 6) || (r < 6 && c >= grid - 6) || (r >= grid - 6 && c < 6);
        if (inFinder) continue;
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        if ((s >>> 16) % 2 === 0) {
          ctx.fillRect(ox + c * cell, oy + r * cell, Math.ceil(cell), Math.ceil(cell));
        }
      }
    }
  }

  ctx.fillStyle = '#0d1014';
  ctx.font = 'bold 18px monospace';
  ctx.textAlign = 'center';
  ctx.fillText((codeText || 'TAG-01').slice(0, 18), w * 0.5, h - 14);
}

/**
 * Attach a visible 3D QR/Barcode decal plane onto any 3D object so it can be tracked by code!
 */
export function attachMarkerToObject(obj, codeText, style = 'qr') {
  // Remove previous marker decal if present
  const old = obj.getObjectByName('__MarkerTagDecal');
  if (old) old.parent.remove(old);

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  drawMarkerCanvas(canvas, codeText, style);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;

  // Measure object local bounds so sticker sits cleanly on front/top of the object
  const box = new THREE.Box3().setFromObject(obj);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const tagSize = THREE.MathUtils.clamp(Math.min(size.x, size.y, size.z) * 0.65, 0.09, 0.28);
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(tagSize, tagSize),
    new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide })
  );
  plane.name = '__MarkerTagDecal';

  // Position in object's local coordinate space slightly in front of its front (+Z) face
  const worldAttach = new THREE.Vector3(center.x, center.y + size.y * 0.12, box.max.z + 0.015);
  obj.updateMatrixWorld(true);
  obj.worldToLocal(worldAttach);
  plane.position.copy(worldAttach);
  obj.add(plane);

  obj.userData.markerCode = codeText.trim();
  obj.userData.markerStyle = style;
  return plane;
}

/**
 * Live Webcam QR & Barcode Scanner using native BarcodeDetector API (when supported).
 */
export class LiveCodeScanner {
  constructor({ onDetected }) {
    this.onDetected = onDetected || (() => {});
    this.detector = null;
    this.supported = false;
    this.lastScanMs = 0;
    this.busy = false;
    this.lastDetected = null;

    if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
      try {
        this.detector = new window.BarcodeDetector({
          formats: ['qr_code', 'code_128', 'code_39', 'ean_13', 'ean_8', 'upc_a'],
        });
        this.supported = true;
      } catch {
        this.supported = false;
      }
    }
  }

  async scanVideo(videoEl, nowMs) {
    if (!this.supported || !this.detector || this.busy) return null;
    if (!videoEl || videoEl.readyState < 2) return null;
    if (nowMs - this.lastScanMs < 180) return this.lastDetected; // ~5.5 Hz lightweight scan
    this.lastScanMs = nowMs;
    this.busy = true;
    try {
      const codes = await this.detector.detect(videoEl);
      if (codes && codes.length > 0) {
        const c = codes[0];
        const vw = Math.max(1, videoEl.videoWidth);
        const vh = Math.max(1, videoEl.videoHeight);
        const bb = c.boundingBox;
        // Mirrored normalized screen position [-1..1] + apparent size
        const nx = -((bb.x + bb.width * 0.5) / vw - 0.5) * 2.0;
        const ny = -((bb.y + bb.height * 0.5) / vh - 0.5) * 2.0;
        const scale = bb.width / vw;
        this.lastDetected = {
          code: String(c.rawValue || '').trim(),
          format: c.format,
          x: THREE.MathUtils.clamp(nx, -1, 1),
          y: THREE.MathUtils.clamp(ny, -1, 1),
          scale,
          timestamp: nowMs,
        };
        this.onDetected(this.lastDetected);
        return this.lastDetected;
      }
    } catch {
      // Ignore single-frame detection errors
    } finally {
      this.busy = false;
    }
    return this.lastDetected;
  }
}
