#!/usr/bin/env python3
"""
Milestone B Dual-Platform Automated QA Harness (Desktop 1280x720 + Mobile 844x390 & 390x844)
Connects to live production preview at http://127.0.0.1:5173/ and outputs:
  qa/artifacts/<runId>/evidence.json + all PNG captures.
"""

from __future__ import annotations

import base64
import json
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, List

from PIL import Image
from playwright.sync_api import sync_playwright

BASE_URL = "http://127.0.0.1:5173"
REPO_ROOT = Path(__file__).resolve().parent.parent


def capture_live_png(page, shot_path: Path) -> None:
    """Capture live framebuffer via CDP immediately without pausing RAF or waiting on font/animation idle."""
    cdp = page.context.new_cdp_session(page)
    try:
        res = cdp.send("Page.captureScreenshot", {"format": "png", "fromSurface": True})
        shot_path.write_bytes(base64.b64decode(res["data"]))
    finally:
        cdp.detach()


def image_luma_stats(png_path: Path) -> Dict[str, Any]:
    """Compute RGB brightness stats to prove no NaN black-screen and no blown-out white screen."""
    img = Image.open(png_path).convert("RGB")
    # Downsample to 160x90 for fast exact stats
    small = img.resize((160, 90))
    pixels = list(small.getdata())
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
          // Hero car sits around center lower-mid band (x: 34%..66%, y: 42%..76%)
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


