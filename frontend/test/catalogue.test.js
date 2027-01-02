import test from 'node:test'
import assert from 'node:assert/strict'
import { areas, marketForPath, parseCatalogue } from '../src/catalogue.js'
import { examples } from '../src/examples.js'
import { matches, resolveArea } from '../src/discovery.js'

const library = examples[0]
const event = examples.find(item => item.market === 'au')

test('selects one market per route, preserving the preview fallback', () => {
  for (const path of ['/au','/au/','/au/missing']) assert.equal(marketForPath(path),'au')
  for (const path of ['/','/in','/in/','/missing','/australia']) assert.equal(marketForPath(path),'in')
})

test('full, partial and empty catalogues keep canonical areas even after withdrawal', () => {
  for (const market of ['in','au']) {
    const items = examples.filter(row => row.market === market)
    assert.deepEqual(parseCatalogue({items},market),items)
    assert.deepEqual(parseCatalogue({items:[]},market),[])
    assert.deepEqual(areas[market],[...new Set(items.map(row => row.area))].sort())
    const area = resolveArea(market,market === 'in' ? 'ORN' : 'Parramatta',areas[market])
    const rows = parseCatalogue({items:items.filter(row => row.area !== area)},market)
    assert.ok(rows.length)
    assert.equal(rows.some(row => matches(row,{area})),false)
    assert.throws(() => { rows[0].name = 'Changed' },TypeError)
    assert.throws(() => rows.push(items[0]),TypeError)
  }
})

test('rejects the entire response on malformed, duplicate or mixed-market records', () => {
  for (const payload of [null,{},[],{ids:[]},{items:null},{items:[],private:true},
    {items:[library,null]}, {items:[library,event]}, {items:[library,{...library,name:'Demo · Other'}]}]) {
    assert.throws(() => parseCatalogue(payload,'in'),TypeError)
  }
  assert.throws(() => parseCatalogue({items:[]},'other'),TypeError)
  for (const row of [event,library]) {
    for (const key of Object.keys(row)) {
      const incomplete = {...row}
      delete incomplete[key]
      assert.throws(() => parseCatalogue({items:[incomplete]},row.market),TypeError)
    }
    for (const patch of [{id:'invalid'}, {id:row === event ? library.id : event.id}, {market:'other'},
      {name:'Real'}, {summary:' '}, {summary:'www.example.invalid'}, {features:['A','A']},
      {features:['A',null]}, {features:[]}, {contact:null}, {phone:'private'}, {area:'Unknown'},
      {currency:'USD'}, {unit:'day'}, {priceMinor:-1}, {priceMinor:1.5}, {priceMinor:'0'}]) {
      assert.throws(() => parseCatalogue({items:[{...row,...patch}]},row.market),TypeError)
    }
  }
})

test('checks Delhi clocks and Sydney local dates, offsets and positive event duration', () => {
  for (const patch of [{open:'24:00'}, {close:'12:60'}, {open:['00:00']}]) {
    assert.throws(() => parseCatalogue({items:[{...library,...patch}]},'in'),TypeError)
  }
  const parseEvent = patch => parseCatalogue({items:[{...event,...patch}]},'au')
  for (const patch of [{starts:event.ends}, {ends:'2027-02-30T15:00:00+11:00'},
    {starts:'2027-02-06T07:00:00+10:00'}, {starts:'2027-02-06T07:00:00'}, {ends:null}]) {
    assert.throws(() => parseEvent(patch),TypeError)
  }
  parseEvent({starts:'2027-06-01T09:00:00+10:00',ends:'2027-06-01T10:00:00+10:00'})
})
