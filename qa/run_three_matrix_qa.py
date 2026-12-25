#!/usr/bin/env python3
"""
Upgraded Three-Matrix Deep QC Automated Verification Harness (HK Night Racer)
  Matrix A: Strict CSP Preview Simulation (injects strict script-src CSP blocking WASM) -> JS-SAFE fallback + W+D+Space driving
  Matrix B: Standard Desktop 1280x720 -> Rapier3D WASM + 0 console/page errors + 4 static + 2 QA cams + 3 live drift_burst shots
  Matrix C: GitHub Pages Subpath (/hk-night-racer/) build + Mobile Touch 844x390 & 390x844 -> 0 404s, <= 100 DC, HUD & touch gates

Outputs fresh qa/artifacts/<runId>/evidence.json and PNG captures.
"""

from __future__ import annotations

import base64
import functools
import http.server
import json
import math
import os
import shutil
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Dict, List

from PIL import Image
from playwright.sync_api import sync_playwright

REPO_ROOT = Path(__file__).resolve().parent.parent
LOCAL_PREVIEW_URL = "http://127.0.0.1:5173"
PAGES_PORT = 5174
PAGES_SUBPATH = "/hk-night-racer/"
PAGES_URL = f"http://127.0.0.1:{PAGES_PORT}{PAGES_SUBPATH}"


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        return


def start_static_server(root_dir: Path, port: int) -> tuple[http.server.ThreadingHTTPServer, threading.Thread]:
    handler = functools.partial(QuietHandler, directory=str(root_dir))
    http.server.ThreadingHTTPServer.allow_reuse_address = True
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, thread


