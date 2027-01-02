import assert from 'node:assert/strict'
import test from 'node:test'
import { nearbyDates } from '../src/nearbyDates.js'
import { examples } from '../src/examples.js'

const filters = Object.freeze({date: '2027-02-08', area: '', max: '', time: ''})

test('Sydney offers only the nearest available date when all events precede the requested day', () => {
  const options = nearbyDates(examples, filters)
  assert.equal(options.length, 1)
  assert.equal(options[0].date, '2027-02-07')
  assert.equal(options[0].count, 3)
  assert.match(options[0].label, /^Sun,? 7 Feb 2027$/)
})

test('date suggestions preserve the selected suburb and zero budget', () => {
  const applied = Object.freeze({...filters, area: 'Harris Park', max: '0'})
  const options = nearbyDates(examples, applied)
  assert.equal(options.length, 1)
  assert.deepEqual(options[0].filters, {...applied, date: '2027-02-07'})
  assert.equal(options[0].count, 1)
  assert.deepEqual(nearbyDates(examples.filter(row => row.id !== 'au-06'), applied), [])
  const [option] = nearbyDates(examples, {...applied, date: '2027-02-06'})
  assert.equal(option.date, '2027-02-07')
})

test('count local starts on the nearest dates either side of New Year regardless of input order', () => {
  const event = examples.find(row => row.id === 'au-01')
  const rows = [
    ['2028-01-02T00:15', '2028-01-02T01:00'],
    ['2027-12-25T12:00', '2027-12-25T13:00'],
    ['2027-12-31T23:00', '2028-01-01T01:00'],
    ['2028-01-02T11:00', '2028-01-02T12:00'],
    ['2028-01-08T11:00', '2028-01-08T12:00'],
  ].map(([start, end], index) => ({
    ...event, id: 'au-0' + (index + 1), starts: start + ':00+11:00', ends: end + ':00+11:00',
  }))
  const applied = {...filters, date: '2028-01-01'}
  const options = nearbyDates(rows, applied)
  assert.deepEqual(options, nearbyDates([...rows].reverse(), applied))
  assert.deepEqual(options.map(({date, count}) => [date, count]), [['2027-12-31', 1], ['2028-01-02', 2]])
  assert.match(options[0].label, /^Fri,? 31 Dec 2027$/)
  assert.match(options[1].label, /^Sun,? 2 Jan 2028$/)
})

test('no suggestions without a valid date, with an existing match or without eligible events', () => {
  for (const date of ['', '2027-02-29', '2027-02-06', '2027-02-07']) {
    assert.deepEqual(nearbyDates(examples, {...filters, date}), [])
  }
  assert.deepEqual(nearbyDates(examples.filter(row => row.market === 'in'), filters), [])
  assert.deepEqual(nearbyDates(examples, {...filters, area: 'Westmead', max: '0'}), [])
  assert.equal(nearbyDates(examples, {...filters, area: 'Parramatta', max: '0'})[0].date, '2027-02-06')
})
