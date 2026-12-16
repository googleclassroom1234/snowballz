// Keyboard and gamepad. Driving reads the analog state every physics step;
// one-shot actions (camera, reset, pause) arrive through onAction. While a
// menu is open the gamepad is turned into arrow/Enter/Escape key events so the
// DOM menus need only one focus system.

const KEYS = {
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
  lookBack: ['KeyB'],
  horn: ['KeyH'],
  nitro: ['ShiftLeft', 'ShiftRight'],
};
const ACTIONS = {
  KeyC: 'camera', KeyR: 'repair', Backspace: 'reset', KeyG: 'garage',
  Escape: 'pause', KeyP: 'pause', KeyM: 'mute',
  KeyE: 'shiftUp', KeyQ: 'shiftDown',
  KeyN: 'radio', KeyJ: 'skip', KeyT: 'travel', KeyF: 'photo', KeyX: 'rewind', Enter: 'chat', KeyL: 'siren',
  KeyK: 'join',        // the race called, on the blue sign (calls.js; main.js pressCall)
  // the shared highway: the quick messages (online.js QUICK order); main.js ignores them elsewhere
  Digit1: 'quick1', Digit2: 'quick2', Digit3: 'quick3', Digit4: 'quick4', Digit5: 'quick5', Digit6: 'quick6',
};
// Standard gamepad mapping: button index -> action.
const PAD_ACTIONS = { 3: 'camera', 8: 'repair', 12: 'reset', 9: 'pause', 1: 'shiftUp', 4: 'shiftDown', 15: 'radio', 14: 'skip', 11: 'photo', 13: 'rewind' };
// In menus: d-pad and A/B drive the focus; Back/Select opens the Play screen
// (M) and X, Y, LB, RB are the garage dock's other hotkeys (Race, Crates,
// Challenges, Daily). Values are [key, code].
const PAD_MENU = {
  12: ['ArrowUp', 'ArrowUp'], 13: ['ArrowDown', 'ArrowDown'], 14: ['ArrowLeft', 'ArrowLeft'], 15: ['ArrowRight', 'ArrowRight'],
  0: ['Enter', 'Enter'], 1: ['Escape', 'Escape'], 9: ['Escape', 'Escape'],
  8: ['m', 'KeyM'],
  2: ['r', 'KeyR'], 3: ['c', 'KeyC'], 4: ['h', 'KeyH'], 5: ['l', 'KeyL'],
  // triggers flip Customise's tabs (its Q and E)
  6: ['q', 'KeyQ'], 7: ['e', 'KeyE'],
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class Input {
  constructor({ onAction }) {
    this.onAction = onAction;
    this.down = new Set();
    this.menuMode = true;      // true while a DOM menu owns the keyboard
    this.typing = false;       // true while something is typed over the road (chat.js): no key drives
    this.padPrev = [];
    this.padClaim = null;      // (i) -> true when something on screen takes that gamepad button instead (trialpad.js)
    this.padRepeat = 0;
    // Driving state, refreshed by poll().
    this.throttle = 0; this.brake = 0; this.steer = 0;   // steer: +1 left, -1 right
    this.handbrake = false; this.lookBack = false; this.horn = false; this.nitro = false;
    this.analogSteer = false;  // true when the steer value came from a stick
    // Free look around the car: the right stick, or dragging the mouse across the
    // picture. lookYaw/lookPitch are radians; looking is true while either is held.
    this.lookYaw = 0; this.lookPitch = 0; this.looking = false;
    this.drag = null; this.dragYaw = 0; this.dragPitch = 0;
    const view = document.getElementById('view');
    if (view) {
      view.addEventListener('pointerdown', (e) => { if (!this.menuMode && e.button === 0) { this.drag = { x: e.clientX, y: e.clientY }; } });
      addEventListener('pointermove', (e) => {
        if (!this.drag || this.menuMode) return;
        this.dragYaw = clamp(this.dragYaw - (e.clientX - this.drag.x) * 0.006, -Math.PI, Math.PI);
        this.dragPitch = clamp(this.dragPitch + (e.clientY - this.drag.y) * 0.004, -0.25, 0.7);
        this.drag.x = e.clientX; this.drag.y = e.clientY;
      });
      addEventListener('pointerup', () => { this.drag = null; this.dragYaw = 0; this.dragPitch = 0; });
    }

    addEventListener('keydown', (e) => {
      if (this.typing) return;
      if (e.repeat) { if (!this.menuMode && this.isGameKey(e.code)) e.preventDefault(); return; }
      this.down.add(e.code);
      if (this.menuMode) return;
      if (this.isGameKey(e.code)) e.preventDefault();
      const a = ACTIONS[e.code];
      if (a) this.onAction(a);
    });
    addEventListener('keyup', (e) => this.down.delete(e.code));
    addEventListener('blur', () => this.down.clear());
  }

  isGameKey(code) {
    if (ACTIONS[code]) return true;
    for (const k in KEYS) if (KEYS[k].includes(code)) return true;
    return false;
  }

  held(name) {
    const list = KEYS[name];
    for (let i = 0; i < list.length; i++) if (this.down.has(list[i])) return true;
    return false;
  }

  pad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (let i = 0; i < pads.length; i++) if (pads[i] && pads[i].connected && pads[i].mapping === 'standard') return pads[i];
    return null;
  }

  // Gamepad vibration where the browser supports it: strong and weak motors
  // 0..1 for ms milliseconds. Repeated calls simply refresh it.
  vibrate(strong, weak, ms) {
    const p = this.pad();
    const act = p && p.vibrationActuator;
    if (!act || !act.playEffect) return;
    try { act.playEffect('dual-rumble', { duration: ms, strongMagnitude: strong, weakMagnitude: weak }).catch(() => {}); } catch (e) { /* not supported */ }
  }

  // Call once per frame.
  poll(dt) {
    let throttle = this.held('throttle') ? 1 : 0;
    let brake = this.held('brake') ? 1 : 0;
    let steer = (this.held('left') ? 1 : 0) - (this.held('right') ? 1 : 0);
    let handbrake = this.held('handbrake');
    let lookBack = this.held('lookBack');
    let horn = this.held('horn');
    let nitro = this.held('nitro');
    let analog = false;
    let padLook = false, padYaw = 0, padPitch = 0;

    const p = this.pad();
    if (p) {
      const b = p.buttons;
      const pressed = (i) => !!(b[i] && b[i].pressed);
      const value = (i) => (b[i] ? b[i].value : 0);
      if (this.menuMode) {
        this.padMenu(p, dt);
      } else {
        throttle = Math.max(throttle, value(7));
        brake = Math.max(brake, value(6));
        const sx = Math.abs(p.axes[0]) > 0.08 ? p.axes[0] : 0;
        if (sx !== 0) { steer = -Math.sign(sx) * Math.pow(Math.abs(sx), 1.45); analog = true; }
        handbrake = handbrake || pressed(0);
        lookBack = lookBack || pressed(5);
        horn = horn || pressed(10);
        nitro = nitro || pressed(2);
        padLook = true;
        const lx = Math.abs(p.axes[2] || 0) > 0.18 ? p.axes[2] : 0, ly = Math.abs(p.axes[3] || 0) > 0.18 ? p.axes[3] : 0;
        padYaw = -lx * Math.PI * 0.95; padPitch = ly * 0.5;
        for (const i in PAD_ACTIONS) {
          if (pressed(i) && !this.padPrev[i] && !(this.padClaim && this.padClaim(+i))) this.onAction(PAD_ACTIONS[i]);
        }
      }
      for (let i = 0; i < b.length; i++) this.padPrev[i] = pressed(i);
    }

    if (this.menuMode) { throttle = 0; brake = 0; steer = 0; handbrake = false; lookBack = false; horn = false; nitro = false; }
    this.throttle = throttle; this.brake = brake; this.steer = steer;
    this.handbrake = handbrake; this.lookBack = lookBack; this.horn = horn; this.nitro = nitro;
    this.analogSteer = analog;
    // A stick held over takes precedence over the mouse.
    const stick = padLook && (padYaw !== 0 || padPitch !== 0);
    this.lookYaw = this.menuMode ? 0 : stick ? padYaw : this.dragYaw;
    this.lookPitch = this.menuMode ? 0 : stick ? padPitch : this.dragPitch;
    this.looking = !this.menuMode && (stick || !!this.drag);
  }

  padMenu(p, dt) {
    const b = p.buttons;
    const fire = (key, code = key) => {
      const target = document.activeElement || document.body;
      target.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true }));
      target.dispatchEvent(new KeyboardEvent('keyup', { key, code, bubbles: true, cancelable: true }));
    };
    for (const i in PAD_MENU) {
      if (b[i] && b[i].pressed && !this.padPrev[i]) fire(PAD_MENU[i][0], PAD_MENU[i][1]);
    }
    // Left stick as a repeating d-pad.
    const ax = p.axes[0], ay = p.axes[1];
    const dir = Math.abs(ax) > 0.6 ? (ax > 0 ? 'ArrowRight' : 'ArrowLeft') : Math.abs(ay) > 0.6 ? (ay > 0 ? 'ArrowDown' : 'ArrowUp') : null;
    if (!dir) { this.padRepeat = 0; return; }
    this.padRepeat -= dt;
    if (this.padRepeat <= 0) { fire(dir); this.padRepeat = 0.22; }
  }

  // Held keys are remembered across a menu, so resuming with the throttle
  // still down keeps driving. A key released while the menu had focus is
  // caught by the keyup listener, which runs in both modes.
  setMenuMode(on) { this.menuMode = on; }
}
