#!/usr/bin/env bash
# scripts/probe_asset_credentials.sh
# Read-only credential probe for external asset generation APIs.
# NEVER prints secret values. Missing keys automatically map to the zero-monthly-fee route
# (Colab GPU TRELLIS.2 + Local Blender 5.3 script + Poly Haven CC0 + CC0 Foley MP3).

set -euo pipefail

printf "======================================================================\n"
printf " HK Night Racer — Read-Only Asset Credential Probe\n"
printf "======================================================================\n"

probe_var() {
  local var_name="$1"
  local paid_role="$2"
  local free_fallback="$3"

  if [[ -n "${!var_name:-}" ]]; then
    printf "[SET]     %-20s | Role: %-26s | Route: API Enabled\n" "$var_name" "$paid_role"
  else
    printf "[MISSING] %-20s | Role: %-26s | Route: ZERO-COST -> %s\n" "$var_name" "$paid_role" "$free_fallback"
  fi
}

probe_var "GEMINI_API_KEY"     "Concept/Texture Gen"   "Manual refs/ + Poly Haven CC0 PBR + Procedural TSL/Canvas"
probe_var "FAL_KEY"            "2D/3D Cloud Gen"       "Colab Free GPU (TRELLIS.2) + Local Blender 5.3 Script"
probe_var "WORLD_LABS_KEY"     "3D Gaussian/World Gen" "Local Blender 5.3 Modular Track (data/layout.json)"
probe_var "ELEVENLABS_API_KEY" "Engine/Rain SFX Gen"   "CC0 Foley MP3 (Freesound/Pixabay CC0) + Web Audio Synth"
probe_var "MESHY_API_KEY"      "Hero Car/Prop 3D Mesh" "Colab Free GPU (TRELLIS.2) + Local Blender 5.3 Procedural/Prep"

missing_count=0
for k in GEMINI_API_KEY FAL_KEY WORLD_LABS_KEY ELEVENLABS_API_KEY MESHY_API_KEY; do
  if [[ -z "${!k:-}" ]]; then
    missing_count=$((missing_count + 1))
  fi
done

printf -- "----------------------------------------------------------------------\n"
if [[ "$missing_count" -eq 5 ]]; then
  printf "SUMMARY: 0/5 paid asset keys detected -> FULL ZERO-MONTHLY-FEE PIPELINE ACTIVE\n"
  printf "         (Colab GPU TRELLIS.2 + Local Blender 5.3 + Poly Haven CC0 + CC0 Foley MP3)\n"
elif [[ "$missing_count" -gt 0 ]]; then
  printf "SUMMARY: %d/5 paid asset keys detected; %d missing -> HYBRID ZERO-COST FALLBACK ACTIVE\n" "$((5 - missing_count))" "$missing_count"
else
  printf "SUMMARY: 5/5 paid asset keys detected -> ALL API ROUTES AVAILABLE\n"
fi
printf "======================================================================\n"
