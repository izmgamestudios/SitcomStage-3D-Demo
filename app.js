import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { OpenMocapController, createNeutralMocapData } from './mocap.js';

const FPS = 24;
const FRAME_START = 1;
const FRAME_END = 360;
const DEG2RAD = Math.PI / 180;

// Application State
const state = {
  manifest: null,
  playing: true,
  speed: 1.0,
  currentFrame: 1,
  cameraMode: 'AUTO',
  resolvedCamera: 'Cam_Wide_Master',
  shadingMode: 'pbr',
  hudVisible: true,
  showBones: false,
  ceilingUserVisible: true,
  mocapTarget: 'character', // 'character' | 'camera' | 'hybrid'
  mocapActor: 'Char_B_Maya',
  manualRigActive: false,
  manualRig: {
    headYaw: 0,
    headPitch: 0,
    jawOpen: 0,
    armLPitch: 0,
    armRPitch: 0,
  },
  collectionVisibility: {
    '01_Set': true,
    '02_Props': true,
    '03_Characters': true,
  },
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
const tallyDot = document.getElementById('tally-dot');
const scrubber = document.getElementById('timeline-scrubber');
const timecodeDisplay = document.getElementById('timecode-display');
const frameDisplay = document.getElementById('frame-display');
const playPauseBtn = document.getElementById('btn-play-pause');
const fpsCounter = document.getElementById('fps-counter');
const inspectorPanel = document.getElementById('inspector-panel');
const unityModal = document.getElementById('unity-modal');
const mocapStatusText = document.getElementById('mocap-status-text');

// Open-Source MediaPipe + Synthetic LiveLink Controller
const mocap = new OpenMocapController({
  videoEl: document.getElementById('mocap-video'),
  overlayCanvas: document.getElementById('mocap-overlay-canvas'),
  onStatus: (msg) => {
    mocapStatusText.textContent = msg;
    updateMocapHeaderBadge();
  },
});

function updateMocapHeaderBadge() {
  if (mocap.source === 'off') {
    mocapBadge.classList.add('hidden');
  } else {
    mocapBadge.classList.remove('hidden');
    const srcTag = mocap.source === 'webcam' ? 'WEBCAM' : 'DEMO';
    mocapBadge.textContent = `${srcTag} · ${state.mocapTarget.toUpperCase()}`;
  }
}

// Three.js WebGL2 Renderer Setup
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
const gl = renderer.getContext();
let isSoftwareWebGL = false;
try {
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const rendererStr = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
  isSoftwareWebGL = /SwiftShader|llvmpipe|Software|Mesa OffScreen/i.test(rendererStr);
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

let needsRender = true;
function requestRender() {
  needsRender = true;
}
controls.addEventListener('change', requestRender);

// Calibrated Unreal-Style Studio Lighting Rig
const lights = {};
function setupStudioLighting() {
  lights.hemi = new THREE.HemisphereLight(0xd9e8ff, 0x453526, isSoftwareWebGL ? 0.85 : 0.55);
  scene.add(lights.hemi);

  const key = new THREE.DirectionalLight(0xfff3e2, 1.50);
  key.position.set(-4.2, 3.2, 1.8);
  key.target.position.set(0.2, 0.8, -0.8);
  key.castShadow = !isSoftwareWebGL;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 18;
  key.shadow.camera.left = -6;
  key.shadow.camera.right = 7;
  key.shadow.camera.top = 5;
  key.shadow.camera.bottom = -4;
  key.shadow.bias = -0.0006;
  scene.add(key);
  scene.add(key.target);
  lights.key = key;

  const fill = new THREE.DirectionalLight(0xcbe2ff, 0.60);
  fill.position.set(2.4, 2.2, 2.5);
  scene.add(fill);
  lights.fill = fill;

  const rim = new THREE.DirectionalLight(0xffcb8c, 1.20);
  rim.position.set(0.4, 2.9, -3.2);
  scene.add(rim);
  lights.rim = rim;

  const deskLamp = new THREE.PointLight(0xffb45c, 2.4, 4.5, 1.6);
  deskLamp.position.set(-1.22, 1.14, 0.10);
  scene.add(deskLamp);
  lights.deskLamp = deskLamp;

  const neonWash = new THREE.PointLight(0xff5e40, 2.0, 4.5, 1.6);
  neonWash.position.set(2.70, 2.30, -3.60);
  scene.add(neonWash);
  lights.neonWash = neonWash;

  const confKey = new THREE.PointLight(0xfff0db, 4.8, 6.0, 1.4);
  confKey.position.set(6.45, 2.05, -0.72);
  scene.add(confKey);
  lights.confKey = confKey;

  const confRim = new THREE.PointLight(0xffb86b, 3.6, 5.0, 1.4);
  confRim.position.set(4.70, 2.25, -2.15);
  scene.add(confRim);
  lights.confRim = confRim;

  const confPractical = new THREE.PointLight(0xffa94d, 2.2, 3.8, 1.6);
  confPractical.position.set(5.88, 1.05, -2.18);
  scene.add(confPractical);
  lights.confPractical = confPractical;

  if (isSoftwareWebGL) {
    const chk = document.getElementById('chk-shadows');
    if (chk) chk.checked = false;
  }
}
setupStudioLighting();

// Scene, Animation, Humanoid Rig & Skeleton Visualizer Storage
let mixer = null;
let maxClipDuration = (FRAME_END - FRAME_START) / FPS;
const taggedObjects = [];
const originalMaterials = new Map();

// Humanoid Rig Registry: actorId -> { root, bones: { Head, Jaw, ... }, restQuats, restPos, skeletonGroup }
const actorRigs = {};
let customHumanRoot = null;

// 3D Skeleton / Bone Visualizer Overlay Group
const skeletonOverlayGroup = new THREE.Group();
skeletonOverlayGroup.visible = false;
scene.add(skeletonOverlayGroup);
const skeletonLinks = []; // { parentBone, childBone, line, jointMesh }

const jointGeo = new THREE.SphereGeometry(0.017, 10, 8);
const jointMat = new THREE.MeshBasicMaterial({ color: 0x49c5aa, depthTest: false, transparent: true, opacity: 0.92 });
const boneLineMat = new THREE.LineBasicMaterial({ color: 0xe69d3c, depthTest: false, transparent: true, opacity: 0.85 });

const clayMaterial = new THREE.MeshStandardMaterial({ color: 0xc9c3b8, roughness: 0.78, metalness: 0.04 });
const wireMaterial = new THREE.MeshBasicMaterial({ color: 0x7cb8d8, wireframe: true });

function inferCollection(obj) {
  if (obj.userData && obj.userData.sitcom_collection) return obj.userData.sitcom_collection;
  const n = obj.name || '';
  if (n.startsWith('Set_')) return '01_Set';
  if (n.startsWith('Prop_')) return '02_Props';
  if (n.startsWith('Char_') || n.startsWith('Armature_') || n.startsWith('EyeTarget_')) return '03_Characters';
  if (n.startsWith('Light_')) return '04_Lighting';
  if (n.startsWith('Cam_') || n.startsWith('Target_') || n.startsWith('Focus_')) return '05_Cameras';
  return null;
}

function isCeilingObject(obj) {
  if (obj.userData && obj.userData.sitcom_ceiling) return true;
  const n = obj.name || '';
  return n.startsWith('Set_Ceiling_') || n.startsWith('Set_LED_') || n.startsWith('Set_Acoustic_');
}

function normalizeBoneKey(rawName) {
  // Match both our Blender rig names (stripping Three.js GLTFLoader _1/_2 dedup suffixes) and Mixamo/VRM/MakeHuman names
  const n = rawName
    .replace(/^mixamorig:?/i, '')
    .replace(/^(Armature_|J_Bip_[CLR]_)/i, '')
    .replace(/([._]\d+)+$/, '');
  const map = {
    Pelvis: 'Pelvis', Hips: 'Pelvis',
    Spine: 'Spine', Spine1: 'Spine',
    Chest: 'Chest', Spine2: 'Chest', UpperChest: 'Chest',
    Neck: 'Neck',
    Head: 'Head',
    Jaw: 'Jaw',
    Eye_L: 'Eye_L', LeftEye: 'Eye_L',
    Eye_R: 'Eye_R', RightEye: 'Eye_R',
    Eyelid_L: 'Eyelid_L',
    Eyelid_R: 'Eyelid_R',
    Brow_L: 'Brow_L',
    Brow_R: 'Brow_R',
    UpperArm_L: 'UpperArm_L', LeftArm: 'UpperArm_L', LeftUpperArm: 'UpperArm_L',
    Forearm_L: 'Forearm_L', LeftForeArm: 'Forearm_L', LeftLowerArm: 'Forearm_L',
    Hand_L: 'Hand_L', LeftHand: 'Hand_L',
    UpperArm_R: 'UpperArm_R', RightArm: 'UpperArm_R', RightUpperArm: 'UpperArm_R',
    Forearm_R: 'Forearm_R', RightForeArm: 'Forearm_R', RightLowerArm: 'Forearm_R',
    Hand_R: 'Hand_R', RightHand: 'Hand_R',
    Thigh_L: 'Thigh_L', LeftUpLeg: 'Thigh_L',
    Shin_L: 'Shin_L', LeftLeg: 'Shin_L',
    Foot_L: 'Foot_L', LeftFoot: 'Foot_L',
    Thigh_R: 'Thigh_R', RightUpLeg: 'Thigh_R',
    Shin_R: 'Shin_R', RightLeg: 'Shin_R',
    Foot_R: 'Foot_R', RightFoot: 'Foot_R',
  };
  return map[n] || null;
}

function registerActorRig(actorId, armRoot) {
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

  // Build 3D Skeleton Gizmo links for every parent->child bone pair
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

// Apply Live Mocap or Manual FK Bone Offsets on top of active rig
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

function applyMocapAndManualRig(mocapFrame) {
  const rig = actorRigs[state.mocapActor];
  if (!rig) return;

  const driveBones = mocapFrame && (state.mocapTarget === 'character' || state.mocapTarget === 'hybrid');
  const d = driveBones ? mocapFrame : createNeutralMocapData();

  const headYaw = d.headYaw + state.manualRig.headYaw;
  const headPitch = d.headPitch + state.manualRig.headPitch;
  const headRoll = d.headRoll;
  const jawOpen = THREE.MathUtils.clamp(d.jawOpen + state.manualRig.jawOpen, 0, 1);
  const armLPitch = d.armLPitch + state.manualRig.armLPitch;
  const armRPitch = d.armRPitch + state.manualRig.armRPitch;

  if (!driveBones && !state.manualRigActive) return;

  // Apply cleanly onto bone local quaternions (preserving seated/standing posture + live override!)
  applyBoneOffset(rig, 'Chest', d.spinePitch, d.spineYaw, 0, driveBones);
  applyBoneOffset(rig, 'Head', headPitch, headYaw, headRoll, driveBones);
  applyBoneOffset(rig, 'Jaw', jawOpen * 26, 0, 0, true);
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

  applyBoneOffset(rig, 'UpperArm_L', armLPitch, 0, d.armLRoll, driveBones);
  applyBoneOffset(rig, 'Forearm_L', d.elbowL, 0, 0, driveBones);
  applyBoneOffset(rig, 'UpperArm_R', armRPitch, 0, d.armRRoll, driveBones);
  applyBoneOffset(rig, 'Forearm_R', d.elbowR, 0, 0, driveBones);
}

// Visibility, Shading & Lighting Controls
function applyVisibilityState() {
  const hideCeilingForOverhead = state.cameraMode === 'Cam_QA_Overhead';
  for (const entry of taggedObjects) {
    const colVis = entry.collection && entry.collection in state.collectionVisibility
      ? state.collectionVisibility[entry.collection]
      : true;
    const ceilVis = entry.isCeiling ? (state.ceilingUserVisible && !hideCeilingForOverhead) : true;
    entry.obj.visible = colVis && ceilVis;
  }
}

function applyShadingMode(mode) {
  state.shadingMode = mode;
  for (const [mesh, origMat] of originalMaterials.entries()) {
    if (mode === 'pbr') mesh.material = origMat;
    else if (mode === 'clay') mesh.material = clayMaterial;
    else if (mode === 'wire') mesh.material = wireMaterial;
  }
  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.shade === mode);
  });
  requestRender();
}

