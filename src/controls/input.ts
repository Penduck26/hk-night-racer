export interface DriveInputState {
  throttle: number;
  brake: number;
  steer: number; // +1 = left, -1 = right
  handbrake: boolean;
  resetRequested: boolean;
}

type TouchKey = 'left' | 'right' | 'gas' | 'brake' | 'drift';

export class InputController {
  private readonly keys = new Set<string>();
  private readonly activePointers = new Map<number, TouchKey>();
  private readonly touch: Record<TouchKey, boolean> = {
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

  private readonly touchBtnEls: Partial<Record<TouchKey, HTMLElement>> = {};
  private onMuteToggle?: () => void;
  private onUserInteract?: () => void;

  constructor(callbacks?: { onMuteToggle?: () => void; onUserInteract?: () => void }) {
    this.onMuteToggle = callbacks?.onMuteToggle;
    this.onUserInteract = callbacks?.onUserInteract;
    this.bindKeyboard();
    this.bindTouchButtons();
    this.bindGlobalAudioUnlock();
  }

  private bindGlobalAudioUnlock(): void {
    const unlockOnce = () => {
      this.onUserInteract?.();
    };
    window.addEventListener('pointerdown', unlockOnce, { passive: true });
    window.addEventListener('touchstart', unlockOnce, { passive: true });
    window.addEventListener('touchend', unlockOnce, { passive: true });
    window.addEventListener('click', unlockOnce, { passive: true });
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

    const clearAll = () => {
      this.keys.clear();
      this.activePointers.clear();
      this.recomputeTouchState();
    };
    window.addEventListener('blur', clearAll);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearAll();
    });
  }

  private recomputeTouchState(): void {
    this.touch.left = false;
    this.touch.right = false;
    this.touch.gas = false;
    this.touch.brake = false;
    this.touch.drift = false;

    for (const key of this.activePointers.values()) {
      this.touch[key] = true;
    }

    const allKeys: TouchKey[] = ['left', 'right', 'gas', 'brake', 'drift'];
    for (const k of allKeys) {
      const el = this.touchBtnEls[k];
      if (el) {
        el.classList.toggle('pressed', this.touch[k]);
      }
    }
  }

  private detectTouchVisibility(): void {
    const touchRoot = document.getElementById('touch-controls');
    if (!touchRoot) return;
    const coarse =
      typeof window.matchMedia === 'function' &&
      (window.matchMedia('(pointer: coarse)').matches ||
        window.matchMedia('(hover: none) and (pointer: coarse)').matches);
    const hasTouch = 'ontouchstart' in window || (navigator.maxTouchPoints ?? 0) > 0;
    const isSmall = Math.min(window.innerWidth, window.innerHeight) <= 520;
    const shouldShow = coarse || hasTouch || isSmall;
    touchRoot.classList.toggle('visible', shouldShow);
    document.body.classList.toggle('touch-mode', shouldShow);
  }

  private bindTouchButtons(): void {
    this.detectTouchVisibility();
    window.addEventListener('resize', () => this.detectTouchVisibility());

    // Prevent accidental iOS Safari / Android Chrome context menus or double-tap zoom on controls
    const touchRoot = document.getElementById('touch-controls');
    if (touchRoot) {
      touchRoot.addEventListener('contextmenu', (ev) => ev.preventDefault());
    }

    const leftPad = document.getElementById('touch-steer-pad');
    const btnLeft = document.getElementById('btn-left');
    const btnRight = document.getElementById('btn-right');
    const btnGas = document.getElementById('btn-gas');
    const btnBrake = document.getElementById('btn-brake');
    const btnDrift = document.getElementById('btn-drift');

    if (btnLeft) this.touchBtnEls.left = btnLeft;
    if (btnRight) this.touchBtnEls.right = btnRight;
    if (btnGas) this.touchBtnEls.gas = btnGas;
    if (btnBrake) this.touchBtnEls.brake = btnBrake;
    if (btnDrift) this.touchBtnEls.drift = btnDrift;

    // Ergonomic bottom-left steering cluster: supports direct tap AND smooth left/right thumb slide
    if (leftPad) {
      const resolveSteerKey = (clientX: number): 'left' | 'right' => {
        const rect = leftPad.getBoundingClientRect();
        return clientX < rect.left + rect.width * 0.5 ? 'left' : 'right';
      };

      leftPad.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        this.onUserInteract?.();
        try {
          leftPad.setPointerCapture(ev.pointerId);
        } catch {
          // ignore synthetic pointer events without capture target
        }
        this.activePointers.set(ev.pointerId, resolveSteerKey(ev.clientX));
        this.recomputeTouchState();
      });

      leftPad.addEventListener('pointermove', (ev) => {
        if (!this.activePointers.has(ev.pointerId)) return;
        const cur = this.activePointers.get(ev.pointerId);
        if (cur !== 'left' && cur !== 'right') return;
        ev.preventDefault();
        const next = resolveSteerKey(ev.clientX);
        if (next !== cur) {
          this.activePointers.set(ev.pointerId, next);
          this.recomputeTouchState();
        }
      });

      const releaseSteer = (ev: PointerEvent) => {
        if (!this.activePointers.has(ev.pointerId)) return;
        ev.preventDefault();
        this.activePointers.delete(ev.pointerId);
        this.recomputeTouchState();
      };
      leftPad.addEventListener('pointerup', releaseSteer);
      leftPad.addEventListener('pointercancel', releaseSteer);
      leftPad.addEventListener('lostpointercapture', releaseSteer);
    }

    // Multi-touch independent action pedals (Gas, Brake, Drift) tracked by pointerId
    const wirePedal = (el: HTMLElement | null, key: TouchKey) => {
      if (!el) return;
      el.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        this.onUserInteract?.();
        try {
          el.setPointerCapture(ev.pointerId);
        } catch {
          // ignore synthetic pointer events
        }
        this.activePointers.set(ev.pointerId, key);
        this.recomputeTouchState();
      });

      el.addEventListener('pointermove', (ev) => {
        if (!this.activePointers.has(ev.pointerId)) return;
        ev.preventDefault();
      });

      const release = (ev: PointerEvent) => {
        if (!this.activePointers.has(ev.pointerId)) return;
        ev.preventDefault();
        this.activePointers.delete(ev.pointerId);
        this.recomputeTouchState();
      };
      el.addEventListener('pointerup', release);
      el.addEventListener('pointercancel', release);
      el.addEventListener('lostpointercapture', release);
    };

    wirePedal(btnGas, 'gas');
    wirePedal(btnBrake, 'brake');
    wirePedal(btnDrift, 'drift');

    const resetBtn = document.getElementById('btn-reset');
    if (resetBtn) {
      resetBtn.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        this.onUserInteract?.();
        this.resetPending = true;
        resetBtn.classList.add('pressed');
      });
      const clearReset = (ev: PointerEvent) => {
        ev.preventDefault();
        resetBtn.classList.remove('pressed');
      };
      resetBtn.addEventListener('pointerup', clearReset);
      resetBtn.addEventListener('pointercancel', clearReset);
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
