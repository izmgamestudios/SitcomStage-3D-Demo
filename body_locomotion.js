/**
 * Full-Body Procedural Locomotion & Action Controller + Hand/Foot/Body FK Rigging
 * Supports physical actions: timeline, stand, sit, walk, run, crouch, wave
 * Works cleanly across Maya, Alex, Devon, and imported humanoid GLB/FBX characters.
 */

import * as THREE from 'three';

const DEG2RAD = Math.PI / 180;
const _eul = new THREE.Euler(0, 0, 0, 'XYZ');
const _q = new THREE.Quaternion();

export function createNeutralFullBodyFK() {
  return {
    hipHeight: 0,      // meters (-0.45..+0.45)
    torsoBend: 0,      // deg (-35..+55)
    spineTwist: 0,     // deg (-45..+45)
    headYaw: 0,        // deg (-45..+45)
    headPitch: 0,      // deg (-30..+30)
    jawOpen: 0,        // 0..1
    armLPitch: 0,      // deg (-80..+45)
    handLPitch: 0,     // deg (-60..+60)
    armRPitch: 0,      // deg (-80..+45)
    handRPitch: 0,     // deg (-60..+60)
    legLPitch: 0,      // deg (-80..+50)
    footLPitch: 0,     // deg (-45..+45)
    legRPitch: 0,      // deg (-80..+50)
    footRPitch: 0,     // deg (-45..+45)
  };
}

function setBoneRotFromRest(rig, boneKey, rxDeg, ryDeg, rzDeg) {
  const b = rig.bones[boneKey];
  if (!b) return;
  _eul.set(rxDeg * DEG2RAD, ryDeg * DEG2RAD, rzDeg * DEG2RAD, 'XYZ');
  _q.setFromEuler(_eul);
  if (rig.restQuats[boneKey]) {
    b.quaternion.copy(rig.restQuats[boneKey]).multiply(_q);
  } else {
    b.quaternion.copy(_q);
  }
}

function addBoneRotDelta(rig, boneKey, rxDeg, ryDeg, rzDeg) {
  const b = rig.bones[boneKey];
  if (!b) return;
  _eul.set(rxDeg * DEG2RAD, ryDeg * DEG2RAD, rzDeg * DEG2RAD, 'XYZ');
  _q.setFromEuler(_eul);
  b.quaternion.multiply(_q);
}

/**
 * Apply a physical full-body locomotion/action preset to a character rig.
 * action: 'timeline' | 'stand' | 'sit' | 'walk' | 'run' | 'crouch' | 'wave'
 */
