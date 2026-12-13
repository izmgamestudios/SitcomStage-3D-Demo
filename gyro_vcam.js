/**
 * Phone Gyroscope & Motion-Sensitive Virtual Camera Controller
 * Supports iOS Safari 13+ permission flow, Android DeviceOrientationEvent,
 * screen orientation compensation, stabilizer damping, and Desktop Tilt Simulation.
 */

const DEG2RAD = Math.PI / 180;
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

export class GyroVCamController {
  constructor({ onStatus }) {
    this.onStatus = onStatus || (() => {});
    this.enabled = false;
    this.simMode = false;
    this.sensitivity = 1.0;
    this.damping = 0.16;

    // Raw & smoothed relative angles (degrees)
    this.raw = { yaw: 0, pitch: 0, roll: 0 };
    this.neutral = null;
    this.smoothed = { yaw: 0, pitch: 0, roll: 0 };
    this.simPhase = 0;

    this._onOrientation = this._handleDeviceOrientation.bind(this);
  }

  async enableHardwareGyro() {
    this.simMode = false;
    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      this.onStatus('No hardware gyro detected — switched to Desktop Gyro Sim.');
      this.enableSimulator();
      return false;
    }

    // iOS 13+ requires explicit user-gesture permission
    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      try {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== 'granted') {
          this.onStatus('Gyro permission denied — using Desktop Gyro Sim.');
          this.enableSimulator();
          return false;
        }
      } catch (err) {
        this.onStatus(`Gyro request error (${err.message}) — using Simulator.`);
        this.enableSimulator();
        return false;
      }
    }

    window.addEventListener('deviceorientation', this._onOrientation, true);
    this.enabled = true;
    this.neutral = null;
    this.onStatus('PHONE GYRO VCAM ACTIVE — Tilt/Pan phone to steer camera');
    return true;
  }

  enableSimulator() {
    window.removeEventListener('deviceorientation', this._onOrientation, true);
    this.enabled = true;
    this.simMode = true;
    this.neutral = null;
    this.onStatus('GYRO SIMULATOR ACTIVE — Handheld motion-sensitive VCam');
  }

  disable() {
    window.removeEventListener('deviceorientation', this._onOrientation, true);
    this.enabled = false;
    this.simMode = false;
    this.neutral = null;
    this.smoothed = { yaw: 0, pitch: 0, roll: 0 };
    this.onStatus('Gyro VCam Off');
  }

  recenter() {
    this.neutral = null;
    this.smoothed = { yaw: 0, pitch: 0, roll: 0 };
    this.onStatus('Gyro horizon recentered.');
  }

  /** Manual drag pad input on desktop (nx, ny in [-1..1]) */
  setManualTilt(nx, ny) {
    if (!this.enabled) {
      this.enabled = true;
      this.simMode = true;
    }
    this.raw.yaw = nx * 28;
    this.raw.pitch = -ny * 18;
    this.raw.roll = -nx * 5;
  }

  _handleDeviceOrientation(ev) {
    if (ev.alpha === null || ev.beta === null || ev.gamma === null) return;
    // Compensate for landscape vs portrait screen rotation
    const screenAngle = (window.screen?.orientation?.angle || window.orientation || 0);
    let yaw = ev.alpha;
    let pitch = ev.beta - 65; // natural handheld phone viewing angle (~65 deg)
    let roll = ev.gamma;

    if (screenAngle === 90) {
      pitch = -ev.gamma - 55;
      roll = ev.beta;
    } else if (screenAngle === -90 || screenAngle === 270) {
      pitch = ev.gamma - 55;
      roll = -ev.beta;
    }

    if (!this.neutral) {
      this.neutral = { yaw, pitch, roll };
    }

    // Wrap yaw delta cleanly across 0/360 seam
    let dyaw = yaw - this.neutral.yaw;
    if (dyaw > 180) dyaw -= 360;
    if (dyaw < -180) dyaw += 360;

    this.raw.yaw = clamp(dyaw, -65, 65);
    this.raw.pitch = clamp(pitch - this.neutral.pitch, -42, 42);
    this.raw.roll = clamp(roll - this.neutral.roll, -25, 25);
  }

  update(dt) {
    if (!this.enabled) return null;

    if (this.simMode) {
      this.simPhase += dt;
      // Organic phone-gimbal handheld breathing sway
      this.raw.yaw = Math.sin(this.simPhase * 0.9) * 11 + Math.sin(this.simPhase * 2.1) * 2.5;
      this.raw.pitch = Math.cos(this.simPhase * 0.75) * 5.5 + Math.sin(this.simPhase * 1.8) * 1.4;
      this.raw.roll = Math.sin(this.simPhase * 0.6) * 2.2;
    }

    const t = clamp(this.damping * dt * 60, 0.05, 0.65);
    this.smoothed.yaw += (this.raw.yaw * this.sensitivity - this.smoothed.yaw) * t;
    this.smoothed.pitch += (this.raw.pitch * this.sensitivity - this.smoothed.pitch) * t;
    this.smoothed.roll += (this.raw.roll * this.sensitivity - this.smoothed.roll) * t;

    return {
      yawRad: this.smoothed.yaw * DEG2RAD,
      pitchRad: this.smoothed.pitch * DEG2RAD,
      rollRad: this.smoothed.roll * DEG2RAD,
      yawDeg: this.smoothed.yaw,
      pitchDeg: this.smoothed.pitch,
      rollDeg: this.smoothed.roll,
    };
  }
}
