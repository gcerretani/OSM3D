// API endpoints
export const OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
export const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
export const PHOTON_URL    = 'https://photon.komoot.io/api/';

// Default location: Pantheon area, Rome, Italy
export const DEFAULT_LAT = 41.8986;
export const DEFAULT_LNG = 12.4769;
export const LOAD_RADIUS_METERS   = 700;
export const WORLD_RELOAD_TRIGGER = 480; // metres from loaded centre → auto-reload

// Road widths by OSM highway tag (full width in meters)
export const ROAD_WIDTHS = {
  motorway:       20,
  motorway_link:  10,
  trunk:          16,
  trunk_link:      8,
  primary:        14,
  primary_link:    7,
  secondary:      12,
  secondary_link:  6,
  tertiary:       10,
  tertiary_link:   5,
  unclassified:    8,
  residential:     8,
  living_street:   6,
  service:         5,
  pedestrian:      6,
  footway:         2.5,
  cycleway:        2,
  path:            2,
  default:         8,
};

// Road colors by type
export const ROAD_COLORS = {
  motorway:         0x3c3d3f,
  motorway_link:    0x3e3f41,
  trunk:            0x3c3d3f,
  trunk_link:       0x3e3f41,
  primary:          0x404143,
  primary_link:     0x414244,
  secondary:        0x434446,
  secondary_link:   0x444547,
  tertiary:         0x46474a,
  tertiary_link:    0x46474a,
  unclassified:     0x48494b,
  residential:      0x4a4b4d,
  living_street:    0x6e6862,   // often paved (sampietrini) in Italian centres
  service:          0x4d4e50,
  pedestrian:       0x8f8578,
  path:             0x8c7d64,
  cycleway:         0x7a4a44,
  default:          0x4a4b4d,
}

// Window geometry constants
export const WIN_FLOOR_HEIGHT = 3.5;   // metres per storey (synced with METERS_PER_LEVEL)
export const WIN_WIDTH        = 1.0;   // metres, window opening width
export const WIN_HEIGHT       = 1.3;   // metres, window opening height
export const WIN_SPACING      = 2.4;   // metres between window centre columns
export const WIN_DAY_COLOR    = 0x1a2030;  // dark glass during daytime
export const WIN_NIGHT_COLOR  = 0xffcc66;  // warm amber glow at night

// Building defaults
export const DEFAULT_BUILDING_HEIGHT = 10;   // meters
export const METERS_PER_LEVEL        = 3.5;  // meters per floor

// Car physics constants (dynamic bicycle model — see car/car.js)
export const CAR_MAX_SPEED   = 55;    // m/s  (~198 km/h) governor (user-adjustable)
export const CAR_MAX_REVERSE = -12;   // m/s
export const STEER_MAX_ANGLE = 0.58;  // radians — lock at standstill (shrinks with speed)
export const STEER_RATE      = 2.6;   // rad/s  how fast wheels turn
export const STEER_RETURN    = 4.0;   // rad/s  how fast wheels self-center
export const CAR_MASS            = 1250;   // kg
export const CAR_INERTIA         = 1900;   // kg·m² yaw inertia
export const CAR_CG_FRONT        = 1.25;   // m  CG → front axle
export const CAR_CG_REAR         = 1.45;   // m  CG → rear axle
export const CAR_CORNER_STIFF_F  = 85000;  // N/rad
export const CAR_CORNER_STIFF_R  = 92000;  // N/rad
export const CAR_GRIP            = 1.05;   // tyre friction coefficient (dry asphalt)
export const CAR_ENGINE_POWER    = 190000; // W
export const CAR_MAX_DRIVE_FORCE = 9500;   // N  traction-limited launch
export const CAR_BRAKE_FORCE     = 13000;  // N
export const CAR_DRAG            = 0.42;   // N/(m/s)²  aero drag
export const CAR_ROLL_RESIST     = 14;     // N/(m/s)   rolling resistance
export const CAR_HANDBRAKE_GRIP  = 0.35;   // rear grip multiplier with handbrake
export const CAR_COLLIDER_R      = 1.05;   // m  two circles approximate the body
export const CAR_COLLIDER_OFFSET = 1.15;   // m  circle centres ± along the axis
export const CAR_RESTITUTION     = 0.25;
export const GEAR_TOP_SPEEDS     = [12, 21, 31, 42, 52, 70]; // m/s per gear (auto box)
export const WEATHER_GRIP = { none: 1, rain: 0.72, snow: 0.42 };

// Railway widths (half-width in metres)
export const RAILWAY_WIDTHS = {
  rail:         1.25,
  narrow_gauge: 1.05,
  tram:         0.90,
  light_rail:   0.90,
  subway:       1.10,
  default:      1.25,
};
export const RAILWAY_COLOR            = 0x555560;
export const RAILWAY_SLEEPER_COLOR    = 0x6b4020;
export const RAILWAY_SLEEPER_SPACING  = 5;   // metres between sleepers

// Barrier specs (height in metres)
export const BARRIER_SPECS = {
  wall:           { color: 0xa09088, height: 1.4 },
  fence:          { color: 0x606060, height: 1.2 },
  hedge:          { color: 0x3a7030, height: 1.6 },
  retaining_wall: { color: 0x8a8070, height: 2.0 },
  guard_rail:     { color: 0x808090, height: 0.8 },
};

// Bridge geometry
export const BRIDGE_LIFT_BASE       = 6;   // metres of clearance for layer=1
export const BRIDGE_LIFT_PER_LAYER  = 4;   // additional metres per layer above 1
export const BRIDGE_PILLAR_SPACING  = 20;  // metres between support pillars
export const BRIDGE_DECK_COLOR      = 0x888890;
export const BRIDGE_PILLAR_COLOR    = 0x909090;

// Tree geometry
export const TREE_ROW_SPACING       = 9;          // metres between trees on tree_row
export const TREE_DEFAULT_HEIGHT    = 7;           // metres
export const TREE_TRUNK_COLOR       = 0x6b4c2a;
export const TREE_FOLIAGE_DECIDUOUS = 0x3d9a2a;
export const TREE_FOLIAGE_CONIFER   = 0x1a5c10;
export const TREE_FOLIAGE_DEFAULT   = 0x2d7a1f;


// Airplane mode
export const FLY_ACCEL      = 28;  // m/s²  vertical acceleration
export const FLY_MAX_VSPEED = 22;  // m/s   max vertical speed
export const FLY_DRAG       = 2.5; // vertical drag coefficient

// Traffic
export const TRAFFIC_COUNT = 36;
export const DRIVING_SIDE  = 'right'; // 'left' for UK, Japan, …

// Vector tiles (OpenMapTiles schema) — primary OSM source, Overpass is the fallback
export const VECTOR_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
export const VECTOR_TILE_ZOOM    = 14;

// Google Photorealistic 3D Tiles (optional, user's API key)
export const PHOTOREAL_ERROR_TARGET        = 8;   // screen-space error in px (lower = sharper, heavier)
export const PHOTOREAL_ERROR_TARGET_MOBILE = 20;
export const PHOTOREAL_GEOID_GUESS         = 45;  // m, geoid over the ellipsoid (refined by ray calibration)
