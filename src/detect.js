// Date-string format detector. Pure functions, no DOM: runs in browsers and Node.
//
// detect(input, {dateOrder}) splits a date string into "pieces": each piece is
// either a literal or a semantic field (year4, monthAbbr, hour24, tzOffset, ...).
// Target renderers (targets.js) turn pieces into language-specific format strings.

export const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july',
  'august', 'september', 'october', 'november', 'december'];
export const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

const TZ_NAMES = new Set(['UTC', 'GMT', 'UT', 'EST', 'EDT', 'CST', 'CDT', 'MST', 'MDT', 'PST', 'PDT',
  'AKST', 'AKDT', 'HST', 'CET', 'CEST', 'EET', 'EEST', 'WET', 'WEST', 'BST', 'IST', 'JST', 'KST',
  'HKT', 'SGT', 'AEST', 'AEDT', 'ACST', 'ACDT', 'AWST', 'NZST', 'NZDT', 'MSK', 'SAST', 'PHT', 'WIB']);

const ORDINALS = new Set(['st', 'nd', 'rd', 'th']);

export function lex(s) {
  const re = /\d+|[A-Za-z]+|\s+|./gu;
  const out = [];
  let m;
  while ((m = re.exec(s))) {
    const t = m[0];
    const kind = /^\d/.test(t) ? 'num' : /^[A-Za-z]/.test(t) ? 'alpha' : /^\s/.test(t) ? 'space' : 'punct';
    out.push({ kind, text: t, index: m.index });
  }
  return out;
}

function caseOf(text) {
  if (text === text.toUpperCase()) return 'upper';
  if (text === text.toLowerCase()) return 'lower';
  return 'title';
}

function monthIndex(word) {
  const w = word.toLowerCase();
  if (w.length < 3) return -1;
  for (let i = 0; i < 12; i++) {
    if (MONTHS[i] === w) return { index: i, full: true };
    if (MONTHS[i].slice(0, 3) === w) return { index: i, full: false };
  }
  if (w === 'sept') return { index: 8, full: false, nonstandard: true };
  return -1;
}

function weekdayIndex(word) {
  const w = word.toLowerCase();
  if (w.length < 3) return -1;
  for (let i = 0; i < 7; i++) {
    if (WEEKDAYS[i] === w) return { index: i, full: true };
    if (WEEKDAYS[i].slice(0, 3) === w) return { index: i, full: false };
  }
  return -1;
}

const num = (p) => parseInt(p.text, 10);

/**
 * @param {string} input
 * @param {{dateOrder?: 'auto'|'MDY'|'DMY'}} [opts]
 */
