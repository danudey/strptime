import { detect } from './src/detect.js';
import { TARGETS, renderTarget, describe } from './src/targets.js';

const EXAMPLES = [
  'Thu, 25 Oct 2018 20:25:39 -0000',
  '2018-10-25T20:25:39.123456Z',
  '10/25/2018 8:05 PM',
  '25.10.2018 20:25',
  'Thursday, October 25th, 2018',
  'Thu Oct 25 20:25:39 UTC 2018',
  '20181025T202539Z',
  '1540499139',
];

const $ = (id) => document.getElementById(id);
const input = $('input');
const targetSel = $('target');
let dateOrder = 'auto';

// --- target selector ------------------------------------------------------
const groups = new Map();
for (const t of TARGETS) {
  if (!groups.has(t.group)) {
    const og = document.createElement('optgroup');
    og.label = t.group;
    groups.set(t.group, og);
    targetSel.append(og);
  }
  groups.get(t.group).append(new Option(t.name, t.id));
}

// --- state from URL / localStorage -----------------------------------------
const params = new URLSearchParams(location.hash.slice(1));
targetSel.value = params.get('t') || localStorage.getItem('target') || 'python';
if (!targetSel.value) targetSel.value = 'python';
if (params.get('order')) dateOrder = params.get('order');
if (params.get('all')) $('allDetails').open = true;
input.value = params.get('s') ?? EXAMPLES[0];

for (const ex of EXAMPLES) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = ex;
  b.addEventListener('click', () => { input.value = ex; dateOrder = 'auto'; update(); input.focus(); });
  $('examples').append(b);
}

input.addEventListener('input', () => { dateOrder = 'auto'; update(); });
targetSel.addEventListener('change', () => { localStorage.setItem('target', targetSel.value); update(); });
for (const r of document.querySelectorAll('input[name=order]')) {
  r.addEventListener('change', () => { dateOrder = r.value; update(); });
}
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('button.copy');
  if (!btn) return;
  const text = btn.dataset.text ?? $(btn.dataset.copy).textContent;
  try {
    await navigator.clipboard.writeText(text);
    const old = btn.textContent;
    btn.textContent = 'Copied';
    btn.classList.add('ok');
    setTimeout(() => { btn.textContent = old; btn.classList.remove('ok'); }, 1200);
  } catch { /* clipboard unavailable (e.g. file://) */ }
});

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('data-')) e.setAttribute(k, v);
    else e[k] = v;
  }
  e.append(...children);
  return e;
}

function update() {
  const s = input.value;
  const result = detect(s, { dateOrder });
  const empty = result.kind === 'empty';
  $('detected').hidden = empty;
  $('output').hidden = empty;
  $('allWrap').hidden = empty;

  const p = new URLSearchParams();
  if (s) p.set('s', s);
  p.set('t', targetSel.value);
  if (dateOrder !== 'auto') p.set('order', dateOrder);
  history.replaceState(null, '', '#' + p.toString());
  if (empty) return;

  // detected pieces
  const piecesEl = $('pieces');
  piecesEl.replaceChildren();
  for (const piece of result.pieces) {
    const lit = piece.type === 'literal';
    piecesEl.append(el('span', { class: 'piece ' + (lit ? 'lit' : 'field f-' + piece.type), title: describe(piece) },
      el('span', { class: 'ptext' }, piece.text.replace(/ /g, ' ')),
      el('span', { class: 'plabel' }, lit ? '' : describe(piece))));
  }
  $('interp').textContent = result.interpretation || '(nothing)';
  $('order').hidden = !result.ambiguity;
  if (result.ambiguity) {
    const v = dateOrder === 'auto' ? 'MDY' : dateOrder;
    for (const r of document.querySelectorAll('input[name=order]')) r.checked = r.value === v;
  }
  $('warnings').replaceChildren(...result.warnings.map((w) => el('li', {}, w)));

  // selected target
  const target = TARGETS.find((t) => t.id === targetSel.value) || TARGETS[0];
  const out = renderTarget(target, result, s);
  $('formatWrap').hidden = out.format == null;
  $('format').textContent = out.format ?? '';
  $('notes').replaceChildren(...out.notes.map((n) => el('li', {}, n)));
  const sc = $('shortcuts');
  sc.replaceChildren();
  $('hint').hidden = result.kind !== 'epoch';
  if (result.kind === 'epoch') {
    $('hint').textContent = 'This looks like a Unix timestamp in ' + { s: 'seconds', ms: 'milliseconds', us: 'microseconds', ns: 'nanoseconds' }[result.unit] + '. Convert it directly instead of using a format string (s holds the input string):';
  }
  if (out.shortcuts.length) {
    sc.append(el('h3', {}, out.format == null ? 'Use' : 'Built-in alternatives'));
    for (const x of out.shortcuts) {
      sc.append(el('div', { class: 'shortcut' },
        el('div', { class: 'sname' }, x.name),
        el('div', { class: 'snippet-wrap' }, el('pre', { class: 'snippet' }, x.code), el('button', { class: 'copy', type: 'button', 'data-text': x.code }, 'Copy'))));
    }
  }
  $('snippetWrap').hidden = !out.snippet;
  $('snippet').textContent = out.snippet;

  // all targets
  const tbody = $('all').tBodies[0];
  tbody.replaceChildren();
  for (const t of TARGETS) {
    const o = renderTarget(t, result, s);
    const text = o.format ?? (o.shortcuts[0] ? o.shortcuts[0].code : '');
    if (o.epoch) continue;
    const row = el('tr', { class: t.id === target.id ? 'sel' : '' },
      el('th', {}, t.name),
      el('td', {}, el('code', {}, text), o.notes.length ? el('span', { class: 'badge', title: o.notes.join('\n') }, '!') : ''),
      el('td', {}, el('button', { class: 'copy', type: 'button', 'data-text': text }, 'Copy')));
    row.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      targetSel.value = t.id;
      localStorage.setItem('target', t.id);
      update();
      $('output').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    tbody.append(row);
  }
  $('allWrap').hidden = result.kind === 'epoch';
}

update();
