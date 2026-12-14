/**
 * Articulated 5-Finger Hand Builder & Hand Pose Controller
 * Procedurally attaches anatomically proportioned Palm + 5 multi-jointed Fingers
 * (Thumb, Index, Middle, Ring, Pinky — each with proximal + distal phalanx joints)
 * onto Hand_L and Hand_R bones of any character rig, inheriting the character's exact skin PBR material.
 */

import * as THREE from 'three';

const DEG2RAD = Math.PI / 180;

// Pose definitions: [proximalCurlDeg, distalCurlDeg] per finger + spreadDeg
export const HAND_POSES = {
  relaxed: {
    thumb: [16, 14],
    index: [20, 18],
    middle: [26, 22],
    ring: [32, 26],
    pinky: [38, 30],
    spread: 4,
  },
  open: {
    thumb: [4, 2],
    index: [2, 2],
    middle: [2, 2],
    ring: [3, 2],
    pinky: [4, 3],
    spread: 11,
  },
  fist: {
    thumb: [52, 48],
    index: [86, 82],
    middle: [90, 86],
    ring: [92, 86],
    pinky: [92, 84],
    spread: 0,
  },
  point: {
    thumb: [42, 34],
    index: [2, 2],
    middle: [84, 78],
    ring: [88, 82],
    pinky: [90, 82],
    spread: 3,
  },
  peace: {
    thumb: [46, 38],
    index: [3, 2],
    middle: [3, 2],
    ring: [88, 82],
    pinky: [90, 82],
    spread: 14,
  },
  thumbsup: {
    thumb: [-18, -8],
    index: [88, 82],
    middle: [90, 84],
    ring: [92, 84],
    pinky: [92, 84],
    spread: 2,
  },
  grip: {
    thumb: [38, 28],
    index: [54, 48],
    middle: [58, 52],
    ring: [62, 54],
    pinky: [66, 56],
    spread: 2,
  },
};

function findSkinMaterial(armRoot, handBone) {
  let mat = null;
  if (handBone) {
    handBone.traverse((n) => {
      if (!mat && n.isMesh && /Hand|Thumb/i.test(n.name)) {
        mat = n.material;
      }
    });
  }
  if (!mat && armRoot) {
    armRoot.traverse((n) => {
      if (!mat && n.isMesh && /Head|Neck|Hand|Skin/i.test(n.name)) {
        mat = n.material;
      }
    });
  }
  if (!mat) {
    mat = new THREE.MeshStandardMaterial({ color: 0xdba584, roughness: 0.52, metalness: 0.02 });
  }
  return mat;
}

function buildFingerJointChain(name, length, radius, mat) {
  const root = new THREE.Group();
  root.name = name;

  const proxLen = length * 0.56;
  const distLen = length * 0.44;

  // Proximal phalanx capsule extending along +Y
  const proxGeo = new THREE.CapsuleGeometry(radius, Math.max(0.004, proxLen - radius * 2), 4, 8);
  const proxMesh = new THREE.Mesh(proxGeo, mat);
  proxMesh.position.y = proxLen * 0.5;
  proxMesh.castShadow = true;
  proxMesh.receiveShadow = true;
  root.add(proxMesh);

  // Distal joint pivot at tip of proximal phalanx
  const distalPivot = new THREE.Group();
  distalPivot.name = `${name}_Distal`;
  distalPivot.position.y = proxLen * 0.94;
  root.add(distalPivot);

  const distGeo = new THREE.CapsuleGeometry(radius * 0.84, Math.max(0.004, distLen - radius * 1.6), 4, 8);
  const distMesh = new THREE.Mesh(distGeo, mat);
  distMesh.position.y = distLen * 0.5;
  distMesh.castShadow = true;
  distMesh.receiveShadow = true;
  distalPivot.add(distMesh);

  return { root, distalPivot };
}

/**
 * Attach procedural 5-finger articulated hands onto a registered character rig's Hand_L and Hand_R bones.
 */
