// Run with: node --test
// Expected formats were checked by parsing each sample with the real Python, Go,
// Java, Ruby, glibc, Rust (chrono, time), date-fns, Luxon, Moment and Day.js parsers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { detect } from '../src/detect.js';
import { TARGETS, renderTarget } from '../src/targets.js';

const fmt = (id, s, opts) => renderTarget(TARGETS.find((t) => t.id === id), detect(s, opts), s).format;

const CASES = [
  // input, python, go, java
  ['Thu, 25 Oct 2018 20:25:39 -0000', '%a, %d %b %Y %H:%M:%S %z', 'Mon, 02 Jan 2006 15:04:05 -0700', 'EEE, dd MMM yyyy HH:mm:ss xx'],
  ['2018-10-25T20:25:39.123456Z', '%Y-%m-%dT%H:%M:%S.%f%z', '2006-01-02T15:04:05.000000Z07:00', "yyyy-MM-dd'T'HH:mm:ss.SSSSSSXXX"],
  ['2018-10-25T20:25:39+05:30', '%Y-%m-%dT%H:%M:%S%z', '2006-01-02T15:04:05-07:00', "yyyy-MM-dd'T'HH:mm:ssxxx"],
  ['10/25/2018 8:05 PM', '%m/%d/%Y %I:%M %p', '01/02/2006 3:04 PM', 'MM/dd/yyyy h:mm a'],
  ['25.10.2018 20:25', '%d.%m.%Y %H:%M', '02.01.2006 15:04', 'dd.MM.yyyy HH:mm'],
  ['Oct  5 20:25:39', '%b %d %H:%M:%S', 'Jan _2 15:04:05', 'MMM ppd HH:mm:ss'],
  ['20181025T202539Z', '%Y%m%dT%H%M%S%z', '20060102T150405Z07:00', "yyyyMMdd'T'HHmmssXXX"],
  ['Thu Oct 25 20:25:39 UTC 2018', '%a %b %d %H:%M:%S %Z %Y', 'Mon Jan 02 15:04:05 MST 2006', 'EEE MMM dd HH:mm:ss z yyyy'],
  ['25-Oct-18', '%d-%b-%y', '02-Jan-06', 'dd-MMM-yy'],
  ['2018-298', '%Y-%j', '2006-002', 'yyyy-DDD'],
  ['2018-10-25 20:25:39,123', '%Y-%m-%d %H:%M:%S,%f', '2006-01-02 15:04:05,000', 'yyyy-MM-dd HH:mm:ss,SSS'],
  ['1/2/2006 3:04:05 AM', '%m/%d/%Y %I:%M:%S %p', '1/2/2006 3:04:05 PM', 'M/d/yyyy h:mm:ss a'],
];

for (const [s, py, go, java] of CASES) {
  test(s, () => {
    assert.equal(fmt('python', s), py);
    assert.equal(fmt('go', s), go);
    assert.equal(fmt('java', s), java);
  });
}

test('ambiguous day/month honours dateOrder', () => {
  assert.equal(fmt('python', '05/06/2018'), '%m/%d/%Y');
  assert.equal(fmt('python', '05/06/2018', { dateOrder: 'DMY' }), '%d/%m/%Y');
  assert.ok(detect('05/06/2018').ambiguity);
  assert.equal(detect('25/06/2018').ambiguity, null);
});

test('ordinal suffixes use native tokens where they exist', () => {
  const s = 'Thursday, October 25th, 2018';
  assert.equal(fmt('date-fns', s), "EEEE, MMMM do, yyyy");
  assert.equal(fmt('moment', s), 'dddd, MMMM Do, YYYY');
  assert.equal(fmt('php', s), 'l, F dS, Y');
  assert.equal(fmt('mysql', s), '%W, %M %D, %Y');
});

test('unix timestamps', () => {
  const r = detect('1540499139');
  assert.equal(r.kind, 'epoch');
  assert.equal(r.unit, 's');
  assert.equal(detect('1540499139123').unit, 'ms');
  assert.equal(r.interpretation, '2018-10-25T20:25:39Z');
});

test('Go shortcuts', () => {
  const sc = (s) => renderTarget(TARGETS.find((t) => t.id === 'go'), detect(s), s).shortcuts.map((x) => x.name);
  assert.deepEqual(sc('Thu, 25 Oct 2018 20:25:39 -0000'), ['time.RFC1123Z']);
  assert.ok(sc('2018-10-25T20:25:39.123Z').includes('time.RFC3339'));
  assert.ok(sc('Mon Jan  2 15:04:05 2006').includes('time.ANSIC'));
});

test('every target renders every sample without throwing', () => {
  for (const [s] of CASES) for (const t of TARGETS) renderTarget(t, detect(s), s);
});
