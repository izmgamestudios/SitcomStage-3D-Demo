import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const FPS = 24;
const FRAME_START = 1;
const FRAME_END = 360;

// Application State
const state = {
  manifest: null,
  playing: true,
  speed: 1.0,
  currentFrame: 1,
  cameraMode: 'AUTO', // 'AUTO' | 'ORBIT' | camera name
  resolvedCamera: 'Cam_Wide_Master',
  shadingMode: 'pbr',
  hudVisible: true,
  ceilingUserVisible: true,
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
const tallyDot = document.getElementById('tally-dot');
const scrubber = document.getElementById('timeline-scrubber');
const timecodeDisplay = document.getElementById('timecode-display');
const frameDisplay = document.getElementById('frame-display');
const playPauseBtn = document.getElementById('btn-play-pause');
const fpsCounter = document.getElementById('fps-counter');
const inspectorPanel = document.getElementById('inspector-panel');
const unityModal = document.getElementById('unity-modal');

// Three.js Core Setup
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

// Subtle studio PMREM environment on hardware GPUs for crisp brass/laptop/glass reflections
if (!isSoftwareWebGL) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.28;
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

// Calibrated Motivated Broadcast Sitcom Lighting Rig (Y-up Three.js coordinates: Blender (x, y, z) -> (x, z, -y))
const lights = {};

function setupStudioLighting() {
  lights.hemi = new THREE.HemisphereLight(0xd9e8ff, 0x453526, isSoftwareWebGL ? 0.85 : 0.55);
  scene.add(lights.hemi);

  // Main Office Daylight Key from West Industrial Windows (-X)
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

  // Soft Cool Fill from Stage Right
  const fill = new THREE.DirectionalLight(0xcbe2ff, 0.60);
  fill.position.set(2.4, 2.2, 2.5);
  scene.add(fill);
  lights.fill = fill;

  // Warm Hair / Shoulder Rim Separation Light
  const rim = new THREE.DirectionalLight(0xffcb8c, 1.20);
  rim.position.set(0.4, 2.9, -3.2);
  scene.add(rim);
  lights.rim = rim;

  // Practical Brass Desk Lamp Warm Glow
  const deskLamp = new THREE.PointLight(0xffb45c, 2.4, 4.5, 1.6);
  deskLamp.position.set(-1.22, 1.14, 0.10);
  scene.add(deskLamp);
  lights.deskLamp = deskLamp;

  // Neon Startup Sign Accent Wash
  const neonWash = new THREE.PointLight(0xff5e40, 2.0, 4.5, 1.6);
  neonWash.position.set(2.70, 2.30, -3.60);
  scene.add(neonWash);
  lights.neonWash = neonWash;

  // Confessional Booth Dedicated 3-Point Interview Rig + Warm Credenza Bokeh Lamp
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

// Scene Asset & Animation Storage
let mixer = null;
let animActions = [];
let maxClipDuration = (FRAME_END - FRAME_START) / FPS;
const taggedObjects = [];
const originalMaterials = new Map();

const clayMaterial = new THREE.MeshStandardMaterial({
  color: 0xc9c3b8,
  roughness: 0.78,
  metalness: 0.04,
});

const wireMaterial = new THREE.MeshBasicMaterial({
  color: 0x7cb8d8,
  wireframe: true,
});

function inferCollection(obj) {
  if (obj.userData && obj.userData.sitcom_collection) {
    return obj.userData.sitcom_collection;
  }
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
    if (mode === 'pbr') {
      mesh.material = origMat;
    } else if (mode === 'clay') {
      mesh.material = clayMaterial;
    } else if (mode === 'wire') {
      mesh.material = wireMaterial;
    }
  }
  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.shade === mode);
  });
  requestRender();
}

