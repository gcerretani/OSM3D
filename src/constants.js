// API endpoints
export const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
export const OVERPASS_FALLBACK_URL = 'https://overpass.kumi.systems/api/interpreter';
export const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';

// Default location: Pantheon area, Rome, Italy
export const DEFAULT_LAT = 41.8986;
export const DEFAULT_LNG = 12.4769;
export const LOAD_RADIUS_METERS = 700;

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

// Road colors by category
export const ROAD_COLORS = {
  motorway:    0x556677,
  trunk:       0x556677,
  primary:     0x4a5a6a,
  secondary:   0x444455,
  default:     0x3a3a4a,
};

// Building defaults
export const DEFAULT_BUILDING_HEIGHT = 10;   // meters
export const METERS_PER_LEVEL        = 3.5;  // meters per floor

// Car physics constants
export const CAR_ACCEL       = 20;    // m/s²  acceleration
export const CAR_BRAKE       = 28;    // m/s²  braking deceleration
export const CAR_FRICTION    = 1.8;   // velocity damping per second (exponential)
export const CAR_MAX_SPEED   = 55;    // m/s  (~198 km/h)
export const CAR_MAX_REVERSE = -15;   // m/s
export const STEER_MAX_ANGLE = 0.45;  // radians (~25°) max wheel angle
export const STEER_RATE      = 2.2;   // rad/s  how fast wheels turn
export const STEER_RETURN    = 3.5;   // rad/s  how fast wheels self-center
