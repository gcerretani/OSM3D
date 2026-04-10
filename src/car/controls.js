/**
 * Keyboard input handler.
 * Reads WASD and Arrow keys; exposes a `state` object consumed each frame.
 */
export class Controls {
  constructor() {
    this.state = {
      forward:  false,
      backward: false,
      left:     false,
      right:    false,
    };

    this._keys = new Set();

    window.addEventListener('keydown', (e) => {
      this._keys.add(e.code);
      // Prevent page scrolling on arrow keys and space
      if (['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space'].includes(e.code)) {
        e.preventDefault();
      }
    });

    window.addEventListener('keyup', (e) => {
      this._keys.delete(e.code);
    });

    // Release all keys when the window loses focus (alt-tab, etc.)
    window.addEventListener('blur', () => this._keys.clear());
  }

  /** Call once per frame to sync state from key set. */
  update() {
    const k = this._keys;
    this.state.forward  = k.has('KeyW') || k.has('ArrowUp');
    this.state.backward = k.has('KeyS') || k.has('ArrowDown');
    this.state.left     = k.has('KeyA') || k.has('ArrowLeft');
    this.state.right    = k.has('KeyD') || k.has('ArrowRight');
  }
}