def log_step(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def capture_live_png(page, shot_path: Path) -> None:
    """Capture live framebuffer via CDP without pausing RAF."""
    cdp = page.context.new_cdp_session(page)
    try:
        res = cdp.send("Page.captureScreenshot", {"format": "png", "fromSurface": True})
        shot_path.write_bytes(base64.b64decode(res["data"]))
    finally:
        cdp.detach()


def image_luma_stats(png_path: Path) -> Dict[str, Any]:
    img = Image.open(png_path).convert("RGB")
    small = img.resize((160, 90))
    pixels = list(small.get_flattened_data() if hasattr(small, "get_flattened_data") else small.getdata())
    n = len(pixels)
    lumas = [0.2126 * r + 0.7152 * g + 0.0722 * b for (r, g, b) in pixels]
    mean_luma = sum(lumas) / max(1, n)
    max_luma = max(lumas)
    non_black_ratio = sum(1 for v in lumas if v > 8.0) / max(1, n)
    blown_white_ratio = sum(1 for v in lumas if v > 248.0) / max(1, n)
    return {
        "meanLuma": round(mean_luma, 2),
        "maxLuma": round(max_luma, 2),
        "nonBlackRatio": round(non_black_ratio, 4),
        "blownWhiteRatio": round(blown_white_ratio, 4),
        "passNotBlack": mean_luma > 8.0 and non_black_ratio > 0.25,
    }


def check_hud_overlaps(page, viewport_w: int, viewport_h: int) -> Dict[str, Any]:
    return page.evaluate(
        """([vw, vh]) => {
          const selectors = {
            topLeft: '.hud-top-left',
            topRight: '.hud-top-right',
            speedCluster: '.hud-bottom-right',
            steerPad: '#touch-steer-pad',
            touchRight: '.touch-right',
          };
          const boxes = {};
          for (const [k, sel] of Object.entries(selectors)) {
            const el = document.querySelector(sel);
            if (!el) continue;
            const style = getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden') continue;
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) continue;
            boxes[k] = {
              x: Math.round(r.x),
              y: Math.round(r.y),
              w: Math.round(r.width),
              h: Math.round(r.height),
              right: Math.round(r.right),
              bottom: Math.round(r.bottom),
            };
          }
          const overlaps = [];
          const keys = Object.keys(boxes);
          for (let i = 0; i < keys.length; i++) {
            for (let j = i + 1; j < keys.length; j++) {
              const a = boxes[keys[i]];
              const b = boxes[keys[j]];
              const ox = Math.min(a.right, b.right) - Math.max(a.x, b.x);
              const oy = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
              if (ox > 2 && oy > 2) {
                overlaps.push({ a: keys[i], b: keys[j], overlapPx: [ox, oy] });
              }
            }
          }
          const carZone = {
            x: Math.round(vw * 0.34),
            y: Math.round(vh * 0.42),
            right: Math.round(vw * 0.66),
            bottom: Math.round(vh * 0.76),
          };
          const carOcclusions = [];
          for (const [k, b] of Object.entries(boxes)) {
            const ox = Math.min(carZone.right, b.right) - Math.max(carZone.x, b.x);
            const oy = Math.min(carZone.bottom, b.bottom) - Math.max(carZone.y, b.y);
            if (ox > 4 && oy > 4) {
              carOcclusions.push({ element: k, overlapPx: [ox, oy] });
            }
          }
          return { boxes, overlaps, carZone, carOcclusions };
        }""",
        [viewport_w, viewport_h],
    )


def wait_game_ready(page) -> Dict[str, Any]:
    page.wait_for_function(
        """() => {
          const hooks = window.__THREE_GAME_TEST_HOOKS__;
          const hud = document.getElementById('hud');
          const overlay = document.getElementById('loading-overlay');
          return Boolean(
            hooks &&
            hud && !hud.classList.contains('hidden') &&
            overlay && overlay.classList.contains('fade-out')
          );
        }""",
        timeout=30000,
    )
    time.sleep(0.35)
    return page.evaluate("() => window.__THREE_GAME_TEST_HOOKS__.getMetrics()")


def run_cmd(cmd: List[str], env: Dict[str, str] | None = None) -> None:
    res = subprocess.run(cmd, cwd=str(REPO_ROOT), env=env, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"Command {' '.join(cmd)} failed:\n{res.stdout}\n{res.stderr}")


def run_qa() -> int:
    run_ts = time.strftime("%Y%m%d-%H%M%S", time.gmtime())
    run_id = f"hk-night-racer-csp3m-{run_ts}"
    out_dir = REPO_ROOT / "qa" / "artifacts" / run_id
    out_dir.mkdir(parents=True, exist_ok=True)

    matrix_a_console: List[str] = []
    matrix_a_page_errors: List[str] = []
    matrix_a_failed_reqs: List[Dict[str, Any]] = []

    matrix_b_console: List[str] = []
    matrix_b_page_errors: List[str] = []
    matrix_b_failed_reqs: List[Dict[str, Any]] = []

    matrix_c_console: List[str] = []
    matrix_c_page_errors: List[str] = []
    matrix_c_failed_reqs: List[Dict[str, Any]] = []

    def attach_monitors(
        page,
        tag: str,
        con_list: List[str],
        perr_list: List[str],
        req_list: List[Dict[str, Any]],
    ) -> None:
        page.on(
            "console",
            lambda msg: con_list.append(f"[{tag}] {msg.type}: {msg.text}")
            if msg.type == "error"
            else None,
        )
        page.on("pageerror", lambda err: perr_list.append(f"[{tag}] {err}"))
        page.on(
            "response",
            lambda res: req_list.append({"tag": tag, "status": res.status, "url": res.url})
            if res.status >= 400
            else None,
        )

    evidence: Dict[str, Any] = {
        "runId": run_id,
        "artifactDir": str(out_dir.relative_to(REPO_ROOT)),
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }

    # Build standard local root '/' bundle first and serve on 127.0.0.1:5173
    env_local = os.environ.copy()
    env_local.pop("GITHUB_ACTIONS", None)
    run_cmd(["npm", "run", "build"], env=env_local)

    local_httpd, _ = start_static_server(REPO_ROOT / "dist", 5173)

    # Also build GitHub Pages '/hk-night-racer/' bundle into a temporary staged directory
    pages_tmp_dir = Path(tempfile.mkdtemp(prefix="hk_pages_qa_"))
    pages_httpd: socketserver.TCPServer | None = None

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                args=[
                    "--use-gl=angle",
                    "--use-angle=swiftshader",
                    "--enable-unsafe-swiftshader",
                    "--ignore-gpu-blocklist",
                    "--no-sandbox",
                ],
            )

            # =================================================================
            # MATRIX A: STRICT CSP PREVIEW SIMULATION (BLOCKS WASM -> JS-SAFE)
            # =================================================================
            log_step("Matrix A: Launching Strict CSP preview simulation (JS-SAFE fallback)...")
            csp_header_value = "script-src 'self' 'unsafe-inline' blob:"
            ma_ctx = browser.new_context(viewport={"width": 1280, "height": 720}, device_scale_factor=1)
            ma_page = ma_ctx.new_page()
            attach_monitors(ma_page, "matrix_a_strict_csp", matrix_a_console, matrix_a_page_errors, matrix_a_failed_reqs)

            def inject_strict_csp(route):
                resp = route.fetch()
                headers = dict(resp.headers)
                ct = headers.get("content-type", "")
                if "text/html" in ct or route.request.resource_type == "document":
                    headers["content-security-policy"] = csp_header_value
                route.fulfill(response=resp, headers=headers)

            ma_page.route("**/*", inject_strict_csp)
            ma_page.goto(LOCAL_PREVIEW_URL, wait_until="domcontentloaded")
            ma_init = wait_game_ready(ma_page)
            log_step(f"Matrix A ready: physics={ma_init['physicsEngine']}, DC={ma_init['drawCalls']}")

            loading_err_hidden = ma_page.evaluate(
                "() => document.getElementById('loading-error')?.classList.contains('hidden') === true"
            )
            physics_badge_text = ma_page.locator("#physics-badge").inner_text().strip()

            pos_start = ma_init["carPos"]
            # Real keyboard driving test: hold W (accelerate 1.0s), then W + D + Space (steer + handbrake drift 0.8s)
            ma_page.keyboard.down("KeyW")
            ma_page.evaluate("() => window.__THREE_GAME_TEST_HOOKS__.stepFrames(60)")
            ma_accel = ma_page.evaluate("() => window.__THREE_GAME_TEST_HOOKS__.getMetrics()")
            ma_page.keyboard.down("KeyD")
            ma_page.keyboard.down("Space")
            ma_page.evaluate("() => window.__THREE_GAME_TEST_HOOKS__.stepFrames(48)")
            ma_drift = ma_page.evaluate("() => window.__THREE_GAME_TEST_HOOKS__.getMetrics()")
            ma_shot = out_dir / "matrix_a_strict_csp_js_safe.png"
            capture_live_png(ma_page, ma_shot)
            ma_page.keyboard.up("Space")
            ma_page.keyboard.up("KeyD")
            ma_page.keyboard.up("KeyW")

            pos_end = ma_drift["carPos"]
            displacement_m = math.hypot(pos_end[0] - pos_start[0], pos_end[2] - pos_start[2])
            peak_speed_kmh = max(ma_accel["speedKmh"], ma_drift["speedKmh"])
            max_abs_lat = max(abs(ma_init["lateralOffset"]), abs(ma_accel["lateralOffset"]), abs(ma_drift["lateralOffset"]))
            log_step(f"Matrix A done: peak={peak_speed_kmh:.1f} km/h, dist={displacement_m:.1f}m, maxLat={max_abs_lat:.2f}m")

            evidence["matrix_a_strict_csp"] = {
                "injectedCsp": csp_header_value,
                "loadingErrorHidden": loading_err_hidden,
                "physicsBadgeText": physics_badge_text,
                "initialMetrics": ma_init,
                "afterThrottleW": ma_accel,
                "afterDriftWDSpace": ma_drift,
                "peakSpeedKmh": round(peak_speed_kmh, 1),
                "displacementMeters": round(displacement_m, 2),
                "maxAbsLateralOffsetM": round(max_abs_lat, 2),
                "screenshot": "matrix_a_strict_csp_js_safe.png",
                "luma": image_luma_stats(ma_shot),
                "consoleMessages": matrix_a_console,
                "pageErrors": matrix_a_page_errors,
                "failedRequests": matrix_a_failed_reqs,
            }
            ma_ctx.close()

            # =================================================================
            # MATRIX B: STANDARD DESKTOP 1280x720 (RAPIER3D WASM)
            # =================================================================
            log_step("Matrix B: Launching Desktop 1280x720 (Rapier3D WASM)...")
            mb_ctx = browser.new_context(viewport={"width": 1280, "height": 720}, device_scale_factor=1)
            mb_page = mb_ctx.new_page()
            attach_monitors(mb_page, "matrix_b_desktop_wasm", matrix_b_console, matrix_b_page_errors, matrix_b_failed_reqs)
            mb_page.goto(LOCAL_PREVIEW_URL, wait_until="domcontentloaded")
            mb_init = wait_game_ready(mb_page)
            mb_badge = mb_page.locator("#physics-badge").inner_text().strip()
            log_step(f"Matrix B ready: physics={mb_init['physicsEngine']}, DC={mb_init['drawCalls']}")

            cx, cy, cz = mb_init["carPos"]
            static_shots: Dict[str, Any] = {}

            def snap_desktop(name: str, setup_js: str) -> None:
                mb_page.evaluate(setup_js)
                time.sleep(0.15)
                metrics = mb_page.evaluate("() => window.__THREE_GAME_TEST_HOOKS__.getMetrics()")
                shot_path = out_dir / f"{name}.png"
                capture_live_png(mb_page, shot_path)
                static_shots[name] = {
                    "file": f"{name}.png",
                    "metrics": metrics,
                    "luma": image_luma_stats(shot_path),
                }

            # Pause background RAF during static camera shots so SwiftShader renders 1 clean frame per shot
            mb_page.keyboard.press("KeyP")
            snap_desktop(
                "gameplay_pov",
                "() => { const h = window.__THREE_GAME_TEST_HOOKS__; h.clearCameraPose(); h.stepFrames(2); }",
            )
            snap_desktop(
                "overview_3_4",
                f"() => {{ const h = window.__THREE_GAME_TEST_HOOKS__; h.setCameraPose([{cx - 9.5}, {cy + 7.2}, {cz - 13.5}], [{cx}, {cy + 1.2}, {cz + 6.0}], 54); }}",
            )
            snap_desktop(
                "hero_closeup",
                f"() => {{ const h = window.__THREE_GAME_TEST_HOOKS__; h.setCameraPose([{cx - 2.5}, {cy + 0.92}, {cz - 3.5}], [{cx}, {cy + 0.62}, {cz + 0.1}], 42); }}",
            )
            snap_desktop(
                "grazing_wet_reflection",
                f"() => {{ const h = window.__THREE_GAME_TEST_HOOKS__; h.setCameraPose([{cx - 0.8}, {cy + 0.44}, {cz - 7.4}], [{cx + 0.3}, {cy + 0.58}, {cz + 14.0}], 48); }}",
            )
            snap_desktop(
                "qa_cam_2_central_stonewall",
                "() => { window.__THREE_GAME_TEST_HOOKS__.setQaCamera('qa_cam_2_central_stonewall_footbridge'); }",
            )
            snap_desktop(
                "qa_cam_4_harbour_skyline",
                "() => { window.__THREE_GAME_TEST_HOOKS__.setQaCamera('qa_cam_4_harbour_waterfront_straight'); }",
            )

            # Resume live non-paused RAF for real-time drift_burst motion shots
            mb_page.keyboard.press("KeyP")
            motion_burst: Dict[str, Any] = {}
            mb_page.evaluate(
                """() => {
                  const h = window.__THREE_GAME_TEST_HOOKS__;
                  h.clearCameraPose();
                  h.triggerAction('drift_burst');
                }"""
            )
            for shot_name, wait_sec in [
                ("motion_01_onset", 0.2),
                ("motion_02_impact", 0.3),
                ("motion_03_aftermath", 0.35),
            ]:
                time.sleep(wait_sec)
                m = mb_page.evaluate("() => window.__THREE_GAME_TEST_HOOKS__.getMetrics()")
                shot_path = out_dir / f"{shot_name}.png"
                capture_live_png(mb_page, shot_path)
                motion_burst[shot_name] = {
                    "file": f"{shot_name}.png",
                    "metrics": m,
                    "luma": image_luma_stats(shot_path),
                }

            q_before = mb_page.locator("#btn-quality").inner_text()
            mb_page.locator("#btn-quality").dispatch_event("pointerdown")
            time.sleep(0.1)
            q_after = mb_page.locator("#btn-quality").inner_text()
            mb_ctx.close()

            # ?debug=1 Tweakpane check
            log_step("Matrix B: Verifying ?debug=1 Tweakpane mount...")
            dbg_ctx = browser.new_context(viewport={"width": 1280, "height": 720}, device_scale_factor=1)
            dbg_page = dbg_ctx.new_page()
            attach_monitors(dbg_page, "matrix_b_debug_tweakpane", matrix_b_console, matrix_b_page_errors, matrix_b_failed_reqs)
            dbg_page.goto(f"{LOCAL_PREVIEW_URL}/?debug=1", wait_until="domcontentloaded")
            wait_game_ready(dbg_page)
            dbg_page.wait_for_selector(".tp-rotv", timeout=15000)
            tp_visible = dbg_page.locator(".tp-rotv").is_visible()
            tp_text = dbg_page.locator(".tp-rotv").inner_text()
            dbg_ctx.close()
            log_step("Matrix B done.")

            evidence["matrix_b_desktop_wasm"] = {
                "physicsBadgeText": mb_badge,
                "initialMetrics": mb_init,
                "staticShots": static_shots,
                "driftBurstMotion": motion_burst,
                "qualityToggle": {"before": q_before, "after": q_after, "changed": q_before != q_after},
                "debugTweakpane": {
                    "mountedVisible": tp_visible,
                    "hasCopyButton": "Copy tuning.json" in tp_text,
                },
                "consoleErrors": matrix_b_console,
                "pageErrors": matrix_b_page_errors,
                "failedRequests": matrix_b_failed_reqs,
            }

            # =================================================================
            # MATRIX C: GITHUB PAGES SUBPATH (/hk-night-racer/) + MOBILE TOUCH
            # =================================================================
            log_step("Matrix C: Building GITHUB_ACTIONS=true bundle for /hk-night-racer/...")
            env_gh = os.environ.copy()
            env_gh["GITHUB_ACTIONS"] = "true"
            run_cmd(["npm", "run", "build"], env=env_gh)

            mounted_subpath = pages_tmp_dir / "hk-night-racer"
            shutil.copytree(REPO_ROOT / "dist", mounted_subpath)
            pages_httpd, _ = start_static_server(pages_tmp_dir, PAGES_PORT)

            # Mobile Landscape 844x390 on /hk-night-racer/
            log_step("Matrix C: Testing Mobile Landscape 844x390 on /hk-night-racer/...")
            ml_ctx = browser.new_context(
                viewport={"width": 844, "height": 390},
                has_touch=True,
                is_mobile=True,
                device_scale_factor=1,
            )
            ml_page = ml_ctx.new_page()
            attach_monitors(ml_page, "matrix_c_mobile_844x390", matrix_c_console, matrix_c_page_errors, matrix_c_failed_reqs)
            ml_page.goto(PAGES_URL, wait_until="domcontentloaded")
            ml_init = wait_game_ready(ml_page)

            ml_touch_visible = ml_page.locator("#touch-controls").is_visible()
            ml_layout = check_hud_overlaps(ml_page, 844, 390)
            ml_speed_before = ml_init["speedKmh"]

            ml_page.evaluate(
                """() => {
                  const gas = document.getElementById('btn-gas');
                  const pad = document.getElementById('touch-steer-pad');
                  const gRect = gas.getBoundingClientRect();
                  const pRect = pad.getBoundingClientRect();
                  gas.dispatchEvent(new PointerEvent('pointerdown', {
                    pointerId: 1, bubbles: true, cancelable: true, pointerType: 'touch',
                    clientX: gRect.left + gRect.width * 0.5, clientY: gRect.top + gRect.height * 0.5
                  }));
                  pad.dispatchEvent(new PointerEvent('pointerdown', {
                    pointerId: 2, bubbles: true, cancelable: true, pointerType: 'touch',
                    clientX: pRect.left + pRect.width * 0.25, clientY: pRect.top + pRect.height * 0.5
                  }));
                  window.__THREE_GAME_TEST_HOOKS__.stepFrames(55);
                }"""
            )
            ml_driving = ml_page.evaluate("() => window.__THREE_GAME_TEST_HOOKS__.getMetrics()")
            ml_shot = out_dir / "matrix_c_pages_mobile_844x390.png"
            capture_live_png(ml_page, ml_shot)
            ml_page.evaluate(
                """() => {
                  const gas = document.getElementById('btn-gas');
                  const pad = document.getElementById('touch-steer-pad');
                  gas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, bubbles: true, cancelable: true }));
                  pad.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, bubbles: true, cancelable: true }));
                }"""
            )
            log_step(f"Matrix C 844x390 done: speed={ml_driving['speedKmh']} km/h, DC={ml_driving['drawCalls']}")
            ml_ctx.close()

            # Mobile Portrait 390x844 on /hk-night-racer/
            log_step("Matrix C: Testing Mobile Portrait 390x844 on /hk-night-racer/...")
            mp_ctx = browser.new_context(
                viewport={"width": 390, "height": 844},
                has_touch=True,
                is_mobile=True,
                device_scale_factor=1,
            )
            mp_page = mp_ctx.new_page()
            attach_monitors(mp_page, "matrix_c_mobile_390x844", matrix_c_console, matrix_c_page_errors, matrix_c_failed_reqs)
            mp_page.goto(PAGES_URL, wait_until="domcontentloaded")
            mp_init = wait_game_ready(mp_page)

            toast_before = mp_page.locator("#portrait-toast").is_visible()
            mp_page.locator("#btn-dismiss-portrait").dispatch_event("pointerdown")
            time.sleep(0.1)
            toast_after = mp_page.locator("#portrait-toast").is_visible()
            mp_touch_visible = mp_page.locator("#touch-controls").is_visible()
            mp_layout = check_hud_overlaps(mp_page, 390, 844)
            mp_speed_before = mp_init["speedKmh"]

            mp_page.evaluate(
                """() => {
                  const gas = document.getElementById('btn-gas');
                  const r = gas.getBoundingClientRect();
                  gas.dispatchEvent(new PointerEvent('pointerdown', {
                    pointerId: 3, bubbles: true, cancelable: true, pointerType: 'touch',
                    clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.5
                  }));
                  window.__THREE_GAME_TEST_HOOKS__.stepFrames(55);
                }"""
            )
            mp_driving = mp_page.evaluate("() => window.__THREE_GAME_TEST_HOOKS__.getMetrics()")
            mp_shot = out_dir / "matrix_c_pages_mobile_390x844.png"
            capture_live_png(mp_page, mp_shot)
            mp_page.evaluate(
                """() => {
                  document.getElementById('btn-gas').dispatchEvent(
                    new PointerEvent('pointerup', { pointerId: 3, bubbles: true, cancelable: true })
                  );
                }"""
            )
            log_step(f"Matrix C 390x844 done: speed={mp_driving['speedKmh']} km/h, DC={mp_driving['drawCalls']}")
            mp_ctx.close()

            evidence["matrix_c_pages_mobile"] = {
                "pagesUrl": PAGES_URL,
                "mobile_landscape_844x390": {
                    "initialMetrics": ml_init,
                    "afterMultiTouchGasSteer": ml_driving,
                    "speedDeltaKmh": round(ml_driving["speedKmh"] - ml_speed_before, 1),
                    "touchControlsVisible": ml_touch_visible,
                    "hudLayout": ml_layout,
                    "screenshot": "matrix_c_pages_mobile_844x390.png",
                    "luma": image_luma_stats(ml_shot),
                },
                "mobile_portrait_390x844": {
                    "initialMetrics": mp_init,
                    "afterTouchGas": mp_driving,
                    "speedDeltaKmh": round(mp_driving["speedKmh"] - mp_speed_before, 1),
                    "touchControlsVisible": mp_touch_visible,
                    "portraitToast": {
                        "visibleBeforeDismiss": toast_before,
                        "visibleAfterDismiss": toast_after,
                    },
                    "hudLayout": mp_layout,
                    "screenshot": "matrix_c_pages_mobile_390x844.png",
                    "luma": image_luma_stats(mp_shot),
                },
                "consoleErrors": matrix_c_console,
                "pageErrors": matrix_c_page_errors,
                "failedRequests": matrix_c_failed_reqs,
            }

            browser.close()
    finally:
        local_httpd.shutdown()
        local_httpd.server_close()
        if pages_httpd is not None:
            pages_httpd.shutdown()
            pages_httpd.server_close()
        shutil.rmtree(pages_tmp_dir, ignore_errors=True)

    # Aggregate metrics & hard gates across all 3 matrices
    ma_dc = max(
        evidence["matrix_a_strict_csp"]["initialMetrics"]["drawCalls"],
        evidence["matrix_a_strict_csp"]["afterThrottleW"]["drawCalls"],
        evidence["matrix_a_strict_csp"]["afterDriftWDSpace"]["drawCalls"],
    )
    mb_dc = max(
        evidence["matrix_b_desktop_wasm"]["initialMetrics"]["drawCalls"],
        *[s["metrics"]["drawCalls"] for s in evidence["matrix_b_desktop_wasm"]["staticShots"].values()],
        *[s["metrics"]["drawCalls"] for s in evidence["matrix_b_desktop_wasm"]["driftBurstMotion"].values()],
    )
    mc_dc = max(
        evidence["matrix_c_pages_mobile"]["mobile_landscape_844x390"]["initialMetrics"]["drawCalls"],
        evidence["matrix_c_pages_mobile"]["mobile_landscape_844x390"]["afterMultiTouchGasSteer"]["drawCalls"],
        evidence["matrix_c_pages_mobile"]["mobile_portrait_390x844"]["initialMetrics"]["drawCalls"],
        evidence["matrix_c_pages_mobile"]["mobile_portrait_390x844"]["afterTouchGas"]["drawCalls"],
    )
    max_vfx_dc = max(
        evidence["matrix_a_strict_csp"]["initialMetrics"]["vfxDrawCalls"],
        evidence["matrix_b_desktop_wasm"]["initialMetrics"]["vfxDrawCalls"],
        evidence["matrix_c_pages_mobile"]["mobile_landscape_844x390"]["initialMetrics"]["vfxDrawCalls"],
        evidence["matrix_c_pages_mobile"]["mobile_portrait_390x844"]["initialMetrics"]["vfxDrawCalls"],
    )
    all_luma_pass = all(
        [
            evidence["matrix_a_strict_csp"]["luma"]["passNotBlack"],
            *[s["luma"]["passNotBlack"] for s in evidence["matrix_b_desktop_wasm"]["staticShots"].values()],
            *[s["luma"]["passNotBlack"] for s in evidence["matrix_b_desktop_wasm"]["driftBurstMotion"].values()],
            evidence["matrix_c_pages_mobile"]["mobile_landscape_844x390"]["luma"]["passNotBlack"],
            evidence["matrix_c_pages_mobile"]["mobile_portrait_390x844"]["luma"]["passNotBlack"],
        ]
    )

    gates = {
        # Matrix A (Strict CSP -> JS-SAFE)
        "matrixA_loadingErrorHidden": evidence["matrix_a_strict_csp"]["loadingErrorHidden"] is True,
        "matrixA_switchedToJsSafe": (
            evidence["matrix_a_strict_csp"]["initialMetrics"]["physicsEngine"] == "JS-SAFE"
            and evidence["matrix_a_strict_csp"]["physicsBadgeText"] == "JS-SAFE"
        ),
        "matrixA_caughtRealCspBlock": (
            "Content Security Policy" in (evidence["matrix_a_strict_csp"]["initialMetrics"]["physicsFallbackReason"] or "")
            or "WASM blocked" in (evidence["matrix_a_strict_csp"]["initialMetrics"]["physicsFallbackReason"] or "")
        ),
        "matrixA_drivingSpeedAndMotion": (
            evidence["matrix_a_strict_csp"]["peakSpeedKmh"] > 25.0
            and evidence["matrix_a_strict_csp"]["displacementMeters"] > 8.0
        ),
        "matrixA_noWallPenetration": evidence["matrix_a_strict_csp"]["maxAbsLateralOffsetM"] <= 7.25,
        "matrixA_zeroUncaughtPageErrors": len(matrix_a_page_errors) == 0,
        "matrixA_zeroNetwork404s": len(matrix_a_failed_reqs) == 0,
        "matrixA_drawCallsWithin165": ma_dc <= 165,
        "matrixA_nonBlackScreenshot": evidence["matrix_a_strict_csp"]["luma"]["passNotBlack"],
        # Matrix B (Desktop 1280x720 -> Rapier3D WASM)
        "matrixB_rapierWasmActive": (
            evidence["matrix_b_desktop_wasm"]["initialMetrics"]["physicsEngine"] == "WASM"
            and evidence["matrix_b_desktop_wasm"]["physicsBadgeText"] == "WASM"
        ),
        "matrixB_zeroConsoleErrors": len(matrix_b_console) == 0,
        "matrixB_zeroPageErrors": len(matrix_b_page_errors) == 0,
        "matrixB_zeroNetwork404s": len(matrix_b_failed_reqs) == 0,
        "matrixB_drawCallsWithin165": mb_dc <= 165,
        "matrixB_driftBurstMoving": evidence["matrix_b_desktop_wasm"]["driftBurstMotion"]["motion_02_impact"]["metrics"]["speedKmh"] > 20,
        "matrixB_debugTweakpaneMounted": evidence["matrix_b_desktop_wasm"]["debugTweakpane"]["mountedVisible"],
        "matrixB_qualityButtonCycles": evidence["matrix_b_desktop_wasm"]["qualityToggle"]["changed"],
        # Matrix C (GitHub Pages /hk-night-racer/ + Mobile 844x390 & 390x844)
        "matrixC_zeroConsoleErrors": len(matrix_c_console) == 0,
        "matrixC_zeroPageErrors": len(matrix_c_page_errors) == 0,
        "matrixC_zeroNetwork404s": len(matrix_c_failed_reqs) == 0,
        "matrixC_mobileDrawCallsWithin100": mc_dc <= 100,
        "matrixC_mobileLandscapeZeroOverlap": len(evidence["matrix_c_pages_mobile"]["mobile_landscape_844x390"]["hudLayout"]["overlaps"]) == 0,
        "matrixC_mobileLandscapeCarUnobstructed": len(evidence["matrix_c_pages_mobile"]["mobile_landscape_844x390"]["hudLayout"]["carOcclusions"]) == 0,
        "matrixC_mobileLandscapeTouchResponse": evidence["matrix_c_pages_mobile"]["mobile_landscape_844x390"]["speedDeltaKmh"] > 10,
        "matrixC_mobilePortraitZeroOverlap": len(evidence["matrix_c_pages_mobile"]["mobile_portrait_390x844"]["hudLayout"]["overlaps"]) == 0,
        "matrixC_mobilePortraitCarUnobstructed": len(evidence["matrix_c_pages_mobile"]["mobile_portrait_390x844"]["hudLayout"]["carOcclusions"]) == 0,
        "matrixC_mobilePortraitToastDismissible": (
            evidence["matrix_c_pages_mobile"]["mobile_portrait_390x844"]["portraitToast"]["visibleBeforeDismiss"]
            and not evidence["matrix_c_pages_mobile"]["mobile_portrait_390x844"]["portraitToast"]["visibleAfterDismiss"]
        ),
        "matrixC_mobilePortraitTouchResponse": evidence["matrix_c_pages_mobile"]["mobile_portrait_390x844"]["speedDeltaKmh"] > 10,
        # Global AGENTS.md Invariants
        "global_vfxDrawCallsWithin12": max_vfx_dc <= 12,
        "global_pointLightsWithin6": evidence["matrix_b_desktop_wasm"]["initialMetrics"]["pointLightCount"] <= 6,
        "global_heroCarTrisWithin45k": evidence["matrix_b_desktop_wasm"]["initialMetrics"]["heroCarTris"] <= 45000,
        "global_allShotsNonBlackNoNaN": all_luma_pass,
    }

    passed_count = sum(1 for v in gates.values() if v)
    evidence["summary"] = {
        "matrixA_maxDrawCalls": ma_dc,
        "matrixB_maxDrawCalls": mb_dc,
        "matrixC_mobileMaxDrawCalls": mc_dc,
        "maxVfxDrawCalls": max_vfx_dc,
        "passedGates": passed_count,
        "totalGates": len(gates),
        "gates": gates,
        "allGatesPassed": all(gates.values()),
    }

    ev_path = out_dir / "evidence.json"
    ev_path.write_text(json.dumps(evidence, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"EVIDENCE_WRITTEN: {ev_path}")
    print(json.dumps(evidence["summary"], indent=2, ensure_ascii=False))
    return 0 if evidence["summary"]["allGatesPassed"] else 1


if __name__ == "__main__":
    sys.exit(run_qa())
