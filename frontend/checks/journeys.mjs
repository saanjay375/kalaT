import assert from 'node:assert/strict'
import {createRecorder} from './attribution.mjs'

// A test observer, never imported into the application. Keep the original market
// path even when the preview normalises an invalid URL on first render.
export async function verifyAttribution(browser, origin) {
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)
  // Both journeys use the same disposable store, but each owns its browser
  // context and recorder. Let both finish closing even if one check fails.
  const results = await Promise.allSettled(['in','au'].map(async market=>{
    const page = await browser.newPage({serviceWorkers:'block'})
    try {
      await checkAttribution(page,market)
    } finally {
      await page.close()
    }
  }))
  const errors = results.filter(result=>result.status==='rejected').map(result=>result.reason)
  if (errors.length) throw new AggregateError(errors,'Offline market checks failed')

  async function checkAttribution(page,market) {
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror', error=>errors.push(error.message))
    const protectedResponses = new Set()
    page.on('response', response=>{
      const request = response.request()
      const kind = request.resourceType()==='document' ? 'page' :
        request.url()===origin+'/api/reports' ? 'report' : null
      if (!kind) return
      const headers = response.headers()
      if (headers['cache-control']!=='no-store' || headers['referrer-policy']!=='no-referrer' ||
          headers['x-frame-options']!=='DENY' || headers['x-content-type-options']!=='nosniff') {
        errors.push('Missing preview headers on '+kind)
      }
      protectedResponses.add(kind)
    })
    await page.route(uri=>uri.origin!==origin, route=>{
      errors.push('Unexpected external request')
      return route.abort()
    })
    let recorder
    let path
    async function visit(suffix, consent=true) {
      const url = new URL(suffix,origin)
      path = url.pathname
      recorder = createRecorder(origin)
      recorder.consent(consent)
      await page.goto(url.href)
      await page.locator('footer').waitFor()
      await observe()
    }
    async function observe() {
      const screen = await page.evaluate(() => ({
        origin:location.origin,
        active:document.querySelector('nav [aria-current="page"]')?.getAttribute('href'),
        sponsor:!!window.checkedSponsor(),
        detail:!!document.querySelector('.detail article'),
        eligible:!!document.querySelector('article') &&
          !/Page unavailable|Some filters in this link|This example isn’t in your results/.test(document.body.innerText)
      }))
      recorder.view({origin:screen.origin,path,detail:screen.detail,sponsor:screen.sponsor,
        eligible:screen.eligible && screen.active===path.replace(/\/$/,'')})
    }
    await page.addInitScript(market=>{
      window.checkedSponsor = () => {
        const slots = document.querySelectorAll('aside[aria-label="Sponsored placement"]')
        if (slots.length !== 1 || document.querySelector('.detail')) return null
        const slot = slots[0]
        const label = slot.querySelector('#sponsor-disclosure')
        const link = slot.querySelector('a[aria-describedby="sponsor-disclosure"]')
        const visible = el => el?.checkVisibility({visibilityProperty:true,opacityProperty:true}) &&
          el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0
        const lines = label?.querySelectorAll('p')
        if (lines?.length !== 2 || ![slot,label,link,label.querySelector('strong'),...lines].every(visible)) {
          return null
        }
        if (!link.relList.contains('sponsored') || !link.relList.contains('noreferrer')) return null
        const question = market==='in' ? 'Preparing for the UPSC exam in Delhi?' :
          'Preparing for a school entrance test in Sydney?'
        if (label.innerText.replace(/\s+/g,' ') !== 'Sponsored by CogTeo '+question+' CityTau and CogTeo share the same owner.') {
          return null
        }
        return link.getAttribute('href') === 'https://cogteo.com/'+market ? link : null
      }
      window.sponsorIntents = 0
      window.directionIntents = 0
      window.copyCount = 0
      Object.defineProperty(navigator,'clipboard',{value:{
        writeText:async ()=>{ window.copyCount++ }
      }})
      document.addEventListener('click', event=>{
        const link = event.target.closest('a')
        if (!link || link.origin===location.origin) return
        event.preventDefault()
        if (event.isTrusted && link.matches('.listing-details a[aria-describedby="route-scope"]')) {
          window.directionIntents++
        } else if (event.isTrusted && link===window.checkedSponsor()) {
          window.sponsorIntents++
        }
      })
    },market)
    async function collect(expectedSponsors=0) {
      const [count,sponsors] = await page.evaluate(()=>{
        const clicks = [window.directionIntents,window.sponsorIntents]
        window.directionIntents = 0
        window.sponsorIntents = 0
        return clicks
      })
      assert.equal(sponsors,expectedSponsors)
      for (let i=0;i<sponsors;i++) recorder.sponsor()
      for (let i=0;i<count;i++) recorder.directions()
      return count
    }
    const view = {event:'citytau_page_view',portal:'citytau',market}
    const action = {...view,event:'citytau_directions_click'}
    const sponsored = {...view,event:'citytau_sponsor_click'}
    const enabled = process.env.VITE_SHOW_SPONSOR !== '0'
    const sponsor = page.locator('.sponsor a')
    async function activateSponsor() {
      assert.equal(await sponsor.count(),enabled ? 1 : 0)
      if (enabled) {
        if (market==='in') await sponsor.click()
        else await sponsor.press('Enter')
      }
      assert.equal(await collect(enabled ? 1 : 0),0)
    }
    const list = '/'+market
    const detail = list+'?id='+market+'-01&notes=omitted#private'
    const directions = page.getByRole('link',{name:/^Directions to/})
    await exerciseActions()

    async function exerciseActions() {
      await visit(detail)
      if (process.env.VITE_SHOW_COPY === '0') {
        assert.equal(await page.getByRole('button',{name:/^Copy (results )?link$/}).count(),0)
        assert.equal(await page.evaluate(()=>window.copyCount),0)
      } else {
        await page.getByRole('button',{name:'Copy link'}).click()
        assert.equal(await page.evaluate(()=>window.copyCount),1)
      }
      await page.getByLabel('What needs correcting?').selectOption('hours')
      await page.getByRole('button',{name:'Report correction'}).click()
      await page.getByText(/Report received/).waitFor()
      assert.equal(await collect(),0)
      if (market==='in') await directions.click()
      else await directions.press('Enter')
      assert.equal(await collect(),1)
      assert.deepEqual(recorder.events(),[view, action])

      await visit(detail,false)
      await directions.click()
      assert.equal(await collect(),1)
      assert.deepEqual(recorder.events(),[])
      await visit(detail)
      recorder.consent(false)
      await directions.click()
      assert.equal(await collect(),1)
      assert.deepEqual(recorder.events(),[])

      recorder = createRecorder(origin)
      recorder.consent(true)
      path = list
      const catalogue = origin+'/api/catalogue/'+market
      await page.route(catalogue,route=>route.abort(),{times:1})
      await page.goto(origin+list)
      const retry = page.getByRole('button',{name:'Retry'})
      await retry.waitFor()
      await observe()
      assert.deepEqual(recorder.events(),[])
      await retry.click()
      await page.locator('article').first().waitFor()
      await observe()
      assert.deepEqual(recorder.events(),[view])
      if (enabled) {
        await sponsor.evaluate(link=>link.click())
        assert.equal(await collect(),0)
        await page.locator('#sponsor-disclosure').evaluate(el=>{ el.hidden=true })
        await observe()
        await sponsor.click()
        assert.equal(await collect(),0)
        await page.locator('#sponsor-disclosure').evaluate(el=>{ el.hidden=false })
        const ownership = page.locator('#sponsor-disclosure p').last()
        await ownership.evaluate(el=>{ el.style.opacity='0' })
        await sponsor.click()
        assert.equal(await collect(),0)
        await ownership.evaluate(el=>{ el.style.opacity='' })
        const original = await sponsor.getAttribute('href')
        await sponsor.evaluate(link=>{ link.href += '?unexpected=1' })
        await observe()
        await sponsor.click()
        assert.equal(await collect(),0)
        await sponsor.evaluate((link,href)=>{ link.href=href },original)
        await observe()
        assert.deepEqual(recorder.events(),[view])
      }
      await activateSponsor()
      const listEvents = enabled ? [view,sponsored] : [view]
      assert.deepEqual(recorder.events(),listEvents)
      const refreshed = page.waitForResponse(catalogue)
      await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
      await refreshed
      await page.locator('article').first().waitFor()
      await observe()
      assert.deepEqual(recorder.events(),listEvents)
      recorder.consent(false)
      await activateSponsor()
      assert.deepEqual(recorder.events(),[])
      await visit(list,false)
      await activateSponsor()
      assert.deepEqual(recorder.events(),[])
      for (const suffix of [list+'/missing',list+'?max=-1',list+'?id=unknown']) {
        await visit(suffix)
        assert.deepEqual(recorder.events(),[])
      }
      await page.route(catalogue,route=>route.fulfill({json:{items:[]}}),{times:1})
      await visit(list)
      assert.deepEqual(recorder.events(),[])
      assert.deepEqual(protectedResponses,new Set(['page','report']))
      assert.deepEqual(errors,[])
      console.log('Offline attribution passed',market)
    }
  }
}