function applyLightingPreset(preset) {
  document.querySelectorAll('.preset-btn[data-lighting]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.lighting === preset);
  });
  if (preset === 'daylight') {
    lights.key.color.setHex(0xe8f3ff);
    lights.key.intensity = 1.95;
    lights.fill.intensity = 0.85;
    lights.rim.intensity = 0.90;
    lights.hemi.intensity = 0.72;
    scene.background.setHex(0x18202b);
  } else if (preset === 'latenight') {
    lights.key.color.setHex(0x9ab8e8);
    lights.key.intensity = 0.65;
    lights.fill.intensity = 0.25;
    lights.rim.intensity = 1.65;
    lights.hemi.intensity = 0.25;
    lights.deskLamp.intensity = 4.2;
    lights.neonWash.intensity = 3.8;
    scene.background.setHex(0x090b10);
  } else {
    lights.key.color.setHex(0xfff3e2);
    lights.key.intensity = 1.50;
    lights.fill.intensity = 0.55;
    lights.rim.intensity = 1.20;
    lights.hemi.intensity = isSoftwareWebGL ? 0.85 : 0.55;
    lights.deskLamp.intensity = 2.4;
    lights.neonWash.intensity = 2.0;
    scene.background.setHex(0x111419);
  }
  document.getElementById('slider-key').value = lights.key.intensity.toFixed(2);
  document.getElementById('val-key').textContent = lights.key.intensity.toFixed(2);
  document.getElementById('slider-rim').value = lights.rim.intensity.toFixed(2);
  document.getElementById('val-rim').textContent = lights.rim.intensity.toFixed(2);
  requestRender();
}

