import assert from 'node:assert/strict'
import {examples} from '../src/examples.js'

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
  let endpoint, items
  await page.route('**/*',route=>{
    const request = route.request()
    const target = new URL(request.url())
    if (target.origin===url && request.method()==='GET') {
      if (request.url()===endpoint) {
        if (!items) return route.fulfill({status:503,json:{}})
        const headers = items.length ? {'X-CityTau-Refresh-Ms':'3600000'} : {}
        return route.fulfill({headers,json:{items}})
      }
      if (target.pathname.startsWith('/assets/') || ['/in','/au'].includes(target.pathname)) {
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
    assert.equal(page.url(),expected)
    await button.click()
    const copied = await page.evaluate(()=>window.copiedURL)
    assert.equal(copied,expected)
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
    items = null
    await page.goto(copied)
    const retry = page.getByRole('button',{name:'Retry'})
    await retry.waitFor()
    assert.equal(page.url(),copied)
    await checkAbsent(0)
    assert.equal(await page.locator('#share-scope').count(),0)
    items = [item]
    await retry.click()
    await page.getByRole('heading',{name:item.name,exact:true}).waitFor()
    await page.getByRole('link',{name:'Directions to '+item.area}).waitFor()
    await page.getByRole('button',{name:'Report correction'}).waitFor()
    await copy(true,copied)
  }
  assert.deepEqual(errors,[])
}
