import {defineConfig} from 'vite'
import vue from '@vitejs/plugin-vue'

import {examples} from './src/examples.js'
import {validBilling} from './src/discovery.js'

// Only expiry metadata crosses from the fictional catalogue into the preview API.
const listingIndex = {
  name: 'listing-index',
  generateBundle() {
    if (!examples.every(validBilling)) {
      this.error('Preview fees require monthly INR or per-person AUD and a valid minor amount or null')
    }
    if (examples.some(({id,market}) => !['in','au'].includes(market) || !id.startsWith(market+'-')) ||
        new Set(examples.map(item=>item.id)).size !== examples.length) {
      this.error('Each example needs a unique ID prefixed with its market')
    }
    const index = Object.fromEntries(examples.map(({id, ends}) =>
      [id, {expires: ends ?? '2027-03-01T00:00:00+05:30', ends}]))
    this.emitFile({type:'asset', fileName:'listings.json', source:JSON.stringify(index)})
  }
}

export default defineConfig({ plugins: [vue(), listingIndex] })
