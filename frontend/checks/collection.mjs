import assert from 'node:assert/strict'
import {readdir} from 'node:fs/promises'

async function checkMarket(context, url, market, assets) {
  const base = url + '/' + market
  const budget = market === 'in' ? '1500' : '0'
  const filtered = base + '?max=' + budget
  let expectedDocument = base
  let blocked = 0
  let documents = 0
  let availability = 0
  const cookies = []

  await context.routeWebSocket('**/*', socket => {
    blocked++
    return socket.close()
  })
  await context.route('**/*', async route => {
    const request = route.request()
    const target = request.url()
    const kind = request.resourceType()
    const document = kind === 'document' && target === expectedDocument
    const available = kind === 'fetch' && target === url + '/api/available'
    const asset = assets.has(target) && ['script','stylesheet','image'].includes(kind)
    if (request.method() !== 'GET' || request.postData() !== null ||
        !(document || available || asset)) {
      blocked++
      return route.abort()
    }
    if (document) documents++
    if (available) availability++
    // Do not follow redirects outside the local preview.
    const response = await route.fetch({maxRedirects:0})
    if (!response.ok()) {
      blocked++
      return route.abort()
    }
    return route.fulfill({response})
  })
  context.on('response', response => cookies.push(response.headerValue('set-cookie')))

  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  async function snapshot(view) {
    await page.waitForURL(expectedDocument)
    await page.locator('article').first().waitFor()
    // Bounded observation of delayed collection, not an indefinite guarantee.
    await page.waitForTimeout(1000)
    const entries = await page.evaluate(async () => [
      localStorage.length, sessionStorage.length,
      (await indexedDB.databases()).length, (await caches.keys()).length,
    ])
    assert.deepEqual(entries,[0,0,0,0],market + ' ' + view + ' stored browser data')
    assert.equal((await context.cookies()).length,0)
    assert.equal(blocked,0,'Unexpected pre-consent request')
  }

  await page.goto(base)
  await snapshot('list')
  await page.getByPlaceholder('Any price').fill(budget)
  expectedDocument = filtered
  await page.getByRole('button',{name:'Apply filters'}).click()
  await snapshot('filtered')
  const first = page.locator('article h3 a').first()
  const id = new URL(await first.getAttribute('href'),url).searchParams.get('id')
  assert.match(id ?? '',new RegExp('^'+market+'-[0-9]{2}$'))
  expectedDocument = filtered + '&id=' + id
  await first.click()
  await snapshot('details')
  expectedDocument = filtered
  await page.getByRole('link',{name:'Back to results'}).click()
  await snapshot('return')
  await page.close()
  assert.equal(blocked,0)
  assert.equal(documents,4)
  assert.equal(availability,4)
  assert.ok(cookies.length >= documents + availability)
  assert.ok((await Promise.all(cookies)).every(value => value === null),'Unexpected Set-Cookie')
}

export async function verifyCollection(browser, url) {
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/)
  const files = await readdir(new URL('../dist/assets/',import.meta.url))
  const assets = new Set(files.filter(name=>/^[\w-]+\.(js|css|jpg)$/.test(name))
    .map(name=>url+'/assets/'+name))
  for (const market of ['in','au']) {
    const context = await browser.newContext({viewport:{width:375,height:812},serviceWorkers:'block'})
    try {
      await checkMarket(context,url,market,assets)
      console.log('Pre-consent collection checks passed',market)
    } finally {
      await context.close()
    }
  }
}
