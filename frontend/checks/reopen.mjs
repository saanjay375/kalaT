import assert from 'node:assert/strict'
import {examples} from '../src/examples.js'
import {checkShareValue} from './share.mjs'

// The caller owns this fresh page. No system clipboard or external service is used.
export async function verifyReopen(page,url) {
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/)
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{
      writeText:async value=>{ window.copiedURL=value },
    }})
  })
  await page.clock.install()
  let endpoint, items, hold
  let requests = 0
  await page.route('**/*',async route=>{
    const request = route.request()
    const target = new URL(request.url())
    if (target.origin===url && request.method()==='GET') {
      if (request.url()===endpoint) {
        requests++
        if (hold) await hold.promise
        if (!items) return route.fulfill({status:503,json:{}})
        const headers = items.length ? {'X-CityTau-Refresh-Ms':'3600000'} : {}
        return route.fulfill({headers,json:{items}})
      }
      if (target.pathname.startsWith('/assets/') || /^\/(in|au)(\/missing)?$/.test(target.pathname)) {
        return route.continue()
      }
    }
    errors.push('Unexpected request')
    return route.abort()
  })

  async function copy(detail,expected) {
    const name = detail ? 'Copy link' : 'Copy results link'
    const button = page.getByRole('button',{name,exact:true})
    assert.equal(await button.getAttribute('aria-describedby'),'share-scope')
    const disclosure = await page.locator('#share-scope').innerText()
    assert.match(disclosure,/applied filters, including any budget/i)
    assert.match(disclosure,detail ? /selected listing/i : /no individual listing/i)
    checkShareValue(page.url(),expected)
    await button.click()
    const copied = await page.evaluate(()=>window.copiedURL)
    checkShareValue(copied,expected)
    return copied
  }

  for (const [market,filters,id,other] of [
    ['in','area=Old+Rajinder+Nagar&max=1600&time=09%3A00','in-01','in-02'],
    ['au','area=Harris+Park&max=12.50','au-02','au-06'],
  ]) {
    endpoint = url+'/api/catalogue/'+market
    const list = url+'/'+market+'?'+filters
    const detail = list+'&id='+id
    const item = examples.find(row=>row.id===id)
    const remaining = examples.find(row=>row.id===other)
    const again = page.getByRole('button',{name:'Check again',exact:true})
    const retry = page.getByRole('button',{name:'Retry',exact:true})
    const initial = requests
    const actions = page.locator('.listing-details, a[href^="tel:"], a[aria-describedby="route-scope"], article form')
    async function checkAbsent(count) {
      assert.equal(await page.locator('article').count(),count)
      assert.equal(await actions.count(),0)
      assert.equal(await page.getByText(item.name,{exact:true}).count(),0)
      assert.equal(await page.getByText(item.summary,{exact:true}).count(),0)
      assert.ok(!(await page.title()).includes(item.name))
      // The shell's hidden stylesheet retry points to the original request.
      assert.equal(await page.locator('#app a[href]').evaluateAll((links,id)=>
        links.some(a=>new URL(a.href).searchParams.get('id')===id),id),false)
    }
    items = [item,remaining]
    await page.goto(detail+'&notes=ignored#private')
    await page.getByText(item.name,{exact:true}).waitFor()
    assert.equal(await again.count(),0)
    const copied = await copy(true,detail)
    for (const available of [[remaining],[]]) {
      items = available
      await page.goto(copied)
      await page.getByText(/This example isn/).waitFor()
      await checkAbsent(items.length)
      if (items.length) assert.equal(await page.locator('article h3 a').evaluate(a=>a.href),list+'&id='+other)
      else await page.getByText(/No current examples/).waitFor()
      await copy(false,list)
    }
    // Empty catalogues stay idle until the visitor asks for an update.
    await page.clock.fastForward(3600001)
    assert.equal(requests,initial+3)
    hold = Promise.withResolvers()
    try {
      await again.press('Enter')
      await page.getByText(/Checking listings/).waitFor()
      await checkAbsent(0)
      assert.equal(await page.locator('#share-scope, .sponsor').count(),0)
      assert.equal(await again.count(),0)
    } finally {
      hold.resolve()
      hold = null
    }
    await again.waitFor()
    assert.ok(await again.evaluate(el=>el===document.activeElement))
    assert.equal(requests,initial+4)
    assert.equal(page.url(),list)
    items = null
    await page.keyboard.press('Enter')
    await retry.waitFor()
    assert.ok(await retry.evaluate(el=>el===document.activeElement))
    assert.equal(requests,initial+5)
    items = [remaining]
    await page.keyboard.press('Enter')
    const heading = page.locator('.row h2')
    await heading.waitFor()
    assert.ok(await heading.evaluate(el=>el===document.activeElement))
    assert.equal(requests,initial+6)
    assert.equal(page.url(),list)
    assert.equal(await again.count(),0)
    await checkAbsent(1)
    assert.equal(await page.locator('article h3 a').evaluate(a=>a.href),list+'&id='+other)

    items = null
    await page.goto(copied)
    await retry.waitFor()
    assert.equal(page.url(),copied)
    await checkAbsent(0)
    assert.equal(await page.locator('#share-scope').count(),0)
    items = [item]
    await retry.click()
    const restored = page.getByRole('heading',{name:item.name,exact:true})
    await restored.waitFor()
    assert.ok(await restored.evaluate(el=>el===document.activeElement))
    await page.getByRole('link',{name:'Directions to '+item.area}).waitFor()
    await page.getByRole('button',{name:'Report correction'}).waitFor()
    await copy(true,copied)

    // Automatic refresh keeps the warnings from the original link even after
    // the address bar drops the invalid budget and unavailable detail.
    const areaList = url+'/'+market+'?'+filters.split('&')[0]
    const invalid = page.getByText(/Some filters/)
    const missing = page.getByText(/This example isn/)
    const sponsor = page.locator('.sponsor')
    const unavailable = page.getByText(/Page unavailable/)
    const response = await page.goto(areaList.replace('?', '/missing?')+'&max=-1&id=missing')
    assert.equal(response.status(),404)
    await page.getByText(item.name,{exact:true}).waitFor()
    await unavailable.waitFor()
    await invalid.waitFor()
    await missing.waitFor()
    assert.equal(await sponsor.count(),0)
    await copy(false,areaList)

    const headingTarget = page.locator('#listing-content')
    await page.getByRole('link',{name:'Skip to results'}).press('Enter')
    assert.ok(await headingTarget.evaluate(el=>el===document.activeElement))
    assert.equal(await headingTarget.getAttribute('aria-describedby'),
      'page-warning filter-warning listing-warning')
    items = [remaining]
    const refreshed = page.waitForResponse(endpoint)
    await page.clock.fastForward(3600001)
    assert.equal((await refreshed).status(),200)
    const replacement = page.getByText(remaining.name,{exact:true})
    await replacement.waitFor()
    await checkAbsent(1)
    assert.ok(await headingTarget.evaluate(el=>el===document.activeElement))
    await unavailable.waitFor()
    await invalid.waitFor()
    await missing.waitFor()
    assert.equal(await sponsor.count(),0)
    await copy(false,areaList)

    // Following the cleaned link explicitly opens a new, valid results page.
    await page.goto(areaList)
    await replacement.waitFor()
    await checkAbsent(1)
    assert.equal(await invalid.count(),0)
    assert.equal(await unavailable.count(),0)
    assert.equal(await missing.count(),0)
    assert.equal(await sponsor.count(),process.env.VITE_SHOW_SPONSOR==='0' ? 0 : 1)
    assert.equal(page.url(),areaList)

    // Withdraw the detail while the tab is hidden, well before its hour expires.
    items = [item,remaining]
    await page.goto(detail)
    await restored.waitFor()
    await page.getByRole('button',{name:'Report correction'}).waitFor()
    const beforeHide = requests
    const visibility = hidden => page.evaluate(hidden=>{
      Object.defineProperties(document,{
        hidden:{configurable:true,get:()=>hidden},
        visibilityState:{configurable:true,get:()=>hidden ? 'hidden' : 'visible'},
      })
      document.dispatchEvent(new Event('visibilitychange'))
    },hidden)
    items = [remaining]
    hold = Promise.withResolvers()
    try {
      await visibility(true)
      await page.clock.fastForward(60000)
      await checkAbsent(0)
      assert.equal(await page.locator('#share-scope, .sponsor').count(),0)
      assert.equal(requests,beforeHide)

      const returning = page.waitForRequest(endpoint)
      await visibility(false)
      await returning
      await visibility(false)
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
      await page.getByText(/Checking listings/).waitFor()
      await checkAbsent(0)
      assert.equal(await page.locator('#share-scope, .sponsor').count(),0)
      assert.equal(requests,beforeHide+1)
    } finally {
      hold.resolve()
      hold = null
    }
    await replacement.waitFor()
    await missing.waitFor()
    await checkAbsent(1)
    assert.equal(await sponsor.count(),0)
    await copy(false,list)
    assert.equal(requests,beforeHide+1)
  }
  assert.deepEqual(errors,[])
}
