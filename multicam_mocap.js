/**
 * Multi-Camera Hardware Device & Synthetic LiveLink Mocap Hub (Apache-2.0 MediaPipe)
 * Allows binding multiple cameras simultaneously: e.g., Cam 1 drives Maya's rig,
 * Cam 2 drives Alex's rig OR steers a Virtual Studio Camera / Video Tracker!
 */

import { createNeutralMocapData } from './mocap.js';

const MEDIAPIPE_WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const FACE_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const POSE_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

export class MultiCamMocapManager {
  constructor({ onStatus, onChannelsChanged }) {
    this.onStatus = onStatus || (() => {});
    this.onChannelsChanged = onChannelsChanged || (() => {});

    this.devices = []; // [{ deviceId, label }]
    this.channels = []; // active camera input channels
    this.nextChannelId = 1;

    this.faceLandmarker = null;
    this.poseLandmarker = null;
    this.modelsReady = false;
    this.loadingModels = false;
    this.lastMonotonicTs = 0;

    // Recording buffer
    this.recording = false;
    this.recordedFrames = [];
  }

  async refreshDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      this.devices = [];
      return this.devices;
    }
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      this.devices = list
        .filter((d) => d.kind === 'videoinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Camera Input #${idx + 1}`,
        }));
    } catch {
      this.devices = [];
    }
    return this.devices;
  }

  async ensureMediaPipe() {
    if (this.modelsReady) return true;
    if (this.loadingModels) return false;
    this.loadingModels = true;
    try {
      this.onStatus('Loading MediaPipe Face + Pose Landmarker (Apache-2.0)…');
      const vision = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
      const fileset = await vision.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
      const createModels = async (delegate) => {
        this.faceLandmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
        });
        this.poseLandmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: POSE_MODEL_URL, delegate },
          runningMode: 'VIDEO',
          numPoses: 1,
        });
      };
      try {
        await createModels('GPU');
      } catch {
        await createModels('CPU');
      }
      this.modelsReady = true;
      this.loadingModels = false;
      return true;
    } catch (err) {
      this.loadingModels = false;
      this.onStatus(`MediaPipe load error (${err.message}). Demo LiveLink channels work offline.`);
      return false;
    }
  }

  /**
   * Add a new camera input channel ('webcam' or 'demo') assigned to an actor rig, virtual cam, or tracker.
   * role examples: 'actor:Char_B_Maya', 'actor:Char_A_Alex', 'camera:ACTIVE', 'camera:Cam_Handheld_A', 'hybrid:Char_B_Maya'
   */
  async addChannel({ sourceType = 'demo', deviceId = '', role = 'actor:Char_B_Maya', label = '' } = {}) {
    const id = `ch_${this.nextChannelId++}`;
    const videoEl = document.createElement('video');
    videoEl.playsInline = true;
    videoEl.muted = true;

    const channel = {
      id,
      sourceType, // 'webcam' | 'demo'
      deviceId,
      label: label || (sourceType === 'webcam' ? `Webcam #${this.channels.length + 1}` : `LiveLink Sim #${this.channels.length + 1}`),
      role,
      active: false,
      stream: null,
      videoEl,
      canvas: null,
      ctx: null,
      data: createNeutralMocapData(),
      smoothed: createNeutralMocapData(),
      videoCentroid: { x: 0, y: 0, z: 0 }, // normalized [-1..1] tracked face/subject center
      neutralRef: { x: 0.5, y: 0.45, scale: 0.22, yaw: 0, pitch: 0 },
      needsCalibrate: true,
      phaseOffset: this.channels.length * 1.9,
      demoTime: 0,
      lastVideoTime: -1,
    };

    if (sourceType === 'webcam') {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        this.onStatus('Webcam API unavailable (requires HTTPS). Added Demo LiveLink channel instead.');
        channel.sourceType = 'demo';
        channel.active = true;
      } else {
        try {
          this.onStatus(`Connecting ${channel.label}…`);
          const constraints = {
            video: deviceId
              ? { deviceId: { exact: deviceId }, width: { ideal: 480 }, height: { ideal: 270 } }
              : { width: { ideal: 480 }, height: { ideal: 270 }, facingMode: 'user' },
            audio: false,
          };
          channel.stream = await navigator.mediaDevices.getUserMedia(constraints);
          const trackLabel = channel.stream.getVideoTracks()[0]?.label;
          if (trackLabel) channel.label = trackLabel.slice(0, 26);
          videoEl.srcObject = channel.stream;
          await videoEl.play();
          await this.refreshDevices();
          const ok = await this.ensureMediaPipe();
          if (!ok) {
            channel.stream.getTracks().forEach((t) => t.stop());
            return null;
          }
          channel.active = true;
          this.onStatus(`Connected: ${channel.label} → ${role}`);
        } catch (err) {
          this.onStatus(`Camera connect failed (${err.message}).`);
          return null;
        }
      }
    } else {
      channel.active = true;
      this.onStatus(`Active: ${channel.label} → ${role}`);
    }

    this.channels.push(channel);
    this.onChannelsChanged(this.channels);
    return channel;
  }

  removeChannel(id) {
    const idx = this.channels.findIndex((c) => c.id === id);
    if (idx === -1) return;
    const ch = this.channels[idx];
    if (ch.stream) ch.stream.getTracks().forEach((t) => t.stop());
    ch.videoEl.srcObject = null;
    this.channels.splice(idx, 1);
    this.onChannelsChanged(this.channels);
    if (this.channels.length === 0) {
      this.onStatus('No active mocap cameras. Add Webcam or Demo LiveLink.');
    }
  }

  stopAll() {
    for (const ch of [...this.channels]) {
      this.removeChannel(ch.id);
    }
  }

  setChannelRole(id, role) {
    const ch = this.channels.find((c) => c.id === id);
    if (ch) {
      ch.role = role;
      this.onStatus(`${ch.label} → ${role}`);
      this.onChannelsChanged(this.channels);
    }
  }

  recenterAll() {
    for (const ch of this.channels) ch.needsCalibrate = true;
    this.onStatus('Recentered neutral pose for all connected cameras.');
  }

  bindChannelCanvas(id, canvasEl) {
    const ch = this.channels.find((c) => c.id === id);
    if (ch && canvasEl) {
      ch.canvas = canvasEl;
      ch.ctx = canvasEl.getContext('2d');
    }
  }

  hasActiveChannels() {
    return this.channels.some((c) => c.active);
  }

  toggleRecording() {
    if (!this.recording) {
      this.recordedFrames = [];
      this.recording = true;
      return true;
    }
    this.recording = false;
    return false;
  }

  exportRecording() {
    const payload = {
      format: 'SitcomStage3D_MultiCamMocap_v2',
      fps: 24,
      channels: this.channels.map((c) => ({ id: c.id, label: c.label, role: c.role })),
      frameCount: this.recordedFrames.length,
      frames: this.recordedFrames,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sitcom_multicam_mocap.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /**
   * Evaluate all connected cameras and return aggregated routing map:
   * { actors: { [actorId]: mocapData }, cameras: { [camKey]: mocapData }, videoCentroid: {x,y,z} | null }
   */
  update(dt, nowMs) {
    if (this.channels.length === 0) return null;

    const routed = { actors: {}, cameras: {}, videoCentroid: null };
    const alpha = clamp(dt * 14.0, 0.08, 0.55);

    for (const ch of this.channels) {
      if (!ch.active) continue;

      if (ch.sourceType === 'demo') {
        this._evalDemoChannel(ch, dt);
      } else if (ch.sourceType === 'webcam') {
        this._evalWebcamChannel(ch, nowMs);
      }

      for (const k of Object.keys(ch.smoothed)) {
        ch.smoothed[k] = lerp(ch.smoothed[k], ch.data[k], alpha);
      }

      const [kind, target] = ch.role.split(':');
      if (kind === 'actor') {
        routed.actors[target] = ch.smoothed;
      } else if (kind === 'camera') {
        routed.cameras[target] = ch.smoothed;
      } else if (kind === 'hybrid') {
        routed.actors[target] = ch.smoothed;
        routed.cameras['ACTIVE'] = ch.smoothed;
      } else if (kind === 'track') {
        routed.videoCentroid = ch.videoCentroid;
      }

      // Always expose latest centroid for video-tracking mode too
      if (!routed.videoCentroid) {
        routed.videoCentroid = ch.videoCentroid;
      }
    }

    if (this.recording) {
      this.recordedFrames.push({
        t: Number((this.recordedFrames.length / 24).toFixed(3)),
        actors: JSON.parse(JSON.stringify(routed.actors)),
        cameras: JSON.parse(JSON.stringify(routed.cameras)),
      });
    }

    return routed;
  }

  _evalDemoChannel(ch, dt) {
    ch.demoTime += dt;
    const t = ch.demoTime + ch.phaseOffset;

    ch.data.headYaw = Math.sin(t * 1.15) * 22 + Math.sin(t * 2.6) * 5;
    ch.data.headPitch = Math.sin(t * 0.88 + 0.4) * 10 - 2;
    ch.data.headRoll = Math.sin(t * 0.72) * 8;

    const talk = Math.sin(t * 0.95) > -0.2 ? 1 : 0;
    ch.data.jawOpen = talk * clamp(0.16 + 0.42 * Math.abs(Math.sin(t * 5.6) * Math.cos(t * 2.2)), 0, 0.85);
    const bc = t % 3.5;
    const blink = bc > 3.33 ? Math.sin(((bc - 3.33) / 0.17) * Math.PI) : 0;
    ch.data.blinkL = blink;
    ch.data.blinkR = blink;
    ch.data.browL = clamp(0.25 + 0.35 * Math.sin(t * 1.3), -0.3, 1);
    ch.data.browR = clamp(0.35 + 0.45 * Math.sin(t * 1.3 + 0.6), -0.3, 1);
    ch.data.eyeLookX = Math.sin(t * 1.25) * 0.55;
    ch.data.eyeLookY = Math.cos(t * 0.9) * 0.25;

    ch.data.spineYaw = Math.sin(t * 0.75) * 10;
    ch.data.spinePitch = Math.sin(t * 1.05) * 5;
    ch.data.armLPitch = -26 + Math.sin(t * 1.85) * 24;
    ch.data.armLRoll = -12 + Math.cos(t * 1.4) * 10;
    ch.data.elbowL = -24 + Math.sin(t * 2.3 + 0.7) * 18;
    ch.data.armRPitch = -28 + Math.cos(t * 1.7) * 26;
    ch.data.armRRoll = 12 + Math.sin(t * 1.4) * 10;
    ch.data.elbowR = -26 + Math.cos(t * 2.1) * 20;

    ch.data.camOffsetX = Math.sin(t * 0.72) * 0.48;
    ch.data.camOffsetY = Math.sin(t * 1.12) * 0.18;
    ch.data.camOffsetZ = Math.cos(t * 0.58) * 0.30;
    ch.data.camYaw = Math.sin(t * 0.72) * 10.5;
    ch.data.camPitch = Math.sin(t * 1.12) * 5.0;

    ch.videoCentroid = {
      x: Math.sin(t * 0.72) * 0.6,
      y: Math.sin(t * 1.12) * 0.35,
      z: Math.cos(t * 0.58) * 0.3,
    };

    this._drawDemoPiP(ch);
  }

  _evalWebcamChannel(ch, nowMs) {
    if (!ch.videoEl || ch.videoEl.readyState < 2) return;
    if (ch.videoEl.currentTime === ch.lastVideoTime) return;
    ch.lastVideoTime = ch.videoEl.currentTime;

    // Guarantee strictly monotonic timestamp across multiple webcams sharing MediaPipe
    const ts = Math.max(Math.floor(nowMs), this.lastMonotonicTs + 1);
    this.lastMonotonicTs = ts;

    let faceRes = null;
    let poseRes = null;
    try {
      if (this.faceLandmarker) faceRes = this.faceLandmarker.detectForVideo(ch.videoEl, ts);
      if (this.poseLandmarker) poseRes = this.poseLandmarker.detectForVideo(ch.videoEl, ts);
    } catch {
      return;
    }

    if (faceRes?.faceLandmarks?.length > 0) {
      const lm = faceRes.faceLandmarks[0];
      const nose = lm[1], lEye = lm[33], rEye = lm[263], chin = lm[152], fore = lm[10];
      const eyeDist = Math.hypot(rEye.x - lEye.x, rEye.y - lEye.y);
      const cx = (lEye.x + rEye.x) * 0.5;
      const cy = (fore.y + chin.y) * 0.5;

      let yawDeg = 0, pitchDeg = 0, rollDeg = 0;
      if (faceRes.facialTransformationMatrixes?.length > 0) {
        const m = faceRes.facialTransformationMatrixes[0].data;
        const sy = Math.hypot(m[0], m[1]);
        pitchDeg = Math.atan2(m[6], m[10]) * (180 / Math.PI);
        yawDeg = Math.atan2(-m[2], sy) * (180 / Math.PI);
        rollDeg = Math.atan2(m[1], m[0]) * (180 / Math.PI);
      } else {
        yawDeg = clamp(((nose.x - cx) / Math.max(eyeDist, 0.05)) * -90, -45, 45);
        pitchDeg = clamp(((nose.y - cy) / Math.max(eyeDist, 0.05)) * 75, -35, 35);
        rollDeg = Math.atan2(rEye.y - lEye.y, rEye.x - lEye.x) * (180 / Math.PI);
      }

      if (ch.needsCalibrate) {
        ch.neutralRef = { x: cx, y: cy, scale: Math.max(eyeDist, 0.08), yaw: yawDeg, pitch: pitchDeg };
        ch.needsCalibrate = false;
      }

      ch.data.headYaw = clamp(-(yawDeg - ch.neutralRef.yaw) * 1.15, -45, 45);
      ch.data.headPitch = clamp((pitchDeg - ch.neutralRef.pitch) * 1.1, -35, 35);
      ch.data.headRoll = clamp(-rollDeg * 0.9, -30, 30);

      const dx = -(cx - ch.neutralRef.x);
      const dy = -(cy - ch.neutralRef.y);
      const dz = (eyeDist - ch.neutralRef.scale) / ch.neutralRef.scale;
      ch.data.camOffsetX = clamp(dx * 2.8, -1.3, 1.3);
      ch.data.camOffsetY = clamp(dy * 1.8, -0.7, 0.7);
      ch.data.camOffsetZ = clamp(-dz * 1.6, -1.0, 1.0);
      ch.data.camYaw = clamp(ch.data.headYaw * 0.5, -26, 26);
      ch.data.camPitch = clamp(-ch.data.headPitch * 0.4, -20, 20);
      ch.videoCentroid = { x: clamp(dx * 2.4, -1, 1), y: clamp(dy * 2.2, -1, 1), z: clamp(dz, -1, 1) };

      if (faceRes.faceBlendshapes?.length > 0) {
        const map = {};
        for (const cat of faceRes.faceBlendshapes[0].categories) map[cat.categoryName] = cat.score;
        ch.data.jawOpen = clamp((map.jawOpen || 0) * 1.35, 0, 1);
        ch.data.blinkL = clamp((map.eyeBlinkLeft || 0) * 1.25, 0, 1);
        ch.data.blinkR = clamp((map.eyeBlinkRight || 0) * 1.25, 0, 1);
        ch.data.browL = clamp((map.browOuterUpLeft || 0) + (map.browInnerUp || 0) * 0.6 - (map.browDownLeft || 0) * 0.7, -0.5, 1);
        ch.data.browR = clamp((map.browOuterUpRight || 0) + (map.browInnerUp || 0) * 0.6 - (map.browDownRight || 0) * 0.7, -0.5, 1);
        ch.data.eyeLookX = clamp(((map.eyeLookInLeft || 0) - (map.eyeLookOutLeft || 0)) * 1.4, -1, 1);
        ch.data.eyeLookY = clamp((((map.eyeLookUpLeft || 0) + (map.eyeLookUpRight || 0)) - ((map.eyeLookDownLeft || 0) + (map.eyeLookDownRight || 0))) * 0.7, -1, 1);
      }
    }

    if (poseRes?.landmarks?.length > 0) {
      const p = poseRes.landmarks[0];
      const shL = p[11], shR = p[12], elL = p[13], elR = p[14], wrL = p[15], wrR = p[16];
      if (shL && shR) {
        ch.data.spineYaw = clamp((shL.z - shR.z) * 55, -25, 25);
        ch.data.spinePitch = clamp((shL.y - shR.y) * 32, -18, 18);
      }
      if (shL && elL) {
        ch.data.armLPitch = clamp((shL.y - elL.y) * 140 - 15, -85, 35);
        ch.data.armLRoll = clamp((elL.x - shL.x - 0.08) * 110, -45, 45);
        if (wrL) ch.data.elbowL = clamp((elL.y - wrL.y) * 130 - 15, -90, 25);
      }
      if (shR && elR) {
        ch.data.armRPitch = clamp((shR.y - elR.y) * 140 - 15, -85, 35);
        ch.data.armRRoll = clamp((shR.x - elR.x - 0.08) * -110, -45, 45);
        if (wrR) ch.data.elbowR = clamp((elR.y - wrR.y) * 130 - 15, -90, 25);
      }
    }

    this._drawWebcamPiP(ch, faceRes, poseRes);
  }

  _drawWebcamPiP(ch, faceRes, poseRes) {
    if (!ch.ctx || !ch.canvas) return;
    const { width: w, height: h } = ch.canvas;
    const ctx = ch.ctx;
    ctx.save();
    ctx.clearRect(0, 0, w, h);
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.globalAlpha = 0.78;
    ctx.drawImage(ch.videoEl, 0, 0, w, h);
    ctx.globalAlpha = 1.0;

    if (faceRes?.faceLandmarks?.length > 0) {
      ctx.fillStyle = '#e69d3c';
      const lm = faceRes.faceLandmarks[0];
      for (let i = 0; i < lm.length; i += 10) ctx.fillRect(lm[i].x * w - 1, lm[i].y * h - 1, 2, 2);
    }
    if (poseRes?.landmarks?.length > 0) {
      const p = poseRes.landmarks[0];
      ctx.strokeStyle = '#49c5aa';
      ctx.lineWidth = 1.8;
      for (const [a, b] of [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16]]) {
        if (p[a] && p[b]) {
          ctx.beginPath();
          ctx.moveTo(p[a].x * w, p[a].y * h);
          ctx.lineTo(p[b].x * w, p[b].y * h);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  _drawDemoPiP(ch) {
    if (!ch.ctx || !ch.canvas) return;
    const { width: w, height: h } = ch.canvas;
    const ctx = ch.ctx;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0c0f14';
    ctx.fillRect(0, 0, w, h);

    const cx = w * 0.5 + ch.data.camOffsetX * 26;
    const cy = h * 0.42 - ch.data.camOffsetY * 22;

    ctx.strokeStyle = '#49c5aa';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx - 34, cy + 36 + ch.data.armLPitch * 0.25);
    ctx.lineTo(cx - 22, cy + 20);
    ctx.lineTo(cx + 22, cy + 20);
    ctx.lineTo(cx + 34, cy + 36 + ch.data.armRPitch * 0.25);
    ctx.stroke();

    ctx.strokeStyle = '#e69d3c';
    ctx.beginPath();
    ctx.ellipse(cx, cy, 12, 15, ch.data.headRoll * 0.015, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#9aa4b2';
    ctx.font = '9px monospace';
    ctx.fillText(`${ch.role.toUpperCase()}`, 6, 12);
  }
}
