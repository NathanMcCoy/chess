// Your display name: asked for on your first visit, kept in this browser, shown at the top right
// (click it to change it). Games are played under it; anyone may use any name (the server checks
// only its length: 3 to 16 characters). Both pages (chess and hex) use this, and the box builds
// itself, so neither page's markup needs it.
const KEY = 'chess.name.v1';
export const NAME = { min: 3, max: 16 };
const tidy = s => String(s ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
export const nameProblem = s => {
  const n = [...tidy(s)].length;
  return n < NAME.min ? `At least ${NAME.min} characters.` : n > NAME.max ? `At most ${NAME.max} characters.` : /\p{C}/u.test(tidy(s)) ? 'Letters, numbers, spaces and punctuation only.' : null;
};

export function getName() {
  try { const n = tidy(localStorage.getItem(KEY)); return nameProblem(n) ? null : n; } catch { return null; }
}
function setName(n) {
  try { localStorage.setItem(KEY, n); } catch { /* private browsing: kept for this visit only */ }
  memory = n;
  for (const f of listeners) f(n);
}
let memory = null;   // when the browser won't keep it
const listeners = new Set();
export const onName = f => listeners.add(f);
export const currentName = () => getName() || memory;

let box = null;
function build() {
  box = document.createElement('dialog');
  box.className = 'box name-box';
  box.id = 'name-box';
  box.setAttribute('aria-labelledby', 'name-title');
  box.innerHTML = `
    <form method="dialog" novalidate>
      <h2 id="name-title">Choose a display name</h2>
      <p class="fr-help" id="name-help">Other players see it beside your games. It’s kept in this browser, and you can change it any time from the top right.</p>
      <label class="name-field">Name <input id="name-input" maxlength="40" autocomplete="nickname" spellcheck="false" autocapitalize="words" enterkeyhint="done"></label>
      <p id="name-error" class="acc-error" role="alert"></p>
      <div class="row">
        <button type="button" id="name-cancel">Cancel</button>
        <button type="submit" value="ok" id="name-ok" class="primary">Save</button>
      </div>
    </form>`;
  document.body.append(box);
}

// Opens the box. required: on your first visit (no Cancel, and Escape doesn't close it). Resolves
// with the name, or null if cancelled.
export function askName({ required = false } = {}) {
  if (!box) build();
  const input = box.querySelector('#name-input'), error = box.querySelector('#name-error');
  box.querySelector('#name-title').textContent = required ? 'Choose a display name' : 'Change your name';
  box.querySelector('#name-cancel').hidden = required;
  box.querySelector('#name-ok').textContent = required ? 'Continue' : 'Save';
  input.value = currentName() || '';
  error.textContent = '';
  input.oninput = () => { error.textContent = ''; };
  return new Promise(resolve => {
    const form = box.querySelector('form');
    box.querySelector('#name-cancel').onclick = () => box.close('cancel');
    let saved = null;
    const submit = e => {
      const problem = nameProblem(input.value);
      if (problem) { e.preventDefault(); error.textContent = problem; input.focus(); return; }
      // Kept straight away: the box's close event comes a moment later, and a reload in between lost it
      saved = tidy(input.value);
      setName(saved);
    };
    const cancel = e => { if (required) e.preventDefault(); };
    form.addEventListener('submit', submit);
    box.addEventListener('cancel', cancel);
    box.addEventListener('close', () => {
      form.removeEventListener('submit', submit);
      box.removeEventListener('cancel', cancel);
      resolve(saved);
    }, { once: true });
    box.returnValue = '';
    box.showModal();
    input.focus();
  });
}

// The name to play under: yours, or (first time) asked for first. Null only if the box was cancelled.
export async function ensureName() {
  return currentName() || askName({ required: true });
}

// The chip at the top right: your name, which opens the box to change it
export function nameChip(el) {
  const show = () => { const n = currentName(); el.textContent = n || 'Choose a name'; el.title = n ? 'Change your name' : ''; el.hidden = false; };
  el.onclick = () => askName({ required: !currentName() });
  onName(show);
  show();
}
