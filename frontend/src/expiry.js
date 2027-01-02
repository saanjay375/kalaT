const browserClock = {
  wall: () => Date.now(),
  monotonic: () => performance.now(),
  schedule: (fn, ms) => setTimeout(fn, ms),
  cancel: id => clearTimeout(id),
}

function duration(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new TypeError('Invalid catalogue refresh interval')
  }
  return Number(value)
}

export function catalogueCycle({load, display, fail}, clock = browserClock) {
  let active = null
  let timer = null
  let check = null

  function clear() {
    active?.abort()
    active = null
    check = null
    if (timer !== null) clock.cancel(timer)
    timer = null
    display(null)
  }

  async function request(retried) {
    clear()
    const controller = new AbortController()
    active = controller
    const wall = clock.wall()
    const monotonic = clock.monotonic()
    try {
      const {rows, interval} = await load(controller.signal)
      if (active !== controller) return
      if (!rows.length) {
        display(rows)
        return
      }
      const ttl = duration(interval)
      // Wall time includes sleep. Monotonic time protects against clock rollback.
      // Start before the request so latency and parsing consume the allowance.
      const remaining = () => ttl - Math.max(clock.wall() - wall, clock.monotonic() - monotonic)
      const left = remaining()
      if (left <= 0) {
        // A rounded-down deadline may still be just ahead on the server.
        // Never display that response or poll endlessly on repeated stale data.
        if (retried) return fail()
        timer = clock.schedule(() => {
          if (active === controller) return request(true)
        }, 1000)
        return
      }
      // Keep timeouts below browser limits and periodically recheck after sleep.
      const schedule = ms => clock.schedule(check, Math.min(60000, Math.ceil(ms)))
      check = () => {
        if (active !== controller) return
        const ms = remaining()
        if (ms <= 0) return request(false)
        clock.cancel(timer)
        timer = schedule(ms)
      }
      timer = schedule(left)
      display(rows)
    } catch {
      if (active === controller) fail()
    }
  }

  return {refresh: () => request(false), clear, wake: () => check?.()}
}
