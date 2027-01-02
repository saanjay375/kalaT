import test from 'node:test'
import assert from 'node:assert/strict'
import {createRecorder} from '../checks/attribution.mjs'

const origin = 'http://127.0.0.1:8400'
const screen = {origin, path:'/in', eligible:true, detail:true}
const view = {event:'citytau_page_view', portal:'citytau', market:'in'}
const click = {...view, event:'citytau_directions_click'}

test('allowlisted fields only, one view across remounts, one click per action', () => {
  for (const path of ['/in','/in/','/au','/au/']) {
    const market = path.slice(1,3)
    const r = createRecorder(origin)
    r.consent(true)
    r.view({...screen, path, receipt:'ignored', max:123, title:'ignored'})
    r.view({...screen, path})
    r.directions()
    assert.deepEqual(r.events(), [{...view, market}, {...click, market}])
    r.directions()
    assert.deepEqual(r.events(), [{...view, market}, {...click, market}, {...click, market}])
  }
})

test('missing, refused or invalid consent cannot be replayed on remount', () => {
  for (const value of [undefined,false,1,'true']) {
    const r = createRecorder(origin)
    if (value !== undefined) r.consent(value)
    r.view(screen)
    r.directions()
    r.consent(true)
    r.view(screen)
    r.directions()
    assert.deepEqual(r.events(), [])
  }
})

test('withdrawal clears previous events and disables the current detail', () => {
  const r = createRecorder(origin)
  r.consent(true)
  r.view(screen)
  assert.deepEqual(r.events(), [view])
  r.consent(false)
  r.directions()
  r.consent(true)
  r.view(screen)
  r.directions()
  assert.deepEqual(r.events(), [])
})

test('wrong origin, invalid path and unavailable screens disable actions', () => {
  for (const invalid of [
    {origin:'https://cogteo.com'}, {origin:origin+'1'}, {path:'/'}, {path:'/in/other'},
    {path:'/in?max=100'}, {path:'/au#private'}, {eligible:false}, {eligible:1}, {detail:'yes'}
  ]) {
    const r = createRecorder(origin)
    r.consent(true)
    r.view({...screen, ...invalid})
    r.directions()
    assert.deepEqual(r.events(), [])
    r.view(screen)
    r.view({...screen, ...invalid})
    r.directions()
    assert.deepEqual(r.events(), [view])
  }
})

test('only the exact loopback harness origin can be configured', () => {
  for (const other of ['https://cogteo.com','http://localhost:8400',origin+'/in','invalid']) {
    const r = createRecorder(other)
    r.consent(true)
    r.view({...screen, origin:other})
    r.directions()
    assert.deepEqual(r.events(), [])
  }
})

test('retry counts once and lists or a different market cannot trigger directions', () => {
  const r = createRecorder(origin)
  r.consent(true)
  r.view({...screen, eligible:false})
  assert.deepEqual(r.events(), [])
  r.view({...screen, detail:false})
  r.directions()
  r.view({...screen, path:'/au'})
  r.directions()
  assert.deepEqual(r.events(), [view])
})

test('snapshots cannot alter the event buffer', () => {
  const r = createRecorder(origin)
  r.consent(true)
  r.view(screen)
  const snapshot = r.events()
  snapshot[0].market = 'au'
  snapshot.length = 0
  assert.deepEqual(r.events(), [view])
})

const list = {...screen, detail:false, sponsor:true}
const paid = {...view, event:'citytau_sponsor_click'}

test('sponsor actions are distinct from directions in each market', () => {
  for (const market of ['in','au']) {
    const r = createRecorder(origin)
    const path = '/'+market
    r.consent(true)
    r.view({...list, path, destination:'ignored'})
    r.directions()
    r.sponsor()
    assert.deepEqual(r.events(), [{...view, market}, {...paid, market}])
    r.view({...list, path, detail:true})
    r.sponsor()
    r.directions()
    assert.deepEqual(r.events(), [{...view, market}, {...paid, market}, {...click, market}])
  }
})

test('invalid, absent or stale placements cannot count sponsor clicks', () => {
  for (const change of [
    {sponsor:undefined}, {sponsor:false}, {sponsor:1}, {sponsor:'true'},
    {eligible:false}, {detail:0}, {path:'/au'}, {path:'/in/missing'}, {origin:'https://cogteo.com'}
  ]) {
    const r = createRecorder(origin)
    r.consent(true)
    r.sponsor()
    r.view(list)
    r.view({...list, ...change})
    r.sponsor()
    assert.deepEqual(r.events(), [view])
  }
})

test('sponsor events require consent at first view and cannot replay after withdrawal', () => {
  for (const granted of [false,true]) {
    const r = createRecorder(origin)
    r.consent(granted)
    r.view(list)
    r.sponsor()
    assert.deepEqual(r.events(), granted ? [view, paid] : [])
    r.consent(false)
    r.sponsor()
    r.consent(true)
    r.sponsor()
    r.view(list)
    r.sponsor()
    assert.deepEqual(r.events(), [])
  }
})

test('consent in a Delhi detail document does not authorise a Sydney list', () => {
  const delhi = createRecorder(origin)
  const sydney = createRecorder(origin)
  delhi.consent(true)
  delhi.view(screen)
  sydney.view({...list, path:'/au'})
  sydney.sponsor()
  delhi.directions()
  assert.deepEqual(sydney.events(), [])
  assert.deepEqual(delhi.events(), [view, click])
})

test('interleaved market documents keep actions and withdrawal independent', () => {
  const delhi = createRecorder(origin)
  const sydney = createRecorder(origin)
  const auList = {...list, path:'/au'}
  const auView = {...view, market:'au'}
  const auSponsor = {...paid, market:'au'}
  delhi.consent(true)
  sydney.consent(true)
  delhi.view(screen)
  sydney.view(auList)
  delhi.sponsor()
  sydney.directions()
  delhi.directions()
  sydney.sponsor()
  assert.deepEqual(delhi.events(), [view, click])
  assert.deepEqual(sydney.events(), [auView, auSponsor])

  delhi.consent(false)
  sydney.sponsor()
  delhi.view(screen)
  sydney.view(auList)
  delhi.directions()
  assert.deepEqual(delhi.events(), [])
  assert.deepEqual(sydney.events(), [auView, auSponsor, auSponsor])
})
