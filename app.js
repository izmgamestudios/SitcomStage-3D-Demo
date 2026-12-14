import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

import { MultiCamMocapManager } from './multicam_mocap.js';
import { GyroVCamController } from './gyro_vcam.js';
import { importModelFile, exportToGLB, exportToOBJ, exportToASCIIFBX, spawnStudioDecor } from './io_manager.js';
import { createNeutralFullBodyFK, applyBodyAction, applyFullBodyManualFK } from './body_locomotion.js';
import { attachArticulatedFingers, applyHandPose } from './hand_fingers.js';
import { attachMarkerToObject, drawMarkerCanvas, LiveCodeScanner } from './marker_tracker.js';
import { RejiSyncHost, sanitizeRoomCode } from './reji_sync.js';

const FPS = 24;
const FRAME_START = 1;
const FRAME_END = 360;
const DEG2RAD = Math.PI / 180;
const SENSOR_HEIGHT_MM = 20.25; // 36mm full-frame 16:9 vertical sensor

// Editable Layer Palette
const LAYER_COLORS = ['#6fa8dc', '#e69d3c', '#49c5aa', '#e06666', '#c27ba0', '#93c47d', '#ffd966'];

const state = {
  manifest: null,
  playing: true,
  speed: 1.0,
  currentFrame: 1,
  cameraMode: 'AUTO',
  resolvedCamera: 'Cam_Wide_Master',
  lensOverrideMm: null, // null = native camera lens, or 16..135mm optical zoom override
  currentLensMm: 32,
  shadingMode: 'pbr',
  hudVisible: true,
  showBones: false,
  selectedObject: null,
  gizmoMode: 'translate',
  trackTarget: 'off', // 'off' | 'actor:*' | 'selected' | 'qr' | 'video'
  trackMode: 'lookat', // 'lookat' | 'follow' | 'reticle'
  fkActor: 'Char_B_Maya',
  actorActions: {
    Char_A_Alex: 'timeline',
    Char_B_Maya: 'timeline',
    Char_C_Devon: 'timeline',
  },
  actorHandPoses: {
    Char_A_Alex: 'relaxed',
    Char_B_Maya: 'relaxed',
    Char_C_Devon: 'grip',
  },
  fingerCurlL: 0,
  fingerCurlR: 0,
  fingerSpread: 0,
  manualRigActive: false,
  manualRig: createNeutralFullBodyFK(),
  activeLayerId: '06_Custom_Decor',
  soloLayerId: null,
  layers: [
    { id: '01_Set', name: '01_Set (Architecture)', color: '#6fa8dc', visible: true, locked: true },
    { id: '02_Props', name: '02_Props (Furniture)', color: '#e69d3c', visible: true, locked: false },
    { id: '03_Characters', name: '03_Characters (Cast)', color: '#49c5aa', visible: true, locked: false },
    { id: '04_Ceiling', name: '04_Ceiling Rig', color: '#8e9aaf', visible: true, locked: true },
    { id: '06_Custom_Decor', name: '06_Custom_Decor', color: '#93c47d', visible: true, locked: false },
  ],
};

// DOM References
const container = document.getElementById('viewport-container');
const loadingOverlay = document.getElementById('loading-overlay');
const loadingBar = document.getElementById('loading-bar-fill');
const loadingStatus = document.getElementById('loading-status');
const activeCamLabel = document.getElementById('active-cam-label');
const activeLensLabel = document.getElementById('active-lens-label');
const activeBeatLabel = document.getElementById('active-beat-label');
const mocapBadge = document.getElementById('mocap-badge');
const gyroBadge = document.getElementById('gyro-badge');
const gyroReadout = document.getElementById('gyro-readout');
const tallyDot = document.getElementById('tally-dot');
const scrubber = document.getElementById('timeline-scrubber');
const timecodeDisplay = document.getElementById('timecode-display');
const frameDisplay = document.getElementById('frame-display');
const playPauseBtn = document.getElementById('btn-play-pause');
const fpsCounter = document.getElementById('fps-counter');
const inspectorPanel = document.getElementById('inspector-panel');
const mocapStatusText = document.getElementById('mocap-status-text');
const trackingReticle = document.getElementById('tracking-reticle');
const trackingReticleLabel = document.getElementById('tracking-reticle-label');
const studioToast = document.getElementById('studio-toast');
const selectedObjBadge = document.getElementById('selected-obj-badge');

let toastTimer = null;
function showToast(msg) {
  studioToast.textContent = msg;
  studioToast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => studioToast.classList.add('hidden'), 3200);
}

// Renderer Setup (Software-GPU Safe + Hardware ACES Filmic)
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
const gl = renderer.getContext();
let isSoftwareWebGL = false;
try {
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const rStr = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
  isSoftwareWebGL = /SwiftShader|llvmpipe|Software|Mesa OffScreen/i.test(rStr);
} catch {
  isSoftwareWebGL = false;
}

renderer.setPixelRatio(isSoftwareWebGL ? 1 : Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = !isSoftwareWebGL;
renderer.shadowMap.type = THREE.PCFShadowMap;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x111419);

if (!isSoftwareWebGL) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.30;
}

const camera = new THREE.PerspectiveCamera(35, window.innerWidth / window.innerHeight, 0.05, 80);
camera.position.set(-0.38, 1.54, 3.28);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.target.set(-0.22, 1.12, -0.95);
controls.enabled = false;

// 3D TransformControls Gizmo for Moving/Rotating/Scaling Props, Decor & Characters
const transformControls = new TransformControls(camera, renderer.domElement);
transformControls.setSize(0.75);
scene.add(transformControls);

let needsRender = true;
function requestRender() { needsRender = true; }

controls.addEventListener('change', requestRender);
transformControls.addEventListener('change', requestRender);
transformControls.addEventListener('dragging-changed', (ev) => {
  if (state.cameraMode === 'ORBIT') controls.enabled = !ev.value;
});

// Studio Lighting Rig
const lights = {};
function setupStudioLighting() {
  lights.hemi = new THREE.HemisphereLight(0xd9e8ff, 0x453526, isSoftwareWebGL ? 0.85 : 0.55);
  scene.add(lights.hemi);

  const key = new THREE.DirectionalLight(0xfff3e2, 1.50);
  key.position.set(-4.2, 3.2, 1.8);
  key.target.position.set(0.2, 0.8, -0.8);
  key.castShadow = !isSoftwareWebGL;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.near = 0.5; key.shadow.camera.far = 18;
  key.shadow.camera.left = -6; key.shadow.camera.right = 7;
  key.shadow.camera.top = 5; key.shadow.camera.bottom = -4;
  key.shadow.bias = -0.0006;
  scene.add(key, key.target);
  lights.key = key;

  lights.fill = new THREE.DirectionalLight(0xcbe2ff, 0.60);
  lights.fill.position.set(2.4, 2.2, 2.5);
  scene.add(lights.fill);

  lights.rim = new THREE.DirectionalLight(0xffcb8c, 1.20);
  lights.rim.position.set(0.4, 2.9, -3.2);
  scene.add(lights.rim);

  lights.deskLamp = new THREE.PointLight(0xffb45c, 2.4, 4.5, 1.6);
  lights.deskLamp.position.set(-1.22, 1.14, 0.10);
  scene.add(lights.deskLamp);

  lights.neonWash = new THREE.PointLight(0xff5e40, 2.0, 4.5, 1.6);
  lights.neonWash.position.set(2.70, 2.30, -3.60);
  scene.add(lights.neonWash);

  lights.confKey = new THREE.PointLight(0xfff0db, 4.8, 6.0, 1.4);
  lights.confKey.position.set(6.45, 2.05, -0.72);
  scene.add(lights.confKey);

  lights.confRim = new THREE.PointLight(0xffb86b, 3.6, 5.0, 1.4);
  lights.confRim.position.set(4.70, 2.25, -2.15);
  scene.add(lights.confRim);

  lights.confPractical = new THREE.PointLight(0xffa94d, 2.2, 3.8, 1.6);
  lights.confPractical.position.set(5.88, 1.05, -2.18);
  scene.add(lights.confPractical);

  if (isSoftwareWebGL) {
    const chk = document.getElementById('chk-shadows');
    if (chk) chk.checked = false;
  }
}
setupStudioLighting();

// Scene Content Group (exported cleanly without lights/gizmos)
const stageContentGroup = new THREE.Group();
stageContentGroup.name = 'SitcomStage_ExportRoot';
scene.add(stageContentGroup);

let mixer = null;
let maxClipDuration = (FRAME_END - FRAME_START) / FPS;
const sceneEntries = []; // { obj, layerId, selectable }
const originalMaterials = new Map();
const actorRigs = {};

const clayMaterial = new THREE.MeshStandardMaterial({ color: 0xc9c3b8, roughness: 0.78, metalness: 0.04 });
const wireMaterial = new THREE.MeshBasicMaterial({ color: 0x7cb8d8, wireframe: true });

// 3D Skeleton / Bone Visualizer Overlay
const skeletonOverlayGroup = new THREE.Group();
skeletonOverlayGroup.visible = false;
scene.add(skeletonOverlayGroup);
const skeletonLinks = [];
const jointGeo = new THREE.SphereGeometry(0.017, 10, 8);
const jointMat = new THREE.MeshBasicMaterial({ color: 0x49c5aa, depthTest: false, transparent: true, opacity: 0.92 });
const boneLineMat = new THREE.LineBasicMaterial({ color: 0xe69d3c, depthTest: false, transparent: true, opacity: 0.85 });

// Multi-Camera Mocap Manager & Phone Gyro VCam
const multiCamMocap = new MultiCamMocapManager({
  onStatus: (msg) => {
    mocapStatusText.textContent = msg;
    updateStatusBadges();
  },
  onChannelsChanged: (channels) => {
    renderMocapChannelsUI(channels);
    updateStatusBadges();
    requestRender();
  },
});

const gyroVCam = new GyroVCamController({
  onStatus: (msg) => {
    showToast(msg);
    updateStatusBadges();
  },
});

// QR / Barcode Tagged Object Registry & Live Camera Code Scanner
const markerRegistry = new Map(); // code -> Object3D
let lastTaggedCode = null;
let lastScannedCode = null;
const qrScanStatusEl = document.getElementById('qr-scan-status');

const codeScanner = new LiveCodeScanner({
  onDetected: (det) => {
    lastScannedCode = det;
    if (qrScanStatusEl) qrScanStatusEl.textContent = `QR: ${det.code.slice(0, 12)}`;
    if (markerRegistry.has(det.code)) {
      if (state.trackTarget !== 'qr') {
        state.trackTarget = 'qr';
        const sel = document.getElementById('select-track-target');
        if (sel) sel.value = 'qr';
      }
      requestRender();
    }
  },
});

// Remote Phone Gyroscope Stream from Reji Control
let remoteGyroData = null;
let remoteGyroTimestamp = 0;