// Multi-Cam + Virtual Camera Motion Capture Evaluation
function resolveBeatForFrame(frame) {
  if (frame < 121) return { idx: 0, cam: 'Cam_Wide_Master', label: 'Beat 1 — Wide Establishing' };
  if (frame < 241) return { idx: 1, cam: 'Cam_Handheld_A', label: 'Beat 2 — Whip-Pan & Snap-Zoom' };
  return { idx: 2, cam: 'Cam_Confessional', label: 'Beat 3 — Confessional Cutaway' };
}

function getCameraSample(camName, frame) {
  if (!state.manifest || !state.manifest.cameras[camName]) return null;
  const entry = state.manifest.cameras[camName];
  if (entry.animated && Array.isArray(entry.frames) && entry.frames.length > 0) {
    const clamped = Math.max(121, Math.min(240, frame));
    const idx = Math.floor(clamped - 121);
    const nextIdx = Math.min(entry.frames.length - 1, idx + 1);
    const frac = clamped - Math.floor(clamped);
    const a = entry.frames[idx];
    const b = entry.frames[nextIdx];
    return {
      pos: [
        THREE.MathUtils.lerp(a.pos[0], b.pos[0], frac),
        THREE.MathUtils.lerp(a.pos[1], b.pos[1], frac),
        THREE.MathUtils.lerp(a.pos[2], b.pos[2], frac),
      ],
      target: [
        THREE.MathUtils.lerp(a.target[0], b.target[0], frac),
        THREE.MathUtils.lerp(a.target[1], b.target[1], frac),
        THREE.MathUtils.lerp(a.target[2], b.target[2], frac),
      ],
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

function updateCameraForFrame(frame, mocapFrame) {
  const beat = resolveBeatForFrame(frame);
  document.querySelectorAll('.beat-chip').forEach((chip, i) => {
    chip.classList.toggle('active', i === beat.idx);
  });
  activeBeatLabel.textContent = beat.label;

  const driveCam = mocapFrame && (state.mocapTarget === 'camera' || state.mocapTarget === 'hybrid');

  if (state.cameraMode === 'ORBIT') {
    tallyDot.classList.add('orbit');
    activeCamLabel.textContent = driveCam ? 'VCAM MOCAP · FREE ORBIT' : 'FREE ORBIT STUDIO CAM';
    activeLensLabel.textContent = '38mm';
    controls.enabled = true;
    controls.update();
    if (driveCam) {
      camera.position.x += mocapFrame.camOffsetX * 0.03;
      camera.position.y += mocapFrame.camOffsetY * 0.02;
      camera.lookAt(controls.target);
    }
    return;
  }

  controls.enabled = false;
  tallyDot.classList.remove('orbit');

  const camName = state.cameraMode === 'AUTO' ? beat.cam : state.cameraMode;
  state.resolvedCamera = camName;

  const sample = getCameraSample(camName, frame);
  if (sample) {
    _camPos.set(sample.pos[0], sample.pos[1], sample.pos[2]);
    _camTgt.set(sample.target[0], sample.target[1], sample.target[2]);

    // Apply Virtual Camera Motion Capture (Unreal Live Link VCam parallax & pan/tilt!)
    if (driveCam) {
      _camFwd.subVectors(_camTgt, _camPos).normalize();
      _camRight.crossVectors(_camFwd, camera.up).normalize();
      _camPos.addScaledVector(_camRight, mocapFrame.camOffsetX * 0.75);
      _camPos.y += mocapFrame.camOffsetY * 0.45;
      _camPos.addScaledVector(_camFwd, -mocapFrame.camOffsetZ * 0.65);

      // Subtle look-target angular pan/tilt from user's head orientation
      _camTgt.addScaledVector(_camRight, Math.sin(mocapFrame.camYaw * DEG2RAD) * 0.75);
      _camTgt.y += Math.sin(mocapFrame.camPitch * DEG2RAD) * 0.55;
    }

    camera.position.copy(_camPos);
    camera.lookAt(_camTgt);

    if (Math.abs(camera.fov - sample.fov_deg) > 0.02) {
      camera.fov = sample.fov_deg;
      camera.updateProjectionMatrix();
    }
    const prefix = driveCam ? 'VCAM · ' : (state.cameraMode === 'AUTO' ? 'AUTO · ' : '');
    activeCamLabel.textContent = `${prefix}${camName.toUpperCase()}`;
    activeLensLabel.textContent = `${Math.round(sample.lens_mm)}mm`;
  }
}

function setCameraMode(mode) {
  state.cameraMode = mode;
  document.querySelectorAll('.cam-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.cam === mode);
  });
  if (mode === 'ORBIT') {
    camera.fov = 38;
    camera.updateProjectionMatrix();
  }
  applyVisibilityState();
  updateCameraForFrame(state.currentFrame, mocap.source !== 'off' ? mocap.smoothed : null);
  requestRender();
}

function focusOrbitPreset(preset) {
  setCameraMode('ORBIT');
  const presets = {
    desk:         { pos: [-0.4, 1.85, 2.75], target: [0.0, 1.05, -0.45] },
    alex:         { pos: [-1.15, 1.38, 0.35], target: [-0.78, 1.24, -0.96] },
    maya:         { pos: [1.15, 1.38, 0.35], target: [0.78, 1.24, -0.96] },
    devon:        { pos: [-1.10, 1.75, -0.55], target: [-2.18, 1.35, -2.38] },
    confessional: { pos: [6.55, 1.45, 0.35], target: [5.35, 1.22, -1.25] },
    fullstage:    { pos: [1.50, 5.40, 5.20], target: [1.30, 0.85, -1.00] },
  };
  const p = presets[preset] || presets.desk;
  camera.position.set(...p.pos);
  controls.target.set(...p.target);
  controls.update();
  requestRender();
}

function formatTimecode(frame) {
  const f0 = Math.max(0, Math.floor(frame) - 1);
  const secs = Math.floor(f0 / FPS);
  const remF = f0 % FPS;
  const pad = (n) => String(n).padStart(2, '0');
  return `00:00:${pad(secs)}:${pad(remF)}`;
}

function syncAnimationTime(frame) {
  if (!mixer) return;
  let evalFrame = frame;
  if (evalFrame >= 241.0 && evalFrame < 242.0) evalFrame = 242.0;
  const t = THREE.MathUtils.clamp((evalFrame - FRAME_START + 0.25) / FPS, 0, maxClipDuration);
  mixer.setTime(t);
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

// Custom Open-Source Human (.glb / .vrm) Drop-In Loader
function loadCustomHumanFile(file) {
  const url = URL.createObjectURL(file);
  const loader = new GLTFLoader();
  mocapStatusText.textContent = `Loading custom human: ${file.name}…`;
  loader.load(
    url,
    (gltf) => {
      URL.revokeObjectURL(url);
      if (customHumanRoot) scene.remove(customHumanRoot);
      customHumanRoot = gltf.scene;
      // Place custom human cleanly in center foreground facing camera
      const box = new THREE.Box3().setFromObject(customHumanRoot);
      const height = Math.max(0.1, box.max.y - box.min.y);
      const scale = 1.72 / height;
      customHumanRoot.scale.setScalar(scale);
      const scaledBox = new THREE.Box3().setFromObject(customHumanRoot);
      customHumanRoot.position.set(0.0, -scaledBox.min.y, -1.65);
      scene.add(customHumanRoot);

      registerActorRig('Custom_Human', customHumanRoot);
      const sel = document.getElementById('select-mocap-actor');
      if (!Array.from(sel.options).some((o) => o.value === 'Custom_Human')) {
        const opt = document.createElement('option');
        opt.value = 'Custom_Human';
        opt.textContent = `Custom (${file.name.slice(0, 14)})`;
        sel.appendChild(opt);
      }
      sel.value = 'Custom_Human';
      state.mocapActor = 'Custom_Human';
      mocapStatusText.textContent = `Loaded ${file.name} — ready for Webcam Mocap!`;
      requestRender();
    },
    undefined,
    (err) => {
      URL.revokeObjectURL(url);
      mocapStatusText.textContent = `Failed to load custom GLB: ${err.message}`;
    }
  );
}

// Load Manifest + Master GLB Stage
async function initStage() {
  try {
    loadingStatus.textContent = 'Fetching scene_manifest.json…';
    loadingBar.style.width = '18%';
    const manifestResp = await fetch('./assets/scene_manifest.json');
    if (!manifestResp.ok) throw new Error(`Manifest HTTP ${manifestResp.status}`);
    state.manifest = await manifestResp.json();

    loadingStatus.textContent = 'Streaming realistic sitcom_stage.glb (3.0 MB)…';
    const loader = new GLTFLoader();
    const gltf = await new Promise((resolve, reject) => {
      loader.load(
        './assets/sitcom_stage.glb',
        resolve,
        (xhr) => {
          if (xhr.total > 0) {
            const pct = Math.min(92, 20 + Math.round((xhr.loaded / xhr.total) * 72));
            loadingBar.style.width = `${pct}%`;
          }
        },
        reject
      );
    });

    loadingStatus.textContent = 'Binding humanoid bone rigs & ACES Filmic shaders…';
    loadingBar.style.width = '96%';

    const root = gltf.scene;
    root.traverse((obj) => {
      const col = inferCollection(obj);
      const ceil = isCeilingObject(obj);
      if (col || ceil) taggedObjects.push({ obj, collection: col, isCeiling: ceil });

      // Register each character's full humanoid skeleton for live webcam/FK mocap
      if (obj.name === 'Armature_Char_A_Alex') registerActorRig('Char_A_Alex', obj);
      if (obj.name === 'Armature_Char_B_Maya') registerActorRig('Char_B_Maya', obj);
      if (obj.name === 'Armature_Char_C_Devon') registerActorRig('Char_C_Devon', obj);

      if (obj.isMesh) {
        originalMaterials.set(obj, obj.material);
        const isGlass = obj.name.includes('Glass_Pane') || obj.name.includes('Glass_Frosted');
        obj.castShadow = !isGlass && !obj.name.startsWith('Set_Floor') && !obj.name.startsWith('Set_Ceiling_RoofCap');
        obj.receiveShadow = !isGlass;
        if (isGlass && obj.material) {
          obj.material.transparent = true;
          obj.material.depthWrite = false;
        }
      }
    });
    scene.add(root);

    if (gltf.animations && gltf.animations.length > 0) {
      mixer = new THREE.AnimationMixer(root);
      let longest = 0;
      for (const clip of gltf.animations) {
        const action = mixer.clipAction(clip);
        action.play();
        longest = Math.max(longest, clip.duration);
      }
      if (longest > 0.1) maxClipDuration = longest;
    }

    syncAnimationTime(state.currentFrame);
    updateCameraForFrame(state.currentFrame, null);
    updateTimelineUI(state.currentFrame);
    requestRender();

    loadingBar.style.width = '100%';
    loadingStatus.textContent = 'Virtual production stage ready.';
    setTimeout(() => loadingOverlay.classList.add('fade-out'), 180);
  } catch (err) {
    console.error('[SitcomStage-3D] Load error:', err);
    loadingStatus.textContent = `Error loading 3D stage: ${err.message}`;
    loadingBar.style.background = '#dc4a3e';
  }
}

// UI Event Wiring
function bindUIEvents() {
  // Inspector Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetTab = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach((b) => {
        const active = b.dataset.tab === targetTab;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('.tab-content').forEach((pane) => {
        pane.classList.toggle('active', pane.id === `tab-${targetTab}`);
      });
    });
  });

  // Camera & Shading & Presets
  document.querySelectorAll('.cam-btn').forEach((btn) => {
    btn.addEventListener('click', () => setCameraMode(btn.dataset.cam));
  });
  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyShadingMode(btn.dataset.shade));
  });
  document.querySelectorAll('.preset-btn[data-lighting]').forEach((btn) => {
    btn.addEventListener('click', () => applyLightingPreset(btn.dataset.lighting));
  });
  document.querySelectorAll('.focus-btn[data-focus]').forEach((btn) => {
    btn.addEventListener('click', () => focusOrbitPreset(btn.dataset.focus));
  });

  // Mocap Controls
  const updateMocapSourceButtons = (src) => {
    document.getElementById('btn-mocap-webcam').classList.toggle('active', src === 'webcam');
    document.getElementById('btn-mocap-demo').classList.toggle('active', src === 'demo');
    document.getElementById('btn-quick-webcam').classList.toggle('active', src === 'webcam');
  };

  const triggerWebcam = async () => {
    const ok = await mocap.startWebcam();
    updateMocapSourceButtons(ok ? 'webcam' : mocap.source);
    requestRender();
  };
  document.getElementById('btn-mocap-webcam').addEventListener('click', triggerWebcam);
  document.getElementById('btn-quick-webcam').addEventListener('click', () => {
    if (mocap.source === 'webcam') {
      mocap.stop();
      updateMocapSourceButtons('off');
    } else {
      triggerWebcam();
    }
    requestRender();
  });

  document.getElementById('btn-mocap-demo').addEventListener('click', () => {
    mocap.startDemoFeed();
    updateMocapSourceButtons('demo');
    requestRender();
  });

  document.getElementById('btn-mocap-stop').addEventListener('click', () => {
    mocap.stop();
    updateMocapSourceButtons('off');
    requestRender();
  });

  document.querySelectorAll('.target-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mocapTarget = btn.dataset.mocapTarget;
      document.querySelectorAll('.target-btn').forEach((b) => b.classList.toggle('active', b === btn));
      updateMocapHeaderBadge();
      requestRender();
    });
  });

  document.getElementById('select-mocap-actor').addEventListener('change', (e) => {
    state.mocapActor = e.target.value;
    requestRender();
  });

  document.getElementById('btn-mocap-recenter').addEventListener('click', () => mocap.recenter());

  const recBtn = document.getElementById('btn-mocap-record');
  const exportBtn = document.getElementById('btn-mocap-export');
  recBtn.addEventListener('click', () => {
    const rec = mocap.toggleRecording();
    recBtn.classList.toggle('recording', rec);
    recBtn.textContent = rec ? 'Stop Rec' : 'Rec Take';
    if (!rec && mocap.recordedFrames.length > 0) {
      exportBtn.classList.remove('hidden');
      exportBtn.textContent = `Export Mocap JSON (${mocap.recordedFrames.length}f)`;
    }
  });
  exportBtn.addEventListener('click', () => mocap.exportRecordedJson(state.mocapActor));

  // Manual Humanoid Bone FK Sliders
  const bindBoneSlider = (id, valId, field, unit, scale = 1) => {
    const el = document.getElementById(id);
    const valEl = document.getElementById(valId);
    el.addEventListener('input', (e) => {
      const raw = parseFloat(e.target.value);
      state.manualRig[field] = raw * scale;
      state.manualRigActive = true;
      valEl.textContent = `${Math.round(raw)}${unit}`;
      requestRender();
    });
  };
  bindBoneSlider('rig-head-yaw', 'val-head-yaw', 'headYaw', '°');
  bindBoneSlider('rig-head-pitch', 'val-head-pitch', 'headPitch', '°');
  bindBoneSlider('rig-jaw-open', 'val-jaw-open', 'jawOpen', '%', 0.01);
  bindBoneSlider('rig-arm-l', 'val-arm-l', 'armLPitch', '°');
  bindBoneSlider('rig-arm-r', 'val-arm-r', 'armRPitch', '°');

  document.getElementById('btn-reset-bones').addEventListener('click', () => {
    state.manualRig = { headYaw: 0, headPitch: 0, jawOpen: 0, armLPitch: 0, armRPitch: 0 };
    state.manualRigActive = false;
    for (const [id, valId, txt] of [
      ['rig-head-yaw', 'val-head-yaw', '0°'],
      ['rig-head-pitch', 'val-head-pitch', '0°'],
      ['rig-jaw-open', 'val-jaw-open', '0%'],
      ['rig-arm-l', 'val-arm-l', '0°'],
      ['rig-arm-r', 'val-arm-r', '0°'],
    ]) {
      document.getElementById(id).value = '0';
      document.getElementById(valId).textContent = txt;
    }
    syncAnimationTime(state.currentFrame);
    requestRender();
  });

  // 3D Skeleton / Bone Visualizer toggle
  document.getElementById('chk-show-bones').addEventListener('change', (e) => setShowBones(e.target.checked));
  document.getElementById('btn-toggle-bones').addEventListener('click', () => setShowBones(!state.showBones));

  // Custom Human GLB/VRM Upload
  const customInput = document.getElementById('custom-human-input');
  document.getElementById('btn-load-custom-human').addEventListener('click', () => customInput.click());
  customInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) loadCustomHumanFile(e.target.files[0]);
  });

  // Timeline Transport
  document.querySelectorAll('.beat-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.currentFrame = Number(chip.dataset.frame);
      syncAnimationTime(state.currentFrame);
      updateCameraForFrame(state.currentFrame, mocap.source !== 'off' ? mocap.smoothed : null);
      updateTimelineUI(state.currentFrame);
    });
  });

  playPauseBtn.addEventListener('click', () => setPlaying(!state.playing));
  document.getElementById('btn-step-back').addEventListener('click', () => {
    setPlaying(false);
    state.currentFrame = state.currentFrame <= FRAME_START ? FRAME_END : Math.floor(state.currentFrame) - 1;
    syncAnimationTime(state.currentFrame);
    updateTimelineUI(state.currentFrame);
  });
  document.getElementById('btn-step-fwd').addEventListener('click', () => {
    setPlaying(false);
    state.currentFrame = state.currentFrame >= FRAME_END ? FRAME_START : Math.floor(state.currentFrame) + 1;
    syncAnimationTime(state.currentFrame);
    updateTimelineUI(state.currentFrame);
  });
  document.getElementById('select-speed').addEventListener('change', (e) => {
    state.speed = parseFloat(e.target.value) || 1.0;
  });
  scrubber.addEventListener('input', (e) => {
    state.currentFrame = Number(e.target.value);
    syncAnimationTime(state.currentFrame);
    updateTimelineUI(state.currentFrame);
  });

  // Look-Dev Sliders & Guides
  document.getElementById('slider-exposure').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    renderer.toneMappingExposure = v;
    document.getElementById('val-exposure').textContent = v.toFixed(2);
    requestRender();
  });
  document.getElementById('slider-key').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    lights.key.intensity = v;
    document.getElementById('val-key').textContent = v.toFixed(2);
    requestRender();
  });
  document.getElementById('slider-rim').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    lights.rim.intensity = v;
    document.getElementById('val-rim').textContent = v.toFixed(2);
    requestRender();
  });
  document.getElementById('chk-shadows').addEventListener('change', (e) => {
    renderer.shadowMap.enabled = e.target.checked;
    lights.key.castShadow = e.target.checked;
    requestRender();
  });
  document.getElementById('chk-cine-guides').addEventListener('change', (e) => {
    document.getElementById('cine-guides').classList.toggle('hidden', !e.target.checked);
  });

  // Collection Outliner
  document.querySelectorAll('#collections-list input[data-col]').forEach((chk) => {
    chk.addEventListener('change', (e) => {
      state.collectionVisibility[e.target.dataset.col] = e.target.checked;
      applyVisibilityState();
      requestRender();
    });
  });
  document.getElementById('chk-ceiling').addEventListener('change', (e) => {
    state.ceilingUserVisible = e.target.checked;
    applyVisibilityState();
    requestRender();
  });

  // Inspector & HUD & Modal
  const btnInspector = document.getElementById('btn-toggle-inspector');
  btnInspector.addEventListener('click', () => {
    const collapsed = inspectorPanel.classList.toggle('collapsed');
    btnInspector.classList.toggle('active', !collapsed);
  });

  const toggleHud = () => {
    state.hudVisible = !state.hudVisible;
    document.querySelectorAll('.hud-element').forEach((el) => el.classList.toggle('hidden', !state.hudVisible));
    document.getElementById('btn-restore-hud').classList.toggle('hidden', state.hudVisible);
  };
  document.getElementById('btn-toggle-hud').addEventListener('click', toggleHud);
  document.getElementById('btn-restore-hud').addEventListener('click', toggleHud);

  document.getElementById('btn-open-unity').addEventListener('click', () => unityModal.classList.remove('hidden'));
  document.getElementById('btn-close-unity').addEventListener('click', () => unityModal.classList.add('hidden'));
  unityModal.addEventListener('click', (e) => { if (e.target === unityModal) unityModal.classList.add('hidden'); });

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.code === 'Space') { e.preventDefault(); setPlaying(!state.playing); }
    else if (e.key.toLowerCase() === 'a') setCameraMode('AUTO');
    else if (e.key === '0') setCameraMode('ORBIT');
    else if (e.key === '1') setCameraMode('Cam_Wide_Master');
    else if (e.key === '2') setCameraMode('Cam_Handheld_A');
    else if (e.key === '3') setCameraMode('Cam_Confessional');
    else if (e.key === '4') setCameraMode('Cam_OTS_A');
    else if (e.key === '5') setCameraMode('Cam_OTS_B');
    else if (e.key === '6') setCameraMode('Cam_QA_Overhead');
    else if (e.key.toLowerCase() === 'b') setShowBones(!state.showBones);
    else if (e.key.toLowerCase() === 'h') toggleHud();
    else if (e.key === 'Escape') unityModal.classList.add('hidden');
  });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    requestRender();
  });
}

