// Target renderers: turn detected pieces into a parse format for each language/library.
//
// Each target: { id, name, group, tok(piece, ctx) -> string | {s?, note?, truncate?} | null,
//   lit(text) -> escaped literal, snippet(fmt, info) -> example code,
//   shortcuts(sig, info, fmt, pieces) -> [{name, code}], epoch(info) -> {code, note} }
//
// tok() returning null means "unsupported": the original text is emitted as a literal
// and a note is attached.

const q = (s) => JSON.stringify(s); // double-quoted string literal for C-like languages
const sq = (s) => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"; // PHP/Ruby single-quoted
const sqlq = (s) => "'" + s.replace(/'/g, "''") + "'";

// Quote runs of characters matched by "special" using '...' (Unicode LDML style).
function ldmlLit(text, special = /[A-Za-z]/) {
  let out = '';
  let buf = '';
  const flush = () => { if (buf) { out += "'" + buf + "'"; buf = ''; } };
  for (const ch of text) {
    if (ch === "'") { flush(); out += "''"; }
    else if (special.test(ch)) buf += ch;
    else { flush(); out += ch; }
  }
  flush();
  return out;
}

const repeat = (c, n) => c.repeat(n);

// ---------------------------------------------------------------------------
// strftime family
// ---------------------------------------------------------------------------
const STRF = {
  year4: '%Y', year2: '%y', month: '%m', monthAbbr: '%b', monthFull: '%B', day: '%d', doy: '%j',
  weekdayAbbr: '%a', weekdayFull: '%A', hour24: '%H', hour12: '%I', minute: '%M', second: '%S',
  ampm: '%p', tzOffset: '%z', tzZ: '%z', tzName: '%Z',
};
const strfLit = (t) => t.replace(/%/g, '%%');
const noOrdinal = (lang) => (p) => ({ s: p.text, note: lang + ' has no ordinal-suffix directive; the literal "' + p.text + '" only matches days with the same suffix. Strip suffixes before parsing (regex: (\\d)(st|nd|rd|th) -> $1).' });

function strfTok(overrides = {}) {
  return (p, ctx) => {
    if (p.type in overrides) {
      const o = overrides[p.type];
      return typeof o === 'function' ? o(p, ctx) : o;
    }
    return STRF[p.type] ?? null;
  };
}

function nativeType(info, kinds) {
  if (info.hasOffset && kinds.offset) return kinds.offset;
  if (info.hasDate && info.hasTime) return kinds.datetime;
  if (info.hasDate) return kinds.date ?? kinds.datetime;
  if (info.hasTime) return kinds.time ?? kinds.datetime;
  return kinds.datetime;
}

const python = {
  id: 'python', name: 'Python (datetime.strptime)', group: 'strftime family',
  tok: strfTok({
    fraction: (p) => ({ s: strfLit(p.sep) + '%f', note: p.digits > 6 ? 'Python\'s %f accepts at most 6 digits; this value has ' + p.digits + '. Trim the extra digits first, or use pandas.to_datetime(s, format=...) which accepts up to 9.' : null }),
    tzOffset: (p) => (p.style === 'hh' ? { s: '%z', note: 'Python\'s %z requires minutes (+HHMM or +HH:MM); a bare "' + p.text + '" will not parse. Append "00" first.' } : '%z'),
    tzName: () => ({ s: '%Z', note: 'Python\'s %Z only accepts UTC, GMT and your local zone names, and it does not attach a tzinfo. The result is naive.' }),
    ordinal: noOrdinal('Python'),
  }),
  lit: strfLit,
  snippet: (fmt, info) => 'from datetime import datetime\n\ndt = datetime.strptime(' + q(info.input) + ', ' + q(fmt) + ')',
  shortcuts: (sig, info) => {
    const out = [];
    if (isIsoSig(sig)) out.push({ name: 'datetime.fromisoformat (Python 3.11+)', code: 'datetime.fromisoformat(' + q(info.input) + ')' });
    if (isRfc2822Sig(sig)) out.push({ name: 'email.utils (RFC 2822)', code: 'from email.utils import parsedate_to_datetime\nparsedate_to_datetime(' + q(info.input) + ')' });
    return out;
  },
  epoch: (info) => ({ code: 'from datetime import datetime, timezone\n\ndt = datetime.fromtimestamp(float(s)' + epochDiv(info) + ', tz=timezone.utc)' }),
};

const pandas = {
  ...python, id: 'pandas', name: 'pandas (to_datetime)',
  tok: strfTok({
    fraction: (p) => ({ s: strfLit(p.sep) + '%f', note: p.digits > 9 ? 'pandas %f accepts at most 9 digits.' : null }),
    tzName: () => ({ s: '%Z', note: 'pandas %Z accepts zone names that pytz/zoneinfo knows (UTC, GMT, ...); abbreviations like PST are rejected.' }),
    ordinal: noOrdinal('pandas'),
  }),
  snippet: (fmt, info) => 'import pandas as pd\n\nts = pd.to_datetime(' + q(info.input) + ', format=' + q(fmt) + ')\n# for a column: df["col"] = pd.to_datetime(df["col"], format=' + q(fmt) + ')',
  shortcuts: (sig, info) => (isIsoSig(sig) ? [{ name: 'ISO 8601 fast path', code: 'pd.to_datetime(' + q(info.input) + ', format="ISO8601")' }] : []),
  epoch: (info) => ({ code: 'import pandas as pd\n\nts = pd.to_datetime(int(s), unit=' + q(info.unit) + ', utc=True)' }),
};

const c = {
  id: 'c', name: 'C / POSIX (strptime)', group: 'strftime family',
  tok: strfTok({
    fraction: () => ({ truncate: true, note: 'strptime has no fractional-seconds directive. The format stops before the fraction: strptime returns a pointer to the unparsed rest (".123..."), which you can read with strtol/strtod.' }),
    tzOffset: () => ({ s: '%z', note: '%z is a glibc/BSD extension (not POSIX). It fills tm_gmtoff; mktime() ignores it, so use timegm() and subtract tm_gmtoff yourself.' }),
    tzZ: () => ({ s: '%z', note: 'glibc\'s %z accepts "Z". It fills tm_gmtoff; use timegm() and subtract tm_gmtoff.' }),
    tzName: () => ({ s: '%Z', note: 'glibc skips the zone name for %Z but does not interpret it.' }),
    ordinal: noOrdinal('strptime'),
  }),
  lit: strfLit,
  snippet: (fmt, info) => '#define _XOPEN_SOURCE 700\n#include <time.h>\n\nstruct tm tm = {0};\nconst char *rest = strptime(' + q(info.input) + ', ' + q(fmt) + ', &tm);\nif (rest == NULL) { /* parse failed */ }' + (info.hasTime && info.hasDate ? '\ntime_t t = timegm(&tm);' : ''),
  shortcuts: () => [],
  epoch: (info) => ({ code: '#include <stdlib.h>\n#include <time.h>\n\ntime_t t = (time_t)(strtoll(s, NULL, 10)' + epochDiv(info) + ');\nstruct tm tm;\ngmtime_r(&t, &tm);', note: 'glibc strptime also supports "%s" for epoch seconds.' }),
};

const cpp = {
  id: 'cpp', name: 'C++20 (std::chrono::parse)', group: 'strftime family',
  tok: strfTok({
    fraction: () => ({ s: '', note: 'std::chrono::parse reads fractional seconds as part of %S when the target duration is finer than seconds (e.g. sys_time<std::chrono::microseconds>).' }),
    tzOffset: (p) => (p.style === 'hh:mm' ? '%Ez' : '%z'),
    tzZ: () => ({ s: '%Ez', note: '%z/%Ez do not accept "Z"; replace a trailing "Z" with "+00:00" before parsing.' }),
    tzName: () => ({ s: '%Z', note: '%Z reads the abbreviation into a std::string; it does not change the parsed time.' }),
    ordinal: noOrdinal('std::chrono::parse'),
  }),
  lit: strfLit,
  snippet: (fmt, info) => {
    const fine = info.pieces.some((p) => p.type === 'fraction');
    const dur = fine ? 'std::chrono::microseconds' : 'std::chrono::seconds';
    const type = info.hasDate && info.hasTime ? 'std::chrono::sys_time<' + dur + '>' : info.hasDate ? 'std::chrono::year_month_day' : dur;
    return '#include <chrono>\n#include <sstream>\n\nstd::istringstream in{' + q(info.input) + '};\n' + type + ' tp;\nin >> std::chrono::parse(' + q(fmt) + ', tp);\nif (in.fail()) { /* parse failed */ }';
  },
  shortcuts: () => [],
  epoch: (info) => ({ code: 'auto tp = std::chrono::sys_seconds{std::chrono::seconds{std::stoll(s)' + epochDiv(info) + '}};' }),
};

const ruby = {
  id: 'ruby', name: 'Ruby (Time.strptime)', group: 'strftime family',
  tok: strfTok({
    fraction: (p) => strfLit(p.sep) + (p.digits === 3 ? '%L' : '%N'),
    ordinal: noOrdinal('Ruby'),
  }),
  lit: strfLit,
  snippet: (fmt, info) => "require 'time'\n\nt = Time.strptime(" + sq(info.input) + ', ' + sq(fmt) + ')',
  shortcuts: (sig, info) => {
    const out = [];
    if (isIsoSig(sig) && /T/.test(sig) && /07/.test(sig)) out.push({ name: 'Time.iso8601', code: "require 'time'\nTime.iso8601(" + sq(info.input) + ')' });
    if (isRfc2822Sig(sig)) out.push({ name: 'Time.rfc2822', code: "require 'time'\nTime.rfc2822(" + sq(info.input) + ')' });
    if (/^Mon, 02 Jan 2006 15:04:05 MST$/.test(sig) && / GMT$/.test(info.input)) out.push({ name: 'Time.httpdate', code: 'Time.httpdate(' + sq(info.input) + ')' });
    out.push({ name: 'Time.parse (heuristic)', code: 'Time.parse(' + sq(info.input) + ')' });
    return out;
  },
  epoch: (info) => ({ code: 'Time.at(s.to_r' + epochDiv(info) + ').utc' }),
};

const rustChrono = {
  id: 'rust-chrono', name: 'Rust (chrono)', group: 'strftime family',
  tok: strfTok({
    fraction: (p) => (p.sep === '.' ? ([3, 6, 9].includes(p.digits) ? '%.' + p.digits + 'f' : '%.f') : ([3, 6, 9].includes(p.digits) ? strfLit(p.sep) + '%' + p.digits + 'f' : { s: strfLit(p.sep) + '%9f', note: 'chrono only has fixed 3/6/9-digit fraction directives without a dot.' })),
    tzOffset: (p) => (p.style === 'hh:mm' ? '%:z' : p.style === 'hh' ? '%#z' : '%z'),
    tzZ: () => ({ s: '%#z', note: 'chrono\'s %#z accepts "Z"; for full RFC 3339 strings prefer DateTime::parse_from_rfc3339.' }),
    tzName: () => ({ s: '%Z', note: 'chrono skips the zone name for %Z while parsing; it is not interpreted, so parse into a NaiveDateTime.' }),
    ordinal: noOrdinal('chrono'),
  }),
  lit: strfLit,
  snippet: (fmt, info) => {
    if (info.hasOffset && info.hasDate && info.hasTime) return 'use chrono::DateTime;\n\nlet dt = DateTime::parse_from_str(' + q(info.input) + ', ' + q(fmt) + ')?;';
    const t = info.hasDate && info.hasTime ? 'NaiveDateTime' : info.hasDate ? 'NaiveDate' : 'NaiveTime';
    return 'use chrono::' + t + ';\n\nlet dt = ' + t + '::parse_from_str(' + q(info.input) + ', ' + q(fmt) + ')?;';
  },
  shortcuts: (sig, info) => {
    const out = [];
    if (isRfc3339Sig(sig)) out.push({ name: 'DateTime::parse_from_rfc3339', code: 'DateTime::parse_from_rfc3339(' + q(info.input) + ')?' });
    if (isRfc2822Sig(sig)) out.push({ name: 'DateTime::parse_from_rfc2822', code: 'DateTime::parse_from_rfc2822(' + q(info.input) + ')?' });
    return out;
  },
  epoch: (info) => ({ code: 'use chrono::DateTime;\n\nlet dt = DateTime::from_timestamp(s.parse::<i64>()?' + epochDiv(info) + ', 0).unwrap();', note: 'chrono\'s parse_from_str also accepts "%s" for epoch seconds.' }),
};

const r = {
  id: 'r', name: 'R (as.POSIXct / strptime)', group: 'strftime family',
  tok: strfTok({
    second: (p, ctx) => (ctx.pieces.some((x) => x.type === 'fraction') ? '%OS' : '%S'),
    fraction: () => ({ s: '', note: '%OS reads seconds including the fraction; set options(digits.secs = 6) to print them.' }),
    tzZ: () => ({ s: 'Z', note: 'R\'s %z does not accept "Z"; it is matched literally, so pass tz = "UTC".' }),
    tzName: () => ({ s: '%Z', note: 'R does not support %Z for input on most platforms; remove the zone name and pass tz= instead.' }),
    ordinal: noOrdinal('R'),
  }),
  lit: strfLit,
  snippet: (fmt, info) => 'x <- as.POSIXct(' + q(info.input) + ', format = ' + q(fmt) + ', tz = "UTC")',
  shortcuts: () => [],
  epoch: (info) => ({ code: 'x <- as.POSIXct(as.numeric(s)' + epochDiv(info) + ', origin = "1970-01-01", tz = "UTC")' }),
};

function phpLit(t) { return t.replace(/[A-Za-z\\?*!|+#;]/g, (ch) => '\\' + ch); }
const php = {
  id: 'php', name: 'PHP (DateTime::createFromFormat)', group: 'strftime family',
  tok: (p) => {
    switch (p.type) {
      case 'year4': return 'Y';
      case 'year2': return 'y';
      case 'month': return p.pad ? 'm' : 'n';
      case 'monthAbbr': return 'M';
      case 'monthFull': return 'F';
      case 'day': return p.pad ? 'd' : 'j';
      case 'ordinal': return 'S';
      case 'doy': return { s: 'z', note: 'PHP\'s "z" is zero-based (Jan 1 = 0) and must come after the year.' };
      case 'weekdayAbbr': return 'D';
      case 'weekdayFull': return 'l';
      case 'hour24': return p.pad ? 'H' : 'G';
      case 'hour12': return p.pad ? 'h' : 'g';
      case 'minute': return 'i';
      case 'second': return 's';
      case 'fraction': return p.digits > 6 ? { s: phpLit(p.sep) + 'u*', note: 'PHP keeps at most 6 fraction digits; "*" skips the rest.' } : phpLit(p.sep) + (p.digits === 3 ? 'v' : 'u');
      case 'ampm': return p.case === 'lower' ? 'a' : 'A';
      case 'tzOffset': return p.style === 'hh:mm' ? 'P' : 'O';
      case 'tzZ': return 'p';
      case 'tzName': return 'T';
    }
    return null;
  },
  lit: phpLit,
  snippet: (fmt, info) => '$dt = DateTimeImmutable::createFromFormat(' + sq(fmt) + ', ' + sq(info.input) + ');\nif ($dt === false) { /* parse failed */ }',
  shortcuts: (sig, info, fmt) => {
    const consts = { DATE_RFC2822: 'D, d M Y H:i:s O', DATE_ATOM: 'Y-m-d\\TH:i:sP', DATE_RFC3339_EXTENDED: 'Y-m-d\\TH:i:s.vP', DATE_COOKIE: 'l, d-M-Y H:i:s T', DATE_RFC7231: 'D, d M Y H:i:s \\G\\M\\T', DATE_RFC850: 'l, d-M-y H:i:s T', DATE_RFC1036: 'D, d M y H:i:s O' };
    const out = [];
    for (const [k, v] of Object.entries(consts)) if (v === fmt) out.push({ name: k, code: 'DateTimeImmutable::createFromFormat(' + k + ', ' + sq(info.input) + ')' });
    out.push({ name: 'new DateTimeImmutable (heuristic)', code: 'new DateTimeImmutable(' + sq(info.input) + ')' });
    return out;
  },
  epoch: (info) => ({ code: info.unit === 's' ? '$dt = DateTimeImmutable::createFromFormat(' + sq(info.fraction ? 'U.u' : 'U') + ', $s);' : '$dt = (new DateTimeImmutable())->setTimestamp(intdiv((int)$s, ' + epochDivisor(info) + '));' }),
};

// ---------------------------------------------------------------------------
// Unicode LDML patterns (java.time, ICU, date-fns, Luxon, ...)
// ---------------------------------------------------------------------------
function ldmlTok(variant = {}) {
  return (p, ctx) => {
    if (variant.over && p.type in variant.over) {
      const o = variant.over[p.type];
      return typeof o === 'function' ? o(p, ctx) : o;
    }
    switch (p.type) {
      case 'year4': return 'yyyy';
      case 'year2': return 'yy';
      case 'month': return p.pad ? 'MM' : 'M';
      case 'monthAbbr': return 'MMM';
      case 'monthFull': return 'MMMM';
      case 'day': return p.pad ? 'dd' : 'd';
      case 'doy': return 'DDD';
      case 'weekdayAbbr': return 'EEE';
      case 'weekdayFull': return 'EEEE';
      case 'hour24': return p.pad ? 'HH' : 'H';
      case 'hour12': return p.pad ? 'hh' : 'h';
      case 'minute': return 'mm';
      case 'second': return 'ss';
      case 'fraction': return p.sep + repeat('S', p.digits);
      case 'ampm': return 'a';
      case 'tzOffset': return p.style === 'hh:mm' ? 'xxx' : p.style === 'hh' ? 'x' : 'xx';
      case 'tzZ': return 'XXX';
      case 'tzName': return 'z';
    }
    return null;
  };
}
const javaSpecial = /[A-Za-z\[\]#{}]/;
function needsCaseInsensitive(pieces) {
  return pieces.some((p) => (/^(monthAbbr|monthFull|weekdayAbbr|weekdayFull)$/.test(p.type) && p.case !== 'title') || (p.type === 'ampm' && p.case === 'lower'));
}
const quotedOrdinal = (lib) => (p) => ({ s: "'" + p.text + "'", note: lib + ' has no ordinal-suffix pattern; the quoted literal only matches days with the same suffix.' });

const javaType = (info) => (info.hasZone ? 'ZonedDateTime' : nativeType(info, { offset: 'OffsetDateTime', datetime: 'LocalDateTime', date: 'LocalDate', time: 'LocalTime' }));
const java = {
  id: 'java', name: 'Java / Kotlin / Scala (java.time)', group: 'Unicode (LDML) patterns',
  tok: ldmlTok({
    over: {
      ordinal: quotedOrdinal('DateTimeFormatter'),
      day: (p) => (p.spacePad ? 'ppd' : p.pad ? 'dd' : 'd'),
    },
  }),
  lit: (t) => ldmlLit(t, javaSpecial),
  snippet: (fmt, info) => {
    const ci = needsCaseInsensitive(info.pieces);
    const head = 'import java.time.*;\nimport java.time.format.*;\nimport java.util.Locale;\n\n';
    const f = ci
      ? 'DateTimeFormatter f = new DateTimeFormatterBuilder()\n    .parseCaseInsensitive() // input has non-standard capitalisation\n    .appendPattern(' + q(fmt) + ')\n    .toFormatter(Locale.ENGLISH);\n'
      : 'DateTimeFormatter f = DateTimeFormatter.ofPattern(' + q(fmt) + ', Locale.ENGLISH);\n';
    return head + f + javaType(info) + ' t = ' + javaType(info) + '.parse(' + q(info.input) + ', f);';
  },
  shortcuts: (sig, info) => {
    const out = [];
    if (/^2006-01-02$/.test(sig)) out.push({ name: 'ISO_LOCAL_DATE', code: 'LocalDate.parse(' + q(info.input) + ')' });
    if (/^20060102$/.test(sig)) out.push({ name: 'BASIC_ISO_DATE', code: 'LocalDate.parse(' + q(info.input) + ', DateTimeFormatter.BASIC_ISO_DATE)' });
    if (/^2006-01-02T15:04(:05([.,]0+)?)?$/.test(sig)) out.push({ name: 'ISO_LOCAL_DATE_TIME', code: 'LocalDateTime.parse(' + q(info.input) + ')' });
    if (/^2006-01-02T15:04(:05([.,]0+)?)?(Z07:00|-07:00)$/.test(sig)) out.push({ name: 'ISO_OFFSET_DATE_TIME', code: 'OffsetDateTime.parse(' + q(info.input) + ')' });
    if (/^2006-01-02T15:04(:05([.,]0+)?)?Z07:00$/.test(sig)) out.push({ name: 'ISO_INSTANT', code: 'Instant.parse(' + q(info.input) + ')' });
    if (/^15:04(:05([.,]0+)?)?$/.test(sig)) out.push({ name: 'ISO_LOCAL_TIME', code: 'LocalTime.parse(' + q(info.input) + ')' });
    if (/^(Mon, )?(02|2) Jan 2006 15:04(:05)? (-0700|MST)$/.test(sig) && (!info.hasZone || / GMT$/.test(info.input))) out.push({ name: 'RFC_1123_DATE_TIME', code: 'OffsetDateTime.parse(' + q(info.input) + ', DateTimeFormatter.RFC_1123_DATE_TIME)' });
    return out;
  },
  epoch: (info) => ({ code: info.unit === 'ms' ? 'Instant t = Instant.ofEpochMilli(Long.parseLong(s));' : 'Instant t = Instant.ofEpochSecond(Long.parseLong(s)' + epochDiv(info) + ');' }),
};

const javaLegacy = {
  id: 'java-sdf', name: 'Java SimpleDateFormat (legacy / Android)', group: 'Unicode (LDML) patterns',
  tok: ldmlTok({
    over: {
      fraction: (p) => (p.digits === 3 ? p.sep + 'SSS' : { s: p.sep + 'SSS', note: 'SimpleDateFormat reads "S" as a millisecond count, so ' + p.digits + ' fraction digits are misread. Use java.time instead.' }),
      tzOffset: (p) => (p.style === 'hh:mm' ? 'XXX' : p.style === 'hh' ? 'X' : 'Z'),
      ordinal: quotedOrdinal('SimpleDateFormat'),
    },
  }),
  lit: (t) => ldmlLit(t, /[A-Za-z]/),
  snippet: (fmt, info) => 'SimpleDateFormat f = new SimpleDateFormat(' + q(fmt) + ', Locale.ENGLISH);\nDate d = f.parse(' + q(info.input) + ');',
  shortcuts: () => [],
  epoch: (info) => ({ code: 'Date d = new Date(Long.parseLong(s)' + (info.unit === 's' ? ' * 1000L' : epochDiv(info, 'ms')) + ');' }),
};

const swift = {
  id: 'swift', name: 'Swift / Objective-C (DateFormatter)', group: 'Unicode (LDML) patterns',
  tok: ldmlTok({
    over: {
      tzOffset: (p) => (p.style === 'hh:mm' ? 'xxx' : p.style === 'hh' ? 'x' : 'Z'),
      tzZ: 'ZZZZZ',
      ordinal: quotedOrdinal('DateFormatter'),
    },
  }),
  lit: (t) => ldmlLit(t, /[A-Za-z]/),
  snippet: (fmt, info) => 'let f = DateFormatter()\nf.locale = Locale(identifier: "en_US_POSIX")\nf.timeZone = TimeZone(secondsFromGMT: 0)\nf.dateFormat = ' + q(fmt) + '\nlet date = f.date(from: ' + q(info.input) + ')',
  shortcuts: (sig, info) => (isRfc3339Sig(sig) ? [{ name: 'ISO8601DateFormatter', code: 'let f = ISO8601DateFormatter()\n' + (/[.,]0/.test(sig) ? 'f.formatOptions.insert(.withFractionalSeconds)\n' : '') + 'let date = f.date(from: ' + q(info.input) + ')' }] : []),
  epoch: (info) => ({ code: 'let date = Date(timeIntervalSince1970: Double(s)!' + epochDiv(info) + ')' }),
};

const dateFns = {
  id: 'date-fns', name: 'JavaScript: date-fns (parse)', group: 'JavaScript',
  tok: ldmlTok({
    over: {
      day: (p) => (p.ordinal ? 'do' : p.pad ? 'dd' : 'd'),
      ordinal: () => '',
      doy: () => ({ s: 'DDD', note: 'date-fns requires { useAdditionalDayOfYearTokens: true } for "DDD".' }),
      tzName: (p) => ({ s: "'" + p.text + "'", note: 'date-fns cannot parse zone names; "' + p.text + '" is matched literally and the time is read as local time. Use date-fns-tz to apply a zone.' }),
      fraction: (p) => (p.digits > 3 ? { s: p.sep + repeat('S', p.digits), note: 'JavaScript Dates only keep milliseconds; extra digits are dropped.' } : p.sep + repeat('S', p.digits)),
    },
  }),
  lit: (t) => ldmlLit(t, /[A-Za-z]/),
  snippet: (fmt, info) => "import { parse } from 'date-fns';\n\nconst d = parse(" + q(info.input) + ', ' + q(fmt) + ', new Date());',
  shortcuts: (sig, info) => (isIsoSig(sig) ? [{ name: 'parseISO', code: "import { parseISO } from 'date-fns';\nparseISO(" + q(info.input) + ')' }] : []),
  epoch: (info) => ({ code: "import { fromUnixTime } from 'date-fns';\n\nconst d = " + (info.unit === 's' ? 'fromUnixTime(Number(s))' : 'new Date(Number(s)' + epochDiv(info, 'ms') + ')') + ';' }),
};

const luxon = {
  id: 'luxon', name: 'JavaScript: Luxon (DateTime.fromFormat)', group: 'JavaScript',
  tok: ldmlTok({
    over: {
      doy: 'ooo',
      fraction: (p) => (p.digits === 3 ? p.sep + 'SSS' : { s: p.sep + 'u', note: 'Luxon "u" reads fractional seconds but keeps only milliseconds.' }),
      tzOffset: (p) => (p.style === 'hh:mm' ? 'ZZ' : p.style === 'hh' ? 'Z' : 'ZZZ'),
      tzZ: () => ({ s: "'Z'", note: 'Luxon formats cannot parse "Z"; it is matched literally, so pass { zone: "utc" }. DateTime.fromISO handles it directly.' }),
      tzName: (p) => ({ s: "'" + p.text + "'", note: 'Luxon only parses IANA zone names (z); "' + p.text + '" is matched literally. Pass { zone: ... } to set the zone.' }),
      ordinal: quotedOrdinal('Luxon'),
    },
  }),
  lit: (t) => ldmlLit(t, /[A-Za-z]/),
  snippet: (fmt, info) => "import { DateTime } from 'luxon';\n\nconst dt = DateTime.fromFormat(" + q(info.input) + ', ' + q(fmt) + (info.pieces.some((p) => p.type === 'tzZ') ? ', { zone: "utc" }' : info.hasOffset ? ', { setZone: true }' : '') + ');\nif (!dt.isValid) console.error(dt.invalidExplanation);',
  shortcuts: (sig, info) => {
    const out = [];
    if (isIsoSig(sig)) out.push({ name: 'DateTime.fromISO', code: 'DateTime.fromISO(' + q(info.input) + ')' });
    if (isRfc2822Sig(sig)) out.push({ name: 'DateTime.fromRFC2822', code: 'DateTime.fromRFC2822(' + q(info.input) + ')' });
    if (/^Mon, 02 Jan 2006 15:04:05 MST$/.test(sig) && / GMT$/.test(info.input)) out.push({ name: 'DateTime.fromHTTP', code: 'DateTime.fromHTTP(' + q(info.input) + ')' });
    return out;
  },
  epoch: (info) => ({ code: "import { DateTime } from 'luxon';\n\nconst dt = " + (info.unit === 's' ? 'DateTime.fromSeconds(Number(s))' : 'DateTime.fromMillis(Number(s)' + epochDiv(info, 'ms') + ')') + ';' }),
};

// ---------------------------------------------------------------------------
// Moment.js / Day.js
// ---------------------------------------------------------------------------
function momentTok(isDayjs) {
  const lib = isDayjs ? 'Day.js' : 'Moment';
  return (p) => {
    switch (p.type) {
      case 'year4': return 'YYYY';
      case 'year2': return 'YY';
      case 'month': return p.pad ? 'MM' : 'M';
      case 'monthAbbr': return 'MMM';
      case 'monthFull': return 'MMMM';
      case 'day': return p.ordinal ? 'Do' : p.pad ? 'DD' : 'D';
      case 'ordinal': return '';
      case 'doy': return isDayjs ? { s: 'DDDD', note: 'Day.js cannot parse day-of-year with customParseFormat.' } : 'DDDD';
      case 'weekdayAbbr': case 'weekdayFull':
        if (isDayjs) return { s: '[' + p.text + ']', note: 'Day.js customParseFormat cannot parse weekday names; "' + p.text + '" is matched literally, so strip the weekday before parsing other dates.' };
        return p.type === 'weekdayAbbr' ? 'ddd' : 'dddd';
      case 'hour24': return p.pad ? 'HH' : 'H';
      case 'hour12': return p.pad ? 'hh' : 'h';
      case 'minute': return 'mm';
      case 'second': return 'ss';
      case 'fraction': return isDayjs && p.digits > 3 ? { s: p.sep + 'SSS', note: 'Day.js parses at most 3 fraction digits (SSS).' } : p.sep + repeat('S', p.digits);
      case 'ampm': return p.case === 'lower' ? 'a' : 'A';
      case 'tzOffset': return p.style === 'hh:mm' ? 'Z' : 'ZZ';
      case 'tzZ': return 'Z';
      case 'tzName': return { s: '[' + p.text + ']', note: lib + ' cannot parse zone abbreviations; "' + p.text + '" is matched literally and the time is read as local. Use .utc() or a timezone plugin.' };
    }
    return null;
  };
}
const momentLit = (t) => (/[A-Za-z0-9]/.test(t) ? '[' + t + ']' : t);
const moment = {
  id: 'moment', name: 'JavaScript: Moment.js', group: 'JavaScript',
  tok: momentTok(false), lit: momentLit,
  snippet: (fmt, info) => 'const m = moment' + (info.hasOffset ? '.parseZone' : '') + '(' + q(info.input) + ', ' + q(fmt) + ', true); // strict mode\nif (!m.isValid()) { /* parse failed */ }',
  shortcuts: (sig, info) => (isIsoSig(sig) ? [{ name: 'moment.ISO_8601', code: 'moment(' + q(info.input) + ', moment.ISO_8601)' }] : []),
  epoch: (info) => ({ code: info.unit === 'ms' ? 'const m = moment(Number(s));' : 'const m = moment.unix(Number(s)' + epochDiv(info) + ');' }),
};
const dayjs = {
  id: 'dayjs', name: 'JavaScript: Day.js (customParseFormat)', group: 'JavaScript',
  tok: momentTok(true), lit: momentLit,
  snippet: (fmt, info) => "import dayjs from 'dayjs';\nimport customParseFormat from 'dayjs/plugin/customParseFormat';\ndayjs.extend(customParseFormat);\n\nconst d = dayjs(" + q(info.input) + ', ' + q(fmt) + ');',
  shortcuts: (sig, info) => (isIsoSig(sig) ? [{ name: 'dayjs(ISO string)', code: 'dayjs(' + q(info.input) + ')' }] : []),
  epoch: (info) => ({ code: info.unit === 'ms' ? 'const d = dayjs(Number(s));' : 'const d = dayjs.unix(Number(s)' + epochDiv(info) + ');' }),
};

const jsNative = {
  id: 'js-date', name: 'JavaScript: built-in Date', group: 'JavaScript',
  nativeOnly: true,
  tok: () => '', lit: (t) => t,
  snippet: () => '',
  shortcuts: (sig, info) => {
    if (/^2006-01-02(T15:04(:05([.,]0+)?)?(Z07:00|-07:00)?)?$/.test(sig)) return [{ name: 'Date constructor (ISO 8601, standardised)', code: 'const d = new Date(' + q(info.input) + ');' + (/T/.test(sig) && !/07:00$/.test(sig) ? ' // no offset: read as local time' : sig === '2006-01-02' ? ' // date-only: read as UTC midnight' : '') }];
    if (isRfc2822Sig(sig)) return [{ name: 'Date constructor (RFC 2822, works in all major engines)', code: 'const d = new Date(' + q(info.input) + ');' }];
    return [{ name: 'Date constructor (implementation-defined!)', code: 'const d = new Date(' + q(info.input) + '); // non-ISO strings parse differently across browsers' }];
  },
  epoch: (info) => ({ code: 'const d = new Date(Number(s)' + (info.unit === 's' ? ' * 1000' : epochDiv(info, 'ms')) + ');' }),
};

// ---------------------------------------------------------------------------
// Go
// ---------------------------------------------------------------------------
function goTok(opts = {}) {
  return (p) => {
    switch (p.type) {
      case 'year4': return '2006';
      case 'year2': return '06';
      case 'month': return p.pad ? '01' : '1';
      case 'monthAbbr': return 'Jan';
      case 'monthFull': return 'January';
      case 'day': return opts.underDay || p.spacePad ? '_2' : p.pad ? '02' : '2';
      case 'doy': return p.pad ? '002' : '__2';
      case 'weekdayAbbr': return 'Mon';
      case 'weekdayFull': return 'Monday';
      case 'hour24': return '15';
      case 'hour12': return p.pad ? '03' : '3';
      case 'minute': return '04';
      case 'second': return '05';
      case 'fraction': return p.sep + repeat(opts.nines ? '9' : '0', p.digits);
      case 'ampm': return p.case === 'lower' ? 'pm' : 'PM';
      case 'tzOffset': return p.style === 'hh:mm' ? '-07:00' : p.style === 'hh' ? '-07' : '-0700';
      case 'tzZ': return 'Z07:00';
      case 'tzName': return 'MST';
      case 'ordinal': return { s: p.text, note: 'Go has no ordinal-suffix element; "' + p.text + '" only matches days with the same suffix. Strip it before parsing.' };
    }
    return null;
  };
}
const GO_CONSTS = {
  Layout: "01/02 03:04:05PM '06 -0700", ANSIC: 'Mon Jan _2 15:04:05 2006', UnixDate: 'Mon Jan _2 15:04:05 MST 2006',
  RubyDate: 'Mon Jan 02 15:04:05 -0700 2006', RFC822: '02 Jan 06 15:04 MST', RFC822Z: '02 Jan 06 15:04 -0700',
  RFC850: 'Monday, 02-Jan-06 15:04:05 MST', RFC1123: 'Mon, 02 Jan 2006 15:04:05 MST', RFC1123Z: 'Mon, 02 Jan 2006 15:04:05 -0700',
  RFC3339: '2006-01-02T15:04:05Z07:00', RFC3339Nano: '2006-01-02T15:04:05.999999999Z07:00', Kitchen: '3:04PM',
  Stamp: 'Jan _2 15:04:05', StampMilli: 'Jan _2 15:04:05.000', StampMicro: 'Jan _2 15:04:05.000000', StampNano: 'Jan _2 15:04:05.000000000',
  DateTime: '2006-01-02 15:04:05', DateOnly: '2006-01-02', TimeOnly: '15:04:05',
};
const go = {
  id: 'go', name: 'Go (time.Parse layout)', group: 'Other',
  tok: goTok(),
  lit: (t) => t,
  litCheck: (t) => {
    const bad = t.match(/Jan|Mon|MST|PM|pm|Z07|_2|[0-9]/);
    return bad ? 'Go layouts cannot escape text: the literal "' + t + '" contains "' + bad[0] + '", which Go reads as a layout element.' : null;
  },
  snippet: (fmt, info) => 'import "time"\n\nt, err := time.Parse(' + q(fmt) + ', ' + q(info.input) + ')' + (info.hasZone ? '\n// Zone abbreviations other than UTC or your local zone get a fabricated\n// zero offset; use time.ParseInLocation if you know the real location.' : ''),
  shortcuts: (sig, info, fmt, pieces) => {
    const out = [];
    const exact = new Set([sig, renderWith(goTok({ underDay: true }), pieces)]);
    // RFC3339 accepts "Z" or an offset, and any fraction (Go reads fractions after seconds).
    const loose = (x) => x.replace(/(05)[.,](0+|9+)/, '$1').replace(/Z07:00|-07:00/, 'OFF');
    for (const [k, v] of Object.entries(GO_CONSTS)) {
      const ok = [...exact].some((a) => a === v) || (k === 'RFC3339' && loose(v) === loose(sig));
      if (ok) out.push({ name: 'time.' + k, code: 'time.Parse(time.' + k + ', ' + q(info.input) + ')' });
    }
    return out;
  },
  epoch: (info) => ({ code: 'n, err := strconv.ParseInt(s, 10, 64)\nt := ' + { s: 'time.Unix(n, 0)', ms: 'time.UnixMilli(n)', us: 'time.UnixMicro(n)', ns: 'time.Unix(0, n)' }[info.unit] }),
};

// ---------------------------------------------------------------------------
// .NET
// ---------------------------------------------------------------------------
function dotnetLit(t) {
  // Quote letters; backslash-escape quote/escape characters. ':' and '/' are culture
  // separators, which match themselves under InvariantCulture.
  let out = '';
  let buf = '';
  const flush = () => { if (buf) { out += "'" + buf + "'"; buf = ''; } };
  for (const ch of t) {
    if (ch === "'" || ch === '"' || ch === '\\' || ch === '%') { flush(); out += '\\' + ch; }
    else if (/[A-Za-z]/.test(ch)) buf += ch;
    else { flush(); out += ch; }
  }
  flush();
  return out;
}
const dotnet = {
  id: 'dotnet', name: 'C# / .NET (ParseExact)', group: 'Other',
  tok: (p) => {
    switch (p.type) {
      case 'year4': return 'yyyy';
      case 'year2': return 'yy';
      case 'month': return p.pad ? 'MM' : 'M';
      case 'monthAbbr': return 'MMM';
      case 'monthFull': return 'MMMM';
      case 'day': return p.pad ? 'dd' : 'd';
      case 'doy': return null;
      case 'weekdayAbbr': return 'ddd';
      case 'weekdayFull': return 'dddd';
      case 'hour24': return p.pad ? 'HH' : 'H';
      case 'hour12': return p.pad ? 'hh' : 'h';
      case 'minute': return 'mm';
      case 'second': return 'ss';
      case 'fraction': return p.digits > 7 ? { s: dotnetLit(p.sep) + 'fffffff', note: '.NET parses at most 7 fraction digits; trim the rest first.' } : dotnetLit(p.sep) + repeat('f', p.digits);
      case 'ampm': return 'tt';
      case 'tzOffset': return p.style === 'hh' ? 'zz' : 'zzz';
      case 'tzZ': return 'K';
      case 'tzName': return { s: "'" + p.text + "'", note: '.NET cannot parse zone abbreviations; "' + p.text + '" is matched literally. Add DateTimeStyles.AssumeUniversal (or convert yourself) to give the result a zone.' };
      case 'ordinal': return { s: "'" + p.text + "'", note: '.NET has no ordinal-suffix specifier; the quoted literal only matches days with the same suffix.' };
    }
    return null;
  },
  lit: dotnetLit,
  snippet: (fmt, info) => {
    const t = info.hasOffset ? 'DateTimeOffset' : 'DateTime';
    return 'using System.Globalization;\n\nvar dt = ' + t + '.ParseExact(' + q(info.input) + ', ' + q(fmt) + ', CultureInfo.InvariantCulture' + (info.hasZone ? ', DateTimeStyles.AssumeUniversal' : '') + ');';
  },
  shortcuts: (sig, info) => {
    const out = [];
    const t = info.hasOffset ? 'DateTimeOffset' : 'DateTime';
    if (/^2006-01-02T15:04:05\.0000000(Z07:00|-07:00)?$/.test(sig)) out.push({ name: '"o" (round-trip)', code: t + '.ParseExact(' + q(info.input) + ', "o", CultureInfo.InvariantCulture)' });
    if (sig === 'Mon, 02 Jan 2006 15:04:05 MST' && / GMT$/.test(info.input)) out.push({ name: '"r" (RFC 1123)', code: 'DateTime.ParseExact(' + q(info.input) + ', "r", CultureInfo.InvariantCulture)' });
    if (sig === '2006-01-02T15:04:05') out.push({ name: '"s" (sortable)', code: 'DateTime.ParseExact(' + q(info.input) + ', "s", CultureInfo.InvariantCulture)' });
    if (sig === '2006-01-02 15:04:05Z07:00' && /Z$/.test(info.input)) out.push({ name: '"u" (universal sortable)', code: 'DateTime.ParseExact(' + q(info.input) + ', "u", CultureInfo.InvariantCulture)' });
    if (isIsoSig(sig) || isRfc2822Sig(sig)) out.push({ name: t + '.Parse (culture-invariant)', code: t + '.Parse(' + q(info.input) + ', CultureInfo.InvariantCulture)' });
    return out;
  },
  epoch: (info) => ({ code: info.unit === 'ms' ? 'var dt = DateTimeOffset.FromUnixTimeMilliseconds(long.Parse(s));' : 'var dt = DateTimeOffset.FromUnixTimeSeconds(long.Parse(s)' + epochDiv(info) + ');' }),
};

// ---------------------------------------------------------------------------
// Rust "time" crate
// ---------------------------------------------------------------------------
function rustTimeLit(t) { return t.replace(/\[/g, '[['); }
const rustTime = {
  id: 'rust-time', name: 'Rust (time crate)', group: 'Other',
  tok: (p) => {
    const ci = p.case === 'title' ? '' : ' case_sensitive:false';
    switch (p.type) {
      case 'year4': return '[year]';
      case 'year2': return { s: '[year repr:last_two]', note: 'The time crate can read a two-digit year but cannot build a Date from it; parse into time::parsing::Parsed or add the century yourself.' };
      case 'month': return p.pad ? '[month]' : '[month padding:none]';
      case 'monthAbbr': return '[month repr:short' + ci + ']';
      case 'monthFull': return '[month repr:long' + ci + ']';
      case 'day': return p.spacePad ? '[day padding:space]' : p.pad ? '[day]' : '[day padding:none]';
      case 'doy': return p.pad ? '[ordinal]' : '[ordinal padding:none]';
      case 'weekdayAbbr': return '[weekday repr:short' + ci + ']';
      case 'weekdayFull': return '[weekday' + ci + ']';
      case 'hour24': return p.pad ? '[hour]' : '[hour padding:none]';
      case 'hour12': return p.pad ? '[hour repr:12]' : '[hour repr:12 padding:none]';
      case 'minute': return '[minute]';
      case 'second': return '[second]';
      case 'fraction': return rustTimeLit(p.sep) + (p.digits <= 9 ? '[subsecond digits:' + p.digits + ']' : '[subsecond]');
      case 'ampm': return '[period' + (p.case === 'lower' ? ' case:lower' : '') + ']';
      case 'tzOffset': return p.style === 'hh:mm' ? '[offset_hour sign:mandatory]:[offset_minute]' : p.style === 'hh' ? '[offset_hour sign:mandatory]' : '[offset_hour sign:mandatory][offset_minute]';
      case 'tzZ': return { s: 'Z', note: 'Format descriptions cannot read "Z" as an offset; it is matched literally, so parse a PrimitiveDateTime and call .assume_utc(). For RFC 3339 use the well-known Rfc3339 format.' };
      case 'tzName': return { s: rustTimeLit(p.text), note: 'The time crate cannot parse zone names; "' + p.text + '" is matched literally.' };
      case 'ordinal': return { s: p.text, note: 'The time crate has no ordinal-suffix component; the literal only matches days with the same suffix.' };
    }
    return null;
  },
  lit: rustTimeLit,
  snippet: (fmt, info) => {
    const ty = info.pieces.some((p) => p.type === 'tzOffset') ? 'OffsetDateTime' : info.hasDate && info.hasTime ? 'PrimitiveDateTime' : info.hasDate ? 'Date' : 'Time';
    return 'use time::{' + ty + ', macros::format_description};\n\nlet fmt = format_description!(' + q(fmt) + ');\nlet dt = ' + ty + '::parse(' + q(info.input) + ', &fmt)?;';
  },
  shortcuts: (sig, info) => {
    const out = [];
    if (isRfc3339Sig(sig) && /T/.test(sig)) out.push({ name: 'well_known::Rfc3339', code: 'use time::{OffsetDateTime, format_description::well_known::Rfc3339};\nOffsetDateTime::parse(' + q(info.input) + ', &Rfc3339)?' });
    if (isRfc2822Sig(sig)) out.push({ name: 'well_known::Rfc2822', code: 'use time::{OffsetDateTime, format_description::well_known::Rfc2822};\nOffsetDateTime::parse(' + q(info.input) + ', &Rfc2822)?' });
    return out;
  },
  epoch: (info) => ({ code: info.unit === 'ns' ? 'let dt = OffsetDateTime::from_unix_timestamp_nanos(s.parse()?)?;' : 'let dt = OffsetDateTime::from_unix_timestamp(s.parse::<i64>()?' + epochDiv(info) + ')?;' }),
};

// ---------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------
const mysql = {
  id: 'mysql', name: 'MySQL / MariaDB (STR_TO_DATE)', group: 'SQL',
  tok: (p) => {
    switch (p.type) {
      case 'year4': return '%Y';
      case 'year2': return '%y';
      case 'month': return p.pad ? '%m' : '%c';
      case 'monthAbbr': return '%b';
      case 'monthFull': return '%M';
      case 'day': return p.ordinal ? '%D' : p.pad ? '%d' : '%e';
      case 'ordinal': return '';
      case 'doy': return '%j';
      case 'weekdayAbbr': return '%a';
      case 'weekdayFull': return '%W';
      case 'hour24': return p.pad ? '%H' : '%k';
      case 'hour12': return p.pad ? '%h' : '%l';
      case 'minute': return '%i';
      case 'second': return '%s';
      case 'fraction': return strfLit(p.sep) + '%f';
      case 'ampm': return '%p';
      case 'tzOffset': case 'tzZ': case 'tzName': return { truncate: true, note: 'STR_TO_DATE cannot read time zones. The format stops before "' + p.text + '"; trailing text is ignored (with a warning), so the zone is discarded. Use CONVERT_TZ() if you need it.' };
    }
    return null;
  },
  lit: strfLit,
  snippet: (fmt, info) => 'SELECT STR_TO_DATE(' + sqlq(info.input) + ', ' + sqlq(fmt) + ');',
  shortcuts: () => [],
  epoch: (info) => ({ code: 'SELECT FROM_UNIXTIME(s' + epochDiv(info) + ');' }),
};

function pgLit(t) { return t.replace(/[A-Za-z"\\]+/g, (m) => '"' + m.replace(/["\\]/g, '\\$&') + '"'); }
function pgTok(isOracle) {
  const cased = (p, upper) => (p.case === 'upper' ? upper : p.case === 'lower' ? upper.toLowerCase() : upper[0] + upper.slice(1).toLowerCase());
  return (p) => {
    switch (p.type) {
      case 'year4': return 'YYYY';
      case 'year2': return isOracle ? 'RR' : 'YY';
      case 'month': return 'MM';
      case 'monthAbbr': return cased(p, 'MON');
      case 'monthFull': return cased(p, 'MONTH');
      case 'day': return p.ordinal ? 'DDTH' : 'DD';
      case 'ordinal': return '';
      case 'doy': return 'DDD';
      case 'weekdayAbbr': return cased(p, 'DY');
      case 'weekdayFull': return cased(p, 'DAY');
      case 'hour24': return 'HH24';
      case 'hour12': return 'HH12';
      case 'minute': return 'MI';
      case 'second': return 'SS';
      case 'fraction':
        if (isOracle) return pgLit(p.sep) + 'FF' + Math.min(p.digits, 9);
        return p.digits <= 6 ? pgLit(p.sep) + 'FF' + p.digits : { s: pgLit(p.sep) + 'FF6', note: 'PostgreSQL keeps at most 6 fraction digits.' };
      case 'ampm': return p.case === 'lower' ? 'am' : 'AM';
      case 'tzOffset': return p.style === 'hh:mm' ? 'TZH:TZM' : p.style === 'hh' ? 'TZH' : 'TZHTZM';
      case 'tzZ': return isOracle
        ? { s: '"Z"', note: 'Oracle formats cannot read "Z"; it is matched literally. Wrap with FROM_TZ(..., \'UTC\').' }
        : { s: '"Z"', note: 'to_timestamp cannot read "Z"; it is matched literally and the session time zone is used. A plain cast (\'...\'::timestamptz) handles ISO 8601 "Z" directly.' };
      case 'tzName': return isOracle ? 'TZD' : { s: pgLit(p.text), note: 'to_timestamp cannot read zone abbreviations; "' + p.text + '" is matched literally. A plain cast (\'...\'::timestamptz) understands common abbreviations.' };
    }
    return null;
  };
}
const postgres = {
  id: 'postgres', name: 'PostgreSQL (to_timestamp)', group: 'SQL',
  tok: pgTok(false), lit: pgLit,
  snippet: (fmt, info) => (info.hasTime || info.hasOffset ? 'SELECT to_timestamp(' : 'SELECT to_date(') + sqlq(info.input) + ', ' + sqlq(fmt) + ');',
  shortcuts: (sig, info) => (isIsoSig(sig) || isRfc2822Sig(sig) ? [{ name: 'cast to timestamptz', code: 'SELECT ' + sqlq(info.input) + '::timestamptz;' }] : []),
  epoch: (info) => ({ code: 'SELECT to_timestamp(s' + epochDiv(info) + ');' }),
};
const oracle = {
  id: 'oracle', name: 'Oracle (TO_TIMESTAMP_TZ)', group: 'SQL',
  tok: pgTok(true), lit: pgLit,
  snippet: (fmt, info) => 'SELECT ' + (info.hasOffset || info.hasZone ? 'TO_TIMESTAMP_TZ(' : info.hasTime ? 'TO_TIMESTAMP(' : 'TO_DATE(') + sqlq(info.input) + ', ' + sqlq(fmt) + ", 'NLS_DATE_LANGUAGE=ENGLISH') FROM dual;",
  shortcuts: () => [],
  epoch: (info) => ({ code: "SELECT TIMESTAMP '1970-01-01 00:00:00 UTC' + NUMTODSINTERVAL(s" + epochDiv(info) + ", 'SECOND') FROM dual;" }),
};
const bigquery = {
  id: 'bigquery', name: 'BigQuery (PARSE_TIMESTAMP)', group: 'SQL',
  tok: strfTok({
    second: (p, ctx) => (ctx.pieces.some((x) => x.type === 'fraction') ? '%E*S' : '%S'),
    fraction: () => '',
    tzOffset: (p) => (p.style === 'hh:mm' ? '%Ez' : '%z'),
    tzZ: '%Ez',
    tzName: () => ({ s: '%Z', note: 'BigQuery %Z expects a full zone name such as "UTC" or "America/Los_Angeles"; abbreviations like PST fail.' }),
    ordinal: noOrdinal('BigQuery'),
  }),
  lit: strfLit,
  snippet: (fmt, info) => (info.hasTime ? 'SELECT PARSE_TIMESTAMP(' : 'SELECT PARSE_DATE(') + sqlq(fmt) + ', ' + sqlq(info.input) + ');',
  shortcuts: (sig, info) => (isIsoSig(sig) ? [{ name: 'CAST (ISO 8601)', code: 'SELECT CAST(' + sqlq(info.input) + ' AS TIMESTAMP);' }] : []),
  epoch: (info) => ({ code: 'SELECT ' + { s: 'TIMESTAMP_SECONDS(s', ms: 'TIMESTAMP_MILLIS(s', us: 'TIMESTAMP_MICROS(s', ns: 'TIMESTAMP_MICROS(DIV(s, 1000)' }[info.unit] + ');' }),
};
const spark = {
  id: 'spark', name: 'Spark SQL / Databricks (to_timestamp)', group: 'SQL',
  tok: ldmlTok({
    over: {
      doy: 'D',
      weekdayAbbr: 'E',
      ordinal: quotedOrdinal('Spark'),
    },
  }),
  lit: (t) => ldmlLit(t, javaSpecial),
  snippet: (fmt, info) => 'SELECT to_timestamp(' + sqlq(info.input) + ', ' + sqlq(fmt) + ');\n-- PySpark: F.to_timestamp(F.col("col"), ' + q(fmt) + ')',
  shortcuts: (sig, info) => (isIsoSig(sig) ? [{ name: 'CAST (ISO 8601)', code: 'SELECT CAST(' + sqlq(info.input) + ' AS TIMESTAMP);' }] : []),
  epoch: (info) => ({ code: 'SELECT ' + { s: 'timestamp_seconds(s', ms: 'timestamp_millis(s', us: 'timestamp_micros(s', ns: 'timestamp_micros(s DIV 1000' }[info.unit] + ');' }),
};

// ---------------------------------------------------------------------------

function epochDivisor(info) { return { s: 1, ms: 1000, us: 1000000, ns: 1000000000 }[info.unit]; }
function epochDiv(info, to = 's') {
  const d = epochDivisor(info) / (to === 'ms' ? 1000 : 1);
  return d > 1 ? ' / ' + d : '';
}

// Signature-based shortcut tests. "sig" is the Go layout: a compact, unambiguous
// description of the detected structure.
function isIsoSig(sig) {
  return /^2006-01-02([T ]15:04(:05([.,]0+)?)?(Z07:00|-07:00)?)?$/.test(sig);
}
function isRfc3339Sig(sig) { return /^2006-01-02[T ]15:04:05([.,]0+)?(Z07:00|-07:00)$/.test(sig); }
function isRfc2822Sig(sig) { return /^(Mon, )?(02|2|_2) Jan (2006|06) 15:04(:05)? (-0700|MST)$/.test(sig); }

export function renderWith(tok, pieces, lit = (t) => t) {
  let out = '';
  for (const p of pieces) {
    if (p.type === 'literal') { out += lit(p.text); continue; }
    const r = tok(p, { pieces });
    if (r == null) out += p.text;
    else if (typeof r === 'string') out += r;
    else if (r.truncate) break;
    else out += r.s ?? '';
  }
  return out;
}

// Targets whose day directive (or whitespace handling) accepts a space-padded day.
const SPACE_PAD_OK = new Set(['python', 'pandas', 'c', 'cpp', 'ruby', 'rust-chrono', 'r', 'php', 'java', 'go', 'rust-time', 'mysql', 'postgres', 'oracle', 'bigquery', 'js-date']);

export const TARGETS = [python, pandas, c, cpp, ruby, rustChrono, r, php, java, javaLegacy, swift, go, dotnet, rustTime, dateFns, luxon, moment, dayjs, jsNative, mysql, postgres, oracle, bigquery, spark];

export function infoFor(result, input) {
  const has = (...t) => result.pieces.some((p) => t.includes(p.type));
  return {
    input: input.trim(),
    pieces: result.pieces,
    hasDate: has('year4', 'year2', 'month', 'monthAbbr', 'monthFull', 'day', 'doy'),
    hasTime: has('hour24', 'hour12'),
    hasOffset: has('tzOffset', 'tzZ'),
    hasZone: has('tzName') && !has('tzOffset', 'tzZ'),
    unit: result.unit,
    fraction: result.fraction,
  };
}

/** Render one target: {format, snippet, notes, shortcuts, truncated, epoch} */
export function renderTarget(target, result, input) {
  const info = infoFor(result, input);
  if (result.kind === 'epoch') {
    const e = target.epoch(info);
    return { format: null, snippet: e.code, notes: e.note ? [e.note] : [], shortcuts: [], epoch: true };
  }
  const notes = [];
  let format = '';
  let truncated = false;
  for (const p of result.pieces) {
    if (p.type === 'literal') {
      format += target.lit(p.text);
      if (target.litCheck) { const n = target.litCheck(p.text); if (n) notes.push(n); }
      continue;
    }
    if (p.spacePad && !SPACE_PAD_OK.has(target.id)) {
      format += target.lit(' ');
      notes.push('The day is space-padded ("  5"). ' + target.name + ' has no space-padding option, so the format has two spaces: it matches single-digit days only. Collapse repeated spaces before parsing.');
    }
    const r = target.tok(p, { pieces: result.pieces });
    if (r == null) {
      format += target.lit(p.text);
      notes.push(target.name + ' has no directive for ' + describe(p) + '; "' + p.text + '" is matched literally.');
    } else if (typeof r === 'string') {
      format += r;
    } else {
      if (r.note && !notes.includes(r.note)) notes.push(r.note);
      if (r.truncate) { truncated = true; break; }
      format += r.s ?? '';
    }
  }
  if (target.extraNotes) notes.push(...target.extraNotes({ pieces: result.pieces }));
  const sig = renderWith(goTok(), result.pieces);
  const shortcuts = target.shortcuts(sig, info, format, result.pieces);
  return {
    format: target.nativeOnly ? null : format,
    snippet: target.nativeOnly ? '' : target.snippet(format, info),
    notes, shortcuts, truncated, epoch: false,
  };
}

export const FIELD_LABELS = {
  year4: 'year (4-digit)', year2: 'year (2-digit)', month: 'month (number)', monthAbbr: 'month (abbrev.)',
  monthFull: 'month (full name)', day: 'day of month', doy: 'day of year', weekdayAbbr: 'weekday (abbrev.)',
  weekdayFull: 'weekday (full name)', hour24: 'hour (24h)', hour12: 'hour (12h)', minute: 'minute', second: 'second',
  fraction: 'fractional seconds', ampm: 'AM/PM', tzOffset: 'UTC offset', tzZ: 'UTC designator "Z"', tzName: 'zone abbreviation',
  ordinal: 'ordinal suffix', epoch: 'Unix timestamp', literal: 'literal text',
};
export function describe(p) { return FIELD_LABELS[p.type] || p.type; }
