// What the players on the shared highway say to each other: a few lines at the left of the HUD that
// fade away, and a box to type in (Enter, or T). The server checks every line before anybody sees it
// (tools/online/rules.mjs chat: signed-in players only, the site's word filter and bans, no links); this
// file only shows and sends them. Settings turns it off; the Players screen mutes one player.
const KEEP = 7, LIFE = 9000;             // lines kept, and ms before one fades

export class Chat {
  // send(text): to the server. typing(on): the keyboard belongs to the box, or to the car again.
  constructor(root, { send, typing }) {
    this.send = send; this.typing = typing;
    this.muted = new Set();              // names muted on this computer
    this.on = false; this.isOpen = false;
    const el = this.el = document.createElement('div');
    el.className = 'hs-chat';
    el.innerHTML = `<div class="hs-chat__log" role="log" aria-live="polite"></div>
      <form class="hs-chat__form" autocomplete="off"><input class="hs-chat__in" type="text" maxlength="100" aria-label="Say something to everybody on the highway" placeholder="Say something" spellcheck="false"><span class="hs-chat__keys"><kbd class="hs-key">Enter</kbd> Send <kbd class="hs-key">Esc</kbd> Close</span></form>`;
    root.appendChild(el);
    this.log = el.querySelector('.hs-chat__log');
    this.input = el.querySelector('input');
    el.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.input.value.trim();
      this.close();
      if (text) this.send(text);
    });
    // the keys typed are the box's own: the car and the menus never see them
    for (const t of ['keydown', 'keyup', 'keypress']) this.input.addEventListener(t, (e) => {
      e.stopPropagation();
      if (t === 'keydown' && e.key === 'Escape') { e.preventDefault(); this.close(); }
    });
    this.input.addEventListener('blur', () => this.close());
    this.show(false);
  }

  // On the highway with others (or not).
  show(on) {
    this.on = !!on;
    this.el.style.display = this.on ? '' : 'none';
    if (!on) { this.close(); this.log.textContent = ''; }
  }

  open() {
    if (!this.on || this.isOpen) return;
    this.isOpen = true;
    this.el.classList.add('hs-chat--open');
    this.input.value = '';
    this.typing(true);
    this.input.focus({ preventScroll: true });
  }
  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.el.classList.remove('hs-chat--open');
    this.input.blur();
    this.typing(false);
  }

  // A line. name: who said it, or nothing: the game itself says it. mine: this player.
  line({ name, text, mine = false }) {
    if (!this.on || (name && !mine && this.muted.has(name))) return;
    const p = document.createElement('p');
    p.className = 'hs-chat__line' + (name ? '' : ' hs-chat__line--note') + (mine ? ' hs-chat__line--mine' : '');
    if (name) { const b = document.createElement('b'); b.textContent = mine ? 'You' : name; p.append(b, ' '); }
    p.append(String(text));
    this.log.append(p);
    while (this.log.children.length > KEEP) this.log.firstChild.remove();
    setTimeout(() => p.classList.add('hs-chat__line--old'), LIFE);
  }
}