export function attachArticulatedFingers(rig) {
  if (!rig || rig.fingers) return;
  rig.fingers = { L: null, R: null };

  for (const side of ['L', 'R']) {
    const handBone = rig.bones[`Hand_${side}`];
    if (!handBone) continue;

    // Hide old single-capsule thumb so we replace it cleanly with an articulated 2-joint thumb
    handBone.traverse((n) => {
      if (n.isMesh && /Thumb/i.test(n.name)) {
        n.visible = false;
      }
    });

    const skinMat = findSkinMaterial(rig.root, handBone);
    const sx = side === 'L' ? -1 : 1;

    // Anchor group placed at the knuckle edge of the palm along the Hand bone's +Y axis
    const handAnchor = new THREE.Group();
    handAnchor.name = `ArticulatedFingers_${side}`;
    handBone.add(handAnchor);

    // Subtle sculpted palm pad for seamless finger-to-palm transition
    const palmGeo = new THREE.BoxGeometry(0.056, 0.052, 0.022);
    const palmMesh = new THREE.Mesh(palmGeo, skinMat);
    palmMesh.position.set(0, 0.030, 0);
    palmMesh.castShadow = true;
    palmMesh.receiveShadow = true;
    handAnchor.add(palmMesh);

    // 4 Fingers (Index, Middle, Ring, Pinky) arrayed across local X (medial -> lateral)
    const fingerSpecs = [
      { key: 'index',  x: -sx * 0.022, y: 0.056, len: 0.058, rad: 0.0072, spreadDir: -1.1 },
      { key: 'middle', x: -sx * 0.007, y: 0.059, len: 0.065, rad: 0.0074, spreadDir: -0.25 },
      { key: 'ring',   x:  sx * 0.008, y: 0.057, len: 0.060, rad: 0.0070, spreadDir:  0.55 },
      { key: 'pinky',  x:  sx * 0.022, y: 0.052, len: 0.048, rad: 0.0062, spreadDir:  1.35 },
    ];

    const joints = {};
    for (const spec of fingerSpecs) {
      const chain = buildFingerJointChain(`Finger_${spec.key}_${side}`, spec.len, spec.rad, skinMat);
      chain.root.position.set(spec.x, spec.y, 0);
      handAnchor.add(chain.root);
      joints[spec.key] = { ...chain, spreadDir: spec.spreadDir, sx };
    }

    // Opposable Articulated Thumb placed on the inner/medial side of palm
    const thumbChain = buildFingerJointChain(`Finger_thumb_${side}`, 0.048, 0.0086, skinMat);
    thumbChain.root.position.set(-sx * 0.030, 0.024, 0.008);
    // Base natural opposition angle
    thumbChain.baseRot = new THREE.Euler(0.18, sx * 0.45, sx * 0.62, 'XYZ');
    thumbChain.root.rotation.copy(thumbChain.baseRot);
    handAnchor.add(thumbChain.root);
    joints.thumb = { ...thumbChain, spreadDir: -1.5, sx, isThumb: true };

    rig.fingers[side] = joints;
  }

  // Start in a natural relaxed human hand pose
  applyHandPose(rig, 'L', 'relaxed', 0, 0);
  applyHandPose(rig, 'R', 'relaxed', 0, 0);
}

/**
 * Apply a named hand pose + optional manual curl (0..1) and spread (-1..1) offset to left or right hand.
 */
export function applyHandPose(rig, side, poseName = 'relaxed', extraCurl = 0, extraSpread = 0) {
  const joints = rig?.fingers?.[side];
  if (!joints) return;

  const preset = HAND_POSES[poseName] || HAND_POSES.relaxed;
  const curlBoost = extraCurl * 65; // degrees
  const spreadDeg = preset.spread + extraSpread * 16;

  for (const key of ['thumb', 'index', 'middle', 'ring', 'pinky']) {
    const f = joints[key];
    if (!f) continue;
    const [pDeg, dDeg] = preset[key];
    const prox = (pDeg + curlBoost * (f.isThumb ? 0.45 : 1.0)) * DEG2RAD;
    const dist = (dDeg + curlBoost * (f.isThumb ? 0.55 : 0.95)) * DEG2RAD;

    if (f.isThumb && f.baseRot) {
      f.root.rotation.set(
        f.baseRot.x + prox * 0.65,
        f.baseRot.y + f.sx * prox * 0.45,
        f.baseRot.z - f.sx * (prox * 0.55 - spreadDeg * 0.4 * DEG2RAD)
      );
      f.distalPivot.rotation.set(dist * 0.85, 0, 0);
    } else {
      // Curl fingers inward toward palm (+X rotation in Hand local frame) + finger splay around Z
      f.root.rotation.set(prox, 0, -f.sx * f.spreadDir * spreadDeg * DEG2RAD);
      f.distalPivot.rotation.set(dist, 0, 0);
    }
  }
}