// Broadcast Reji Control Room Sync Host (Desktop BroadcastChannel + Cross-Device PeerJS WebRTC)
const rejiHostStatusEl = document.getElementById('reji-host-status');
const rejiBtnEl = document.getElementById('btn-open-reji');
const rejiHost = new RejiSyncHost({
  onStatus: (msg) => {
    if (rejiHostStatusEl) rejiHostStatusEl.textContent = msg;
  },
  onConnectionCount: (count, room) => {
    if (rejiBtnEl) rejiBtnEl.textContent = count > 0 ? `Reji (${count})` : 'Reji';
    const roomEl = document.getElementById('reji-room-code');
    if (roomEl && room) roomEl.textContent = room;
  },
  onCommand: (cmd, payload) => {
    handleRejiCommand(cmd, payload || {});
  },
});
const rejiRoomCodeEl = document.getElementById('reji-room-code');
if (rejiRoomCodeEl) rejiRoomCodeEl.textContent = rejiHost.roomCode;

function lensToFovDeg(lensMm) {
  return 2 * Math.atan(SENSOR_HEIGHT_MM / (2 * Math.max(12, lensMm))) * (180 / Math.PI);
}

function setLensOverride(lensMm) {
  state.lensOverrideMm = THREE.MathUtils.clamp(Math.round(lensMm), 16, 135);
  state.currentLensMm = state.lensOverrideMm;
  activeLensLabel.textContent = `${state.currentLensMm}mm`;
  requestRender();
}

function adjustZoom(deltaMm) {
  const base = state.lensOverrideMm ?? state.currentLensMm ?? 35;
  setLensOverride(base + deltaMm);
}

function resetZoom() {
  state.lensOverrideMm = null;
  showToast('Optical zoom reset to native camera lens');
  requestRender();
}

function setActorAction(actorId, action) {
  state.actorActions[actorId] = action;
  if (actorId === state.fkActor) {
    document.querySelectorAll('[data-body-action]').forEach((b) => {
      b.classList.toggle('active', b.dataset.bodyAction === action);
    });
  }
  syncAnimationTime(state.currentFrame);
  requestRender();
}

function setActorHandPose(actorId, pose) {
  state.actorHandPoses[actorId] = pose;
  if (actorId === state.fkActor) {
    document.querySelectorAll('[data-hand-pose]').forEach((b) => {
      b.classList.toggle('active', b.dataset.handPose === pose);
    });
  }
  requestRender();
}

