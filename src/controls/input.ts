export interface DriveInputState {
  throttle: number;
  brake: number;
  steer: number; // +1 = left, -1 = right
  handbrake: boolean;
  resetRequested: boolean;
}

export class InputController {
  private readonly keys = new Set<string>();
  private readonly touch = {
    left: false,
    right: false,
    gas: false,
    brake: false,
    drift: false,
  };
  private resetPending = false;
  private overrideTimer = 0;
  private readonly overrideState: DriveInputState = {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
    resetRequested: false,
  };

  private onMuteToggle?: () => void;
  private onUserInteract?: () => void;

  constructor(callbacks?: { onMuteToggle?: () => void; onUserInteract?: () => void }) {
    this.onMuteToggle = callbacks?.onMuteToggle;
    this.onUserInteract = callbacks?.onUserInteract;
    this.bindKeyboard();
    this.bindTouchButtons();
  }

  private bindKeyboard(): void {
    window.addEventListener('keydown', (e) => {
      this.onUserInteract?.();
      const code = e.code;
      if (
        code === 'Space' ||
        code === 'ArrowUp' ||
        code === 'ArrowDown' ||
        code === 'ArrowLeft' ||
        code === 'ArrowRight'
      ) {
        e.preventDefault();
      }
      if (code === 'KeyR' && !e.repeat) {
        this.resetPending = true;
      }
      if (code === 'KeyM' && !e.repeat) {
        this.onMuteToggle?.();
      }
      this.keys.add(code);
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.touch.left = false;
      this.touch.right = false;
      this.touch.gas = false;
      this.touch.brake = false;
      this.touch.drift = false;
    });
  }

  private bindTouchButtons(): void {
    const touchRoot = document.getElementById('touch-controls');
    const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    if (isTouch && touchRoot) {
      touchRoot.classList.add('visible');
    }

    const wireHold = (id: string, key: keyof typeof this.touch) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      const down = (ev: Event) => {
        ev.preventDefault();
        this.onUserInteract?.();
        this.touch[key] = true;
        btn.classList.add('pressed');
      };
      const up = (ev: Event) => {
        ev.preventDefault();
        this.touch[key] = false;
        btn.classList.remove('pressed');
      };
      btn.addEventListener('pointerdown', down);
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointercancel', up);
      btn.addEventListener('pointerleave', up);
    };

    wireHold('btn-left', 'left');
    wireHold('btn-right', 'right');
    wireHold('btn-gas', 'gas');
    wireHold('btn-brake', 'brake');
    wireHold('btn-drift', 'drift');

    const resetBtn = document.getElementById('btn-reset');
    if (resetBtn) {
      resetBtn.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        this.onUserInteract?.();
        this.resetPending = true;
      });
    }
  }

  /** Programmatic deterministic input override used by testHooks.triggerAction. */
  setOverride(state: Partial<DriveInputState>, durationSec: number): void {
    this.overrideState.throttle = state.throttle ?? 0;
    this.overrideState.brake = state.brake ?? 0;
    this.overrideState.steer = state.steer ?? 0;
    this.overrideState.handbrake = state.handbrake ?? false;
    this.overrideState.resetRequested = false;
    this.overrideTimer = durationSec;
  }

  /** Zero-allocation read into caller's scratch DriveInputState object. */
  sample(dt: number, out: DriveInputState): DriveInputState {
    if (this.overrideTimer > 0) {
      this.overrideTimer = Math.max(0, this.overrideTimer - dt);
      out.throttle = this.overrideState.throttle;
      out.brake = this.overrideState.brake;
      out.steer = this.overrideState.steer;
      out.handbrake = this.overrideState.handbrake;
      out.resetRequested = this.resetPending;
      this.resetPending = false;
      return out;
    }

    const gas = this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.touch.gas;
    const brake = this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.touch.brake;
    const left = this.keys.has('KeyA') || this.keys.has('ArrowLeft') || this.touch.left;
    const right = this.keys.has('KeyD') || this.keys.has('ArrowRight') || this.touch.right;
    const handbrake = this.keys.has('Space') || this.touch.drift;

    out.throttle = gas ? 1 : 0;
    out.brake = brake ? 1 : 0;
    out.steer = (left ? 1 : 0) - (right ? 1 : 0);
    out.handbrake = handbrake;
    out.resetRequested = this.resetPending;
    this.resetPending = false;
    return out;
  }
}