export function applyBodyAction(rig, action, timeSec, isSeatedRig = false) {
  if (!rig || !action || action === 'timeline') return;

  const pelvis = rig.bones.Pelvis;
  const restPelvisPos = rig.restPos.Pelvis;

  // Compute standing lift compensation if character's rest pose was built seated
  const standLift = isSeatedRig ? 0.34 : 0.0;
  const sitDrop = isSeatedRig ? 0.0 : -0.36;

  if (action === 'stand') {
    const breath = Math.sin(timeSec * 2.1) * 1.5;
    const sway = Math.sin(timeSec * 0.9) * 2.0;
    if (pelvis && restPelvisPos) {
      pelvis.position.set(restPelvisPos.x, restPelvisPos.y + standLift, restPelvisPos.z);
    }
    setBoneRotFromRest(rig, 'Spine', breath, sway, 0);
    setBoneRotFromRest(rig, 'Chest', breath * 0.6, -sway * 0.5, 0);
    setBoneRotFromRest(rig, 'Head', -breath * 0.4, sway * 0.7, 0);
    // Straighten legs from seated rest pose if needed
    const thighFix = isSeatedRig ? 82 : 0;
    const shinFix = isSeatedRig ? -82 : 0;
    setBoneRotFromRest(rig, 'Thigh_L', thighFix, 0, -2);
    setBoneRotFromRest(rig, 'Shin_L', shinFix, 0, 0);
    setBoneRotFromRest(rig, 'Foot_L', 0, 0, 0);
    setBoneRotFromRest(rig, 'Thigh_R', thighFix, 0, 2);
    setBoneRotFromRest(rig, 'Shin_R', shinFix, 0, 0);
    setBoneRotFromRest(rig, 'Foot_R', 0, 0, 0);
    setBoneRotFromRest(rig, 'UpperArm_L', 10, 0, -8);
    setBoneRotFromRest(rig, 'Forearm_L', 8, 0, 0);
    setBoneRotFromRest(rig, 'UpperArm_R', 10, 0, 8);
    setBoneRotFromRest(rig, 'Forearm_R', 8, 0, 0);
  } else if (action === 'sit') {
    const breath = Math.sin(timeSec * 1.8) * 1.4;
    if (pelvis && restPelvisPos) {
      pelvis.position.set(restPelvisPos.x, restPelvisPos.y + sitDrop, restPelvisPos.z);
    }
    setBoneRotFromRest(rig, 'Spine', 3 + breath, 0, 0);
    setBoneRotFromRest(rig, 'Chest', 2, 0, 0);
    const thighSit = isSeatedRig ? 0 : -82;
    const shinSit = isSeatedRig ? 0 : 82;
    setBoneRotFromRest(rig, 'Thigh_L', thighSit, 0, -4);
    setBoneRotFromRest(rig, 'Shin_L', shinSit, 0, 0);
    setBoneRotFromRest(rig, 'Thigh_R', thighSit, 0, 4);
    setBoneRotFromRest(rig, 'Shin_R', shinSit, 0, 0);
    setBoneRotFromRest(rig, 'UpperArm_L', -10, 0, -6);
    setBoneRotFromRest(rig, 'Forearm_L', -14, 0, 12);
    setBoneRotFromRest(rig, 'UpperArm_R', -10, 0, 6);
    setBoneRotFromRest(rig, 'Forearm_R', -14, 0, -12);
  } else if (action === 'walk') {
    const w = timeSec * 5.2;
    const stride = Math.sin(w);
    const liftL = Math.max(0, Math.cos(w));
    const liftR = Math.max(0, -Math.cos(w));
    const bob = Math.abs(Math.sin(w)) * 0.042;
    const thighBase = isSeatedRig ? 82 : 0;
    const shinBase = isSeatedRig ? -82 : 0;

    if (pelvis && restPelvisPos) {
      pelvis.position.set(restPelvisPos.x + Math.sin(w) * 0.018, restPelvisPos.y + standLift + bob, restPelvisPos.z);
    }
    setBoneRotFromRest(rig, 'Pelvis', 2, stride * 6, -stride * 2.5);
    setBoneRotFromRest(rig, 'Spine', 4, -stride * 7, 0);
    setBoneRotFromRest(rig, 'Chest', 3, -stride * 9, 0);
    setBoneRotFromRest(rig, 'Head', -3, stride * 4, 0);

    // Alternating human legs & ankle roll
    setBoneRotFromRest(rig, 'Thigh_L', thighBase + stride * 30, 0, -2);
    setBoneRotFromRest(rig, 'Shin_L', shinBase + liftL * 42, 0, 0);
    setBoneRotFromRest(rig, 'Foot_L', -stride * 16 - liftL * 12, 0, 0);

    setBoneRotFromRest(rig, 'Thigh_R', thighBase - stride * 30, 0, 2);
    setBoneRotFromRest(rig, 'Shin_R', shinBase + liftR * 42, 0, 0);
    setBoneRotFromRest(rig, 'Foot_R', stride * 16 - liftR * 12, 0, 0);

    // Counter-swinging arms
    setBoneRotFromRest(rig, 'UpperArm_L', 12 - stride * 28, 0, -6);
    setBoneRotFromRest(rig, 'Forearm_L', -16 - Math.max(0, -stride) * 18, 0, 0);
    setBoneRotFromRest(rig, 'UpperArm_R', 12 + stride * 28, 0, 6);
    setBoneRotFromRest(rig, 'Forearm_R', -16 - Math.max(0, stride) * 18, 0, 0);
  } else if (action === 'run') {
    const w = timeSec * 9.6;
    const stride = Math.sin(w);
    const liftL = Math.max(0, Math.cos(w));
    const liftR = Math.max(0, -Math.cos(w));
    const bob = Math.abs(Math.sin(w)) * 0.085;
    const thighBase = isSeatedRig ? 82 : 0;
    const shinBase = isSeatedRig ? -82 : 0;

    if (pelvis && restPelvisPos) {
      pelvis.position.set(restPelvisPos.x, restPelvisPos.y + standLift + bob, restPelvisPos.z);
    }
    setBoneRotFromRest(rig, 'Pelvis', 10, stride * 10, -stride * 4);
    setBoneRotFromRest(rig, 'Spine', 14, -stride * 12, 0);
    setBoneRotFromRest(rig, 'Chest', 10, -stride * 14, 0);
    setBoneRotFromRest(rig, 'Head', -14, stride * 6, 0);

    setBoneRotFromRest(rig, 'Thigh_L', thighBase + stride * 52, 0, -2);
    setBoneRotFromRest(rig, 'Shin_L', shinBase + liftL * 78 + 10, 0, 0);
    setBoneRotFromRest(rig, 'Foot_L', -stride * 22 - liftL * 18, 0, 0);

    setBoneRotFromRest(rig, 'Thigh_R', thighBase - stride * 52, 0, 2);
    setBoneRotFromRest(rig, 'Shin_R', shinBase + liftR * 78 + 10, 0, 0);
    setBoneRotFromRest(rig, 'Foot_R', stride * 22 - liftR * 18, 0, 0);

    // Pumping runner arms
    setBoneRotFromRest(rig, 'UpperArm_L', -10 - stride * 52, 0, -8);
    setBoneRotFromRest(rig, 'Forearm_L', -68, 0, 12);
    setBoneRotFromRest(rig, 'UpperArm_R', -10 + stride * 52, 0, 8);
    setBoneRotFromRest(rig, 'Forearm_R', -68, 0, -12);
  } else if (action === 'crouch') {
    const breath = Math.sin(timeSec * 2.2) * 1.6;
    const thighBase = isSeatedRig ? 26 : -58;
    const shinBase = isSeatedRig ? -22 : 95;
    if (pelvis && restPelvisPos) {
      pelvis.position.set(restPelvisPos.x, restPelvisPos.y + (isSeatedRig ? -0.06 : -0.34), restPelvisPos.z);
    }
    setBoneRotFromRest(rig, 'Spine', 24 + breath, 0, 0);
    setBoneRotFromRest(rig, 'Chest', 18, 0, 0);
    setBoneRotFromRest(rig, 'Head', -28, 0, 0);
    setBoneRotFromRest(rig, 'Thigh_L', thighBase, 0, -6);
    setBoneRotFromRest(rig, 'Shin_L', shinBase, 0, 0);
    setBoneRotFromRest(rig, 'Foot_L', -24, 0, 0);
    setBoneRotFromRest(rig, 'Thigh_R', thighBase, 0, 6);
    setBoneRotFromRest(rig, 'Shin_R', shinBase, 0, 0);
    setBoneRotFromRest(rig, 'Foot_R', -24, 0, 0);
    setBoneRotFromRest(rig, 'UpperArm_L', -34, 0, -10);
    setBoneRotFromRest(rig, 'Forearm_L', -26, 0, 8);
    setBoneRotFromRest(rig, 'UpperArm_R', -34, 0, 10);
    setBoneRotFromRest(rig, 'Forearm_R', -26, 0, -8);
  } else if (action === 'wave') {
    const waveOsc = Math.sin(timeSec * 7.2) * 26;
    if (pelvis && restPelvisPos) {
      pelvis.position.set(restPelvisPos.x, restPelvisPos.y + standLift, restPelvisPos.z);
    }
    const thighFix = isSeatedRig ? 82 : 0;
    const shinFix = isSeatedRig ? -82 : 0;
    setBoneRotFromRest(rig, 'Thigh_L', thighFix, 0, -2);
    setBoneRotFromRest(rig, 'Shin_L', shinFix, 0, 0);
    setBoneRotFromRest(rig, 'Thigh_R', thighFix, 0, 2);
    setBoneRotFromRest(rig, 'Shin_R', shinFix, 0, 0);
    setBoneRotFromRest(rig, 'Spine', 2, -6, 0);
    setBoneRotFromRest(rig, 'Head', -2, 8, Math.sin(timeSec * 3.0) * 5);
    setBoneRotFromRest(rig, 'UpperArm_L', 12, 0, -8);
    setBoneRotFromRest(rig, 'Forearm_L', 6, 0, 0);
    setBoneRotFromRest(rig, 'UpperArm_R', -128, 0, 24);
    setBoneRotFromRest(rig, 'Forearm_R', -32, 0, waveOsc);
    setBoneRotFromRest(rig, 'Hand_R', 0, 0, waveOsc * 0.65);
  }
}

