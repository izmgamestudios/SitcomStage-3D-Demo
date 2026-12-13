/**
 * Open-Source Webcam & Synthetic LiveLink Motion Capture Engine (Apache-2.0 MediaPipe Tasks Vision)
 * Drives both Humanoid Character Bone Rigs (Face + Upper Body) and Virtual Cine-Camera Reference Tracking.
 */

const MEDIAPIPE_WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const FACE_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const POSE_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

export function createNeutralMocapData() {
  return {
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    jawOpen: 0,
    browL: 0,
    browR: 0,
    blinkL: 0,
    blinkR: 0,
    eyeLookX: 0,
    eyeLookY: 0,
    spineYaw: 0,
    spinePitch: 0,
    armLPitch: 0,
    armLRoll: 0,
    elbowL: 0,
    armRPitch: 0,
    armRRoll: 0,
    elbowR: 0,
    camOffsetX: 0,
    camOffsetY: 0,
    camOffsetZ: 0,
    camYaw: 0,
    camPitch: 0,
  };
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

export class OpenMocapController {
  constructor({ videoEl, overlayCanvas, onStatus }) {
    this.videoEl = videoEl;
    this.canvas = overlayCanvas;
    this.ctx = overlayCanvas ? overlayCanvas.getContext('2d') : null;
    this.onStatus = onStatus || (() => {});

    this.source = 'off'; // 'off' | 'webcam' | 'demo'
    this.stream = null;
    this.faceLandmarker = null;
    this.poseLandmarker = null;
    this.modelsReady = false;
    this.loadingModels = false;

    this.data = createNeutralMocapData();
    this.smoothed = createNeutralMocapData();
    this.neutralRef = { x: 0.5, y: 0.45, scale: 0.22, yaw: 0, pitch: 0 };
    this.needsCalibrate = true;

    this.lastVideoTime = -1;
    this.recording = false;
    this.recordedFrames = [];
    this.demoPhase = 0;
  }

  async ensureMediaPipeModels() {
    if (this.modelsReady) return true;
    if (this.loadingModels) return false;
    this.loadingModels = true;
    try {
      this.onStatus('Loading open-source MediaPipe Face + Pose models…');
      const vision = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
      const fileset = await vision.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);

      this.faceLandmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      });

      this.poseLandmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: POSE_MODEL_URL, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numPoses: 1,
      });

      this.modelsReady = true;
      this.loadingModels = false;
      return true;
    } catch (err) {
      // Fallback CPU delegate if WebGL GPU delegate unavailable
      try {
        const vision = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
        const fileset = await vision.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
        this.faceLandmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
        });
        this.poseLandmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: POSE_MODEL_URL, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numPoses: 1,
        });
        this.modelsReady = true;
        this.loadingModels = false;
        return true;
      } catch (err2) {
        this.loadingModels = false;
        this.onStatus(`MediaPipe unavailable (${err2.message}). Use Demo LiveLink or Manual Rig.`);
        return false;
      }
    }
  }

  async startWebcam() {
    this.stop();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.onStatus('Webcam API unavailable (HTTPS required). Switched to Demo LiveLink.');
      this.startDemoFeed();
      return false;
    }
    try {
      this.onStatus('Requesting webcam access…');
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 360 }, facingMode: 'user' },
        audio: false,
      });
      this.videoEl.srcObject = this.stream;
      await this.videoEl.play();

      const ok = await this.ensureMediaPipeModels();
      if (!ok) {
        this.stop();
        return false;
      }

      this.source = 'webcam';
      this.needsCalibrate = true;
      this.onStatus('LIVE WEBCAM MOCAP ACTIVE (MediaPipe Apache-2.0)');
      return true;
    } catch (err) {
      this.onStatus(`Webcam permission denied (${err.message}). Try Demo LiveLink.`);
      this.stop();
      return false;
    }
  }

  startDemoFeed() {
    this.stop();
    this.source = 'demo';
    this.demoPhase = 0;
    this.onStatus('DEMO LIVELINK ACTIVE (Synthetic Face + Arm + VCam Reference)');
  }

  stop() {
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
    this.source = 'off';
    this.data = createNeutralMocapData();
    this.smoothed = createNeutralMocapData();
    if (this.ctx && this.canvas) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.onStatus('Mocap Idle — Start Webcam or Demo LiveLink');
  }

  recenter() {
    this.needsCalibrate = true;
    this.onStatus('Neutral calibration reset.');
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

  exportRecordedJson(targetCharacter) {
    const payload = {
      format: 'SitcomStage3D_MocapTake_v1',
      engine: 'MediaPipe_OpenSource_Apache2',
      fps: 24,
      targetCharacter,
      frameCount: this.recordedFrames.length,
      frames: this.recordedFrames,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sitcom_mocap_${targetCharacter.toLowerCase()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  update(dt, nowMs, targetCharacter = 'Char_B_Maya') {
    if (this.source === 'off') return null;

    if (this.source === 'demo') {
      this._updateDemoFeed(dt);
    } else if (this.source === 'webcam') {
      this._updateWebcam(nowMs);
    }

    // Smooth mocap channels with responsive exponential damping
    const alpha = clamp(dt * 14.0, 0.08, 0.55);
    for (const k of Object.keys(this.smoothed)) {
      this.smoothed[k] = lerp(this.smoothed[k], this.data[k], alpha);
    }

    if (this.recording) {
      this.recordedFrames.push({
        t: Number((this.recordedFrames.length / 24).toFixed(3)),
        targetCharacter,
        ...Object.fromEntries(Object.entries(this.smoothed).map(([k, v]) => [k, Number(v.toFixed(4))])),
      });
    }

    return this.smoothed;
  }

  _updateDemoFeed(dt) {
    this.demoPhase += dt;
    const t = this.demoPhase;

    // Lifelike expressive actor performance + camera reference sway
    this.data.headYaw = Math.sin(t * 1.15) * 22 + Math.sin(t * 2.7) * 5;
    this.data.headPitch = Math.sin(t * 0.85 + 0.5) * 10 - 2;
    this.data.headRoll = Math.sin(t * 0.72) * 8;

    // Speaking syllables & natural periodic blink
    const speechGate = Math.sin(t * 0.9) > -0.25 ? 1 : 0;
    this.data.jawOpen = speechGate * clamp(0.18 + 0.38 * Math.abs(Math.sin(t * 5.8)) * Math.abs(Math.cos(t * 2.3)), 0, 0.85);
    const blinkCycle = (t % 3.6);
    const blinkVal = (blinkCycle > 3.42) ? Math.sin(((blinkCycle - 3.42) / 0.18) * Math.PI) : 0;
    this.data.blinkL = blinkVal;
    this.data.blinkR = blinkVal;

    this.data.browL = clamp(0.25 + 0.35 * Math.sin(t * 1.4), -0.3, 1.0);
    this.data.browR = clamp(0.35 + 0.45 * Math.sin(t * 1.4 + 0.6), -0.3, 1.0);
    this.data.eyeLookX = Math.sin(t * 1.3) * 0.55;
    this.data.eyeLookY = Math.cos(t * 0.95) * 0.25;

    this.data.spineYaw = Math.sin(t * 0.75) * 10;
    this.data.spinePitch = Math.sin(t * 1.05) * 6;

    // Expressive conversational arm gestures
    this.data.armLPitch = -26 + Math.sin(t * 1.9) * 24;
    this.data.armLRoll = -12 + Math.cos(t * 1.5) * 10;
    this.data.elbowL = -24 + Math.sin(t * 2.4 + 0.8) * 18;
    this.data.armRPitch = -28 + Math.cos(t * 1.7) * 26;
    this.data.armRRoll = 12 + Math.sin(t * 1.4) * 10;
    this.data.elbowR = -26 + Math.cos(t * 2.2) * 20;

    // Virtual camera head-tracked reference parallax
    this.data.camOffsetX = Math.sin(t * 0.75) * 0.42;
    this.data.camOffsetY = Math.sin(t * 1.15) * 0.16;
    this.data.camOffsetZ = Math.cos(t * 0.6) * 0.28;
    this.data.camYaw = Math.sin(t * 0.75) * 9.0;
    this.data.camPitch = Math.sin(t * 1.15) * 4.5;

    this._drawSyntheticOverlay(t);
  }

  _updateWebcam(nowMs) {
    if (!this.videoEl || this.videoEl.readyState < 2) return;
    if (this.videoEl.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = this.videoEl.currentTime;

    let faceRes = null;
    let poseRes = null;
    try {
      if (this.faceLandmarker) faceRes = this.faceLandmarker.detectForVideo(this.videoEl, nowMs);
      if (this.poseLandmarker) poseRes = this.poseLandmarker.detectForVideo(this.videoEl, nowMs);
    } catch {
      return;
    }

    // Extract Face Blendshapes & Head Transform
    if (faceRes && faceRes.faceLandmarks && faceRes.faceLandmarks.length > 0) {
      const lm = faceRes.faceLandmarks[0];
      const nose = lm[1];
      const leftEye = lm[33];
      const rightEye = lm[263];
      const chin = lm[152];
      const forehead = lm[10];

      const eyeDist = Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y);
      const faceCenterX = (leftEye.x + rightEye.x) * 0.5;
      const faceCenterY = (forehead.y + chin.y) * 0.5;

      // Head Yaw / Pitch / Roll from facial transformation matrix if available, else landmark geometry
      let yawDeg = 0;
      let pitchDeg = 0;
      let rollDeg = 0;
      if (faceRes.facialTransformationMatrixes && faceRes.facialTransformationMatrixes.length > 0) {
        const m = faceRes.facialTransformationMatrixes[0].data;
        // Extract Euler angles (radians -> degrees) from 4x4 column-major matrix
        const sy = Math.hypot(m[0], m[1]);
        pitchDeg = Math.atan2(m[6], m[10]) * (180 / Math.PI);
        yawDeg = Math.atan2(-m[2], sy) * (180 / Math.PI);
        rollDeg = Math.atan2(m[1], m[0]) * (180 / Math.PI);
      } else {
        yawDeg = clamp((nose.x - faceCenterX) / Math.max(eyeDist, 0.05) * -90, -45, 45);
        pitchDeg = clamp((nose.y - faceCenterY) / Math.max(eyeDist, 0.05) * 75, -35, 35);
        rollDeg = Math.atan2(rightEye.y - leftEye.y, rightEye.x - leftEye.x) * (180 / Math.PI);
      }

      if (this.needsCalibrate) {
        this.neutralRef = { x: faceCenterX, y: faceCenterY, scale: Math.max(eyeDist, 0.08), yaw: yawDeg, pitch: pitchDeg };
        this.needsCalibrate = false;
      }

      this.data.headYaw = clamp(-(yawDeg - this.neutralRef.yaw) * 1.15, -45, 45);
      this.data.headPitch = clamp((pitchDeg - this.neutralRef.pitch) * 1.1, -35, 35);
      this.data.headRoll = clamp(-rollDeg * 0.9, -30, 30);

      // Virtual Camera Reference Tracking from head position & depth relative to neutral
      const dx = -(faceCenterX - this.neutralRef.x); // mirrored webcam
      const dy = -(faceCenterY - this.neutralRef.y);
      const dz = (eyeDist - this.neutralRef.scale) / this.neutralRef.scale;
      this.data.camOffsetX = clamp(dx * 2.8, -1.2, 1.2);
      this.data.camOffsetY = clamp(dy * 1.8, -0.65, 0.65);
      this.data.camOffsetZ = clamp(-dz * 1.6, -1.0, 1.0);
      this.data.camYaw = clamp(this.data.headYaw * 0.45, -24, 24);
      this.data.camPitch = clamp(-this.data.headPitch * 0.35, -18, 18);

      // 52 ARKit-Compatible MetaHuman Blendshapes
      if (faceRes.faceBlendshapes && faceRes.faceBlendshapes.length > 0) {
        const map = {};
        for (const cat of faceRes.faceBlendshapes[0].categories) {
          map[cat.categoryName] = cat.score;
        }
        this.data.jawOpen = clamp((map.jawOpen || 0) * 1.35, 0, 1);
        this.data.blinkL = clamp((map.eyeBlinkLeft || 0) * 1.25, 0, 1);
        this.data.blinkR = clamp((map.eyeBlinkRight || 0) * 1.25, 0, 1);
        this.data.browL = clamp((map.browOuterUpLeft || 0) + (map.browInnerUp || 0) * 0.6 - (map.browDownLeft || 0) * 0.7, -0.5, 1);
        this.data.browR = clamp((map.browOuterUpRight || 0) + (map.browInnerUp || 0) * 0.6 - (map.browDownRight || 0) * 0.7, -0.5, 1);
        const lookOutL = map.eyeLookOutLeft || 0;
        const lookInL = map.eyeLookInLeft || 0;
        const lookUp = ((map.eyeLookUpLeft || 0) + (map.eyeLookUpRight || 0)) * 0.5;
        const lookDown = ((map.eyeLookDownLeft || 0) + (map.eyeLookDownRight || 0)) * 0.5;
        this.data.eyeLookX = clamp((lookInL - lookOutL) * 1.4, -1, 1);
        this.data.eyeLookY = clamp((lookUp - lookDown) * 1.4, -1, 1);
      }
    }

    // Extract Upper-Body Arm & Spine Pose Landmarks (MediaPipe 33-point skeleton)
    if (poseRes && poseRes.landmarks && poseRes.landmarks.length > 0) {
      const p = poseRes.landmarks[0];
      const shL = p[11], shR = p[12];
      const elL = p[13], elR = p[14];
      const wrL = p[15], wrR = p[16];

      if (shL && shR) {
        const shoulderTilt = (shL.y - shR.y) * 90;
        const shoulderTwist = (shL.z - shR.z) * 55;
        this.data.spineYaw = clamp(shoulderTwist, -25, 25);
        this.data.spinePitch = clamp(shoulderTilt * 0.35, -18, 18);
      }
      if (shL && elL && (elL.visibility === undefined || elL.visibility > 0.35)) {
        // Raising elbow decreases screen y
        this.data.armLPitch = clamp((shL.y - elL.y) * 140 - 15, -85, 35);
        this.data.armLRoll = clamp((elL.x - shL.x - 0.08) * 110, -45, 45);
        if (wrL && (wrL.visibility === undefined || wrL.visibility > 0.3)) {
          this.data.elbowL = clamp((elL.y - wrL.y) * 130 - 15, -90, 25);
        }
      }
      if (shR && elR && (elR.visibility === undefined || elR.visibility > 0.35)) {
        this.data.armRPitch = clamp((shR.y - elR.y) * 140 - 15, -85, 35);
        this.data.armRRoll = clamp((shR.x - elR.x - 0.08) * -110, -45, 45);
        if (wrR && (wrR.visibility === undefined || wrR.visibility > 0.3)) {
          this.data.elbowR = clamp((elR.y - wrR.y) * 130 - 15, -90, 25);
        }
      }
    }

    this._drawWebcamOverlay(faceRes, poseRes);
  }

  _drawWebcamOverlay(faceRes, poseRes) {
    if (!this.ctx || !this.canvas) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const ctx = this.ctx;

    ctx.save();
    ctx.clearRect(0, 0, w, h);
    // Mirror webcam preview for intuitive actor reference
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.globalAlpha = 0.72;
    ctx.drawImage(this.videoEl, 0, 0, w, h);
    ctx.globalAlpha = 1.0;

    // Draw tracked face keypoints
    if (faceRes && faceRes.faceLandmarks && faceRes.faceLandmarks.length > 0) {
      const lm = faceRes.faceLandmarks[0];
      ctx.fillStyle = '#e69d3c';
      for (let i = 0; i < lm.length; i += 8) {
        ctx.fillRect(lm[i].x * w - 1, lm[i].y * h - 1, 2, 2);
      }
    }

    // Draw tracked upper-body skeleton lines
    if (poseRes && poseRes.landmarks && poseRes.landmarks.length > 0) {
      const p = poseRes.landmarks[0];
      const pairs = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16]];
      ctx.strokeStyle = '#53d1b6';
      ctx.lineWidth = 2;
      for (const [a, b] of pairs) {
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

  _drawSyntheticOverlay(t) {
    if (!this.ctx || !this.canvas) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const ctx = this.ctx;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0d1015';
    ctx.fillRect(0, 0, w, h);

    // Subtle synthetic tracking rig wireframe preview
    const cx = w * 0.5 + this.data.camOffsetX * 36;
    const cy = h * 0.44 - this.data.camOffsetY * 32;

    ctx.strokeStyle = '#53d1b6';
    ctx.lineWidth = 1.8;
    // Shoulders & arms
    const shL = [cx - 32, cy + 30];
    const shR = [cx + 32, cy + 30];
    const elL = [shL[0] - 18, shL[1] + 24 + this.data.armLPitch * 0.35];
    const wrL = [elL[0] + 10, elL[1] + 16 + this.data.elbowL * 0.35];
    const elR = [shR[0] + 18, shR[1] + 24 + this.data.armRPitch * 0.35];
    const wrR = [elR[0] - 10, elR[1] + 16 + this.data.elbowR * 0.35];

    ctx.beginPath();
    ctx.moveTo(wrL[0], wrL[1]); ctx.lineTo(elL[0], elL[1]); ctx.lineTo(shL[0], shL[1]);
    ctx.lineTo(shR[0], shR[1]); ctx.lineTo(elR[0], elR[1]); ctx.lineTo(wrR[0], wrR[1]);
    ctx.moveTo(cx, cy + 16); ctx.lineTo(cx, cy + 30);
    ctx.stroke();

    // Head oval + tracked face landmarks
    ctx.strokeStyle = '#e69d3c';
    ctx.beginPath();
    ctx.ellipse(cx, cy, 16, 20, this.data.headRoll * 0.015, 0, Math.PI * 2);
    ctx.stroke();

    // Eyes & Mouth indicator
    const yawOff = this.data.headYaw * 0.25;
    ctx.fillStyle = '#f5d08a';
    const eyeH = Math.max(1, 3 * (1 - this.data.blinkL));
    ctx.fillRect(cx - 7 + yawOff, cy - 4, 4, eyeH);
    ctx.fillRect(cx + 3 + yawOff, cy - 4, 4, eyeH);
    ctx.strokeStyle = '#e86a58';
    ctx.beginPath();
    ctx.ellipse(cx + yawOff, cy + 9, 5, 1.5 + this.data.jawOpen * 5, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#9aa4b2';
    ctx.font = '9px monospace';
    ctx.fillText(`SYNTH LIVELINK · ${Math.round(this.data.headYaw)}° YAW`, 8, 13);
  }
}
