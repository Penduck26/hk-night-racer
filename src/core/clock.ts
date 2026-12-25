import { uniform } from 'three/tsl';

/**
 * Single Unified Shader Clock (AGENTS.md §1.2).
 * Every custom/TSL shader animation reads this uniform; never use Date.now() / performance.now() in shaders.
 */
export const uElapsed = uniform(0);

export interface DeterministicAnimated {
  evaluateAt(t: number): void;
}

export class SimulationClock {
  private elapsed = 0;
  private readonly listeners: DeterministicAnimated[] = [];

  register(system: DeterministicAnimated): void {
    this.listeners.push(system);
  }

  get time(): number {
    return this.elapsed;
  }

  advance(dt: number): void {
    this.setTime(this.elapsed + dt);
  }

  setTime(t: number): void {
    this.elapsed = Number.isFinite(t) ? Math.max(0, t) : 0;
    uElapsed.value = this.elapsed;
    for (let i = 0; i < this.listeners.length; i++) {
      this.listeners[i].evaluateAt(this.elapsed);
    }
  }
}