/**
 * Apply manual Hand / Foot / Leg / Arm / Torso / Head FK offsets cleanly on top of active rig.
 */
export function applyFullBodyManualFK(rig, fk) {
  if (!rig || !fk) return;
  const pelvis = rig.bones.Pelvis;
  if (pelvis && rig.restPos.Pelvis && Math.abs(fk.hipHeight) > 0.001) {
    pelvis.position.y += fk.hipHeight;
  }
  if (Math.abs(fk.torsoBend) > 0.1 || Math.abs(fk.spineTwist) > 0.1) {
    addBoneRotDelta(rig, 'Spine', fk.torsoBend * 0.55, fk.spineTwist * 0.5, 0);
    addBoneRotDelta(rig, 'Chest', fk.torsoBend * 0.45, fk.spineTwist * 0.5, 0);
  }
  if (Math.abs(fk.headPitch) > 0.1 || Math.abs(fk.headYaw) > 0.1) {
    addBoneRotDelta(rig, 'Head', fk.headPitch, fk.headYaw, 0);
  }
  if (fk.jawOpen > 0.01) {
    setBoneRotFromRest(rig, 'Jaw', fk.jawOpen * 26, 0, 0);
  }
  if (Math.abs(fk.armLPitch) > 0.1) addBoneRotDelta(rig, 'UpperArm_L', fk.armLPitch, 0, 0);
  if (Math.abs(fk.handLPitch) > 0.1) addBoneRotDelta(rig, 'Hand_L', fk.handLPitch, 0, 0);
  if (Math.abs(fk.armRPitch) > 0.1) addBoneRotDelta(rig, 'UpperArm_R', fk.armRPitch, 0, 0);
  if (Math.abs(fk.handRPitch) > 0.1) addBoneRotDelta(rig, 'Hand_R', fk.handRPitch, 0, 0);

  if (Math.abs(fk.legLPitch) > 0.1) {
    addBoneRotDelta(rig, 'Thigh_L', fk.legLPitch, 0, 0);
    addBoneRotDelta(rig, 'Shin_L', Math.max(0, -fk.legLPitch) * 0.75, 0, 0);
  }
  if (Math.abs(fk.footLPitch) > 0.1) addBoneRotDelta(rig, 'Foot_L', fk.footLPitch, 0, 0);
  if (Math.abs(fk.legRPitch) > 0.1) {
    addBoneRotDelta(rig, 'Thigh_R', fk.legRPitch, 0, 0);
    addBoneRotDelta(rig, 'Shin_R', Math.max(0, -fk.legRPitch) * 0.75, 0, 0);
  }
  if (Math.abs(fk.footRPitch) > 0.1) addBoneRotDelta(rig, 'Foot_R', fk.footRPitch, 0, 0);
}
