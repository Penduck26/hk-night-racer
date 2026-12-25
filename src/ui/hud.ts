import type { LayoutConfig } from '../core/layoutTypes';
import type { TrackSpline, ZoneId } from '../world/trackSpline';

export interface HudTelemetry {
  speedKmh: number;
  rpmRatio: number;
  gear: string;
  drifting: boolean;
  zone: ZoneId;
  zoneLabel: string;
  carX: number;
  carZ: number;
  carYaw: number;
  lapTimeSec: number;
  bestLapSec: number | null;
  fps: number;
  drawCalls: number;
  backendName: string;
}

const ZONE_COLORS: Record<ZoneId, string> = {
  zone1_tunnel: '#38a8ff',
  zone2_central: '#ffb840',
  zone3_causeway_bay: '#ff2e88',
  zone4_harbour_waterfront: '#28ffb8',
};

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  const mm = m < 10 ? `0${m}` : `${m}`;
  const ss = s < 10 ? `0${s.toFixed(1)}` : s.toFixed(1);
  return `${mm}:${ss}`;
}

export class RaceHud {
  private readonly hudEl = document.getElementById('hud')!;
  private readonly loadingEl = document.getElementById('loading-overlay')!;
  private readonly loadingBarEl = document.getElementById('loading-progress')!;
  private readonly loadingStatusEl = document.getElementById('loading-status')!;
  private readonly loadingErrorEl = document.getElementById('loading-error')!;

  private readonly zoneBadgeEl = document.getElementById('zone-badge')!;
  private readonly lapTimerEl = document.getElementById('lap-timer')!;
  private readonly bestLapEl = document.getElementById('best-lap')!;
  private readonly perfBadgeEl = document.getElementById('perf-badge')!;
  private readonly speedValueEl = document.getElementById('speed-value')!;
  private readonly rpmBarFillEl = document.getElementById('rpm-bar-fill')!;
  private readonly gearValueEl = document.getElementById('gear-value')!;
  private readonly driftPillEl = document.getElementById('drift-pill')!;
  private readonly backendBadgeEl = document.getElementById('backend-badge')!;
  private readonly physicsBadgeEl = document.getElementById('physics-badge');
  private readonly qualityBtnEl = document.getElementById('btn-quality') as HTMLButtonElement | null;
  private readonly portraitToastEl = document.getElementById('portrait-toast');
  private readonly portraitDismissBtnEl = document.getElementById('btn-dismiss-portrait');
  private portraitDismissed = false;

  private readonly minimapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
  private readonly minimapCtx: CanvasRenderingContext2D;
  private readonly staticTrackCanvas: HTMLCanvasElement;

  private readonly minX: number;
  private readonly maxX: number;
  private readonly minZ: number;
  private readonly maxZ: number;
  private readonly pad = 16;

