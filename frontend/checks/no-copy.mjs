import assert from 'node:assert/strict'

export async function verifyNoCopy(browser,url,width) {
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/)
  const page = await browser.newPage({viewport:{width,height:812},serviceWorkers:'block'})
  const errors = []
  try {
    page.setDefaultTimeout(5000)
    page.on('pageerror',error=>errors.push(error.message))
    await page.context().route(uri=>uri.origin!==url,route=>{
      errors.push('Unexpected outbound request')
      return route.abort()
    })
    // Count attempts across document transitions without touching the system clipboard.
    let writes = 0
    await page.exposeFunction('recordWrite',()=>{ writes++ })
    await page.addInitScript(()=>{
      const write = () => window.recordWrite()
      Object.defineProperty(navigator,'clipboard',{value:{write,writeText:write}})
    })
    const sponsorEnabled = process.env.VITE_SHOW_SPONSOR !== '0'
    async function check(expected,eligible) {
      await page.locator('footer').waitFor()
      assert.equal(page.url(),expected)
      assert.equal(await page.locator('button').filter({hasText:/^Copy\b/}).count(),0)
      assert.equal(await page.locator('#share-scope,[aria-describedby~="share-scope"],[aria-label="Preview link"]').count(),0)
      assert.equal(await page.locator('.sponsor').count(),eligible && sponsorEnabled ? 1 : 0)
      assert.equal(writes,0)
      assert.deepEqual(errors,[])
    }
    for (const [market,max] of [['in','1250'],['au','12.50']]) {
      const list = url+'/'+market+'?max='+max
      const detail = list+'&id='+market+'-02'
      const budget = page.locator('input[name=max]')
      await page.goto(list+'&notes=omitted#private')
      await check(list,true)
      assert.equal(await budget.inputValue(),max)
      await page.locator('article h3 a[href$="&id='+market+'-02"]').click()
      await page.locator('.detail article').waitFor()
      await check(detail,false)
      await page.getByRole('link',{name:'Back to results'}).click()
      await budget.waitFor()
      await check(list,true)
      assert.equal(await budget.inputValue(),max)
      await page.goto(list+'&id=missing#private')
      await page.locator('#listing-warning').waitFor()
      await check(list,false)
      assert.equal(await page.locator('.detail').count(),0)
    }
  } finally {
    await page.close()
  }
}
