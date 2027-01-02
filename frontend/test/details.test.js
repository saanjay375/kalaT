import test from 'node:test'
import assert from 'node:assert/strict'
import { examples } from '../src/examples.js'
import { listingDetails, verifiedPhone } from '../src/details.js'
import { parseCatalogue } from '../src/catalogue.js'

const catalogue = market => parseCatalogue({items: examples.filter(row => row.market === market)}, market)

const au = '+614' + '0'.repeat(8)
const india = '+912' + '0'.repeat(9)
const business = { type: 'business', public: true, verified: true, number: au }

test('sample details are fictional and never expose supplied contact details', () => {
  for (const item of examples) {
    const rows = catalogue(item.market)
    const details = listingDetails(item,rows)
    assert.equal(details.source, 'CityTau fictional example')
    assert.equal(details.checked, '2027-01-02')
    assert.equal(details.phone, null)
    const contact = { ...business, number: item.market === 'in' ? india : au }
    assert.deepEqual(listingDetails({ ...item, contact, phone: contact.number },rows), details)
  }
})

test('directions use the locality and region only', () => {
  for (const item of examples) {
    const url = new URL(listingDetails(item,catalogue(item.market)).directions)
    assert.equal(url.origin + url.pathname, 'https://www.google.com/maps/dir/')
    const region = item.market === 'in' ? 'Delhi, India' : 'NSW, Australia'
    assert.deepEqual([...url.searchParams], [['api', '1'], ['destination', item.area + ', ' + region]])
  }
})

test('unknown records and mismatched identity have no metadata or actions', () => {
  const sample = examples[0]
  for (const item of [null, undefined, {}, { ...sample, id: 'unknown' }, { ...sample, market: 'xx' },
    { ...sample, name: 'Other' }, { ...sample, area: 'Other' }]) {
    assert.deepEqual(listingDetails(item,catalogue('in')), { source: 'Unknown', checked: null, directions: null, phone: null })
  }
})

test('withdrawn examples, other markets and unvalidated references cannot provide details', () => {
  const sample = examples[0]
  for (const rows of [undefined, [sample], catalogue('au'), parseCatalogue({items:[examples[1]]},'in')]) {
    assert.deepEqual(listingDetails(sample,rows), { source:'Unknown', checked:null, directions:null, phone:null })
  }
})

test('only verified public business contacts for the matching market pass', () => {
  assert.equal(verifiedPhone(business, 'au'), au)
  assert.equal(verifiedPhone({ ...business, number: india }, 'in'), india)
  assert.equal(verifiedPhone(business, 'in'), null)
  assert.equal(verifiedPhone(business, 'other'), null)
  for (const contact of [null, {}, { ...business, type: 'personal' }, { ...business, verified: false },
    { ...business, public: false }, { ...business, public: 'true' }, { ...business, verified: 'true' }]) {
    assert.equal(verifiedPhone(contact, 'au'), null)
  }
})

test('malformed numbers cannot produce call links', () => {
  for (const number of [null, 123, '', au.slice(1), au.slice(0, -1), au + '1', 'tel:' + au,
    au + '\n', au + ';ext=1', au.replace('+614', '+610')]) {
    assert.equal(verifiedPhone({ ...business, number }, 'au'), null)
  }
})
