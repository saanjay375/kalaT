import assert from 'node:assert/strict'
import {createRecorder} from './attribution.mjs'

// A test observer, never imported into the application. Keep the original market
// path even when the preview normalises an invalid URL on first render.
export async function verifyAttribution(browser, origin) {
  for (const market of ['in','au']) {
    const page = await browser.newPage({serviceWorkers:'block'})
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror', error=>errors.push(error.message))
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
        detail:!!document.querySelector('.detail article'),
        eligible:!!document.querySelector('article') &&
          !/Page unavailable|Some filters in this link|This example isn’t in your results/.test(document.body.innerText)
      }))
      recorder.view({origin:screen.origin,path,detail:screen.detail,
        eligible:screen.eligible && screen.active===path.replace(/\/$/,'')})
    }
    await page.addInitScript(()=>{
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
        }
      })
    })
    async function collect() {
      const count = await page.evaluate(()=>{
        const clicks = window.directionIntents
        window.directionIntents = 0
        return clicks
      })
      for (let i=0;i<count;i++) recorder.directions()
      return count
    }
    const view = {event:'citytau_page_view',portal:'citytau',market}
    const action = {...view,event:'citytau_directions_click'}
    const list = '/'+market
    const detail = list+'?id='+market+'-01&notes=omitted#private'
    const directions = page.getByRole('link',{name:/^Directions to/})
    try {
      await visit(detail)
      await page.getByRole('button',{name:'Copy link'}).click()
      assert.equal(await page.evaluate(()=>window.copyCount),1)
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
      await page.route(origin+'/api/available',route=>route.abort(),{times:1})
      await page.goto(origin+list)
      const retry = page.getByRole('button',{name:'Retry'})
      await retry.waitFor()
      await observe()
      assert.deepEqual(recorder.events(),[])
      await retry.click()
      await page.locator('article').first().waitFor()
      await observe()
      assert.deepEqual(recorder.events(),[view])
      if (process.env.VITE_SHOW_SPONSOR!=='0') await page.locator('.sponsor a').click()
      assert.equal(await collect(),0)
      const refreshed = page.waitForResponse(origin+'/api/available')
      await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
      await refreshed
      await page.locator('article').first().waitFor()
      await observe()
      assert.deepEqual(recorder.events(),[view])
      for (const suffix of [list+'/missing',list+'?max=-1',list+'?id=unknown']) {
        await visit(suffix)
        assert.deepEqual(recorder.events(),[])
      }
      await page.route(origin+'/api/available',route=>route.fulfill({json:{ids:[]}}),{times:1})
      await visit(list)
      assert.deepEqual(recorder.events(),[])
      assert.deepEqual(errors,[])
      console.log('Offline attribution passed',market)
    } finally {
      await page.close()
    }
  }
}
