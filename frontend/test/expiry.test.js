import assert from 'node:assert/strict'
import test from 'node:test'
import {catalogueCycle} from '../src/expiry.js'

const response = interval => ({rows:['sample'], interval})
const empty = {rows:[], interval:null}

function harness(...replies) {
  const timers = new Map()
  const seen = []
  const signals = []
  let time = 0
  let wall = 0
  let sequence = 0
  const cycle = catalogueCycle({
    load(signal) {
      signals.push(signal)
      return replies.shift()
    },
    display(rows) { seen.push(rows) },
    fail() { seen.push('retry') },
  }, {
    wall: () => wall,
    monotonic: () => time,
    schedule(fn, ms) {
      const id = sequence++
      timers.set(id, {fn,ms})
      return id
    },
    cancel(id) { timers.delete(id) },
  })
  function next() {
    assert.equal(timers.size,1)
    return [...timers.values()][0]
  }
  function advance(ms, elapsed = ms) {
    time += ms
    wall += elapsed
  }
  return {...cycle, signals, seen, timers, next, advance, fire() {
    const {fn,ms} = next()
    timers.clear()
    advance(ms)
    return fn()
  }}
}

test('deducts request time and clears listings before waiting for replacement', async () => {
  const h = harness(response('125'),empty)
  const pending = h.refresh()
  h.advance(40)
  await pending
  assert.equal(h.next().ms,85)
  const refresh = h.fire()
  assert.deepEqual(h.seen,[null,['sample'],null])
  await refresh
  assert.deepEqual(h.seen.at(-1),[])
  assert.equal(h.timers.size,0)
  h.wake()
  assert.equal(h.signals.length,2)
})

test('long waits stay bounded and wake catches sleep and clock rollback', async () => {
  const ttl = 2 ** 32
  for (const elapsed of [[0,ttl],[ttl,-1]]) {
    const h = harness(response(String(ttl)),empty)
    await h.refresh()
    assert.ok(h.next().ms > 0 && h.next().ms <= 2147483647)
    await h.fire()
    assert.equal(h.signals.length,1)
    h.wake()
    assert.equal(h.timers.size,1)
    h.advance(...elapsed)
    await h.wake()
    assert.deepEqual(h.seen,[null,['sample'],null,[]])
    assert.equal(h.timers.size,0)
  }
})

test('malformed deadlines never display nonempty rows and allow manual retry', async () => {
  for (const bad of [null,undefined,'','-1','1.5','1e3','5ms',' 10','1,2','9007199254740992']) {
    const h = harness(response(bad),empty)
    await h.refresh()
    assert.deepEqual(h.seen,[null,'retry'])
    assert.equal(h.timers.size,0)
    await h.refresh()
    assert.deepEqual(h.seen.at(-1),[])
  }
})

test('zero or expired on arrival gets one delayed attempt without showing stale rows', async () => {
  for (const interval of ['0','1','20']) {
    const h = harness(response(interval),response('0'))
    const pending = h.refresh()
    h.advance(20)
    await pending
    assert.deepEqual(h.seen,[null])
    assert.equal(h.next().ms,1000)
    h.wake()
    await h.fire()
    assert.deepEqual(h.seen,[null,null,'retry'])
    assert.equal(h.timers.size,0)
  }
})

test('a superseded load or cancelled callback cannot replace the active view', async () => {
  for (const interval of ['0','1000']) {
    const first = Promise.withResolvers()
    const h = harness(first.promise,response(interval),empty)
    const pending = h.refresh()
    await h.refresh()
    assert.ok(h.signals[0].aborted)
    const stale = h.next().fn
    h.clear()
    assert.equal(h.timers.size,0)
    await h.refresh()
    await stale()
    first.resolve(response('5000'))
    await pending
    assert.deepEqual(h.seen.at(-1),[])
    assert.equal(h.timers.size,0)
    assert.equal(h.signals.length,3)
  }
})

test('stale failures are ignored and current refresh failures leave no stale rows', async () => {
  const first = Promise.withResolvers()
  const h = harness(first.promise,response('1'))
  const pending = h.refresh()
  await h.refresh()
  first.reject(new Error())
  await pending
  assert.deepEqual(h.seen.at(-1),['sample'])
  await h.fire()
  assert.deepEqual(h.seen.slice(-2),[null,'retry'])
  assert.equal(h.timers.size,0)
})
