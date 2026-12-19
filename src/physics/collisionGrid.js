/**
 * Uniform spatial hash for static wall segments (buildings, barriers).
 *
 * The old implementation scanned every segment of the loaded area each frame
 * (O(n), tens of thousands of segments in a dense city). The grid makes a
 * query O(segments in nearby cells), so collisions can be on by default.
 */
const CELL = 16; // metres

export class CollisionGrid {
  constructor(segments = []) {
    this._cells = new Map();
    this.segments = segments;
    for (let i = 0; i < segments.length; i++) this._insert(i, segments[i]);
    this._stamp = new Uint32Array(segments.length);
    this._query = 0;
  }

  _key(cx, cz) { return cx * 73856093 ^ cz * 19349663; }

  _insert(idx, s) {
    const x0 = Math.floor(Math.min(s.ax, s.bx) / CELL);
    const x1 = Math.floor(Math.max(s.ax, s.bx) / CELL);
    const z0 = Math.floor(Math.min(s.az, s.bz) / CELL);
    const z1 = Math.floor(Math.max(s.az, s.bz) / CELL);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const k = this._key(cx, cz);
        let list = this._cells.get(k);
        if (!list) { list = []; this._cells.set(k, list); }
        list.push(idx);
      }
    }
  }

  /** Calls fn(segment) once for every segment whose cells overlap the circle. */
  forEachNear(x, z, r, fn) {
    if (!this.segments.length) return;
    this._query = (this._query + 1) >>> 0;
    if (this._query === 0) { this._stamp.fill(0); this._query = 1; }
    const x0 = Math.floor((x - r) / CELL), x1 = Math.floor((x + r) / CELL);
    const z0 = Math.floor((z - r) / CELL), z1 = Math.floor((z + r) / CELL);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const list = this._cells.get(this._key(cx, cz));
        if (!list) continue;
        for (const i of list) {
          if (this._stamp[i] === this._query) continue;
          this._stamp[i] = this._query;
          fn(this.segments[i]);
        }
      }
    }
  }
}