// Render Loop
let lastTime = performance.now();
let lastRenderAt = 0;
let fpsFrames = 0;
let fpsClock = lastTime;

function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.1, (now - lastTime) / 1000);
  lastTime = now;

  const minFrameInterval = isSoftwareWebGL ? 85 : 0;
  const mocapActive = mocap.source !== 'off';
  const mocapFrame = mocapActive ? mocap.update(dt, now, state.mocapActor) : null;

  if (state.playing) {
    state.currentFrame += dt * FPS * state.speed;
    if (state.currentFrame > FRAME_END) {
      state.currentFrame = FRAME_START + (state.currentFrame - FRAME_END);
    }
    syncAnimationTime(state.currentFrame);
    updateTimelineUI(state.currentFrame);
    needsRender = true;
  } else if (mocapActive || state.manualRigActive) {
    syncAnimationTime(state.currentFrame);
    needsRender = true;
  } else if (state.cameraMode === 'ORBIT') {
    controls.update();
  }

  if (needsRender && (now - lastRenderAt >= minFrameInterval || (!state.playing && !mocapActive))) {
    applyMocapAndManualRig(mocapFrame);
    updateCameraForFrame(state.currentFrame, mocapFrame);
    updateSkeletonVisualizer();
    renderer.render(scene, camera);
    lastRenderAt = now;
    needsRender = false;
    fpsFrames++;
  }

  if (now - fpsClock >= 600) {
    const fps = Math.round((fpsFrames * 1000) / (now - fpsClock));
    fpsCounter.textContent = (state.playing || mocapActive) ? `${fps} FPS` : 'PAUSED';
    fpsFrames = 0;
    fpsClock = now;
  }
}

bindUIEvents();
initStage();
requestAnimationFrame(animate);
