export interface CenterlinePoint {
  id: string;
  zone: string;
  x: number;
  y: number;
  z: number;
}

export interface DynamicPropInstance {
  id: string;
  position: [number, number, number];
  yaw_rad?: number;
}

export interface QaCameraConfig {
  id: string;
  zone: string;
  position: [number, number, number];
  target: [number, number, number];
  fov_deg: number;
  checks: string[];
}

export interface LayoutConfig {
  schema_version: string;
  project: string;
  theme: string;
  circuit_bounds: {
    min_x: number;
    max_x: number;
    min_z: number;
    max_z: number;
    width_m: number;
    depth_m: number;
    corridor_facade_envelope_m: number;
    min_non_adjacent_clearance_m: number;
  };
  track: {
    closed_loop: boolean;
    direction: string;
    road_width_m: number;
    half_width_m: number;
    lane_count: number;
    approximate_length_m: number;
    min_turn_radius_m: number;
    max_grade_percent: number;
    zone_lengths_m: Record<string, number>;
    curb: {
      height_m: number;
      width_m: number;
      bevel_m: number;
      sides: string[];
    };
    centerline_points: CenterlinePoint[];
  };
  instancing_architecture: {
    max_draw_calls_budget: number;
    corridor_facade_max_offset_m: number;
    modular_pools: {
      streetlamps: { spacing_m: number; zones: string[]; kelvin: number; height_m: number };
      tunnel_arch_ribs: { spacing_m: number; start_point_id: string; end_point_id: string; estimated_instances: number };
      corridor_facade_bays: { bay_width_m: number; max_roadside_offset_m: number; zones: string[]; open_north_waterfront: boolean };
      vertical_neon_lightboxes: { count: number; zones: string[]; elevation_range_m: [number, number]; instanced_by_palette_count: number };
    };
  };
  hero_car: {
    reference: string;
    model_file: string;
    dimensions_m: {
      length: number;
      width: number;
      height: number;
      wheelbase: number;
      front_track: number;
      rear_track: number;
      front_wheel_diameter: number;
      rear_wheel_diameter: number;
      ground_clearance: number;
    };
    required_nodes: string[];
    spawn: {
      position: [number, number, number];
      yaw_rad: number;
      facing_direction: [number, number, number];
      notes: string;
    };
  };
  zones: {
    zone1_tunnel: {
      name: string;
      target_length_m: number;
      approach_gantry: {
        spline_point_index: number;
        t_fraction: number;
        span_m: number;
        clearance_m: number;
        hketoll_board: { title: string; fares: string[]; logo: string };
        blue_sign_panels: Array<{ lane: string; en: string; zh: string; arrows: number }>;
      };
      tunnel_shell: {
        start_point_index: number;
        end_point_index: number;
        end_extra_fraction: number;
        clear_width_m: number;
        crown_height_m: number;
        dual_led_strip_offsets_x_m: [number, number];
        dual_led_strip_height_m: number;
        led_kelvin: number;
        arch_rib_spacing_m: number;
      };
      split_gantry: {
        spline_point_index: number;
        t_fraction: number;
        clearance_m: number;
        panels: Array<{ en: string; zh: string; exit: string; route: string | null }>;
      };
      left_wall_chevrons: {
        side: string;
        raycast_snap_max_gap_m: number;
        start_point_index: number;
        end_point_index: number;
        height_m: number;
        cluster_count: number;
      };
    };
    zone2_central: {
      name: string;
      target_length_m: number;
      granite_stonewall: {
        start_point_index: number;
        end_point_index: number;
        side: string;
        lateral_offset_m: number;
        height_m: number;
        thickness_m: number;
        pom_distance_gate_m: number;
        guardrail_height_m: number;
        no_right_turn_sign_spline_index: number;
        no_right_turn_sign_t: number;
      };
      connaught_footbridge: {
        spline_point_index: number;
        t_fraction: number;
        span_m: number;
        deck_width_m: number;
        clearance_m: number;
        arch_rise_m: number;
        arch_color_hex: string;
      };
      wall_lamp_barriers: {
        start_point_index: number;
        end_point_index: number;
        height_m: number;
        lamp_spacing_m: number;
        lamp_kelvin: number;
      };
      landmarks: Array<{
        id: string;
        name: string;
        position: [number, number, number];
        footprint_m: [number, number];
        height_m: number;
        style: string;
        accent_hex: string;
      }>;
    };
    zone3_causeway_bay: {
      name: string;
      target_length_m: number;
      hysan_mega_led: {
        spline_point_index: number;
        t_fraction: number;
        side: string;
        lateral_offset_m: number;
        building_footprint_m: [number, number];
        building_height_m: number;
        screen_size_m: [number, number];
        screen_center_y_m: number;
        primary_hex: string;
        raycast_snap_max_gap_m: number;
      };
      neon_commercial_corridor: {
        start_point_index: number;
        end_point_index: number;
        corridor_offset_m: number;
        max_building_depth_m: number;
        storefront_fascias: Array<{ label: string; side: string; spline_point_index: number; color_hex: string }>;
        vertical_neon_sign_count: number;
        elevation_range_m: [number, number];
        zebra_crossing: {
          spline_point_index: number;
          t_fraction: number;
          width_along_track_m: number;
          span_across_track_m: number;
          stripe_color_hex: string;
          stripe_count: number;
        };
      };
    };
    zone4_harbour_waterfront: {
      name: string;
      target_length_m: number;
      promenade_railing: {
        start_point_index: number;
        end_point_index: number;
        side: string;
        lateral_offset_m: number;
        height_m: number;
      };
      water_plane: {
        center: [number, number, number];
        size_m: [number, number];
        reflection_palette_hex: string[];
      };
      skyline_silhouettes: Array<{
        id: string;
        position: [number, number, number];
        width_m: number;
        depth_m: number;
        height_m: number;
        accent_hex: string;
      }>;
      sky_lasers: Array<{
        id: string;
        origin: [number, number, number];
        target: [number, number, number];
        color_hex: string;
        sweep_rad: number;
      }>;
    };
  };
  dynamic_props: {
    traffic_cones: {
      mass_kg: number;
      height_m: number;
      base_width_m: number;
      instances: DynamicPropInstance[];
    };
    water_barriers: {
      mass_kg: number;
      size_m: [number, number, number];
      instances: DynamicPropInstance[];
    };
  };
  qa_cameras: QaCameraConfig[];
}