// Live Broadcast WebM Video Recorder & PNG Snapshot
let videoRecorder = null;
let videoChunks = [];
function toggleVideoRecording() {
  const hdrBtn = document.getElementById('btn-rec-video');
  const panelBtn = document.getElementById('btn-rec-video-panel');
  const statusEl = document.getElementById('rec-video-status');

  if (videoRecorder && videoRecorder.state === 'recording') {
    videoRecorder.stop();
    hdrBtn?.classList.remove('rec-btn-live');
    if (hdrBtn) hdrBtn.textContent = 'Rec';
    panelBtn?.classList.remove('recording');
    if (panelBtn) panelBtn.textContent = 'Rec Video (.webm)';
    if (statusEl) statusEl.textContent = 'Saving…';
    return;
  }

  if (typeof MediaRecorder === 'undefined' || !renderer.domElement.captureStream) {
    showToast('Video recording is not supported on this browser.');
    return;
  }

  try {
    videoChunks = [];
    const stream = renderer.domElement.captureStream(30);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : 'video/webm';
    videoRecorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 4_500_000 });
    videoRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) videoChunks.push(ev.data);
    };
    videoRecorder.onstop = () => {
      const blob = new Blob(videoChunks, { type: 'video/webm' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sitcomstage3d_take_${Date.now()}.webm`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      if (statusEl) statusEl.textContent = 'Saved .webm';
      showToast(`Saved broadcast video (${Math.round(blob.size / 1024)} KB)`);
    };
    videoRecorder.start(250);
    hdrBtn?.classList.add('rec-btn-live');
    if (hdrBtn) hdrBtn.textContent = '● Stop';
    panelBtn?.classList.add('recording');
    if (panelBtn) panelBtn.textContent = 'Stop & Save .webm';
    if (statusEl) statusEl.textContent = 'REC ●';
    showToast('Recording live broadcast canvas (.webm)…');
  } catch (err) {
    showToast(`Video Rec error: ${err.message}`);
  }
}

function captureSnapshotPng() {
  renderer.render(scene, camera);
  const dataUrl = renderer.domElement.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = `sitcomstage3d_${state.resolvedCamera}_F${Math.round(state.currentFrame)}.png`;
  a.click();
  showToast('Saved high-res PNG snapshot!');
}

function handleRejiCommand(cmd, p) {
  if (cmd === 'set_camera' && p.mode) {
    setCameraMode(p.mode);
  } else if (cmd === 'zoom_delta') {
    adjustZoom(Number(p.deltaMm) || 0);
  } else if (cmd === 'set_lens' && p.lensMm) {
    setLensOverride(Number(p.lensMm));
  } else if (cmd === 'reset_zoom') {
    resetZoom();
  } else if (cmd === 'set_playing') {
    setPlaying(!!p.playing);
  } else if (cmd === 'step_frame') {
    setPlaying(false);
    const d = Number(p.delta) || 1;
    state.currentFrame = state.currentFrame + d;
    if (state.currentFrame < FRAME_START) state.currentFrame = FRAME_END;
    if (state.currentFrame > FRAME_END) state.currentFrame = FRAME_START;
    syncAnimationTime(state.currentFrame);
    updateTimelineUI(state.currentFrame);
  } else if (cmd === 'jump_frame' && p.frame) {
    state.currentFrame = THREE.MathUtils.clamp(Number(p.frame), FRAME_START, FRAME_END);
    syncAnimationTime(state.currentFrame);
    updateTimelineUI(state.currentFrame);
  } else if (cmd === 'set_action' && p.actorId && p.action) {
    setActorAction(p.actorId, p.action);
    showToast(`Reji Action: ${p.actorId.replace('Char_', '')} → ${p.action.toUpperCase()}`);
  } else if (cmd === 'set_hand_pose' && p.actorId && p.pose) {
    setActorHandPose(p.actorId, p.pose);
    showToast(`Reji Hand Pose: ${p.actorId.replace('Char_', '')} → ${p.pose.toUpperCase()}`);
  } else if (cmd === 'reset_rig') {
    const id = p.actorId || state.fkActor;
    setActorAction(id, 'timeline');
    setActorHandPose(id, 'relaxed');
    window.__resetAllManualFK?.();
  } else if (cmd === 'set_bones') {
    setShowBones(!!p.visible);
  } else if (cmd === 'set_track' && p.target) {
    state.trackTarget = p.target;
    trackInit = false;
    const sel = document.getElementById('select-track-target');
    if (sel) sel.value = p.target;
    requestRender();
  } else if (cmd === 'set_track_mode' && p.mode) {
    state.trackMode = p.mode;
    document.querySelectorAll('.target-btn[data-track-mode]').forEach((b) => b.classList.toggle('active', b.dataset.trackMode === p.mode));
    requestRender();
  } else if (cmd === 'set_lighting' && p.preset) {
    applyLightingPreset(p.preset);
  } else if (cmd === 'gyro_stream') {
    remoteGyroData = p;
    remoteGyroTimestamp = performance.now();
    updateStatusBadges();
    requestRender();
  } else if (cmd === 'gyro_stop') {
    remoteGyroData = null;
    updateStatusBadges();
    requestRender();
  }
}

async function renderRejiPairingQR() {
  const canvas = document.getElementById('reji-qr-canvas');
  if (!canvas) return;
  const url = rejiHost.getRejiUrl();
  try {
    const QRCode = await import('https://esm.sh/qrcode@1.5.4');
    const toCanvas = QRCode.toCanvas || QRCode.default?.toCanvas;
    if (toCanvas) {
      await toCanvas(canvas, url, { width: 184, margin: 2, color: { dark: '#0d1014', light: '#ffffff' } });
      return;
    }
  } catch {
    // Fallback offline visual QR
  }
  drawMarkerCanvas(canvas, rejiHost.roomCode, 'qr');
}

function updateStatusBadges() {
  const activeCount = multiCamMocap.channels.filter((c) => c.active).length;
  if (activeCount > 0) {
    mocapBadge.classList.remove('hidden');
    mocapBadge.textContent = `MOCAP · ${activeCount} CAM${activeCount > 1 ? 'S' : ''}`;
  } else {
    mocapBadge.classList.add('hidden');
  }
  const hasRemoteGyro = remoteGyroData && (performance.now() - remoteGyroTimestamp < 1600);
  const gyroLive = gyroVCam.enabled || hasRemoteGyro;
  gyroBadge.classList.toggle('hidden', !gyroLive);
  gyroBadge.textContent = hasRemoteGyro ? 'REMOTE GYRO' : 'GYRO VCAM';
  document.getElementById('btn-quick-gyro').classList.toggle('active', gyroLive);
}

// =========================================================================
// EDITABLE LAYER SYSTEM & OBJECT SELECTION
// =========================================================================
function inferLayerId(obj) {
  if (obj.userData?.layerId) return obj.userData.layerId;
  const n = obj.name || '';
  if (n.startsWith('Set_Ceiling_') || n.startsWith('Set_LED_') || n.startsWith('Set_Acoustic_')) return '04_Ceiling';
  if (n.startsWith('Set_') || obj.userData?.sitcom_collection === '01_Set') return '01_Set';
  if (n.startsWith('Char_') || n.startsWith('Armature_') || n.startsWith('EyeTarget_') || obj.userData?.sitcom_collection === '03_Characters') return '03_Characters';
  if (n.startsWith('Decor_') || n.startsWith('Prop_Custom_')) return '06_Custom_Decor';
  if (n.startsWith('Prop_') || obj.userData?.sitcom_collection === '02_Props') return '02_Props';
  return null;
}

function registerLayerObject(obj, layerId, selectable = true) {
  obj.userData.layerId = layerId;
  sceneEntries.push({ obj, layerId, selectable });
  obj.traverse((n) => {
    if (n.isMesh && !originalMaterials.has(n)) {
      originalMaterials.set(n, n.material);
      if (state.shadingMode === 'clay') n.material = clayMaterial;
      else if (state.shadingMode === 'wire') n.material = wireMaterial;
    }
  });
}

function getLayerById(id) {
  return state.layers.find((l) => l.id === id);
}

function applyLayerVisibility() {
  const overheadHideCeil = state.cameraMode === 'Cam_QA_Overhead';
  for (const entry of sceneEntries) {
    const layer = getLayerById(entry.layerId);
    if (!layer) continue;
    let vis = layer.visible;
    if (state.soloLayerId) vis = (entry.layerId === state.soloLayerId);
    if (entry.layerId === '04_Ceiling' && overheadHideCeil) vis = false;
    entry.obj.visible = vis;
  }
  requestRender();
}

function selectObject(obj) {
  if (obj) {
    const entry = sceneEntries.find((e) => e.obj === obj);
    const layer = entry ? getLayerById(entry.layerId) : null;
    if (layer && layer.locked) {
      showToast(`Layer "${layer.name}" is locked. Unlock it in Layers tab.`);
      return;
    }
  }
  state.selectedObject = obj || null;
  if (state.selectedObject) {
    transformControls.attach(state.selectedObject);
    transformControls.setMode(state.gizmoMode);
    selectedObjBadge.textContent = state.selectedObject.name.slice(0, 18);
    const objLayer = state.selectedObject.userData.layerId || state.activeLayerId;
    const selLayerEl = document.getElementById('select-obj-layer');
    if (selLayerEl) selLayerEl.value = objLayer;
  } else {
    transformControls.detach();
    selectedObjBadge.textContent = 'None';
  }
  renderLayerObjectsList();
  requestRender();
}

function renderLayersUI() {
  const listEl = document.getElementById('layers-list');
  const assignEl = document.getElementById('select-obj-layer');
  document.getElementById('btn-clear-solo').classList.toggle('hidden', !state.soloLayerId);

  listEl.innerHTML = '';
  assignEl.innerHTML = '';

  for (const layer of state.layers) {
    const count = sceneEntries.filter((e) => e.layerId === layer.id).length;

    const opt = document.createElement('option');
    opt.value = layer.id;
    opt.textContent = layer.name;
    assignEl.appendChild(opt);

    const row = document.createElement('div');
    row.className = `layer-row${state.activeLayerId === layer.id ? ' active-layer' : ''}`;

    row.innerHTML = `
      <span class="layer-swatch" style="background:${layer.color}"></span>
      <button class="layer-name-btn" title="Select active layer / double-click to rename">${layer.name}</button>
      <span class="layer-count mono">${count}</span>
      <button class="layer-ctrl ${layer.visible ? 'on' : ''}" data-act="vis" title="Toggle Visibility">${layer.visible ? 'Vis' : 'Off'}</button>
      <button class="layer-ctrl ${layer.locked ? 'warn' : ''}" data-act="lock" title="Lock / Unlock Layer">${layer.locked ? 'Lck' : 'Edt'}</button>
      <button class="layer-ctrl ${state.soloLayerId === layer.id ? 'warn' : ''}" data-act="solo" title="Solo Layer">S</button>
    `;

    const nameBtn = row.querySelector('.layer-name-btn');
    nameBtn.addEventListener('click', () => {
      state.activeLayerId = layer.id;
      renderLayersUI();
    });
    nameBtn.addEventListener('dblclick', () => {
      const renamed = window.prompt('Rename layer:', layer.name);
      if (renamed && renamed.trim()) {
        layer.name = renamed.trim();
        renderLayersUI();
      }
    });

    row.querySelector('[data-act="vis"]').addEventListener('click', () => {
      layer.visible = !layer.visible;
      applyLayerVisibility();
      renderLayersUI();
    });
    row.querySelector('[data-act="lock"]').addEventListener('click', () => {
      layer.locked = !layer.locked;
      if (layer.locked && state.selectedObject?.userData.layerId === layer.id) selectObject(null);
      renderLayersUI();
    });
    row.querySelector('[data-act="solo"]').addEventListener('click', () => {
      state.soloLayerId = state.soloLayerId === layer.id ? null : layer.id;
      applyLayerVisibility();
      renderLayersUI();
    });

    listEl.appendChild(row);
  }

  if (state.selectedObject?.userData.layerId) {
    assignEl.value = state.selectedObject.userData.layerId;
  } else {
    assignEl.value = state.activeLayerId;
  }
  renderLayerObjectsList();
}

function renderLayerObjectsList() {
  const el = document.getElementById('layer-objects-list');
  el.innerHTML = '';
  const items = sceneEntries.filter((e) => e.layerId === state.activeLayerId && e.selectable);
  if (items.length === 0) {
    el.innerHTML = '<div class="muted" style="padding:4px 6px;font-size:10.5px;">Empty layer — spawn or import objects.</div>';
    return;
  }
  for (const entry of items.slice(0, 40)) {
    const btn = document.createElement('button');
    btn.className = `layer-obj-item${state.selectedObject === entry.obj ? ' selected' : ''}`;
    btn.textContent = entry.obj.name || 'Unnamed_Object';
    btn.addEventListener('click', () => selectObject(entry.obj));
    el.appendChild(btn);
  }
}

// =========================================================================
// HUMANOID BONE REGISTRATION & SKELETON VISUALIZER
// =========================================================================
function normalizeBoneKey(rawName) {
  const n = rawName
    .replace(/^mixamorig:?/i, '')
    .replace(/^(Armature_|J_Bip_[CLR]_)/i, '')
    .replace(/([._]\d+)+$/, '');
  const map = {
    Pelvis: 'Pelvis', Hips: 'Pelvis',
    Spine: 'Spine', Spine1: 'Spine',
    Chest: 'Chest', Spine2: 'Chest', UpperChest: 'Chest',
    Neck: 'Neck', Head: 'Head', Jaw: 'Jaw',
    Eye_L: 'Eye_L', LeftEye: 'Eye_L', Eye_R: 'Eye_R', RightEye: 'Eye_R',
    Eyelid_L: 'Eyelid_L', Eyelid_R: 'Eyelid_R',
    Brow_L: 'Brow_L', Brow_R: 'Brow_R',
    UpperArm_L: 'UpperArm_L', LeftArm: 'UpperArm_L', LeftUpperArm: 'UpperArm_L',
    Forearm_L: 'Forearm_L', LeftForeArm: 'Forearm_L', LeftLowerArm: 'Forearm_L',
    Hand_L: 'Hand_L', LeftHand: 'Hand_L',
    UpperArm_R: 'UpperArm_R', RightArm: 'UpperArm_R', RightUpperArm: 'UpperArm_R',
    Forearm_R: 'Forearm_R', RightForeArm: 'Forearm_R', RightLowerArm: 'Forearm_R',
    Hand_R: 'Hand_R', RightHand: 'Hand_R',
    Thigh_L: 'Thigh_L', LeftUpLeg: 'Thigh_L', Shin_L: 'Shin_L', LeftLeg: 'Shin_L', Foot_L: 'Foot_L', LeftFoot: 'Foot_L',
    Thigh_R: 'Thigh_R', RightUpLeg: 'Thigh_R', Shin_R: 'Shin_R', RightLeg: 'Shin_R', Foot_R: 'Foot_R', RightFoot: 'Foot_R',
  };
  return map[n] || null;
}

function registerActorRig(actorId, armRoot, displayLabel = null) {
  const rig = { root: armRoot, bones: {}, restQuats: {}, restPos: {} };
  armRoot.traverse((node) => {
    const key = normalizeBoneKey(node.name);
    if (key && !rig.bones[key]) {
      rig.bones[key] = node;
      rig.restQuats[key] = node.quaternion.clone();
      rig.restPos[key] = node.position.clone();
    }
  });
  actorRigs[actorId] = rig;

  const boneSet = new Set(Object.values(rig.bones));
  for (const bone of boneSet) {
    const jm = new THREE.Mesh(jointGeo, jointMat);
    jm.renderOrder = 999;
    skeletonOverlayGroup.add(jm);
    let line = null;
    if (bone.parent && boneSet.has(bone.parent)) {
      const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
      line = new THREE.Line(geo, boneLineMat);
      line.renderOrder = 998;
      skeletonOverlayGroup.add(line);
    }
    skeletonLinks.push({ bone, parentBone: (bone.parent && boneSet.has(bone.parent)) ? bone.parent : null, jointMesh: jm, line });
  }

  // Upgrade hands with articulated 5-finger geometry (Thumb, Index, Middle, Ring, Pinky)
  attachArticulatedFingers(rig);

  if (displayLabel) {
    for (const selId of ['select-fk-actor', 'select-track-target']) {
      const sel = document.getElementById(selId);
      const val = selId === 'select-track-target' ? `actor:${actorId}` : actorId;
      if (sel && !Array.from(sel.options).some((o) => o.value === val)) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = selId === 'select-track-target' ? `Actor: ${displayLabel}` : displayLabel;
        sel.appendChild(opt);
      }
    }
  }
}

const _tmpV1 = new THREE.Vector3();
const _tmpV2 = new THREE.Vector3();
function updateSkeletonVisualizer() {
  if (!skeletonOverlayGroup.visible) return;
  scene.updateMatrixWorld(true);
  for (const item of skeletonLinks) {
    item.bone.getWorldPosition(_tmpV1);
    item.jointMesh.position.copy(_tmpV1);
    if (item.line && item.parentBone) {
      item.parentBone.getWorldPosition(_tmpV2);
      const pos = item.line.geometry.attributes.position;
      pos.setXYZ(0, _tmpV2.x, _tmpV2.y, _tmpV2.z);
      pos.setXYZ(1, _tmpV1.x, _tmpV1.y, _tmpV1.z);
      pos.needsUpdate = true;
    }
  }
}

const _deltaEuler = new THREE.Euler(0, 0, 0, 'XYZ');
const _deltaQuat = new THREE.Quaternion();
function applyBoneOffset(rig, boneKey, rxDeg, ryDeg, rzDeg, useRestBase = false) {
  const b = rig.bones[boneKey];
  if (!b) return;
  _deltaEuler.set(rxDeg * DEG2RAD, ryDeg * DEG2RAD, rzDeg * DEG2RAD, 'XYZ');
  _deltaQuat.setFromEuler(_deltaEuler);
  if (useRestBase && rig.restQuats[boneKey]) {
    b.quaternion.copy(rig.restQuats[boneKey]).multiply(_deltaQuat);
  } else {
    b.quaternion.multiply(_deltaQuat);
  }
}

function applyAllActorMocapAndFK(routedMocap, actionTimeSec) {
  // 1. Apply Full-Body Physical Locomotion / Actions per Actor (Stand, Sit, Walk, Run, Crouch, Wave)
  for (const [actorId, action] of Object.entries(state.actorActions)) {
    if (!action || action === 'timeline') continue;
    const rig = actorRigs[actorId];
    if (!rig) continue;
    const isSeatedRig = actorId === 'Char_A_Alex' || actorId === 'Char_B_Maya';
    applyBodyAction(rig, action, actionTimeSec, isSeatedRig);
  }

  // 2. Apply Multi-Camera routed actor channels (multiple actors can be driven simultaneously!)
  if (routedMocap && routedMocap.actors) {
    for (const [actorId, d] of Object.entries(routedMocap.actors)) {
      const rig = actorRigs[actorId];
      if (!rig) continue;
      applyBoneOffset(rig, 'Chest', d.spinePitch, d.spineYaw, 0, true);
      applyBoneOffset(rig, 'Head', d.headPitch, d.headYaw, d.headRoll, true);
      applyBoneOffset(rig, 'Jaw', d.jawOpen * 26, 0, 0, true);
      applyBoneOffset(rig, 'Eyelid_L', d.blinkL * 42, 0, 0, true);
      applyBoneOffset(rig, 'Eyelid_R', d.blinkR * 42, 0, 0, true);
      applyBoneOffset(rig, 'Eye_L', d.eyeLookY * 14, d.eyeLookX * 18, 0, true);
      applyBoneOffset(rig, 'Eye_R', d.eyeLookY * 14, d.eyeLookX * 18, 0, true);
      if (rig.bones.Brow_L && rig.restPos.Brow_L) {
        rig.bones.Brow_L.position.copy(rig.restPos.Brow_L);
        rig.bones.Brow_L.position.y += d.browL * 0.010;
      }
      if (rig.bones.Brow_R && rig.restPos.Brow_R) {
        rig.bones.Brow_R.position.copy(rig.restPos.Brow_R);
        rig.bones.Brow_R.position.y += d.browR * 0.010;
      }
      applyBoneOffset(rig, 'UpperArm_L', d.armLPitch, 0, d.armLRoll, true);
      applyBoneOffset(rig, 'Forearm_L', d.elbowL, 0, 0, true);
      applyBoneOffset(rig, 'UpperArm_R', d.armRPitch, 0, d.armRRoll, true);
      applyBoneOffset(rig, 'Forearm_R', d.elbowR, 0, 0, true);
    }
  }

  // 3. Apply Manual Full-Body Hand/Foot/Leg/Torso/Head FK Sliders on selected FK Actor
  if (state.manualRigActive) {
    const rig = actorRigs[state.fkActor];
    if (rig) {
      applyFullBodyManualFK(rig, state.manualRig);
    }
  }

  // 4. Apply 5-Finger Articulated Hand Poses & Curl/Spread per Actor
  for (const [actorId, rig] of Object.entries(actorRigs)) {
    const pose = state.actorHandPoses[actorId] || 'relaxed';
    const isSel = actorId === state.fkActor;
    const curlL = isSel ? state.fingerCurlL : 0;
    const curlR = isSel ? state.fingerCurlR : 0;
    const spread = isSel ? state.fingerSpread : 0;
    applyHandPose(rig, 'L', pose, curlL, spread);
    applyHandPose(rig, 'R', pose, curlR, spread);
  }
}

// =========================================================================
// MULTI-CAMERA CHANNEL UI RENDERER
// =========================================================================
function buildRoleOptions(currentRole) {
  const actors = Object.keys(actorRigs);
  const opts = [
    ...actors.map((a) => ({ val: `actor:${a}`, label: `Actor Rig → ${a.replace('Char_', '')}` })),
    { val: 'camera:ACTIVE', label: 'Virtual Cam → Active Cam' },
    { val: 'camera:Cam_Wide_Master', label: 'Virtual Cam → Wide Master' },
    { val: 'camera:Cam_Handheld_A', label: 'Virtual Cam → Handheld' },
    { val: 'camera:Cam_Confessional', label: 'Virtual Cam → Confessional' },
    ...actors.map((a) => ({ val: `hybrid:${a}`, label: `Hybrid → ${a.replace('Char_', '')} + VCam` })),
    { val: 'track:VIDEO_CENTROID', label: 'Video Auto-Tracker Feed' },
  ];
  return opts
    .map((o) => `<option value="${o.val}" ${o.val === currentRole ? 'selected' : ''}>${o.label}</option>`)
    .join('');
}

function renderMocapChannelsUI(channels) {
  const wrap = document.getElementById('mocap-channels-list');
  wrap.innerHTML = '';
  for (const ch of channels) {
    const card = document.createElement('div');
    card.className = 'mocap-channel-card';
    card.innerHTML = `
      <div class="channel-top">
        <span class="mono">${ch.label}</span>
        <button class="channel-remove" title="Disconnect camera">×</button>
      </div>
      <canvas class="channel-canvas" width="240" height="80"></canvas>
      <select class="compact-select">${buildRoleOptions(ch.role)}</select>
    `;
    const canvas = card.querySelector('canvas');
    multiCamMocap.bindChannelCanvas(ch.id, canvas);

    card.querySelector('.channel-remove').addEventListener('click', () => multiCamMocap.removeChannel(ch.id));
    card.querySelector('select').addEventListener('change', (e) => multiCamMocap.setChannelRole(ch.id, e.target.value));
    wrap.appendChild(card);
  }
}

// =========================================================================
// CAMERA, GYRO VCAM & VIDEO/OBJECT/ACTOR AUTO-TRACKING ENGINE
// =========================================================================
function resolveBeatForFrame(frame) {
  if (frame < 121) return { idx: 0, cam: 'Cam_Wide_Master', label: 'Beat 1 — Wide Establishing' };
  if (frame < 241) return { idx: 1, cam: 'Cam_Handheld_A', label: 'Beat 2 — Whip-Pan & Snap-Zoom' };
  return { idx: 2, cam: 'Cam_Confessional', label: 'Beat 3 — Confessional Cutaway' };
}

function getCameraSample(camName, frame) {
  if (!state.manifest?.cameras?.[camName]) return null;
  const entry = state.manifest.cameras[camName];
  if (entry.animated && Array.isArray(entry.frames) && entry.frames.length > 0) {
    const clamped = Math.max(121, Math.min(240, frame));
    const idx = Math.floor(clamped - 121);
    const nextIdx = Math.min(entry.frames.length - 1, idx + 1);
    const frac = clamped - Math.floor(clamped);
    const a = entry.frames[idx], b = entry.frames[nextIdx];
    return {
      pos: [THREE.MathUtils.lerp(a.pos[0], b.pos[0], frac), THREE.MathUtils.lerp(a.pos[1], b.pos[1], frac), THREE.MathUtils.lerp(a.pos[2], b.pos[2], frac)],
      target: [THREE.MathUtils.lerp(a.target[0], b.target[0], frac), THREE.MathUtils.lerp(a.target[1], b.target[1], frac), THREE.MathUtils.lerp(a.target[2], b.target[2], frac)],
      lens_mm: THREE.MathUtils.lerp(a.lens_mm, b.lens_mm, frac),
      fov_deg: THREE.MathUtils.lerp(a.fov_deg, b.fov_deg, frac),
    };
  }
  return entry.default;
}

const _camPos = new THREE.Vector3();
const _camTgt = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _trackWorldPos = new THREE.Vector3();
const _trackNdc = new THREE.Vector3();
const _smoothTrackPos = new THREE.Vector3();
let trackInit = false;

function resolveTrackingTarget(routedMocap) {
  if (state.trackTarget === 'off') return null;

  if (state.trackTarget.startsWith('actor:')) {
    const actorId = state.trackTarget.split(':')[1];
    const rig = actorRigs[actorId];
    const bone = rig?.bones?.Head || rig?.bones?.Chest || rig?.root;
    if (!bone) return null;
    bone.getWorldPosition(_trackWorldPos);
    return { pos: _trackWorldPos, label: actorId.replace('Char_', '').toUpperCase() };
  }

  if (state.trackTarget === 'selected') {
    if (!state.selectedObject) return null;
    const box = new THREE.Box3().setFromObject(state.selectedObject);
    box.getCenter(_trackWorldPos);
    const tag = state.selectedObject.userData?.markerCode;
    return {
      pos: _trackWorldPos,
      label: tag ? `QR:${tag} · ${state.selectedObject.name.toUpperCase()}` : `LOCK · ${state.selectedObject.name.toUpperCase()}`,
    };
  }

  if (state.trackTarget === 'qr') {
    // 1. Prefer live webcam scanned code if it matches a tagged 3D object
    if (lastScannedCode && markerRegistry.has(lastScannedCode.code)) {
      const taggedObj = markerRegistry.get(lastScannedCode.code);
      if (taggedObj && taggedObj.parent) {
        const box = new THREE.Box3().setFromObject(taggedObj);
        box.getCenter(_trackWorldPos);
        return { pos: _trackWorldPos, label: `QR SCAN · ${lastScannedCode.code}` };
      }
    }
    // 2. Otherwise lock onto selected tagged object or most recently tagged QR/barcode 3D object
    const selectedTag = state.selectedObject?.userData?.markerCode;
    const targetCode = selectedTag || lastTaggedCode;
    if (targetCode && markerRegistry.has(targetCode)) {
      const taggedObj = markerRegistry.get(targetCode);
      if (taggedObj && taggedObj.parent) {
        const box = new THREE.Box3().setFromObject(taggedObj);
        box.getCenter(_trackWorldPos);
        return { pos: _trackWorldPos, label: `QR · ${targetCode}` };
      }
    }
    // 3. Fallback: if a live webcam sees any physical QR/barcode, project its position into stage space
    if (lastScannedCode && performance.now() - lastScannedCode.timestamp < 2500) {
      _trackWorldPos.set(lastScannedCode.x * 1.4, 1.18 + lastScannedCode.y * 0.55, -0.85);
      return { pos: _trackWorldPos, label: `LIVE CODE · ${lastScannedCode.code}` };
    }
    return null;
  }

  if (state.trackTarget === 'video') {
    const c = routedMocap?.videoCentroid || { x: 0, y: 0, z: 0 };
    // Project live video centroid into main desk stage space
    _trackWorldPos.set(c.x * 1.45, 1.20 + c.y * 0.55, -0.85 + c.z * 0.5);
    return { pos: _trackWorldPos, label: 'VIDEO CENTROID' };
  }
  return null;
}

function updateCameraAndTracking(frame, routedMocap, gyroData) {
  const beat = resolveBeatForFrame(frame);
  document.querySelectorAll('.beat-chip').forEach((chip, i) => chip.classList.toggle('active', i === beat.idx));
  activeBeatLabel.textContent = beat.label;

  const camName = state.cameraMode === 'AUTO' ? beat.cam : state.cameraMode;
  state.resolvedCamera = camName;

  // Check if any connected mocap camera is routed to steer this camera (or ACTIVE)
  const vcamMocap = routedMocap?.cameras?.[camName] || routedMocap?.cameras?.['ACTIVE'] || null;
  const trackInfo = resolveTrackingTarget(routedMocap);

  if (state.cameraMode === 'ORBIT') {
    tallyDot.classList.add('orbit');
    activeCamLabel.textContent = gyroData ? 'GYRO · FREE ORBIT' : 'FREE ORBIT STUDIO CAM';
    const orbitLens = state.lensOverrideMm ?? 38;
    state.currentLensMm = orbitLens;
    const orbitFov = state.lensOverrideMm ? lensToFovDeg(orbitLens) : 38;
    if (Math.abs(camera.fov - orbitFov) > 0.02) {
      camera.fov = orbitFov;
      camera.updateProjectionMatrix();
    }
    activeLensLabel.textContent = `${Math.round(orbitLens)}mm${state.lensOverrideMm ? ' Z' : ''}`;
    controls.enabled = !transformControls.dragging;
    controls.update();
    if (trackInfo && state.trackMode !== 'reticle') {
      controls.target.lerp(trackInfo.pos, 0.12);
      camera.lookAt(controls.target);
    }
    if (gyroData) {
      camera.rotation.order = 'YXZ';
      camera.rotation.y += gyroData.yawRad * 0.04;
      camera.rotation.x += gyroData.pitchRad * 0.04;
      camera.rotation.z = gyroData.rollRad * 0.5;
    }
  } else {
    controls.enabled = false;
    tallyDot.classList.remove('orbit');
    const sample = getCameraSample(camName, frame);
    if (sample) {
      _camPos.set(sample.pos[0], sample.pos[1], sample.pos[2]);
      _camTgt.set(sample.target[0], sample.target[1], sample.target[2]);

      // Apply Multi-Cam VCam Mocap offsets
      if (vcamMocap) {
        _camFwd.subVectors(_camTgt, _camPos).normalize();
        _camRight.crossVectors(_camFwd, camera.up).normalize();
        _camPos.addScaledVector(_camRight, vcamMocap.camOffsetX * 0.78);
        _camPos.y += vcamMocap.camOffsetY * 0.45;
        _camPos.addScaledVector(_camFwd, -vcamMocap.camOffsetZ * 0.65);
        _camTgt.addScaledVector(_camRight, Math.sin(vcamMocap.camYaw * DEG2RAD) * 0.85);
        _camTgt.y += Math.sin(vcamMocap.camPitch * DEG2RAD) * 0.55;
      }

      // Apply Object / Actor / QR / Video Auto-Tracking
      if (trackInfo && state.trackMode !== 'reticle') {
        if (!trackInit) { _smoothTrackPos.copy(trackInfo.pos); trackInit = true; }
        else _smoothTrackPos.lerp(trackInfo.pos, 0.18);

        if (state.trackMode === 'follow') {
          _camPos.x = THREE.MathUtils.lerp(_camPos.x, _smoothTrackPos.x + 0.35, 0.45);
          _camPos.y = THREE.MathUtils.lerp(_camPos.y, _smoothTrackPos.y + 0.18, 0.35);
        }
        _camTgt.copy(_smoothTrackPos);
      }

      camera.position.copy(_camPos);
      camera.lookAt(_camTgt);

      // Apply Phone Gyroscope / Motion-Sensitive Attitude Offset on top of camera look
      if (gyroData) {
        camera.rotateY(gyroData.yawRad);
        camera.rotateX(gyroData.pitchRad);
        camera.rotateZ(gyroData.rollRad);
      }

      const activeLens = state.lensOverrideMm ?? sample.lens_mm;
      const targetFov = state.lensOverrideMm ? lensToFovDeg(state.lensOverrideMm) : sample.fov_deg;
      state.currentLensMm = activeLens;

      if (Math.abs(camera.fov - targetFov) > 0.02) {
        camera.fov = targetFov;
        camera.updateProjectionMatrix();
      }
      const prefix = gyroData ? 'GYRO · ' : (vcamMocap ? 'VCAM · ' : (state.cameraMode === 'AUTO' ? 'AUTO · ' : ''));
      activeCamLabel.textContent = `${prefix}${camName.toUpperCase()}`;
      activeLensLabel.textContent = `${Math.round(activeLens)}mm${state.lensOverrideMm ? ' Z' : ''}`;
    }
  }

  // Update Screen-Space Auto-Tracking Reticle Overlay
  if (trackInfo) {
    camera.updateMatrixWorld(true);
    _trackNdc.copy(trackInfo.pos).project(camera);
    const inFront = _trackNdc.z >= -1 && _trackNdc.z <= 1;
    if (inFront) {
      const sx = (_trackNdc.x * 0.5 + 0.5) * window.innerWidth;
      const sy = (-_trackNdc.y * 0.5 + 0.5) * window.innerHeight;
      const dist = camera.position.distanceTo(trackInfo.pos).toFixed(1);
      trackingReticle.style.left = `${sx}px`;
      trackingReticle.style.top = `${sy}px`;
      trackingReticleLabel.textContent = `TRACKING · ${trackInfo.label} · ${dist}m`;
      trackingReticle.classList.remove('hidden');
    } else {
      trackingReticle.classList.add('hidden');
    }
  } else {
    trackingReticle.classList.add('hidden');
    trackInit = false;
  }

  if (gyroData) {
    gyroReadout.textContent = `${Math.round(gyroData.yawDeg)}° / ${Math.round(gyroData.pitchDeg)}°`;
  }
}

// =========================================================================
// VIEWPORT RAYCAST SELECTION (Click Props / Decor / Characters to Transform)
// =========================================================================
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let pointerDownPos = { x: 0, y: 0 };

renderer.domElement.addEventListener('pointerdown', (e) => {
  pointerDownPos = { x: e.clientX, y: e.clientY };
});

renderer.domElement.addEventListener('pointerup', (e) => {
  if (transformControls.dragging) return;
  const moveDist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
  if (moveDist > 5) return; // was an orbit drag, not a click

  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

  raycaster.setFromCamera(pointer, camera);
  const pickableMeshes = [];
  for (const entry of sceneEntries) {
    const layer = getLayerById(entry.layerId);
    if (!entry.selectable || !entry.obj.visible || layer?.locked) continue;
    entry.obj.traverse((n) => { if (n.isMesh) pickableMeshes.push(n); });
  }

  const hits = raycaster.intersectObjects(pickableMeshes, false);
  if (hits.length > 0) {
    let target = hits[0].object;
    // Ascend to registered root object in sceneEntries
    while (target && !sceneEntries.some((en) => en.obj === target)) {
      target = target.parent;
    }
    if (target) {
      selectObject(target);
      showToast(`Selected: ${target.name} (W Move / E Rotate / R Scale)`);
    }
  }
});

// =========================================================================
// SHADING, LIGHTING, CAMERA & TIMELINE HELPERS
// =========================================================================
function applyShadingMode(mode) {
  state.shadingMode = mode;
  for (const [mesh, origMat] of originalMaterials.entries()) {
    if (mode === 'pbr') mesh.material = origMat;
    else if (mode === 'clay') mesh.material = clayMaterial;
    else if (mode === 'wire') mesh.material = wireMaterial;
  }
  document.querySelectorAll('.seg-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.shade === mode));
  requestRender();
}

function applyLightingPreset(preset) {
  document.querySelectorAll('.preset-btn[data-lighting]').forEach((btn) => btn.classList.toggle('active', btn.dataset.lighting === preset));
  if (preset === 'daylight') {
    lights.key.color.setHex(0xe8f3ff); lights.key.intensity = 1.95;
    lights.fill.intensity = 0.85; lights.rim.intensity = 0.90; lights.hemi.intensity = 0.72;
    scene.background.setHex(0x18202b);
  } else if (preset === 'latenight') {
    lights.key.color.setHex(0x9ab8e8); lights.key.intensity = 0.65;
    lights.fill.intensity = 0.25; lights.rim.intensity = 1.65; lights.hemi.intensity = 0.25;
    lights.deskLamp.intensity = 4.2; lights.neonWash.intensity = 3.8;
    scene.background.setHex(0x090b10);
  } else {
    lights.key.color.setHex(0xfff3e2); lights.key.intensity = 1.50;
    lights.fill.intensity = 0.55; lights.rim.intensity = 1.20;
    lights.hemi.intensity = isSoftwareWebGL ? 0.85 : 0.55;
    lights.deskLamp.intensity = 2.4; lights.neonWash.intensity = 2.0;
    scene.background.setHex(0x111419);
  }
  document.getElementById('slider-key').value = lights.key.intensity.toFixed(2);
  document.getElementById('val-key').textContent = lights.key.intensity.toFixed(2);
  document.getElementById('slider-rim').value = lights.rim.intensity.toFixed(2);
  document.getElementById('val-rim').textContent = lights.rim.intensity.toFixed(2);
  requestRender();
}

function setCameraMode(mode) {
  state.cameraMode = mode;
  document.querySelectorAll('.cam-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.cam === mode));
  if (mode === 'ORBIT') { camera.fov = 38; camera.updateProjectionMatrix(); }
  applyLayerVisibility();
  updateCameraAndTracking(state.currentFrame, null, null);
  requestRender();
}

function formatTimecode(frame) {
  const f0 = Math.max(0, Math.floor(frame) - 1);
  const pad = (n) => String(n).padStart(2, '0');
  return `00:00:${pad(Math.floor(f0 / FPS))}:${pad(f0 % FPS)}`;
}

function syncAnimationTime(frame) {
  if (!mixer) return;
  let evalFrame = frame;
  if (evalFrame >= 241.0 && evalFrame < 242.0) evalFrame = 242.0;
  mixer.setTime(THREE.MathUtils.clamp((evalFrame - FRAME_START + 0.25) / FPS, 0, maxClipDuration));
  requestRender();
}

function updateTimelineUI(frame) {
  const fInt = Math.round(frame);
  scrubber.value = String(fInt);
  timecodeDisplay.textContent = formatTimecode(frame);
  frameDisplay.textContent = `F${String(fInt).padStart(3, '0')} / ${FRAME_END}`;
}

function setPlaying(shouldPlay) {
  state.playing = shouldPlay;
  playPauseBtn.textContent = shouldPlay ? 'Pause' : 'Play';
  requestRender();
}

function setShowBones(visible) {
  state.showBones = visible;
  skeletonOverlayGroup.visible = visible;
  document.getElementById('chk-show-bones').checked = visible;
  document.getElementById('btn-toggle-bones').classList.toggle('active', visible);
  updateSkeletonVisualizer();
  requestRender();
}

// =========================================================================
// INITIAL STAGE LOAD
// =========================================================================
async function initStage() {
  try {
    loadingStatus.textContent = 'Loading scene_manifest.json…';
    loadingBar.style.width = '18%';
    const resp = await fetch('./assets/scene_manifest.json');
    if (!resp.ok) throw new Error(`Manifest HTTP ${resp.status}`);
    state.manifest = await resp.json();

    loadingStatus.textContent = 'Streaming sitcom_stage.glb (3.0 MB)…';
    const loader = new GLTFLoader();
    const gltf = await new Promise((resolve, reject) => {
      loader.load('./assets/sitcom_stage.glb', resolve, (xhr) => {
        if (xhr.total > 0) loadingBar.style.width = `${Math.min(92, 20 + Math.round((xhr.loaded / xhr.total) * 72))}%`;
      }, reject);
    });

    loadingStatus.textContent = 'Registering humanoid bone rigs & editable studio layers…';
    loadingBar.style.width = '96%';

    const root = gltf.scene;
    stageContentGroup.add(root);

    // Register top-level logical objects cleanly into editable layers
    for (const child of root.children) {
      const layerId = inferLayerId(child);
      if (layerId) {
        registerLayerObject(child, layerId, layerId !== '01_Set' && layerId !== '04_Ceiling');
      }
    }

    root.traverse((obj) => {
      if (obj.name === 'Armature_Char_A_Alex') registerActorRig('Char_A_Alex', obj);
      if (obj.name === 'Armature_Char_B_Maya') registerActorRig('Char_B_Maya', obj);
      if (obj.name === 'Armature_Char_C_Devon') registerActorRig('Char_C_Devon', obj);

      if (obj.isMesh) {
        if (!originalMaterials.has(obj)) originalMaterials.set(obj, obj.material);
        const isGlass = obj.name.includes('Glass_Pane') || obj.name.includes('Glass_Frosted');
        obj.castShadow = !isGlass && !obj.name.startsWith('Set_Floor') && !obj.name.startsWith('Set_Ceiling_RoofCap');
        obj.receiveShadow = !isGlass;
        if (isGlass && obj.material) {
          obj.material.transparent = true;
          obj.material.depthWrite = false;
        }
      }
    });

    if (gltf.animations?.length > 0) {
      mixer = new THREE.AnimationMixer(root);
      let longest = 0;
      for (const clip of gltf.animations) {
        mixer.clipAction(clip).play();
        longest = Math.max(longest, clip.duration);
      }
      if (longest > 0.1) maxClipDuration = longest;
    }

    renderLayersUI();
    syncAnimationTime(state.currentFrame);
    updateCameraAndTracking(state.currentFrame, null, null);
    updateTimelineUI(state.currentFrame);
    requestRender();

    loadingBar.style.width = '100%';
    loadingStatus.textContent = 'Studio ready.';
    setTimeout(() => loadingOverlay.classList.add('fade-out'), 180);
  } catch (err) {
    console.error('[SitcomStage-3D] Load error:', err);
    loadingStatus.textContent = `Error: ${err.message}`;
    loadingBar.style.background = '#dc4a3e';
  }
}

// =========================================================================
// EXPORT HELPER
// =========================================================================
function resolveExportTarget() {
  const scope = document.getElementById('select-export-scope').value;
  if (scope === 'selected') {
    if (!state.selectedObject) {
      showToast('Select an object first (or switch Scope to Full Studio Scene).');
      return null;
    }
    return { obj: state.selectedObject, name: state.selectedObject.name };
  }
  if (scope === 'layer') {
    const temp = new THREE.Group();
    temp.name = state.activeLayerId;
    const entries = sceneEntries.filter((e) => e.layerId === state.activeLayerId);
    if (entries.length === 0) { showToast('Active layer is empty.'); return null; }
    for (const e of entries) temp.add(e.obj.clone(true));
    return { obj: temp, name: state.activeLayerId };
  }
  if (scope === 'characters') {
    const temp = new THREE.Group();
    temp.name = 'SitcomStage_Characters';
    for (const e of sceneEntries.filter((x) => x.layerId === '03_Characters')) temp.add(e.obj.clone(true));
    return { obj: temp, name: 'sitcom_characters' };
  }
  return { obj: stageContentGroup, name: 'sitcom_stage_scene' };
}

// =========================================================================
// EVENT BINDING
// =========================================================================
function bindUIEvents() {
  // 4-Tab Inspector Navigation
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetTab = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach((b) => {
        const active = b.dataset.tab === targetTab;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('.tab-content').forEach((pane) => pane.classList.toggle('active', pane.id === `tab-${targetTab}`));
    });
  });

  // Multi-Camera Hardware Scan & Channel Actions
  const populateDevices = async () => {
    const list = await multiCamMocap.refreshDevices();
    const sel = document.getElementById('select-video-device');
    sel.innerHTML = '<option value="">Default Webcam (Auto)</option>';
    for (const d of list) {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label;
      sel.appendChild(opt);
    }
    showToast(`Found ${list.length} video camera device(s).`);
  };
  document.getElementById('btn-scan-cams').addEventListener('click', populateDevices);

  document.getElementById('btn-add-webcam').addEventListener('click', async () => {
    const deviceId = document.getElementById('select-video-device').value;
    const defaultRole = multiCamMocap.channels.length === 0 ? 'actor:Char_B_Maya' : 'camera:ACTIVE';
    await multiCamMocap.addChannel({ sourceType: 'webcam', deviceId, role: defaultRole });
    requestRender();
  });

  document.getElementById('btn-add-demo-cam').addEventListener('click', async () => {
    const roles = ['actor:Char_B_Maya', 'camera:ACTIVE', 'actor:Char_A_Alex', 'actor:Char_C_Devon'];
    const role = roles[multiCamMocap.channels.length % roles.length];
    await multiCamMocap.addChannel({ sourceType: 'demo', role });
    requestRender();
  });

  document.getElementById('btn-stop-all-mocap').addEventListener('click', () => {
    multiCamMocap.stopAll();
    requestRender();
  });

  const launchTwoCamPreset = async () => {
    multiCamMocap.stopAll();
    await multiCamMocap.addChannel({ sourceType: 'demo', role: 'actor:Char_B_Maya', label: 'Cam 1 · Actor Rig' });
    await multiCamMocap.addChannel({ sourceType: 'demo', role: 'camera:ACTIVE', label: 'Cam 2 · VCam Control' });
    showToast('2-Cam Split Active: Cam 1 drives Maya Rig · Cam 2 steers Virtual Camera');
    requestRender();
  };
  document.getElementById('btn-preset-2cam').addEventListener('click', launchTwoCamPreset);
  document.getElementById('btn-quick-multicam').addEventListener('click', launchTwoCamPreset);

  document.getElementById('btn-mocap-recenter').addEventListener('click', () => multiCamMocap.recenterAll());

  const recBtn = document.getElementById('btn-mocap-record');
  const expMocapBtn = document.getElementById('btn-mocap-export');
  recBtn.addEventListener('click', () => {
    const rec = multiCamMocap.toggleRecording();
    recBtn.classList.toggle('recording', rec);
    recBtn.textContent = rec ? 'Stop Rec' : 'Rec Take';
    if (!rec && multiCamMocap.recordedFrames.length > 0) {
      expMocapBtn.classList.remove('hidden');
      expMocapBtn.textContent = `Export Mocap JSON (${multiCamMocap.recordedFrames.length}f)`;
    }
  });
  expMocapBtn.addEventListener('click', () => multiCamMocap.exportRecording());

  // Phone Gyroscope VCam Controls
  const setGyroButtons = (mode) => {
    document.getElementById('btn-gyro-phone').classList.toggle('active', mode === 'phone');
    document.getElementById('btn-gyro-sim').classList.toggle('active', mode === 'sim');
    document.getElementById('btn-gyro-off').classList.toggle('active', mode === 'off');
  };
  document.getElementById('btn-gyro-phone').addEventListener('click', async () => {
    const hw = await gyroVCam.enableHardwareGyro();
    setGyroButtons(hw ? 'phone' : 'sim');
    requestRender();
  });
  document.getElementById('btn-gyro-sim').addEventListener('click', () => {
    gyroVCam.enableSimulator();
    setGyroButtons('sim');
    requestRender();
  });
  document.getElementById('btn-gyro-off').addEventListener('click', () => {
    gyroVCam.disable();
    setGyroButtons('off');
    gyroReadout.textContent = '0° / 0°';
    requestRender();
  });
  document.getElementById('btn-quick-gyro').addEventListener('click', async () => {
    if (gyroVCam.enabled) {
      gyroVCam.disable(); setGyroButtons('off'); gyroReadout.textContent = '0° / 0°';
    } else {
      const hw = await gyroVCam.enableHardwareGyro();
      setGyroButtons(hw ? 'phone' : 'sim');
    }
    requestRender();
  });
  document.getElementById('btn-gyro-recenter').addEventListener('click', () => gyroVCam.recenter());
  document.getElementById('slider-gyro-sens').addEventListener('input', (e) => {
    gyroVCam.sensitivity = parseFloat(e.target.value);
    document.getElementById('val-gyro-sens').textContent = `${gyroVCam.sensitivity.toFixed(1)}×`;
  });
  document.getElementById('slider-gyro-damp').addEventListener('input', (e) => {
    gyroVCam.damping = parseFloat(e.target.value);
    document.getElementById('val-gyro-damp').textContent = gyroVCam.damping.toFixed(2);
  });

  // Video / Object / Actor Auto-Tracking Controls
  document.getElementById('select-track-target').addEventListener('change', (e) => {
    state.trackTarget = e.target.value;
    trackInit = false;
    if (state.trackTarget === 'selected' && !state.selectedObject) {
      showToast('Click any 3D prop/object in viewport to lock tracking onto it.');
    }
    requestRender();
  });
  document.querySelectorAll('.target-btn[data-track-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.trackMode = btn.dataset.trackMode;
      document.querySelectorAll('.target-btn[data-track-mode]').forEach((b) => b.classList.toggle('active', b === btn));
      requestRender();
    });
  });

  // Multi-Format Import (FBX / OBJ / GLB / VRM) — Characters & Props
  const charInput = document.getElementById('import-char-input');
  const propInput = document.getElementById('import-prop-input');
  document.getElementById('btn-import-char').addEventListener('click', () => charInput.click());
  document.getElementById('btn-import-prop').addEventListener('click', () => propInput.click());

  const handleImport = async (file, kind) => {
    try {
      showToast(`Importing ${file.name}…`);
      const { object, baseName, format } = await importModelFile(file, kind);
      stageContentGroup.add(object);
      const targetLayer = kind === 'character' ? '03_Characters' : state.activeLayerId;
      registerLayerObject(object, targetLayer, true);
      if (kind === 'character') {
        registerActorRig(`Custom_${baseName}`, object, `${baseName} (${format.toUpperCase()})`);
      }
      renderLayersUI();
      selectObject(object);
      showToast(`Imported ${kind}: ${file.name} → ${targetLayer}`);
    } catch (err) {
      showToast(`Import failed: ${err.message}`);
    }
  };
  charInput.addEventListener('change', (e) => { if (e.target.files?.[0]) handleImport(e.target.files[0], 'character'); e.target.value = ''; });
  propInput.addEventListener('change', (e) => { if (e.target.files?.[0]) handleImport(e.target.files[0], 'prop'); e.target.value = ''; });

  // Multi-Format Export (GLB, OBJ, ASCII FBX 7.4)
  document.getElementById('btn-export-glb').addEventListener('click', async () => {
    const t = resolveExportTarget();
    if (!t) return;
    try {
      const info = await exportToGLB(t.obj, `${t.name}.glb`);
      showToast(`Exported ${info.filename} (${Math.round(info.bytes / 1024)} KB)`);
    } catch (err) { showToast(`GLB Export error: ${err.message}`); }
  });
  document.getElementById('btn-export-obj').addEventListener('click', () => {
    const t = resolveExportTarget();
    if (!t) return;
    try {
      const info = exportToOBJ(t.obj, `${t.name}.obj`);
      showToast(`Exported ${info.filename} (${Math.round(info.bytes / 1024)} KB)`);
    } catch (err) { showToast(`OBJ Export error: ${err.message}`); }
  });
  document.getElementById('btn-export-fbx').addEventListener('click', () => {
    const t = resolveExportTarget();
    if (!t) return;
    try {
      const info = exportToASCIIFBX(t.obj, `${t.name}.fbx`);
      showToast(`Exported ${info.filename} (${info.meshes} meshes · FBX 7.4)`);
    } catch (err) { showToast(`FBX Export error: ${err.message}`); }
  });

  // Studio Prop & Decoration Spawner
  document.querySelectorAll('[data-spawn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const obj = spawnStudioDecor(btn.dataset.spawn);
      stageContentGroup.add(obj);
      const layer = getLayerById(state.activeLayerId)?.locked ? '06_Custom_Decor' : state.activeLayerId;
      registerLayerObject(obj, layer, true);
      renderLayersUI();
      selectObject(obj);
      showToast(`Added ${obj.name} to ${layer}`);
    });
  });

  // 3D Transform Gizmo Mode & Edit Actions
  const setGizmo = (mode) => {
    state.gizmoMode = mode;
    transformControls.setMode(mode);
    document.querySelectorAll('.gizmo-btn').forEach((b) => b.classList.toggle('active', b.dataset.gizmo === mode));
    requestRender();
  };
  document.querySelectorAll('.gizmo-btn').forEach((btn) => btn.addEventListener('click', () => setGizmo(btn.dataset.gizmo)));

  document.getElementById('btn-dup-selected').addEventListener('click', () => {
    if (!state.selectedObject) { showToast('No object selected.'); return; }
    const clone = state.selectedObject.clone(true);
    clone.name = `${state.selectedObject.name}_Copy`;
    clone.position.x += 0.35;
    stageContentGroup.add(clone);
    registerLayerObject(clone, state.selectedObject.userData.layerId || '06_Custom_Decor', true);
    renderLayersUI();
    selectObject(clone);
    showToast(`Duplicated ${clone.name}`);
  });
  document.getElementById('btn-del-selected').addEventListener('click', () => {
    if (!state.selectedObject) return;
    const doomed = state.selectedObject;
    selectObject(null);
    doomed.parent?.remove(doomed);
    const idx = sceneEntries.findIndex((e) => e.obj === doomed);
    if (idx !== -1) sceneEntries.splice(idx, 1);
    renderLayersUI();
    showToast(`Deleted ${doomed.name}`);
  });
  document.getElementById('btn-deselect').addEventListener('click', () => selectObject(null));

  // Editable Layer Manager Actions
  document.getElementById('btn-create-layer').addEventListener('click', () => {
    const inp = document.getElementById('input-new-layer');
    const raw = inp.value.trim();
    if (!raw) return;
    const id = raw.replace(/[^a-zA-Z0-9_-]/g, '_');
    if (getLayerById(id)) { showToast('Layer already exists.'); return; }
    state.layers.push({
      id,
      name: raw,
      color: LAYER_COLORS[state.layers.length % LAYER_COLORS.length],
      visible: true,
      locked: false,
    });
    state.activeLayerId = id;
    inp.value = '';
    renderLayersUI();
    showToast(`Created layer: ${raw}`);
  });

  document.getElementById('btn-clear-solo').addEventListener('click', () => {
    state.soloLayerId = null;
    applyLayerVisibility();
    renderLayersUI();
  });

  document.getElementById('select-obj-layer').addEventListener('change', (e) => {
    if (!state.selectedObject) return;
    const newLayerId = e.target.value;
    state.selectedObject.userData.layerId = newLayerId;
    const entry = sceneEntries.find((en) => en.obj === state.selectedObject);
    if (entry) entry.layerId = newLayerId;
    applyLayerVisibility();
    renderLayersUI();
    showToast(`Moved ${state.selectedObject.name} → ${newLayerId}`);
  });

  // Full-Body Physical Actions & Hand / Foot / Torso / Head FK Rig
  const fkSliderDefs = [
    ['rig-hip-height', 'val-hip-height', 'hipHeight', 'm', 0.01, (v) => `${(v * 0.01).toFixed(2)}m`],
    ['rig-torso-bend', 'val-torso-bend', 'torsoBend', '°', 1],
    ['rig-spine-twist', 'val-spine-twist', 'spineTwist', '°', 1],
    ['rig-head-yaw', 'val-head-yaw', 'headYaw', '°', 1],
    ['rig-head-pitch', 'val-head-pitch', 'headPitch', '°', 1],
    ['rig-jaw-open', 'val-jaw-open', 'jawOpen', '%', 0.01],
    ['rig-arm-l', 'val-arm-l', 'armLPitch', '°', 1],
    ['rig-hand-l', 'val-hand-l', 'handLPitch', '°', 1],
    ['rig-arm-r', 'val-arm-r', 'armRPitch', '°', 1],
    ['rig-hand-r', 'val-hand-r', 'handRPitch', '°', 1],
    ['rig-leg-l', 'val-leg-l', 'legLPitch', '°', 1],
    ['rig-foot-l', 'val-foot-l', 'footLPitch', '°', 1],
    ['rig-leg-r', 'val-leg-r', 'legRPitch', '°', 1],
    ['rig-foot-r', 'val-foot-r', 'footRPitch', '°', 1],
  ];

  function resetAllManualFK() {
    state.manualRig = createNeutralFullBodyFK();
    state.manualRigActive = false;
    for (const [id, vId, , unit, , fmt] of fkSliderDefs) {
      const el = document.getElementById(id);
      const valEl = document.getElementById(vId);
      if (el) el.value = '0';
      if (valEl) valEl.textContent = fmt ? fmt(0) : `0${unit}`;
    }
    syncAnimationTime(state.currentFrame);
  }
  window.__resetAllManualFK = resetAllManualFK;

  document.getElementById('select-fk-actor').addEventListener('change', (e) => {
    state.fkActor = e.target.value;
    const act = state.actorActions[state.fkActor] || 'timeline';
    document.querySelectorAll('[data-body-action]').forEach((b) => b.classList.toggle('active', b.dataset.bodyAction === act));
    requestRender();
  });

  document.querySelectorAll('[data-body-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.bodyAction;
      setActorAction(state.fkActor, action);
      showToast(`${state.fkActor.replace('Char_', '')} Action → ${action.toUpperCase()}`);
    });
  });

  // 5-Finger Hand Pose Presets & Curl / Spread Sliders
  document.querySelectorAll('[data-hand-pose]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pose = btn.dataset.handPose;
      setActorHandPose(state.fkActor, pose);
      showToast(`${state.fkActor.replace('Char_', '')} Hands → ${pose.toUpperCase()}`);
    });
  });
  document.getElementById('rig-finger-curl-l')?.addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    state.fingerCurlL = v / 100;
    document.getElementById('val-finger-curl-l').textContent = `${Math.round(v)}%`;
    requestRender();
  });
  document.getElementById('rig-finger-curl-r')?.addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    state.fingerCurlR = v / 100;
    document.getElementById('val-finger-curl-r').textContent = `${Math.round(v)}%`;
    requestRender();
  });
  document.getElementById('rig-finger-spread')?.addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    state.fingerSpread = v / 100;
    document.getElementById('val-finger-spread').textContent = `${Math.round(v)}%`;
    requestRender();
  });

  for (const [id, valId, field, unit, scale, fmt] of fkSliderDefs) {
    const el = document.getElementById(id);
    const valEl = document.getElementById(valId);
    if (!el || !valEl) continue;
    el.addEventListener('input', (e) => {
      const raw = parseFloat(e.target.value);
      state.manualRig[field] = raw * scale;
      state.manualRigActive = true;
      valEl.textContent = fmt ? fmt(raw) : `${Math.round(raw)}${unit}`;
      requestRender();
    });
  }

  document.getElementById('btn-reset-bones').addEventListener('click', () => {
    setActorAction(state.fkActor, 'timeline');
    setActorHandPose(state.fkActor, 'relaxed');
    state.fingerCurlL = 0; state.fingerCurlR = 0; state.fingerSpread = 0;
    for (const [id, vId] of [
      ['rig-finger-curl-l', 'val-finger-curl-l'],
      ['rig-finger-curl-r', 'val-finger-curl-r'],
      ['rig-finger-spread', 'val-finger-spread'],
    ]) {
      const el = document.getElementById(id), vEl = document.getElementById(vId);
      if (el) el.value = '0';
      if (vEl) vEl.textContent = '0%';
    }
    resetAllManualFK();
  });

  // Live Broadcast Video Recorder & PNG Snapshot
  document.getElementById('btn-rec-video')?.addEventListener('click', toggleVideoRecording);
  document.getElementById('btn-rec-video-panel')?.addEventListener('click', toggleVideoRecording);
  document.getElementById('btn-snapshot-png')?.addEventListener('click', captureSnapshotPng);

  // QR / Barcode Object Tagging & Markerless Selected Lock
  document.getElementById('btn-attach-marker').addEventListener('click', () => {
    if (!state.selectedObject) {
      showToast('Select a 3D prop/object first (or spawn a Clapperboard in Assets tab).');
      return;
    }
    const code = (document.getElementById('input-marker-code').value || 'PROP-001').trim();
    const style = document.getElementById('select-marker-style').value || 'qr';
    attachMarkerToObject(state.selectedObject, code, style);
    markerRegistry.set(code, state.selectedObject);
    lastTaggedCode = code;
    state.trackTarget = 'qr';
    trackInit = false;
    document.getElementById('select-track-target').value = 'qr';
    if (qrScanStatusEl) qrScanStatusEl.textContent = `TAG: ${code.slice(0, 10)}`;
    showToast(`Attached ${style.toUpperCase()} "${code}" to ${state.selectedObject.name} & locked tracking!`);
    requestRender();
  });

  document.getElementById('btn-lock-selected').addEventListener('click', () => {
    if (!state.selectedObject) {
      showToast('Click any 3D object/prop in viewport first to lock markerless tracking.');
      return;
    }
    state.trackTarget = 'selected';
    trackInit = false;
    document.getElementById('select-track-target').value = 'selected';
    showToast(`Markerless Camera Lock → ${state.selectedObject.name}`);
    requestRender();
  });

  // Optical Zoom Header Controls
  document.getElementById('btn-zoom-in').addEventListener('click', () => adjustZoom(10));
  document.getElementById('btn-zoom-out').addEventListener('click', () => adjustZoom(-10));
  document.getElementById('btn-zoom-reset').addEventListener('click', () => resetZoom());

  // Reji Room Management & Invite Modal (Phone QR + Invite Share + Same-Tab / Desktop Window)
  const rejiModal = document.getElementById('reji-modal');
  const hostRoomInput = document.getElementById('input-host-room');

  const refreshRejiModal = async () => {
    if (rejiRoomCodeEl) rejiRoomCodeEl.textContent = rejiHost.roomCode;
    if (hostRoomInput) hostRoomInput.value = rejiHost.roomCode;
    await renderRejiPairingQR();
  };

  document.getElementById('btn-open-reji').addEventListener('click', async () => {
    rejiModal.classList.remove('hidden');
    await refreshRejiModal();
    await rejiHost.enableRemoteWebRTC();
    await refreshRejiModal();
  });
  document.getElementById('btn-close-reji').addEventListener('click', () => rejiModal.classList.add('hidden'));
  rejiModal.addEventListener('click', (e) => { if (e.target === rejiModal) rejiModal.classList.add('hidden'); });

  document.getElementById('btn-apply-room')?.addEventListener('click', async () => {
    const clean = sanitizeRoomCode(hostRoomInput?.value);
    if (!clean) { showToast('Enter a valid Room ID (letters/numbers/dash).'); return; }
    await rejiHost.setRoomCode(clean);
    await refreshRejiModal();
    showToast(`Reji Room set to ${rejiHost.roomCode}`);
  });
  document.getElementById('btn-new-room')?.addEventListener('click', async () => {
    await rejiHost.regenerateRoom();
    await refreshRejiModal();
    showToast(`New Reji Room created: ${rejiHost.roomCode}`);
  });
  document.getElementById('btn-switch-reji-same')?.addEventListener('click', () => {
    window.location.href = rejiHost.getRejiUrl();
  });
  document.getElementById('btn-open-desktop-reji').addEventListener('click', () => {
    window.open(rejiHost.getRejiUrl(), 'SitcomStage3D_Reji', 'width=980,height=700');
  });
  document.getElementById('btn-share-reji-invite')?.addEventListener('click', async () => {
    const url = rejiHost.getRejiUrl();
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'SitcomStage-3D Reji Control',
          text: `Join Studio Room ${rejiHost.roomCode}`,
          url,
        });
        return;
      } catch {}
    }
    try {
      await navigator.clipboard.writeText(url);
      showToast(`Invite Link copied: ${rejiHost.roomCode}`);
    } catch {
      showToast(`Invite URL: ${url}`);
    }
  });
  document.getElementById('btn-copy-reji-url').addEventListener('click', async () => {
    const url = rejiHost.getRejiUrl();
    try {
      await navigator.clipboard.writeText(url);
      showToast(`Copied Reji URL: ${rejiHost.roomCode}`);
    } catch {
      showToast(`Reji URL: ${url}`);
    }
  });

  document.getElementById('chk-show-bones').addEventListener('change', (e) => setShowBones(e.target.checked));
  document.getElementById('btn-toggle-bones').addEventListener('click', () => setShowBones(!state.showBones));

  // Camera Strip, Shading, Lighting & Timeline
  document.querySelectorAll('.cam-btn').forEach((btn) => btn.addEventListener('click', () => setCameraMode(btn.dataset.cam)));
  document.querySelectorAll('.seg-btn').forEach((btn) => btn.addEventListener('click', () => applyShadingMode(btn.dataset.shade)));
  document.querySelectorAll('.preset-btn[data-lighting]').forEach((btn) => btn.addEventListener('click', () => applyLightingPreset(btn.dataset.lighting)));

  document.querySelectorAll('.beat-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.currentFrame = Number(chip.dataset.frame);
      syncAnimationTime(state.currentFrame);
      updateTimelineUI(state.currentFrame);
    });
  });

  playPauseBtn.addEventListener('click', () => setPlaying(!state.playing));
  document.getElementById('btn-step-back').addEventListener('click', () => {
    setPlaying(false);
    state.currentFrame = state.currentFrame <= FRAME_START ? FRAME_END : Math.floor(state.currentFrame) - 1;
    syncAnimationTime(state.currentFrame); updateTimelineUI(state.currentFrame);
  });
  document.getElementById('btn-step-fwd').addEventListener('click', () => {
    setPlaying(false);
    state.currentFrame = state.currentFrame >= FRAME_END ? FRAME_START : Math.floor(state.currentFrame) + 1;
    syncAnimationTime(state.currentFrame); updateTimelineUI(state.currentFrame);
  });
  document.getElementById('select-speed').addEventListener('change', (e) => { state.speed = parseFloat(e.target.value) || 1.0; });
  scrubber.addEventListener('input', (e) => {
    state.currentFrame = Number(e.target.value);
    syncAnimationTime(state.currentFrame); updateTimelineUI(state.currentFrame);
  });

  // Look-Dev Sliders
  document.getElementById('slider-exposure').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value); renderer.toneMappingExposure = v;
    document.getElementById('val-exposure').textContent = v.toFixed(2); requestRender();
  });
  document.getElementById('slider-key').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value); lights.key.intensity = v;
    document.getElementById('val-key').textContent = v.toFixed(2); requestRender();
  });
  document.getElementById('slider-rim').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value); lights.rim.intensity = v;
    document.getElementById('val-rim').textContent = v.toFixed(2); requestRender();
  });
  document.getElementById('chk-shadows').addEventListener('change', (e) => {
    renderer.shadowMap.enabled = e.target.checked; lights.key.castShadow = e.target.checked; requestRender();
  });
  document.getElementById('chk-cine-guides').addEventListener('change', (e) => {
    document.getElementById('cine-guides').classList.toggle('hidden', !e.target.checked);
  });

  // Inspector & Mobile Drawer toggles (auto-collapse on mobile so viewport is unobstructed!)
  const btnInspector = document.getElementById('btn-toggle-inspector');
  const setInspectorOpen = (open) => {
    inspectorPanel.classList.toggle('collapsed', !open);
    btnInspector.classList.toggle('active', open);
  };
  if (window.innerWidth <= 820) {
    setInspectorOpen(false);
  }
  btnInspector.addEventListener('click', () => {
    setInspectorOpen(inspectorPanel.classList.contains('collapsed'));
  });
  document.getElementById('btn-mobile-close-inspector')?.addEventListener('click', () => setInspectorOpen(false));

  const toggleHud = () => {
    state.hudVisible = !state.hudVisible;
    document.querySelectorAll('.hud-element').forEach((el) => el.classList.toggle('hidden', !state.hudVisible));
    document.getElementById('btn-restore-hud').classList.toggle('hidden', state.hudVisible);
  };
  document.getElementById('btn-toggle-hud').addEventListener('click', toggleHud);
  document.getElementById('btn-restore-hud').addEventListener('click', toggleHud);

  // Keyboard Shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    const k = e.key.toLowerCase();
    if (e.code === 'Space') { e.preventDefault(); setPlaying(!state.playing); }
    else if (k === 'a') setCameraMode('AUTO');
    else if (k === '0') setCameraMode('ORBIT');
    else if (k === '1') setCameraMode('Cam_Wide_Master');
    else if (k === '2') setCameraMode('Cam_Handheld_A');
    else if (k === '3') setCameraMode('Cam_Confessional');
    else if (k === '4') setCameraMode('Cam_OTS_A');
    else if (k === '5') setCameraMode('Cam_OTS_B');
    else if (k === '6') setCameraMode('Cam_QA_Overhead');
    else if (k === 'b') setShowBones(!state.showBones);
    else if (k === 'h') toggleHud();
    else if (k === 'w') setGizmo('translate');
    else if (k === 'e') setGizmo('rotate');
    else if (k === 'r') setGizmo('scale');
    else if (e.key === ']' || e.key === '+' || e.key === '=') adjustZoom(8);
    else if (e.key === '[' || e.key === '-') adjustZoom(-8);
    else if (e.key === 'Escape') {
      if (!rejiModal.classList.contains('hidden')) rejiModal.classList.add('hidden');
      else selectObject(null);
    }
  });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    requestRender();
  });
}

// =========================================================================
// MAIN RENDER LOOP
// =========================================================================
let lastTime = performance.now();
let lastRenderAt = 0;
let lastTelemetryAt = 0;
let actionClock = 0;
let fpsFrames = 0;
let fpsClock = lastTime;

function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.max(0, Math.min(0.1, (now - lastTime) / 1000));
  lastTime = now;
  actionClock += dt;

  const minFrameInterval = isSoftwareWebGL ? 85 : 0;
  const mocapActive = multiCamMocap.hasActiveChannels();
  const hasRemoteGyro = remoteGyroData && (now - remoteGyroTimestamp < 1600);
  const gyroActive = gyroVCam.enabled || hasRemoteGyro;
  const hasPhysicalAction = Object.values(state.actorActions).some((a) => a && a !== 'timeline');

  const routedMocap = mocapActive ? multiCamMocap.update(dt, now) : null;
  const gyroData = gyroVCam.enabled ? gyroVCam.update(dt) : (hasRemoteGyro ? remoteGyroData : null);

  // Scan live webcam video feeds for QR / Barcodes asynchronously
  if (mocapActive && codeScanner.supported) {
    const camCh = multiCamMocap.channels.find((c) => c.active && c.videoEl && c.videoEl.readyState >= 2);
    if (camCh) codeScanner.scanVideo(camCh.videoEl, now);
  }

  if (state.playing) {
    state.currentFrame += dt * FPS * state.speed;
    if (state.currentFrame > FRAME_END) state.currentFrame = FRAME_START + (state.currentFrame - FRAME_END);
    syncAnimationTime(state.currentFrame);
    updateTimelineUI(state.currentFrame);
    needsRender = true;
  } else if (mocapActive || gyroActive || hasPhysicalAction || state.manualRigActive || state.trackTarget !== 'off') {
    syncAnimationTime(state.currentFrame);
    needsRender = true;
  } else if (state.cameraMode === 'ORBIT') {
    controls.update();
  }

  const continuousActive = state.playing || mocapActive || gyroActive || hasPhysicalAction;
  if (needsRender && (now - lastRenderAt >= minFrameInterval || !continuousActive)) {
    applyAllActorMocapAndFK(routedMocap, actionClock);
    updateCameraAndTracking(state.currentFrame, routedMocap, gyroData);
    updateSkeletonVisualizer();
    renderer.render(scene, camera);
    lastRenderAt = now;
    needsRender = false;
    fpsFrames++;
  }

  // Broadcast Studio Telemetry to Connected Desktop / Phone Reji Panels (~5 Hz)
  if (now - lastTelemetryAt >= 200) {
    lastTelemetryAt = now;
    rejiHost.broadcastTelemetry({
      cameraMode: state.cameraMode,
      resolvedCamera: state.resolvedCamera,
      lensMm: state.currentLensMm,
      lensOverride: state.lensOverrideMm !== null,
      currentFrame: state.currentFrame,
      playing: state.playing,
      trackTarget: state.trackTarget,
      trackMode: state.trackMode,
      actorActions: state.actorActions,
      actorHandPoses: state.actorHandPoses,
      showBones: state.showBones,
    });
  }

  if (now - fpsClock >= 600) {
    const fps = Math.round((fpsFrames * 1000) / (now - fpsClock));
    fpsCounter.textContent = continuousActive ? `${fps} FPS` : 'PAUSED';
    fpsFrames = 0;
    fpsClock = now;
  }
}

bindUIEvents();
initStage();
// Auto-open Reji WebRTC Room in background so phones with the invite link connect immediately!
rejiHost.enableRemoteWebRTC();
requestAnimationFrame(animate);
