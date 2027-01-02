import assert from 'node:assert/strict'
import {readdir} from 'node:fs/promises'

async function prepareMarket(context, url, market, assets) {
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
    const available = kind === 'fetch' && target === url + '/api/catalogue/' + market
    const asset = assets.has(target) && ['script','stylesheet','image'].includes(kind)
    if (request.method() !== 'GET' || request.postData() !== null ||
        !(document || available || asset)) {
      blocked++
      return route.abort()
    }
    if (document) documents++
    if (available) {
      availability++
      const headers = await request.allHeaders()
      if ('referer' in headers || 'cookie' in headers) {
        blocked++
        return route.abort()
      }
    }
    // Do not follow redirects outside the local preview.
    const response = await route.fetch({maxRedirects:0})
    if (!response.ok()) {
      blocked++
      return route.abort()
    }
    // Shorten only the first detail lifetime. Keep the actual preview payload.
    if (available && availability === 3) {
      const headers = {...response.headers(), 'x-citytau-refresh-ms':'60000'}
      return route.fulfill({response, headers})
    }
    return route.fulfill({response})
  })
  context.on('response', response => cookies.push(response.headerValue('set-cookie')))

  const page = await context.newPage()
  await page.clock.install()
  page.setDefaultTimeout(5000)
  async function snapshot(view) {
    await page.waitForURL(expectedDocument)
    await page.locator('article').first().waitFor()
    // Bounded observation of delayed collection, not an indefinite guarantee.
    await page.waitForTimeout(1000)
    await checkLinks(view)
    const entries = await page.evaluate(async () => [
      localStorage.length, sessionStorage.length,
      (await indexedDB.databases()).length, (await caches.keys()).length,
    ])
    assert.deepEqual(entries,[0,0,0,0],market + ' ' + view + ' stored browser data')
    assert.equal((await context.cookies()).length,0)
    assert.equal(blocked,0,'Unexpected pre-consent request')
  }

  async function checkLinks(view) {
    const urls = selector => page.locator(selector).evaluateAll(links => links.map(a => a.href))
    assert.deepEqual(await urls('nav [aria-current="page"]'),[base])
    assert.deepEqual(await urls('a.logo'),[base])
    const sponsored = view !== 'details' && process.env.VITE_SHOW_SPONSOR !== '0'
    assert.deepEqual(await urls('aside.sponsor a'),sponsored ? ['https://cogteo.com/' + market] : [])
    if (view === 'details') {
      assert.equal(await page.getByRole('link',{name:'Back to results'}).evaluate(a => a.href),filtered)
      const area = await page.locator('article > strong').innerText()
      const region = market === 'in' ? 'Delhi, India' : 'NSW, Australia'
      const params = new URLSearchParams({api:'1',destination:area + ', ' + region})
      assert.deepEqual(await urls('article a[aria-describedby="route-scope"]'),
        ['https://www.google.com/maps/dir/?' + params])
      return
    }
    assert.deepEqual(await urls('form a'),[base])
    const links = await urls('article h3 a')
    assert.equal(links.length,await page.locator('article').count())
    for (const href of links) {
      const id = new URL(href).searchParams.get('id')
      assert.match(id ?? '',new RegExp('^'+market+'-[0-9]{2}$'))
      assert.equal(href,(view === 'list' ? base + '?' : filtered + '&') + 'id=' + id)
    }
  }

  return async () => {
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
    assert.equal(availability,3)
    const original = await page.locator('article').elementHandle()
    await page.clock.fastForward(60001)
    await original.waitForElementState('hidden')
    await snapshot('details')
    assert.equal(documents,3)
    assert.equal(availability,4)
    expectedDocument = filtered
    await page.getByRole('link',{name:'Back to results'}).click()
    await snapshot('return')
    await page.close()
    assert.equal(blocked,0)
    assert.equal(documents,4)
    assert.equal(availability,5)
    assert.ok(cookies.length >= documents + availability)
    assert.ok((await Promise.all(cookies)).every(value => value === null),'Unexpected Set-Cookie')
  }
}

export async function verifyCollection(browser, url) {
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/)
  const files = await readdir(new URL('../dist/assets/',import.meta.url))
  const assets = new Set(files.filter(name=>/^[\w-]+\.(js|css|jpg)$/.test(name))
    .map(name=>url+'/assets/'+name))
  const contexts = []
  const runs = []
  const errors = []
  async function settle(tasks) {
    for (const result of await Promise.allSettled(tasks)) {
      if (result.status === 'rejected') errors.push(result.reason)
    }
  }
  try {
    // Prepare both pages before launching either navigation. Neither journey waits on its peer.
    for (const market of ['in','au']) {
      const context = await browser.newContext({viewport:{width:375,height:812},serviceWorkers:'block'})
      contexts.push(context)
      runs.push(await prepareMarket(context,url,market,assets))
    }
    await settle(runs.map(run => run()))
  } catch (error) {
    errors.push(error)
  } finally {
    await settle(contexts.map(context => context.close()))
  }
  if (errors.length) throw new AggregateError(errors,'Concurrent pre-consent checks failed')
  console.log('Pre-consent collection checks passed concurrently for in and au')
}
