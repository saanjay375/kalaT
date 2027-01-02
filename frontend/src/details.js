import { examples } from './examples.js'

// Only the fictional fixtures have display metadata in this prototype.
// Do not derive permission, contact details or a street address from the listing.
const metadata = new Map(examples.map(item => [item.id, {
  market: item.market,
  area: item.area,
  name: item.name,
  source: 'CityTau fictional example',
  checked: '2027-01-02',
  contact: null,
}]))

// This is a final display guard, never a substitute for upstream verification.
// Callers must pass only current, trusted business metadata, never a form payload.
export function verifiedPhone(contact, market) {
  if (contact?.type !== 'business' || contact.verified !== true ||
      contact.public !== true || typeof contact.number !== 'string') return null
  const number = contact.number
  if (market === 'in' && /^\+91[1-9]\d{9}$/.test(number)) return number
  if (market === 'au' && /^\+61[23478]\d{8}$/.test(number)) return number
  return null
}

export function listingDetails(item) {
  const info = metadata.get(item?.id)
  if (!info || item.name !== info.name || item.area !== info.area || item.market !== info.market) {
    return { source: 'Unknown', checked: null, directions: null, phone: null }
  }

  const region = info.market === 'in' ? 'Delhi, India' : 'NSW, Australia'
  const route = new URL('https://www.google.com/maps/dir/')
  route.searchParams.set('api', '1')
  route.searchParams.set('destination', info.area + ', ' + region)
  return {
    source: info.source,
    checked: info.checked,
    directions: route.href,
    phone: verifiedPhone(info.contact, info.market),
  }
}