export function detect(input, opts = {}) {
  const dateOrder = opts.dateOrder || 'auto';
  const warnings = [];
  const raw = input;
  const s = input.trim();
  if (s !== raw) warnings.push('Leading/trailing whitespace was ignored.');
  if (!s) return { kind: 'empty', pieces: [], warnings: [], ambiguity: null };

  // --- Unix timestamps -----------------------------------------------------
  const epoch = s.match(/^(-?\d+)(?:\.(\d+))?$/);
  if (epoch && epoch[1].replace('-', '').length >= 9) {
    const n = epoch[1].replace('-', '').length;
    const unit = n <= 11 ? 's' : n <= 14 ? 'ms' : n <= 17 ? 'us' : 'ns';
    const result = {
      kind: 'epoch', unit, fraction: epoch[2] ? epoch[2].length : 0, text: s, warnings,
      pieces: [{ type: 'epoch', unit, text: s }], ambiguity: null,
    };
    const ms = Number(epoch[1]) * { s: 1000, ms: 1, us: 1e-3, ns: 1e-6 }[unit];
    const d = new Date(ms);
    if (!isNaN(d)) result.interpretation = d.toISOString().replace('.000Z', 'Z');
    return result;
  }

  const toks = lex(s);
  const assigned = new Array(toks.length).fill(null); // token index -> array of pieces
  const set = (i, ...pieces) => { assigned[i] = pieces; };
  const free = (i) => i >= 0 && i < toks.length && assigned[i] === null;
  const isNum = (i, len) => free(i) && toks[i].kind === 'num' && (len === undefined || (Array.isArray(len) ? len.includes(toks[i].text.length) : toks[i].text.length === len));
  const isPunct = (i, chars) => free(i) && toks[i].kind === 'punct' && chars.includes(toks[i].text);
  const isAmPm = (i) => free(i) && toks[i].kind === 'alpha' && /^(am|pm)$/i.test(toks[i].text);

  let timeStart = -1;
  let timeEnd = -1; // index of last token belonging to the time group
  let hasAmPm = false;
  const hourPieces = [];

  const markAmPm = (j) => {
    let k = j;
    if (free(k) && toks[k].kind === 'space' && isAmPm(k + 1)) k++;
    if (isAmPm(k)) {
      set(k, { type: 'ampm', text: toks[k].text, case: caseOf(toks[k].text) });
      hasAmPm = true;
      return k;
    }
    return -1;
  };

  // --- 1. hh:mm[:ss[.fff]] --------------------------------------------------
  for (let i = 0; i < toks.length && timeStart < 0; i++) {
    if (isNum(i, [1, 2]) && isPunct(i + 1, ':') && isNum(i + 2, 2)) {
      const hour = { type: 'hour24', text: toks[i].text, pad: toks[i].text.length === 2 };
      hourPieces.push(hour);
      set(i, hour);
      set(i + 2, { type: 'minute', text: toks[i + 2].text, pad: true });
      let j = i + 3;
      if (isPunct(j, ':') && isNum(j + 1, 2)) {
        set(j + 1, { type: 'second', text: toks[j + 1].text, pad: true });
        j += 2;
        if (isPunct(j, '.,') && isNum(j + 1)) {
          set(j, { type: 'fraction', sep: toks[j].text, digits: toks[j + 1].text.length, text: toks[j].text + toks[j + 1].text });
          set(j + 1);
          j += 2;
        }
      }
      timeStart = i;
      timeEnd = j - 1;
      const ap = markAmPm(j);
      if (ap >= 0) timeEnd = ap;
    }
  }

  // --- 2. compact forms: YYYYMMDD, YYYYMMDDHHMMSS, ...THHMMSS ---------------
  let compactDate = false;
  for (let i = 0; i < toks.length; i++) {
    if (!isNum(i)) continue;
    const t = toks[i].text;
    const plausibleYmd = (x) => /^(1[6-9]|2\d)\d\d(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])/.test(x);
    if ((t.length === 8 || t.length === 12 || t.length === 14) && plausibleYmd(t)) {
      const pieces = [
        { type: 'year4', text: t.slice(0, 4) },
        { type: 'month', text: t.slice(4, 6), pad: true },
        { type: 'day', text: t.slice(6, 8), pad: true },
      ];
      if (t.length >= 12 && timeStart < 0) {
        const hour = { type: 'hour24', text: t.slice(8, 10), pad: true };
        hourPieces.push(hour);
        pieces.push(hour, { type: 'minute', text: t.slice(10, 12), pad: true });
        if (t.length === 14) pieces.push({ type: 'second', text: t.slice(12, 14), pad: true });
        timeStart = i; timeEnd = i;
      } else if (t.length !== 8) continue;
      set(i, ...pieces);
      compactDate = true;
    }
  }
  if (timeStart < 0) {
    for (let i = 1; i < toks.length; i++) {
      if (free(i - 1) && toks[i - 1].text === 'T' && isNum(i, [4, 6]) && /^([01]\d|2[0-3])[0-5]\d([0-5]\d)?$/.test(toks[i].text)) {
        const t = toks[i].text;
        const hour = { type: 'hour24', text: t.slice(0, 2), pad: true };
        hourPieces.push(hour);
        const pieces = [hour, { type: 'minute', text: t.slice(2, 4), pad: true }];
        if (t.length === 6) pieces.push({ type: 'second', text: t.slice(4, 6), pad: true });
        set(i, ...pieces);
        set(i - 1, { type: 'literal', text: 'T' });
        let j = i + 1;
        if (t.length === 6 && isPunct(j, '.,') && isNum(j + 1)) {
          set(j, { type: 'fraction', sep: toks[j].text, digits: toks[j + 1].text.length, text: toks[j].text + toks[j + 1].text });
          set(j + 1);
          j += 2;
        }
        timeStart = i; timeEnd = j - 1;
        break;
      }
    }
  }

  // --- 3. "8 PM" / "8pm" (hour without minutes) ------------------------------
  if (timeStart < 0) {
    for (let i = 0; i < toks.length; i++) {
      if (isNum(i, [1, 2]) && num(toks[i]) <= 12) {
        const j = free(i + 1) && toks[i + 1].kind === 'space' ? i + 2 : i + 1;
        if (isAmPm(j)) {
          const hour = { type: 'hour24', text: toks[i].text, pad: toks[i].text.length === 2 };
          hourPieces.push(hour);
          set(i, hour);
          markAmPm(i + 1);
          timeStart = i; timeEnd = j;
          break;
        }
      }
    }
  }
  if (hasAmPm) for (const h of hourPieces) h.type = 'hour12';

  // --- 4. time zones ----------------------------------------------------------
  let hasTz = false;
  if (timeStart >= 0) {
    for (let i = timeStart + 1; i < toks.length; i++) {
      if (!free(i)) continue;
      const t = toks[i];
      if (t.kind === 'alpha' && /^z$/i.test(t.text) && i === timeEnd + 1) {
        set(i, { type: 'tzZ', text: t.text });
        hasTz = true;
      } else if (t.kind === 'alpha' && TZ_NAMES.has(t.text)) {
        set(i, { type: 'tzName', text: t.text });
        hasTz = true;
      } else if (t.kind === 'punct' && (t.text === '+' || t.text === '-' || t.text === '−')) {
        // An offset follows the time, possibly after a space or a zone name ("GMT+0100").
        const prev = toks[i - 1];
        const prevOk = i - 1 === timeEnd || (prev && (prev.kind === 'space' || (assigned[i - 1] && assigned[i - 1][0] && assigned[i - 1][0].type === 'tzName')));
        if (!prevOk) continue;
        if (isNum(i + 1, 4) && num(toks[i + 1]) <= 1459) {
          set(i, { type: 'tzOffset', style: 'hhmm', text: t.text + toks[i + 1].text });
          set(i + 1);
          hasTz = true;
        } else if (isNum(i + 1, 2) && isPunct(i + 2, ':') && isNum(i + 3, 2)) {
          set(i, { type: 'tzOffset', style: 'hh:mm', text: t.text + toks[i + 1].text + ':' + toks[i + 3].text });
          set(i + 1); set(i + 2); set(i + 3);
          hasTz = true;
        } else if (isNum(i + 1, [1, 2]) && num(toks[i + 1]) <= 14 && !(isPunct(i + 2, '-/.'))) {
          set(i, { type: 'tzOffset', style: 'hh', text: t.text + toks[i + 1].text });
          set(i + 1);
          hasTz = true;
        }
      }
    }
  }

  // --- 5. words: months, weekdays, ordinals, 'T' -----------------------------
  let monthTok = -1;
  const ordinalDay = new Set();
  for (let i = 0; i < toks.length; i++) {
    if (!free(i) || toks[i].kind !== 'alpha') continue;
    const t = toks[i].text;
    const m = monthIndex(t);
    if (m !== -1 && monthTok < 0) {
      set(i, { type: m.full ? 'monthFull' : 'monthAbbr', text: t, case: caseOf(t), value: m.index + 1 });
      if (m.nonstandard) warnings.push('"' + t + '" is not a standard month abbreviation; most parsers only accept "Sep".');
      monthTok = i;
      continue;
    }
    const w = weekdayIndex(t);
    if (w !== -1) {
      set(i, { type: w.full ? 'weekdayFull' : 'weekdayAbbr', text: t, case: caseOf(t) });
      continue;
    }
    if (ORDINALS.has(t.toLowerCase()) && isNum(i - 1, [1, 2])) {
      ordinalDay.add(i - 1);
      set(i, { type: 'ordinal', text: t, case: caseOf(t) });
      continue;
    }
    if (t === 'T' || t === 't') {
      set(i, { type: 'literal', text: t });
      continue;
    }
    if (TZ_NAMES.has(t)) {
      set(i, { type: 'tzName', text: t });
      hasTz = true;
      continue;
    }
    if (!/^(at|on|of|the|h)$/i.test(t)) warnings.push('Unrecognised word "' + t + '" is treated as literal text.');
  }

  // --- 6. remaining numbers are date components ------------------------------
  const nums = [];
  for (let i = 0; i < toks.length; i++) if (isNum(i)) nums.push(i);
  let ambiguity = null;
  const values = {};

  const put = (i, type, extra = {}) => {
    const text = toks[i].text;
    const piece = { type, text, ...extra };
    if (type === 'month' || type === 'day') piece.pad = text.length >= 2;
    if (type === 'doy') piece.pad = text.length >= 3;
    if (type === 'day' && ordinalDay.has(i)) piece.ordinal = true;
    // Space-padded day ("Oct  5"): two spaces before a single digit.
    if (type === 'day' && text.length === 1 && i > 0 && free(i - 1) && toks[i - 1].kind === 'space' && toks[i - 1].text === '  ') {
      piece.spacePad = true;
      set(i - 1, { type: 'literal', text: ' ' });
    }
    set(i, piece);
  };

  const yearType = (i) => (toks[i].text.length === 2 ? 'year2' : 'year4');
  const isYearish = (i) => toks[i].text.length === 4 || toks[i].text.length > 2 || num(toks[i]) > 31;

  if (monthTok >= 0) {
    let dayIdx = -1;
    const ord = nums.find((i) => ordinalDay.has(i));
    if (ord !== undefined) dayIdx = ord;
    const rest = [];
    for (const i of nums) {
      if (i === dayIdx) continue;
      if (toks[i].text.length === 4 || num(toks[i]) > 31) put(i, 'year4');
      else rest.push(i);
    }
    if (dayIdx < 0 && rest.length) {
      // the day is the number nearest the month name
      rest.sort((a, b) => Math.abs(a - monthTok) - Math.abs(b - monthTok));
      dayIdx = rest.shift();
    }
    if (dayIdx >= 0) put(dayIdx, 'day');
    const haveYear = assigned.some((a) => a && a.some((p) => p.type === 'year4'));
    for (const i of rest) {
      if (!haveYear && toks[i].text.length === 2) put(i, 'year2');
      else warnings.push('Could not identify the number "' + toks[i].text + '"; treated as literal text.');
    }
  } else if (!compactDate) {
    const [a, b, c] = nums;
    const pickOrder = (x, y) => {
      // returns 'MD' or 'DM' for two numbers that are month and day in some order
      const vx = num(toks[x]), vy = num(toks[y]);
      if (vx > 12 && vy <= 12) return 'DM';
      if (vy > 12 && vx <= 12) return 'MD';
      ambiguity = { field: 'dateOrder', options: ['MDY', 'DMY'] };
      if (dateOrder === 'DMY') return 'DM';
      if (dateOrder === 'MDY') return 'MD';
      return 'MD';
    };
    if (nums.length >= 3) {
      if (isYearish(a)) {
        put(a, yearType(a));
        const o = num(toks[b]) > 12 && num(toks[c]) <= 12 ? 'DM' : 'MD';
        if (o === 'DM') warnings.push('Interpreted as year-day-month because ' + toks[b].text + ' cannot be a month.');
        put(b, o === 'MD' ? 'month' : 'day');
        put(c, o === 'MD' ? 'day' : 'month');
      } else {
        const o = pickOrder(a, b);
        put(a, o === 'MD' ? 'month' : 'day');
        put(b, o === 'MD' ? 'day' : 'month');
        put(c, yearType(c));
      }
      for (const i of nums.slice(3)) warnings.push('Extra number "' + toks[i].text + '" treated as literal text.');
    } else if (nums.length === 2) {
      if (toks[a].text.length === 4) {
        put(a, 'year4');
        put(b, toks[b].text.length === 3 ? 'doy' : 'month');
      } else if (toks[b].text.length === 4) {
        put(a, 'month');
        put(b, 'year4');
      } else {
        const o = pickOrder(a, b);
        put(a, o === 'MD' ? 'month' : 'day');
        put(b, o === 'MD' ? 'day' : 'month');
      }
    } else if (nums.length === 1) {
      if (toks[a].text.length === 4) put(a, 'year4');
      else warnings.push('Could not identify the number "' + toks[a].text + '"; treated as literal text.');
    }
  } else {
    for (const i of nums) warnings.push('Extra number "' + toks[i].text + '" treated as literal text.');
  }

  // --- 7. assemble pieces -----------------------------------------------------
  const pieces = [];
  const pushLit = (text) => {
    const last = pieces[pieces.length - 1];
    if (last && last.type === 'literal') last.text += text;
    else pieces.push({ type: 'literal', text });
  };
  for (let i = 0; i < toks.length; i++) {
    const a = assigned[i];
    if (a === null) { pushLit(toks[i].text); continue; }
    for (const p of a) {
      if (p.type === 'literal') pushLit(p.text);
      else pieces.push(p);
    }
  }

  // --- 8. interpretation + sanity checks -------------------------------------
  for (const p of pieces) {
    switch (p.type) {
      case 'year4': values.year = num(p); break;
      case 'year2': values.year = 2000 + num(p) - (num(p) >= 69 ? 100 : 0); break;
      case 'month': values.month = num(p); break;
      case 'monthAbbr': case 'monthFull': values.month = p.value; break;
      case 'day': values.day = num(p); break;
      case 'doy': values.doy = num(p); break;
      case 'hour24': case 'hour12': values.hour = num(p); break;
      case 'minute': values.minute = num(p); break;
      case 'second': values.second = num(p); break;
      case 'fraction': values.fraction = p.text.slice(1); break;
      case 'ampm': values.pm = /^p/i.test(p.text); break;
      case 'tzOffset': values.offset = p.text.replace('−', '-'); break;
      case 'tzZ': values.offset = 'Z'; break;
      case 'tzName': values.zone = p.text; break;
    }
  }
  if (values.month !== undefined && (values.month < 1 || values.month > 12)) warnings.push('Month ' + values.month + ' is out of range.');
  if (values.day !== undefined && (values.day < 1 || values.day > 31)) warnings.push('Day ' + values.day + ' is out of range.');
  if (values.hour !== undefined && values.hour > (hasAmPm ? 12 : 23)) warnings.push('Hour ' + values.hour + ' is out of range.');
  if (values.minute !== undefined && values.minute > 59) warnings.push('Minute ' + values.minute + ' is out of range.');
  if (values.second !== undefined && values.second > 60) warnings.push('Second ' + values.second + ' is out of range.');
  if (pieces.every((p) => p.type === 'literal')) warnings.push('No date or time fields were recognised.');

  return { kind: 'pattern', pieces, warnings, ambiguity, values, interpretation: interpret(values) };
}

function pad(n, w = 2) { return String(n).padStart(w, '0'); }

export function interpret(v) {
  let out = '';
  if (v.year !== undefined) out += pad(v.year, 4);
  if (v.month !== undefined) out += (out ? '-' : '????-') + pad(v.month);
  if (v.day !== undefined) out += (out ? '' : '????-??') + '-' + pad(v.day);
  if (v.doy !== undefined) out += '-' + pad(v.doy, 3);
  if (v.hour !== undefined) {
    let h = v.hour;
    if (v.pm !== undefined) h = (h % 12) + (v.pm ? 12 : 0);
    out += (out ? 'T' : '') + pad(h) + ':' + pad(v.minute ?? 0);
    if (v.second !== undefined) out += ':' + pad(v.second);
    if (v.fraction) out += '.' + v.fraction;
  }
  if (v.offset) {
    const o = v.offset;
    out += o === 'Z' ? 'Z' : o.length === 5 ? o.slice(0, 3) + ':' + o.slice(3) : o.length === 3 ? o + ':00' : o;
  }
  if (v.zone) out += ' (' + v.zone + ')';
  return out;
}
