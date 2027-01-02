import { validBilling } from './discovery.js'

// Keep filters stable even when all examples for an area have been withdrawn.
export const areas = {
  in: ['Mukherjee Nagar', 'Old Rajinder Nagar', 'Rajinder Nagar'],
  au: ['Blacktown', 'Harris Park', 'Parramatta', 'Westmead'],
}

// Match the server's decoded path once. A malformed suffix must not prevent
// recognising an ASCII market prefix or turn a nested route into a valid one.
export function marketRoute(path) {
  const decoded = path.replace(/%([0-7][0-9a-f])/gi, (_,hex)=>String.fromCharCode(parseInt(hex,16)))
  return {
    market: decoded === '/au' || decoded.startsWith('/au/') ? 'au' : 'in',
    unknownPath: !['/','/in','/in/','/au','/au/'].includes(decoded),
  }
}

export function marketForPath(path) {
  return marketRoute(path).market
}

const common = ['id','name','market','currency','unit','area','priceMinor','summary','features']
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const sydney = new Intl.DateTimeFormat('en-AU', {
  timeZone:'Australia/Sydney', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
})

const eventDay = new Intl.DateTimeFormat('en-AU', {
  timeZone:'Australia/Sydney', weekday:'short', day:'numeric', month:'short', year:'numeric',
})

// Validated catalogue times carry Sydney's whole-hour +10:00 or +11:00 offset.
export function formatEventTime({starts,ends}) {
  const day = value => eventDay.format(Date.parse(value)) + ' · '
  const offset = value => ' UTC' + value.slice(19,22)
  const seconds = starts.slice(17,19) !== '00' || ends.slice(17,19) !== '00'
  const time = value => value.slice(11,seconds ? 19 : 16)
  const changed = offset(starts) !== offset(ends)
  const overnight = starts.slice(0,10) !== ends.slice(0,10)
  return day(starts) + time(starts) + (changed ? offset(starts) : '') +
    ' – ' + (overnight ? day(ends) : '') + time(ends) + offset(ends)
}

function localEventTime(value) {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+1[01]:00$/.test(value)) return false
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return false
  // Round-trip through Sydney to reject rolled dates, skipped hours and stale offsets.
  const parts = Object.fromEntries(sydney.formatToParts(time).map(p => [p.type,p.value]))
  return value.slice(0,19) === [parts.year,parts.month,parts.day].join('-') +
    'T' + [parts.hour,parts.minute,parts.second].join(':')
}

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key))
}

function text(value) {
  return typeof value === 'string' && !!value.trim() && !/https?:|www\.|@|\d{7}/i.test(value)
}

function validRow(row, market, fields) {
  if (market === 'in' && row != null && Object.hasOwn(row,'monthlyAccess')) {
    const access = row.monthlyAccess
    if (access !== null && access !== 'full' && !(exactKeys(access,['slot']) && text(access.slot))) return false
    fields = fields.concat('monthlyAccess')
  }
  if (!exactKeys(row,fields) || row.market !== market || !validBilling(row) ||
      typeof row.id !== 'string' || !new RegExp('^' + market + '-[0-9]{2}$').test(row.id) ||
      !areas[market].includes(row.area) || !text(row.name) || !/^Demo · \S/.test(row.name) ||
      !text(row.summary) || !Array.isArray(row.features) || row.features.length !== 2 ||
      new Set(row.features).size !== 2 || !row.features.every(f => text(f) && f.length <= 20)) return false
  if (market === 'in') return [row.open,row.close].every(v => typeof v === 'string' && clock.test(v))
  return localEventTime(row.starts) && localEventTime(row.ends) && Date.parse(row.starts) < Date.parse(row.ends)
}

const validated = new WeakSet()

export function findListing(rows, id) {
  return validated.has(rows) ? rows.find(row => row.id === id) : undefined
}

export function parseCatalogue(payload, market) {
  if (!['in','au'].includes(market) || !exactKeys(payload,['items']) || !Array.isArray(payload.items)) {
    throw new TypeError('Invalid catalogue')
  }
  const fields = common.concat(market === 'in' ? ['open','close'] : ['starts','ends'])
  const ids = new Set()
  const rows = []
  for (const row of payload.items) {
    if (!validRow(row,market,fields) || ids.has(row.id)) throw new TypeError('Invalid listing')
    ids.add(row.id)
    const copy = {...row, features:Object.freeze([...row.features])}
    if (copy.monthlyAccess && typeof copy.monthlyAccess === 'object') {
      copy.monthlyAccess = Object.freeze({slot:copy.monthlyAccess.slot})
    }
    rows.push(Object.freeze(copy))
  }
  validated.add(rows)
  return Object.freeze(rows)
}
