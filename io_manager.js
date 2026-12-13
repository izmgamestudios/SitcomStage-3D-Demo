/**
 * Multi-Format 3D Import/Export (GLB, FBX, OBJ) & Studio Prop/Decoration Spawner
 * Supports both Character Rigs and Props/Decorations directly in WebGL2.
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Import a .glb / .gltf / .vrm / .fbx / .obj file as either 'character' or 'prop'.
 */
export async function importModelFile(file, kind = 'prop') {
  const ext = file.name.split('.').pop().toLowerCase();
  const url = URL.createObjectURL(file);

  try {
    let root = null;
    let animations = [];

    if (ext === 'glb' || ext === 'gltf' || ext === 'vrm') {
      const loader = new GLTFLoader();
      const gltf = await new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
      root = gltf.scene;
      animations = gltf.animations || [];
    } else if (ext === 'fbx') {
      const loader = new FBXLoader();
      root = await new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
      animations = root.animations || [];
    } else if (ext === 'obj') {
      const loader = new OBJLoader();
      root = await new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
      // Give untextured OBJ meshes a clean studio PBR material
      root.traverse((obj) => {
        if (obj.isMesh && (!obj.material || !obj.material.isMeshStandardMaterial)) {
          obj.material = new THREE.MeshStandardMaterial({ color: 0xc2bcb2, roughness: 0.55, metalness: 0.1 });
        }
      });
    } else {
      throw new Error(`Unsupported format ".${ext}". Use .glb, .gltf, .vrm, .fbx, or .obj.`);
    }

    // Normalize scale & grounding
    const box = new THREE.Box3().setFromObject(root);
    const size = new THREE.Vector3();
    box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);

    if (kind === 'character') {
      const targetH = 1.72;
      const scale = targetH / Math.max(size.y, 0.1);
      root.scale.multiplyScalar(scale);
    } else if (maxDim > 2.4 || maxDim < 0.08) {
      const scale = 0.65 / maxDim;
      root.scale.multiplyScalar(scale);
    }

    root.updateMatrixWorld(true);
    const normBox = new THREE.Box3().setFromObject(root);
    const center = new THREE.Vector3();
    normBox.getCenter(center);

    const baseName = file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const wrapper = new THREE.Group();
    wrapper.name = `${kind === 'character' ? 'Char_Custom' : 'Prop_Custom'}_${baseName}`;
    wrapper.userData.customImported = true;
    wrapper.userData.importKind = kind;
    wrapper.userData.sourceFormat = ext;

    // Center X/Z at wrapper origin and ground minY = 0
    root.position.set(-center.x, -normBox.min.y, -center.z);
    wrapper.add(root);

    if (kind === 'character') {
      wrapper.position.set(0.0, 0.0, -1.65);
    } else {
      // Place custom prop cleanly on main desk surface (Y = 0.76) or floor front
      const placedY = (normBox.max.y - normBox.min.y) < 0.75 ? 0.76 : 0.0;
      wrapper.position.set(0.15, placedY, placedY > 0 ? -0.15 : -1.55);
    }

    wrapper.traverse((n) => {
      if (n.isMesh) {
        n.castShadow = true;
        n.receiveShadow = true;
      }
    });

    return { object: wrapper, animations, format: ext, baseName };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Export an Object3D (selected character, prop, or full scene) to GLB (glTF 2.0 Binary).
 */
export function exportToGLB(targetObj, filename = 'sitcom_export.glb') {
  return new Promise((resolve, reject) => {
    const exporter = new GLTFExporter();
    exporter.parse(
      targetObj,
      (result) => {
        const blob = new Blob([result], { type: 'model/gltf-binary' });
        triggerDownload(blob, filename.endsWith('.glb') ? filename : `${filename}.glb`);
        resolve({ bytes: blob.size, filename });
      },
      (err) => reject(err),
      { binary: true, onlyVisible: true }
    );
  });
}

/**
 * Export an Object3D to Wavefront OBJ (.obj).
 */
export function exportToOBJ(targetObj, filename = 'sitcom_export.obj') {
  const exporter = new OBJExporter();
  const objText = exporter.parse(targetObj);
  const blob = new Blob([objText], { type: 'text/plain;charset=utf-8' });
  triggerDownload(blob, filename.endsWith('.obj') ? filename : `${filename}.obj`);
  return { bytes: blob.size, filename };
}

/**
 * Export an Object3D to spec-compliant FBX ASCII 7.4 (.fbx) compatible with Unity, Blender, Unreal & Maya.
 */
export function exportToASCIIFBX(targetObj, filename = 'sitcom_export.fbx') {
  targetObj.updateMatrixWorld(true);
  const meshes = [];
  targetObj.traverse((node) => {
    if (node.isMesh && node.visible && node.geometry && node.geometry.attributes.position) {
      meshes.push(node);
    }
  });

  if (meshes.length === 0) {
    throw new Error('No visible meshes found to export to FBX.');
  }

  let nextId = 100000;
  const geomBlocks = [];
  const modelBlocks = [];
  const connections = [];
  const vTmp = new THREE.Vector3();

  for (let mi = 0; mi < meshes.length; mi++) {
    const mesh = meshes[mi];
    const geo = mesh.geometry;
    const posAttr = geo.attributes.position;
    const indexAttr = geo.index;
    const geomId = nextId++;
    const modelId = nextId++;
    const safeName = (mesh.name || `Mesh_${mi}`).replace(/[^a-zA-Z0-9_]/g, '_');

    // Bake world coordinates in centimeters (standard FBX unit = cm -> scale x100) for Unity/Unreal/Blender consistency
    const verts = [];
    for (let i = 0; i < posAttr.count; i++) {
      vTmp.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
      verts.push((vTmp.x * 100).toFixed(3), (vTmp.y * 100).toFixed(3), (vTmp.z * 100).toFixed(3));
    }

    const polyIdx = [];
    if (indexAttr) {
      for (let i = 0; i < indexAttr.count; i += 3) {
        const a = indexAttr.getX(i);
        const b = indexAttr.getX(i + 1);
        const c = indexAttr.getX(i + 2);
        polyIdx.push(a, b, -(c + 1)); // FBX encodes end-of-polygon index as bitwise NOT (~c = -(c+1))
      }
    } else {
      for (let i = 0; i < posAttr.count; i += 3) {
        polyIdx.push(i, i + 1, -(i + 2 + 1));
      }
    }

    geomBlocks.push(
      `\tGeometry: ${geomId}, "Geometry::${safeName}_Geo", "Mesh" {\n` +
      `\t\tVertices: *${verts.length} {\n\t\t\ta: ${verts.join(',')}\n\t\t}\n` +
      `\t\tPolygonVertexIndex: *${polyIdx.length} {\n\t\t\ta: ${polyIdx.join(',')}\n\t\t}\n` +
      `\t\tGeometryVersion: 124\n` +
      `\t}`
    );

    modelBlocks.push(
      `\tModel: ${modelId}, "Model::${safeName}", "Mesh" {\n` +
      `\t\tVersion: 232\n` +
      `\t\tProperties70: {\n` +
      `\t\t\tP: "Lcl Translation", "Lcl Translation", "", "A",0,0,0\n` +
      `\t\t\tP: "Lcl Rotation", "Lcl Rotation", "", "A",0,0,0\n` +
      `\t\t\tP: "Lcl Scaling", "Lcl Scaling", "", "A",1,1,1\n` +
      `\t\t}\n` +
      `\t\tShading: T\n` +
      `\t\tCulling: "CullingOff"\n` +
      `\t}`
    );

    connections.push(`\tC: "OO",${geomId},${modelId}`);
    connections.push(`\tC: "OO",${modelId},0`);
  }

  const fbxText =
    `; FBX 7.4.0 project file\n` +
    `; Exported by SitcomStage-3D WebGL Virtual Production Studio\n` +
    `FBXHeaderExtension: {\n` +
    `\tFBXHeaderVersion: 1003\n` +
    `\tFBXVersion: 7400\n` +
    `\tCreator: "SitcomStage-3D WebGL Exporter"\n` +
    `}\n` +
    `GlobalSettings: {\n` +
    `\tVersion: 1000\n` +
    `\tProperties70: {\n` +
    `\t\tP: "UpAxis", "int", "Integer", "",1\n` +
    `\t\tP: "UpAxisSign", "int", "Integer", "",1\n` +
    `\t\tP: "FrontAxis", "int", "Integer", "",2\n` +
    `\t\tP: "FrontAxisSign", "int", "Integer", "",1\n` +
    `\t\tP: "UnitScaleFactor", "double", "Number", "",1\n` +
    `\t}\n` +
    `}\n` +
    `Definitions: {\n` +
    `\tVersion: 100\n` +
    `\tCount: ${meshes.length * 2 + 1}\n` +
    `\tObjectType: "GlobalSettings" { Count: 1 }\n` +
    `\tObjectType: "Geometry" { Count: ${meshes.length} }\n` +
    `\tObjectType: "Model" { Count: ${meshes.length} }\n` +
    `}\n` +
    `Objects: {\n` +
    `${geomBlocks.join('\n')}\n` +
    `${modelBlocks.join('\n')}\n` +
    `}\n` +
    `Connections: {\n` +
    `${connections.join('\n')}\n` +
    `}\n`;

  const blob = new Blob([fbxText], { type: 'application/octet-stream' });
  triggerDownload(blob, filename.endsWith('.fbx') ? filename : `${filename}.fbx`);
  return { bytes: blob.size, meshes: meshes.length, filename };
}

/**
 * Procedural Studio Prop & Decoration Spawner (1-click decor items editable with Transform Gizmo).
 */
let decorCounter = 1;

export function spawnStudioDecor(type) {
  const id = decorCounter++;
  const group = new THREE.Group();
  const metalDark = new THREE.MeshStandardMaterial({ color: 0x1b1e24, roughness: 0.35, metalness: 0.85 });
  const woodWarm = new THREE.MeshStandardMaterial({ color: 0x8a5a32, roughness: 0.42, metalness: 0.05 });
  const accentAmber = new THREE.MeshStandardMaterial({ color: 0xe69d3c, roughness: 0.3, metalness: 0.2 });

  if (type === 'clapperboard') {
    group.name = `Decor_Clapperboard_${id}`;
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.21, 0.015), metalDark);
    board.position.y = 0.105;
    const clap = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.038, 0.018), new THREE.MeshStandardMaterial({ color: 0xeaeaea, roughness: 0.4 }));
    clap.position.set(0, 0.23, 0);
    clap.rotation.z = 0.14;
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.018, 0.018), accentAmber);
    stripe.position.set(0, 0.14, 0.002);
    group.add(board, clap, stripe);
    group.position.set(-0.2 + (id % 3) * 0.18, 0.76, -0.15);
  } else if (type === 'softbox') {
    group.name = `Decor_StudioLight_${id}`;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.024, 1.85, 14), metalDark);
    pole.position.y = 0.925;
    const tripod = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.26, 3), metalDark);
    tripod.position.y = 0.13;
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.34, 0.22), metalDark);
    housing.position.set(0, 1.92, 0);
    const diffuser = new THREE.Mesh(
      new THREE.PlaneGeometry(0.42, 0.30),
      new THREE.MeshStandardMaterial({ color: 0xfff4e0, emissive: 0xffe4b5, emissiveIntensity: 1.6, roughness: 0.2 })
    );
    diffuser.position.set(0, 1.92, 0.112);
    group.add(pole, tripod, housing, diffuser);
    group.position.set(2.1, 0.0, -0.4);
  } else if (type === 'monitor') {
    group.name = `Decor_UltrawideMonitor_${id}`;
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.016, 0.16), metalDark);
    base.position.y = 0.008;
    const neck = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.18, 0.03), metalDark);
    neck.position.set(0, 0.10, -0.04);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.28, 0.024), metalDark);
    frame.position.set(0, 0.28, -0.02);
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.63, 0.25),
      new THREE.MeshStandardMaterial({ color: 0x162436, emissive: 0x255b7a, emissiveIntensity: 0.9, roughness: 0.15 })
    );
    screen.position.set(0, 0.28, -0.007);
    group.add(base, neck, frame, screen);
    group.position.set(0.0, 0.76, -0.35);
  } else if (type === 'plant') {
    group.name = `Decor_PottedPlant_${id}`;
    const pot = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.12, 0.30, 18),
      new THREE.MeshStandardMaterial({ color: 0xb05b38, roughness: 0.72 })
    );
    pot.position.y = 0.15;
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x2a6e37, roughness: 0.45 });
    group.add(pot);
    for (let i = 0; i < 7; i++) {
      const ang = (i / 7) * Math.PI * 2;
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 8), leafMat);
      leaf.scale.set(1.2, 0.18, 0.7);
      leaf.position.set(Math.cos(ang) * 0.13, 0.36 + (i % 3) * 0.12, Math.sin(ang) * 0.13);
      leaf.rotation.set(Math.sin(ang) * 0.4, ang, -Math.cos(ang) * 0.4);
      group.add(leaf);
    }
    group.position.set(-1.95, 0.0, 0.65);
  } else if (type === 'boom_mic') {
    group.name = `Decor_BoomMic_${id}`;
    const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.022, 1.9, 12), metalDark);
    stand.position.y = 0.95;
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.24, 0.03, 18), metalDark);
    base.position.y = 0.015;
    const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.010, 0.010, 1.4, 10), metalDark);
    boom.position.set(-0.42, 2.02, 0);
    boom.rotation.z = Math.PI * 0.42;
    const mic = new THREE.Mesh(new THREE.CapsuleGeometry(0.035, 0.14, 8, 12), new THREE.MeshStandardMaterial({ color: 0x3b3f47, roughness: 0.85 }));
    mic.position.set(-1.05, 2.18, 0);
    mic.rotation.z = Math.PI * 0.45;
    group.add(stand, base, boom, mic);
    group.position.set(1.65, 0.0, 0.45);
  } else {
    // Stylized lounge side table
    group.name = `Decor_SideTable_${id}`;
    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.035, 24), woodWarm);
    top.position.y = 0.56;
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.04, 0.54, 14), metalDark);
    leg.position.y = 0.27;
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.02, 20), metalDark);
    foot.position.y = 0.01;
    group.add(top, leg, foot);
    group.position.set(2.35, 0.0, 0.45);
  }

  group.userData.customDecor = true;
  group.traverse((n) => {
    if (n.isMesh) {
      n.castShadow = true;
      n.receiveShadow = true;
    }
  });
  return group;
}
