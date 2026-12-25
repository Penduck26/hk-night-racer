import type { TuningParams } from '../core/quality';

export interface TuningPanelCallbacks {
  onChange: (params: TuningParams) => void;
}

/**
 * Lazily mounts a ?debug=1 Tweakpane panel for live LookDev & Rapier drift tuning,
 * complete with a one-click "Copy tuning.json" button.
 */
export async function maybeMountTuningPanel(
  initial: TuningParams,
  callbacks: TuningPanelCallbacks
): Promise<void> {
  if (typeof window === 'undefined') return;
  const qs = new URLSearchParams(window.location.search);
  if (qs.get('debug') !== '1') return;

  const { Pane } = await import('tweakpane');
  const params: TuningParams = { ...initial };

  interface BindingApi {
    on: (ev: 'change', cb: () => void) => void;
  }
  interface FolderApi {
    addBinding: (
      obj: TuningParams,
      key: keyof TuningParams,
      opts: { min: number; max: number; step: number; label: string }
    ) => BindingApi;
  }
  interface ButtonApi {
    title: string;
    on: (ev: 'click', cb: () => void | Promise<void>) => void;
  }
  interface PaneApi {
    element: HTMLElement;
    addFolder: (opts: { title: string; expanded?: boolean }) => FolderApi;
    addButton: (opts: { title: string }) => ButtonApi;
  }

  const pane = new Pane({
    title: 'HK Night Racer · Tuning (?debug=1)',
    expanded: true,
  }) as unknown as PaneApi;

  // Position panel cleanly below top-left HUD without blocking car or minimap
  const el = pane.element;
  el.style.position = 'fixed';
  el.style.top = '112px';
  el.style.left = '16px';
  el.style.zIndex = '60';
  el.style.width = '268px';
  el.style.pointerEvents = 'auto';

  const emit = () => callbacks.onChange({ ...params });

  const lookFolder = pane.addFolder({ title: 'LookDev & Post', expanded: true });
  lookFolder
    .addBinding(params, 'exposure', { min: 0.6, max: 1.8, step: 0.01, label: 'Exposure' })
    .on('change', emit);
  lookFolder
    .addBinding(params, 'uWetness', { min: 0.0, max: 1.0, step: 0.01, label: 'uWetness' })
    .on('change', emit);
  lookFolder
    .addBinding(params, 'bloomThreshold', {
      min: 1.15,
      max: 2.5,
      step: 0.01,
      label: 'Bloom Thresh',
    })
    .on('change', emit);
  lookFolder
    .addBinding(params, 'bloomStrength', {
      min: 0.0,
      max: 0.6,
      step: 0.01,
      label: 'Bloom Str',
    })
    .on('change', emit);

  const physFolder = pane.addFolder({ title: 'Physics & Camera', expanded: true });
  physFolder
    .addBinding(params, 'suspensionStiffness', {
      min: 20,
      max: 65,
      step: 0.5,
      label: 'Susp Stiff',
    })
    .on('change', emit);
  physFolder
    .addBinding(params, 'frontFrictionSlip', {
      min: 1.2,
      max: 3.5,
      step: 0.05,
      label: 'Front Slip',
    })
    .on('change', emit);
  physFolder
    .addBinding(params, 'rearFrictionSlip', {
      min: 0.8,
      max: 3.0,
      step: 0.05,
      label: 'Rear Slip',
    })
    .on('change', emit);
  physFolder
    .addBinding(params, 'cameraDistance', {
      min: 3.2,
      max: 7.0,
      step: 0.05,
      label: 'Cam Dist (m)',
    })
    .on('change', emit);

  const copyBtn = pane.addButton({ title: 'Copy tuning.json' });
  copyBtn.on('click', async () => {
    const json = JSON.stringify(params, null, 2);
    try {
      await navigator.clipboard.writeText(json);
      copyBtn.title = 'Copied tuning.json!';
    } catch {
      // Fallback copy via temporary textarea
      const ta = document.createElement('textarea');
      ta.value = json;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      copyBtn.title = 'Copied tuning.json!';
    }
    window.setTimeout(() => {
      copyBtn.title = 'Copy tuning.json';
    }, 1600);
  });
}