def run_qa() -> int:
    console_errors: List[str] = []
    page_errors: List[str] = []
    failed_requests: List[Dict[str, Any]] = []

    def attach_monitors(page, tag: str) -> None:
        page.on(
            "console",
            lambda msg: console_errors.append(f"[{tag}] {msg.type}: {msg.text}")
            if msg.type == "error"
            else None,
        )
        page.on("pageerror", lambda err: page_errors.append(f"[{tag}] {err}"))
        page.on(
            "response",
            lambda res: failed_requests.append({"tag": tag, "status": res.status, "url": res.url})
            if res.status >= 400
            else None,
        )

    evidence: Dict[str, Any] = {
        "baseUrl": BASE_URL,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }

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

        # =====================================================================
        # PART 1: DESKTOP 1280x720
        # =====================================================================
        desktop_ctx = browser.new_context(viewport={"width": 1280, "height": 720}, device_scale_factor=1)
        page = desktop_ctx.new_page()
        attach_monitors(page, "desktop_1280x720")
        page.goto(BASE_URL, wait_until="domcontentloaded")
        init_metrics = wait_game_ready(page)

        run_id = init_metrics.get("runId", "hk-night-racer-mB-20260852")
        out_dir = REPO_ROOT / "qa" / "artifacts" / run_id
        out_dir.mkdir(parents=True, exist_ok=True)
        evidence["runId"] = run_id
        evidence["artifactDir"] = str(out_dir.relative_to(REPO_ROOT))

        cx, cy, cz = init_metrics["carPos"]

        # 4 Static Desktop Shots + Zone 2 & Zone 4 QA Cams
        static_shots: Dict[str, Any] = {}

        def snap_desktop(name: str, setup_js: str) -> None:
            page.evaluate(setup_js)
            time.sleep(0.25)
            metrics = page.evaluate("() => window.__THREE_GAME_TEST_HOOKS__.getMetrics()")
            shot_path = out_dir / f"{name}.png"
            capture_live_png(page, shot_path)
            luma = image_luma_stats(shot_path)
            static_shots[name] = {
                "file": f"{name}.png",
                "metrics": metrics,
                "luma": luma,
            }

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

        # 3 Non-Paused Live Real-Time Motion Burst Shots (drift_burst)
        motion_burst: Dict[str, Any] = {}
        page.evaluate(
            """() => {
              const h = window.__THREE_GAME_TEST_HOOKS__;
              h.clearCameraPose();
              h.triggerAction('drift_burst');
            }"""
        )
        for shot_name, wait_sec in [
            ("motion_01_onset", 0.22),
            ("motion_02_impact", 0.38),
            ("motion_03_aftermath", 0.52),
        ]:
            time.sleep(wait_sec)
            m = page.evaluate("() => window.__THREE_GAME_TEST_HOOKS__.getMetrics()")
            shot_path = out_dir / f"{shot_name}.png"
            capture_live_png(page, shot_path)
            motion_burst[shot_name] = {
                "file": f"{shot_name}.png",
                "metrics": m,
                "luma": image_luma_stats(shot_path),
            }

        # Quality toggle button cycle check
        q_before = page.locator("#btn-quality").inner_text()
        page.locator("#btn-quality").dispatch_event("pointerdown")
        time.sleep(0.15)
        q_after = page.locator("#btn-quality").inner_text()
        desktop_ctx.close()

        # ?debug=1 Tweakpane mount check in fresh clean context
        debug_ctx = browser.new_context(viewport={"width": 1280, "height": 720}, device_scale_factor=1)
        debug_page = debug_ctx.new_page()
        attach_monitors(debug_page, "desktop_debug_tweakpane")
        debug_page.goto(f"{BASE_URL}/?debug=1", wait_until="domcontentloaded")
        wait_game_ready(debug_page)
        debug_page.wait_for_selector(".tp-rotv", timeout=15000)
        tp_visible = debug_page.locator(".tp-rotv").is_visible()
        tp_text = debug_page.locator(".tp-rotv").inner_text()
        debug_ctx.close()

        evidence["desktop_1280x720"] = {
            "initialMetrics": init_metrics,
            "staticShots": static_shots,
            "driftBurstMotion": motion_burst,
            "qualityToggle": {"before": q_before, "after": q_after, "changed": q_before != q_after},
            "debugTweakpane": {
                "mountedVisible": tp_visible,
                "hasCopyButton": "Copy tuning.json" in tp_text,
            },
        }

        # =====================================================================
        # PART 2: MOBILE LANDSCAPE (844x390) WITH MULTI-TOUCH SIMULATION
        # =====================================================================
        ml_ctx = browser.new_context(
            viewport={"width": 844, "height": 390},
            has_touch=True,
            is_mobile=True,
            device_scale_factor=2,
        )
        ml_page = ml_ctx.new_page()
        attach_monitors(ml_page, "mobile_landscape_844x390")
        ml_page.goto(BASE_URL, wait_until="domcontentloaded")
        ml_init = wait_game_ready(ml_page)

        ml_touch_visible = ml_page.locator("#touch-controls").is_visible()
        ml_layout = check_hud_overlaps(ml_page, 844, 390)

        # Simultaneous multi-touch: pointerId 1 on #btn-gas + pointerId 2 on #btn-left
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
            }"""
        )
        time.sleep(1.6)
        ml_driving = ml_page.evaluate("() => window.__THREE_GAME_TEST_HOOKS__.getMetrics()")
        ml_shot = out_dir / "mobile_landscape_844x390.png"
        capture_live_png(ml_page, ml_shot)
        ml_page.evaluate(
            """() => {
              const gas = document.getElementById('btn-gas');
              const pad = document.getElementById('touch-steer-pad');
              gas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, bubbles: true, cancelable: true }));
              pad.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, bubbles: true, cancelable: true }));
            }"""
        )

        evidence["mobile_landscape_844x390"] = {
            "initialMetrics": ml_init,
            "afterMultiTouchGasSteer": ml_driving,
            "speedDeltaKmh": round(ml_driving["speedKmh"] - ml_speed_before, 1),
            "touchControlsVisible": ml_touch_visible,
            "hudLayout": ml_layout,
            "screenshot": "mobile_landscape_844x390.png",
            "luma": image_luma_stats(ml_shot),
        }
        ml_ctx.close()

        # =====================================================================
        # PART 3: MOBILE PORTRAIT (390x844) WITH TOUCH + ORIENTATION TOAST
        # =====================================================================
        mp_ctx = browser.new_context(
            viewport={"width": 390, "height": 844},
            has_touch=True,
            is_mobile=True,
            device_scale_factor=2,
        )
        mp_page = mp_ctx.new_page()
        attach_monitors(mp_page, "mobile_portrait_390x844")
        mp_page.goto(BASE_URL, wait_until="domcontentloaded")
        mp_init = wait_game_ready(mp_page)

        toast_visible_before = mp_page.locator("#portrait-toast").is_visible()
        mp_page.locator("#btn-dismiss-portrait").dispatch_event("pointerdown")
        time.sleep(0.1)
        toast_visible_after = mp_page.locator("#portrait-toast").is_visible()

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
            }"""
        )
        time.sleep(1.6)
        mp_driving = mp_page.evaluate("() => window.__THREE_GAME_TEST_HOOKS__.getMetrics()")
        mp_shot = out_dir / "mobile_portrait_390x844.png"
        capture_live_png(mp_page, mp_shot)
        mp_page.evaluate(
            """() => {
              document.getElementById('btn-gas').dispatchEvent(
                new PointerEvent('pointerup', { pointerId: 3, bubbles: true, cancelable: true })
              );
            }"""
        )

        evidence["mobile_portrait_390x844"] = {
            "initialMetrics": mp_init,
            "afterTouchGas": mp_driving,
            "speedDeltaKmh": round(mp_driving["speedKmh"] - mp_speed_before, 1),
            "touchControlsVisible": mp_touch_visible,
            "portraitToast": {
                "visibleBeforeDismiss": toast_visible_before,
                "visibleAfterDismiss": toast_visible_after,
            },
            "hudLayout": mp_layout,
            "screenshot": "mobile_portrait_390x844.png",
            "luma": image_luma_stats(mp_shot),
        }
        mp_ctx.close()
        browser.close()

    # Aggregate Hard-Requirement Gates
    all_draw_calls = [
        evidence["desktop_1280x720"]["initialMetrics"]["drawCalls"],
        *[s["metrics"]["drawCalls"] for s in evidence["desktop_1280x720"]["staticShots"].values()],
        *[s["metrics"]["drawCalls"] for s in evidence["desktop_1280x720"]["driftBurstMotion"].values()],
        evidence["mobile_landscape_844x390"]["afterMultiTouchGasSteer"]["drawCalls"],
        evidence["mobile_portrait_390x844"]["afterTouchGas"]["drawCalls"],
    ]
    max_dc = max(all_draw_calls)
    mobile_max_dc = max(
        evidence["mobile_landscape_844x390"]["initialMetrics"]["drawCalls"],
        evidence["mobile_landscape_844x390"]["afterMultiTouchGasSteer"]["drawCalls"],
        evidence["mobile_portrait_390x844"]["initialMetrics"]["drawCalls"],
        evidence["mobile_portrait_390x844"]["afterTouchGas"]["drawCalls"],
    )
    max_vfx_dc = max(
        evidence["desktop_1280x720"]["initialMetrics"]["vfxDrawCalls"],
        evidence["mobile_landscape_844x390"]["initialMetrics"]["vfxDrawCalls"],
        evidence["mobile_portrait_390x844"]["initialMetrics"]["vfxDrawCalls"],
    )

    all_luma_pass = all(
        [
            *[s["luma"]["passNotBlack"] for s in evidence["desktop_1280x720"]["staticShots"].values()],
            *[s["luma"]["passNotBlack"] for s in evidence["desktop_1280x720"]["driftBurstMotion"].values()],
            evidence["mobile_landscape_844x390"]["luma"]["passNotBlack"],
            evidence["mobile_portrait_390x844"]["luma"]["passNotBlack"],
        ]
    )

    gates = {
        "zeroConsoleErrors": len(console_errors) == 0,
        "zeroPageErrors": len(page_errors) == 0,
        "zeroNetwork404s": len(failed_requests) == 0,
        "drawCallsWithin165": max_dc <= 165,
        "mobileDrawCallsWithin100": mobile_max_dc <= 100,
        "vfxDrawCallsWithin12": max_vfx_dc <= 12,
        "pointLightsWithin6": evidence["desktop_1280x720"]["initialMetrics"]["pointLightCount"] <= 6,
        "heroCarTrisWithin45k": evidence["desktop_1280x720"]["initialMetrics"]["heroCarTris"] <= 45000,
        "allShotsNonBlackNoNaN": all_luma_pass,
        "driftBurstMoving": evidence["desktop_1280x720"]["driftBurstMotion"]["motion_02_impact"]["metrics"]["speedKmh"] > 20,
        "mobileLandscapeZeroOverlap": len(evidence["mobile_landscape_844x390"]["hudLayout"]["overlaps"]) == 0,
        "mobileLandscapeCarUnobstructed": len(evidence["mobile_landscape_844x390"]["hudLayout"]["carOcclusions"]) == 0,
        "mobileLandscapeTouchResponse": evidence["mobile_landscape_844x390"]["speedDeltaKmh"] > 10,
        "mobilePortraitZeroOverlap": len(evidence["mobile_portrait_390x844"]["hudLayout"]["overlaps"]) == 0,
        "mobilePortraitCarUnobstructed": len(evidence["mobile_portrait_390x844"]["hudLayout"]["carOcclusions"]) == 0,
        "mobilePortraitToastDismissible": (
            evidence["mobile_portrait_390x844"]["portraitToast"]["visibleBeforeDismiss"]
            and not evidence["mobile_portrait_390x844"]["portraitToast"]["visibleAfterDismiss"]
        ),
        "mobilePortraitTouchResponse": evidence["mobile_portrait_390x844"]["speedDeltaKmh"] > 10,
        "debugTweakpaneMounted": evidence["desktop_1280x720"]["debugTweakpane"]["mountedVisible"],
        "qualityButtonCycles": evidence["desktop_1280x720"]["qualityToggle"]["changed"],
    }

    evidence["summary"] = {
        "consoleErrors": console_errors,
        "pageErrors": page_errors,
        "failedRequests": failed_requests,
        "maxDrawCalls": max_dc,
        "mobileMaxDrawCalls": mobile_max_dc,
        "maxVfxDrawCalls": max_vfx_dc,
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
