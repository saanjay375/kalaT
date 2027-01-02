// Offline test model only. One recorder per document, outside component remounts.
export function createRecorder(origin) {
  const url = typeof origin === 'string' && URL.parse(origin)
  const local = url && url.origin === origin && url.protocol === 'http:' &&
    url.hostname === '127.0.0.1' && Number(url.port) > 0
  let allowed = false
  let market = null
  let activeAction = null
  const buffer = []

  function record(event) {
    buffer.push({event, portal:'citytau', market})
  }

  return {
    consent(value) {
      allowed = value === true
      if (!allowed) {
        buffer.length = 0
        activeAction = null
      }
    },

    // Caller checks rendered eligibility and supplies the original pathname.
    view(screen) {
      activeAction = null
      if (!local || screen?.origin !== origin || screen.eligible !== true ||
          typeof screen.detail !== 'boolean') return
      const path = screen.path
      const region = path === '/in' || path === '/in/' ? 'in' :
        path === '/au' || path === '/au/' ? 'au' : null
      if (!region) return

      // Consume the first eligible view even without consent. Never replay it.
      if (market === null) {
        market = region
        if (allowed) record('citytau_page_view')
      }
      if (!allowed || !buffer.length || market !== region) return
      if (screen.detail) activeAction = 'directions'
      else if (screen.sponsor === true) activeAction = 'sponsor'
    },

    directions() {
      if (allowed && activeAction === 'directions') record('citytau_directions_click')
    },

    sponsor() {
      if (allowed && activeAction === 'sponsor') record('citytau_sponsor_click')
    },

    events() {
      return buffer.map(event => ({...event}))
    }
  }
}
