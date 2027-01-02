import test from 'node:test'
import assert from 'node:assert/strict'
import { formatEventTime, parseCatalogue } from '../src/catalogue.js'
import { examples } from '../src/examples.js'

const fixture = examples.find(row => row.market === 'au')

function check(starts, ends, expected) {
  const [event] = parseCatalogue({items:[{...fixture, starts, ends}]}, 'au')
  // ICU versions differ on punctuation after a short weekday.
  const label = formatEventTime(event).replace(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun), /g, '$1 ')
  assert.equal(label, expected)
}

test('same-day Sydney events share the date and offset', () => {
  check('2027-02-06T09:00:00+11:00', '2027-02-06T10:30:00+11:00',
    'Sat 6 Feb 2027 · 09:00 – 10:30 UTC+11')
  check('2027-08-01T09:00:00+10:00', '2027-08-01T10:00:00+10:00',
    'Sun 1 Aug 2027 · 09:00 – 10:00 UTC+10')
})

test('overnight events show both Sydney dates including the new year', () => {
  check('2027-02-06T23:30:00+11:00', '2027-02-07T00:30:00+11:00',
    'Sat 6 Feb 2027 · 23:30 – Sun 7 Feb 2027 · 00:30 UTC+11')
  check('2027-12-31T23:30:00+11:00', '2028-01-01T00:00:00+11:00',
    'Fri 31 Dec 2027 · 23:30 – Sat 1 Jan 2028 · 00:00 UTC+11')
})

test('Sydney clock changes identify both offsets in chronological order', () => {
  check('2027-04-04T02:50:00+11:00', '2027-04-04T02:05:00+10:00',
    'Sun 4 Apr 2027 · 02:50 UTC+11 – 02:05 UTC+10')
  check('2027-10-03T01:55:00+10:00', '2027-10-03T03:05:00+11:00',
    'Sun 3 Oct 2027 · 01:55 UTC+10 – 03:05 UTC+11')
  check('2027-10-02T23:00:00+10:00', '2027-10-03T03:05:00+11:00',
    'Sat 2 Oct 2027 · 23:00 UTC+10 – Sun 3 Oct 2027 · 03:05 UTC+11')
})

test('either nonzero seconds field keeps seconds on both endpoints', () => {
  check('2027-02-06T09:00:00+11:00', '2027-02-06T09:00:05+11:00',
    'Sat 6 Feb 2027 · 09:00:00 – 09:00:05 UTC+11')
  check('2027-02-06T09:00:55+11:00', '2027-02-06T09:01:00+11:00',
    'Sat 6 Feb 2027 · 09:00:55 – 09:01:00 UTC+11')
})
