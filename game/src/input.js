// Sunda Strait Courier — keyboard and mouse input.
//
// Held keys feed the flight controls; discrete presses (gear, view,
// pause, mute, start, route choice) are queued as actions for the main
// loop to consume. Holding the mouse steers toward the pointer.

export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.actions = [];
    this.mouse = { x: 640, y: 360, down: false, active: false };
    this.onFirstGesture = null;

    window.addEventListener('keydown', (e) => this.keyDown(e));
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());

    canvas.addEventListener('pointermove', (e) => {
      const rect = canvas.getBoundingClientRect();
      this.mouse.x = (e.clientX - rect.left) / rect.width * 1280;
      this.mouse.y = (e.clientY - rect.top) / rect.height * 720;
    });
    canvas.addEventListener('pointerdown', (e) => {
      this.mouse.down = true;
      this.gesture();
      const rect = canvas.getBoundingClientRect();
      this.mouse.x = (e.clientX - rect.left) / rect.width * 1280;
      this.mouse.y = (e.clientY - rect.top) / rect.height * 720;
      this.actions.push({ type: 'click', x: this.mouse.x, y: this.mouse.y });
    });
    window.addEventListener('pointerup', () => { this.mouse.down = false; });
  }

  gesture() {
    if (this.onFirstGesture) this.onFirstGesture();
  }

  keyDown(e) {
    const handled = [
      'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space',
      'KeyW', 'KeyA', 'KeyS', 'KeyD',
    ];
    if (handled.includes(e.code)) e.preventDefault();
    this.gesture();
    if (e.repeat) return;
    this.keys.add(e.code);
    const action = {
      KeyC: 'view', KeyG: 'gear', KeyP: 'pause', KeyM: 'mute',
      Enter: 'start', NumpadEnter: 'start',
      Digit1: 'route0', Digit2: 'route1', Digit3: 'route2',
      Escape: 'pause',
    }[e.code];
    if (action) this.actions.push({ type: action });
  }

  /** Drain queued discrete actions. */
  takeActions() {
    const out = this.actions;
    this.actions = [];
    return out;
  }

  held(...codes) {
    return codes.some((c) => this.keys.has(c));
  }

  /**
   * Continuous flight controls for this frame.
   * pitch: +1 nose up. roll: +1 bank right. throttleDelta: -1..1.
   */
  controls() {
    let pitch = 0, roll = 0, throttleDelta = 0;
    if (this.held('ArrowUp', 'KeyW')) pitch += 1;
    if (this.held('ArrowDown', 'KeyS')) pitch -= 1;
    if (this.held('ArrowRight', 'KeyD')) roll += 1;
    if (this.held('ArrowLeft', 'KeyA')) roll -= 1;
    if (this.held('ShiftLeft', 'ShiftRight', 'KeyR')) throttleDelta += 1;
    if (this.held('ControlLeft', 'ControlRight', 'KeyF')) throttleDelta -= 1;

    // Mouse steering while held: offset from screen centre is the stick.
    if (this.mouse.down) {
      const dx = (this.mouse.x - 640) / 340;
      const dy = (360 - this.mouse.y) / 260;
      if (Math.abs(dx) > 0.06) roll = Math.max(-1, Math.min(1, dx));
      if (Math.abs(dy) > 0.06) pitch = Math.max(-1, Math.min(1, dy));
    }

    return {
      pitch, roll, throttleDelta,
      boost: this.held('Space'),
    };
  }
}
