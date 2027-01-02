import test from 'node:test'
import assert from 'node:assert/strict'
import { areas, marketForPath, marketRoute, parseCatalogue } from '../src/catalogue.js'
import { examples } from '../src/examples.js'
import { matches, resolveArea } from '../src/discovery.js'

const library = examples[0]
const event = examples.find(item => item.market === 'au')

test('selects one market per route, preserving the preview fallback', () => {
  for (const path of ['/au','/au/','/au/missing']) assert.equal(marketForPath(path),'au')
  for (const path of ['/','/in','/in/','/missing','/australia']) assert.equal(marketForPath(path),'in')
})

test('one ASCII decoding pass recognises exact markets and one trailing slash', () => {
  for (const [market,paths] of [
    ['in',['/','/in','/in/','/%69n','/i%6E%2F','/%69%6e/']],
    ['au',['/au','/au/','/%61u','/a%75/','/%61%75%2f']],
  ]) {
    for (const path of paths) {
      assert.deepEqual(marketRoute(path),{market,unknownPath:false},path)
      assert.equal(marketForPath(path),market,path)
    }
  }
})

test('malformed suffixes and extra separators stay unknown in their own market', () => {
  for (const [market,paths] of [
    ['in',['','//','/in//','/in%2Fau','/i%6e/%ZZ','/%2561u','/au%252F','/australia']],
    ['au',['/au//','/au%2F/in','/%61u%2Fin','/a%75/%','/%61u/%FF','/au/%252F']],
  ]) {
    for (const path of paths) {
      assert.deepEqual(marketRoute(path),{market,unknownPath:true},path)
      assert.equal(marketForPath(path),market,path)
    }
  }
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
      if (row.market === 'in' && key === 'monthlyAccess') continue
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

test('Delhi monthly access is optional and independent of a required price field', () => {
  const legacy = {...library,priceMinor:null}
  delete legacy.monthlyAccess
  const items = [legacy,{...legacy,id:'in-02',monthlyAccess:null},{...legacy,id:'in-03',monthlyAccess:'full'}]
  assert.deepEqual(parseCatalogue({items},'in'),items)
  for (const item of items) {
    const missing = {...item}
    delete missing.priceMinor
    assert.throws(() => parseCatalogue({items:[missing]},'in'),TypeError)
  }
})

test('a restricted monthly slot is an immutable copy of the supplied terms', () => {
  const monthlyAccess = {slot:'8 hours per day'}
  const [row] = parseCatalogue({items:[{...library,monthlyAccess}]},'in')
  monthlyAccess.slot = 'Evenings'
  assert.deepEqual(row.monthlyAccess,{slot:'8 hours per day'})
  assert.throws(() => { row.monthlyAccess.slot = 'Changed' },TypeError)
})

test('rejects malformed monthly access and any Sydney access field', () => {
  for (const monthlyAccess of [undefined,false,1,'','Full','slot',[],{}, {slot:null},{slot:8},
    {slot:' '},{slot:['Morning']},{slot:'Morning',extra:true},{slot:'www.example.org'},
    {slot:'https://example.org'},{slot:'name@example.org'},{slot:'1234567'}]) {
    const items = [library,{...library,id:'in-02',monthlyAccess}]
    assert.throws(() => parseCatalogue({items},'in'),TypeError)
  }
  for (const monthlyAccess of [null,'full',{slot:'Morning'}]) {
    assert.throws(() => parseCatalogue({items:[{...event,monthlyAccess}]},'au'),TypeError)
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
