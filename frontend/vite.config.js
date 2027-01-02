import {defineConfig} from 'vite'
import vue from '@vitejs/plugin-vue'

import {examples} from './src/examples.js'
import {parseCatalogue} from './src/catalogue.js'

// The preview server reads both files. Neither is a public static asset.
const listingIndex = {
  name: 'listing-index',
  generateBundle() {
    if (examples.some(({id,market}) => !['in','au'].includes(market) || !id.startsWith(market+'-')) ||
        new Set(examples.map(item=>item.id)).size !== examples.length) {
      this.error('Each example needs a unique ID prefixed with its market')
    }
    const index = Object.fromEntries(examples.map(({id, ends}) =>
      [id, {expires: ends ?? '2027-03-01T00:00:00+05:30', ends}]))
    for (const market of ['in','au']) {
      parseCatalogue({items:examples.filter(row=>row.market===market)},market)
    }
    this.emitFile({type:'asset', fileName:'listings.json', source:JSON.stringify(index)})
    this.emitFile({type:'asset', fileName:'fixtures.json', source:JSON.stringify(examples)})
  }
}

// Clone the final HTML so each preview shares the built assets and indexing policy.
const marketPages = {
  name: 'market-pages',
  generateBundle: {
    order: 'post',
    handler(_, bundle) {
      const html = bundle['index.html']?.source
      const title = '<title>CityTau | Guest preview</title>'
      if (typeof html !== 'string' || html.split(title).length !== 2 ||
          !html.includes('<meta name="robots" content="noindex,nofollow">') ||
          html.includes('name="description"')) {
        this.error('Expected the built guest preview with one title, no description and no indexing')
      }
      for (const [market, heading, description] of [
        ['in', 'Study libraries · Delhi | CityTau',
          'Compare Delhi study libraries by locality, hours and monthly price in this fictional preview.'],
        ['au', 'Weekend events · Sydney | CityTau',
          'Compare Sydney weekend events by suburb, date and price per person in this fictional preview.'],
      ]) {
        const metadata = '<title>' + heading + '</title>\n  <meta name="description" content="' + description + '">'
        this.emitFile({type:'asset', fileName:market+'.html', source:html.replace(title,metadata)})
      }
    }
  }
}

export default defineConfig({ plugins: [vue(), listingIndex, marketPages] })