function applyLightingPreset(preset) {
  document.querySelectorAll('.preset-btn').forEach((btn) => {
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

// Camera Pose Evaluation synced with Blender's scene_manifest.json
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

function updateCameraForFrame(frame) {
  const beat = resolveBeatForFrame(frame);

  document.querySelectorAll('.beat-chip').forEach((chip, i) => {
    chip.classList.toggle('active', i === beat.idx);
  });
  activeBeatLabel.textContent = beat.label;

  if (state.cameraMode === 'ORBIT') {
    tallyDot.classList.add('orbit');
    activeCamLabel.textContent = 'FREE ORBIT STUDIO CAM';
    activeLensLabel.textContent = '38mm';
    controls.enabled = true;
    controls.update();
    return;
  }

  controls.enabled = false;
  tallyDot.classList.remove('orbit');

  const camName = state.cameraMode === 'AUTO' ? beat.cam : state.cameraMode;
  state.resolvedCamera = camName;

  const sample = getCameraSample(camName, frame);
  if (sample) {
    camera.position.set(sample.pos[0], sample.pos[1], sample.pos[2]);
    camera.lookAt(sample.target[0], sample.target[1], sample.target[2]);
    if (Math.abs(camera.fov - sample.fov_deg) > 0.02) {
      camera.fov = sample.fov_deg;
      camera.updateProjectionMatrix();
    }
    const prefix = state.cameraMode === 'AUTO' ? 'AUTO · ' : '';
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
  updateCameraForFrame(state.currentFrame);
  requestRender();
}

function focusOrbitPreset(preset) {
  setCameraMode('ORBIT');
  const presets = {
    desk:         { pos: [-0.4, 1.85, 2.75], target: [0.0, 1.05, -0.45] },
    alex:         { pos: [-1.55, 1.55, 0.95], target: [-0.78, 1.18, -0.96] },
    maya:         { pos: [1.55, 1.55, 0.95], target: [0.78, 1.18, -0.96] },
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
  // Snap cleanly across Blender's Frame 240->241 constant-keyframe confessional cut in glTF timeline
  let evalFrame = frame;
  if (evalFrame >= 241.0 && evalFrame < 242.0) {
    evalFrame = 242.0;
  }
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

// Load Manifest + GLB Scene
async function initStage() {
  try {
    loadingStatus.textContent = 'Fetching scene_manifest.json…';
    loadingBar.style.width = '18%';
    const manifestResp = await fetch('./assets/scene_manifest.json');
    if (!manifestResp.ok) throw new Error(`Manifest HTTP ${manifestResp.status}`);
    state.manifest = await manifestResp.json();

    loadingStatus.textContent = 'Streaming sitcom_stage.glb (2.1 MB)…';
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

    loadingStatus.textContent = 'Configuring PBR materials, shadows & 360-frame rigs…';
    loadingBar.style.width = '96%';

    const root = gltf.scene;
    root.traverse((obj) => {
      const col = inferCollection(obj);
      const ceil = isCeilingObject(obj);
      if (col || ceil) {
        taggedObjects.push({ obj, collection: col, isCeiling: ceil });
      }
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
        animActions.push(action);
        longest = Math.max(longest, clip.duration);
      }
      if (longest > 0.1) maxClipDuration = longest;
    }

    syncAnimationTime(state.currentFrame);
    updateCameraForFrame(state.currentFrame);
    updateTimelineUI(state.currentFrame);
    requestRender();

    loadingBar.style.width = '100%';
    loadingStatus.textContent = 'Stage ready.';
    setTimeout(() => loadingOverlay.classList.add('fade-out'), 180);
  } catch (err) {
    console.error('[SitcomStage-3D] Load error:', err);
    loadingStatus.textContent = `Error loading 3D stage: ${err.message}`;
    loadingBar.style.background = '#dc4a3e';
  }
}

// Event Wiring
function bindUIEvents() {
  document.querySelectorAll('.cam-btn').forEach((btn) => {
    btn.addEventListener('click', () => setCameraMode(btn.dataset.cam));
  });

  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyShadingMode(btn.dataset.shade));
  });

  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyLightingPreset(btn.dataset.lighting));
  });

  document.querySelectorAll('.focus-btn').forEach((btn) => {
    btn.addEventListener('click', () => focusOrbitPreset(btn.dataset.focus));
  });

  document.querySelectorAll('.beat-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.currentFrame = Number(chip.dataset.frame);
      syncAnimationTime(state.currentFrame);
      updateCameraForFrame(state.currentFrame);
      updateTimelineUI(state.currentFrame);
    });
  });

  playPauseBtn.addEventListener('click', () => setPlaying(!state.playing));

  document.getElementById('btn-step-back').addEventListener('click', () => {
    setPlaying(false);
    state.currentFrame = state.currentFrame <= FRAME_START ? FRAME_END : Math.floor(state.currentFrame) - 1;
    syncAnimationTime(state.currentFrame);
    updateCameraForFrame(state.currentFrame);
    updateTimelineUI(state.currentFrame);
  });

  document.getElementById('btn-step-fwd').addEventListener('click', () => {
    setPlaying(false);
    state.currentFrame = state.currentFrame >= FRAME_END ? FRAME_START : Math.floor(state.currentFrame) + 1;
    syncAnimationTime(state.currentFrame);
    updateCameraForFrame(state.currentFrame);
    updateTimelineUI(state.currentFrame);
  });

  document.getElementById('select-speed').addEventListener('change', (e) => {
    state.speed = parseFloat(e.target.value) || 1.0;
  });

  scrubber.addEventListener('input', (e) => {
    state.currentFrame = Number(e.target.value);
    syncAnimationTime(state.currentFrame);
    updateCameraForFrame(state.currentFrame);
    updateTimelineUI(state.currentFrame);
  });

  // Look-dev sliders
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

  // Collection outliner toggles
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

  // Inspector & HUD toggles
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

  // Unity / Export modal
  document.getElementById('btn-open-unity').addEventListener('click', () => unityModal.classList.remove('hidden'));
  document.getElementById('btn-close-unity').addEventListener('click', () => unityModal.classList.add('hidden'));
  unityModal.addEventListener('click', (e) => {
    if (e.target === unityModal) unityModal.classList.add('hidden');
  });

  // Keyboard shortcuts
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

// Render Loop (demand-driven when paused, smooth 24-60fps when playing)
let lastTime = performance.now();
let lastRenderAt = 0;
let fpsFrames = 0;
let fpsClock = lastTime;

function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.1, (now - lastTime) / 1000);
  lastTime = now;

  // On software WebGL, pace playback to ~12fps so browser UI & compositing stay snappy
  const minFrameInterval = isSoftwareWebGL ? 85 : 0;

  if (state.playing) {
    state.currentFrame += dt * FPS * state.speed;
    if (state.currentFrame > FRAME_END) {
      state.currentFrame = FRAME_START + (state.currentFrame - FRAME_END);
    }
    syncAnimationTime(state.currentFrame);
    updateTimelineUI(state.currentFrame);
    needsRender = true;
  } else if (state.cameraMode === 'ORBIT') {
    controls.update();
  }

  if (needsRender && (now - lastRenderAt >= minFrameInterval || !state.playing)) {
    updateCameraForFrame(state.currentFrame);
    renderer.render(scene, camera);
    lastRenderAt = now;
    needsRender = false;
    fpsFrames++;
  }

  if (now - fpsClock >= 600) {
    const fps = Math.round((fpsFrames * 1000) / (now - fpsClock));
    fpsCounter.textContent = state.playing ? `${fps} FPS` : 'PAUSED';
    fpsFrames = 0;
    fpsClock = now;
  }
}

bindUIEvents();
initStage();
requestAnimationFrame(animate);