  constructor(layout: LayoutConfig, spline: TrackSpline) {
    this.minimapCtx = this.minimapCanvas.getContext('2d')!;
    this.minX = layout.circuit_bounds.min_x;
    this.maxX = layout.circuit_bounds.max_x;
    this.minZ = layout.circuit_bounds.min_z;
    this.maxZ = layout.circuit_bounds.max_z;

    // Pre-render the static 4-zone 1.5km loop once to an offscreen canvas (zero per-frame stroke cost!)
    this.staticTrackCanvas = document.createElement('canvas');
    this.staticTrackCanvas.width = this.minimapCanvas.width;
    this.staticTrackCanvas.height = this.minimapCanvas.height;
    this.bakeStaticMinimap(spline);

    if (this.portraitDismissBtnEl) {
      this.portraitDismissBtnEl.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this.portraitDismissed = true;
        this.portraitToastEl?.classList.add('hidden');
      });
    }
    this.updateOrientationHint();
    window.addEventListener('resize', () => this.updateOrientationHint());
  }

  bindQualityToggle(onCycle: () => void): void {
    if (!this.qualityBtnEl) return;
    this.qualityBtnEl.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      onCycle();
    });
  }

  setQualityLabel(modeLabel: string): void {
    if (this.qualityBtnEl) {
      this.qualityBtnEl.textContent = modeLabel;
    }
  }

  private updateOrientationHint(): void {
    if (!this.portraitToastEl) return;
    const isPortrait = window.innerHeight > window.innerWidth && window.innerWidth <= 600;
    const show = isPortrait && !this.portraitDismissed;
    this.portraitToastEl.classList.toggle('hidden', !show);
  }

  private mapX(wx: number): number {
    const w = this.minimapCanvas.width - this.pad * 2;
    return this.pad + ((wx - this.minX) / Math.max(1, this.maxX - this.minX)) * w;
  }

  private mapY(wz: number): number {
    const h = this.minimapCanvas.height - this.pad * 2;
    return this.pad + ((wz - this.minZ) / Math.max(1, this.maxZ - this.minZ)) * h;
  }

  private bakeStaticMinimap(spline: TrackSpline): void {
    const ctx = this.staticTrackCanvas.getContext('2d')!;
    const w = this.staticTrackCanvas.width;
    const h = this.staticTrackCanvas.height;
    ctx.clearRect(0, 0, w, h);

    // Subtle harbour water hint along top (North, -Z)
    ctx.fillStyle = 'rgba(24, 110, 210, 0.14)';
    ctx.fillRect(0, 0, w, 24);

    // Base road glow stroke
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = 0; i < spline.samples.length; i++) {
      const p = spline.samples[i].point;
      const sx = this.mapX(p.x);
      const sy = this.mapY(p.z);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.closePath();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 7;
    ctx.stroke();

    // Color-coded 4-zone segments
    for (let i = 0; i < spline.samples.length; i++) {
      const a = spline.samples[i];
      const b = spline.samples[(i + 1) % spline.samples.length];
      ctx.beginPath();
      ctx.moveTo(this.mapX(a.point.x), this.mapY(a.point.z));
      ctx.lineTo(this.mapX(b.point.x), this.mapY(b.point.z));
      ctx.strokeStyle = ZONE_COLORS[a.zone];
      ctx.lineWidth = 3.2;
      ctx.stroke();
    }

    // Zone labels (Z1..Z4)
    ctx.font = '700 9px "Inter", sans-serif';
    ctx.fillStyle = 'rgba(235, 244, 255, 0.85)';
    ctx.fillText('Z1 隧道', this.mapX(158), this.mapY(92));
    ctx.fillText('Z2 中環', this.mapX(-20), this.mapY(36));
    ctx.fillText('Z3 銅鑼灣', this.mapX(-204), this.mapY(60));
    ctx.fillText('Z4 維港', this.mapX(-20), this.mapY(-102));
  }

  setLoading(percent: number, message: string): void {
    this.loadingBarEl.style.width = `${Math.min(100, Math.max(5, percent))}%`;
    this.loadingStatusEl.textContent = message;
    this.loadingErrorEl.classList.add('hidden');
  }

  showError(stage: string, detail: string): void {
    this.loadingEl.classList.remove('fade-out');
    this.loadingStatusEl.textContent = `載入失敗 (${stage})`;
    this.loadingErrorEl.textContent = detail;
    this.loadingErrorEl.classList.remove('hidden');
  }

  showGameplay(backendName: string, physicsMode: 'WASM' | 'JS-SAFE' = 'WASM'): void {
    this.backendBadgeEl.textContent = backendName;
    if (this.physicsBadgeEl) {
      this.physicsBadgeEl.textContent = physicsMode;
      this.physicsBadgeEl.classList.toggle('js-safe', physicsMode === 'JS-SAFE');
    }
    this.hudEl.classList.remove('hidden');
    this.loadingEl.classList.add('fade-out');
    this.updateOrientationHint();
  }

  update(t: HudTelemetry): void {
    this.zoneBadgeEl.textContent = t.zoneLabel;
    this.zoneBadgeEl.style.borderLeftColor = ZONE_COLORS[t.zone];

    this.lapTimerEl.textContent = `LAP ${formatTime(t.lapTimeSec)}`;
    this.bestLapEl.textContent = t.bestLapSec !== null ? `BEST ${formatTime(t.bestLapSec)}` : 'BEST --:--.-';
    this.perfBadgeEl.textContent = `${Math.round(t.fps)} FPS · ${t.drawCalls} DC`;

    this.speedValueEl.textContent = `${Math.round(t.speedKmh)}`;
    this.rpmBarFillEl.style.width = `${Math.round(Math.min(100, Math.max(8, t.rpmRatio * 100)))}%`;
    this.gearValueEl.textContent = t.gear;
    this.driftPillEl.classList.toggle('active', t.drifting);

    // Draw real-time car red dot + heading cone on minimap
    const ctx = this.minimapCtx;
    ctx.clearRect(0, 0, this.minimapCanvas.width, this.minimapCanvas.height);
    ctx.drawImage(this.staticTrackCanvas, 0, 0);

    const cx = this.mapX(t.carX);
    const cy = this.mapY(t.carZ);

    // Heading wedge
    ctx.save();
    ctx.translate(cx, cy);
    // World +Z is down on minimap, +X is right; car forward = (sin(yaw), cos(yaw))
    const angle = Math.atan2(Math.cos(t.carYaw), Math.sin(t.carYaw));
    ctx.rotate(angle);
    ctx.fillStyle = 'rgba(255, 56, 72, 0.38)';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(13, -5);
    ctx.lineTo(13, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Crisp hero car red dot with white halo
    ctx.beginPath();
    ctx.arc(cx, cy, 5.2, 0, Math.PI * 2);
    ctx.fillStyle = '#ff2438';
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }
}
