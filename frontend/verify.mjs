import assert from 'node:assert/strict'
import {chromium} from 'playwright'

const url = process.env.PREVIEW_URL
assert.match(url ?? '', /^http:\/\/127\.0\.0\.1:\d+$/, 'Run backend/verify_ui.py')

// Gate actual requests rather than guessing how long a slow device takes.
async function holdNext(page, pattern) {
  const gate = Promise.withResolvers()
  await page.route(pattern, async route => {
    await gate.promise
    await route.continue()
  }, {times:1})
  return {started: page.waitForRequest(pattern), release: gate.resolve}
}

async function keyboardJourney(browser, market, width) {
  const page = await browser.newPage({viewport:{width,height:812}})
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const au = market === 'au'
  const key = name => page.keyboard.press(name)
  const named = (role, name) => page.getByRole(role,{name,exact:true})
  const first = named('link', au ? 'Demo · Riverside Sketch Walk' : 'Demo · Paper Lantern Library')
  const area = named('combobox', au ? 'Suburb' : 'Locality')
  const budget = named('textbox', au ? 'Max A$ per person' : 'Max ₹ per month')
  const back = named('link','Back to results')
  const issue = named('combobox','What needs correcting?')

  async function visibleFocus(target) {
    assert.ok(await target.evaluate(el => {
      const style = getComputedStyle(el)
      const rect = el.getBoundingClientRect()
      return el === document.activeElement && style.outlineStyle !== 'none' &&
        parseFloat(style.outlineWidth) > 0 && rect.top < innerHeight && rect.bottom > 0
    }), 'Expected visible keyboard focus on ' + target)
  }
  async function tabTo(target, direction='Tab') {
    await target.waitFor()
    // Native date and time controls have several tab stops depending on locale.
    for (let i=0; i<16; i++) {
      await key(direction)
      if (await target.evaluate(el=>el===document.activeElement)) return visibleFocus(target)
    }
    assert.fail('Keyboard cannot reach ' + target)
  }
  async function fits() {
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width)
  }

  const script = await holdNext(page,'**/*.js')
  await Promise.all([page.goto(url+'/'+market,{waitUntil:'commit'}), script.started])
  await page.getByText('Opening CityTau…').waitFor()
  assert.equal(await page.locator('article').count(),0)
  const photo = await holdNext(page,'**/*.jpg')
  script.release()
  await photo.started
  await first.waitFor()
  await fits()
  await tabTo(area)
  await tabTo(page.getByLabel(au ? 'Event date' : 'Open at',{exact:true}))
  await tabTo(budget)
  await page.keyboard.type('-1')
  await tabTo(named('button','Apply filters'))
  await key('Enter')
  await page.getByRole('alert').waitFor()
  await visibleFocus(budget)
  assert.equal(await budget.getAttribute('aria-describedby'),'amount-error')
  await key('ControlOrMeta+a')
  await key('Backspace')
  await tabTo(first)
  const delivered = page.waitForResponse('**/*.jpg')
  photo.release()
  assert.ok((await delivered).ok())
  await page.waitForLoadState('load')
  await visibleFocus(first)

  await key('Enter')
  await tabTo(back)
  await tabTo(named('link',au ? 'Directions to Parramatta' : 'Directions to Old Rajinder Nagar'))
  await tabTo(issue)
  await key('ArrowDown')
  assert.equal(await issue.inputValue(),'price')
  await tabTo(named('button','Report correction'))
  await fits()
  await key('Enter')
  const receipt = page.getByText(/Report received\. Reference/)
  await receipt.waitFor()
  await visibleFocus(receipt)
  await fits()
  await tabTo(back,'Shift+Tab')
  await key('Enter')
  await first.waitFor()
  assert.equal(await page.locator('article').count(),6)
  assert.equal(page.url(),url+'/'+market)
  assert.deepEqual(errors,[])
  await page.close()
  console.log('Keyboard and delayed assets passed',market,width)
}

let browser
try {
  browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || undefined})
  for (const width of [320,375]) {
    for (const market of ['in','au']) await keyboardJourney(browser,market,width)
  }
  for (const width of [375,1280]) {
    const page = await browser.newPage({viewport:{width,height:840}, timezoneId:'America/Los_Angeles'})
    page.setDefaultTimeout(4000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    async function check(count) {
      await page.waitForFunction(n => document.querySelectorAll('article').length===n,count)
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width)
    }
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {value:{
        writeText: async value => {
          if (window.denyCopy) throw new Error('denied')
          window.savedLink = value
        }
      }})
    })
    const copy = page.getByRole('button',{name:'Copy link'})
    async function verifyShare(expected) {
      assert.equal(page.url(),expected)
      assert.match(await copy.getAttribute('aria-describedby'),/share-scope/)
      await page.getByText(/Links show your selected listing and applied filters/).waitFor()
      await page.evaluate(()=>{ window.savedLink = null })
      await copy.click()
      assert.equal(await page.evaluate(()=>window.savedLink),expected)
    }
    async function verifyReportPrivacy(expected) {
      const reference = (await receipt.innerText()).match(/[a-f0-9]{32}/)?.[0]
      assert.ok(reference)
      assert.ok(await page.locator('a').evaluateAll((links,ref)=>links.every(a=>!a.href.includes(ref)),reference))
      await verifyShare(expected)
    }
    await page.goto(url+'/au/missing')
    await page.getByText(/Page unavailable/).waitFor()
    assert.equal(page.url(),url+'/au')
    await page.goto(url+'/in?area=Bad&max=-1&id=missing&notes=ignored#private')
    await page.getByText(/Some filters/).waitFor()
    await page.getByText(/This example/).waitFor()
    await verifyShare(url+'/in')
    await page.goto(url+'/in')
    await check(6)
    if(process.env.PREVIEWS) await page.screenshot({path:process.env.PREVIEWS+'/delhi-'+width+'.png'})
    await page.locator('select').selectOption({label:'Rajinder Nagar'})
    await page.locator('input[type=time]').fill('01:00')
    await page.getByPlaceholder('Any price').fill('1100')
    await page.locator('form button').click()
    await check(1)
    const list = page.url()
    await verifyShare(list)
    await page.evaluate(()=>{window.denyCopy=true; location.hash='private'})
    await page.getByText('Copy link').click()
    await page.getByText(/Copy the address/).waitFor()
    const manualLink = page.getByLabel('Preview link')
    assert.equal(await manualLink.inputValue(),list)
    await page.keyboard.press('Tab')
    assert.ok(await manualLink.evaluate(el=>el===document.activeElement &&
      el.selectionStart===0 && el.selectionEnd===el.value.length))
    await page.evaluate(()=>{window.denyCopy=false; window.savedLink=null})
    await copy.click()
    await page.getByText('Link copied for this preview.').waitFor()
    assert.equal(await page.evaluate(()=>window.savedLink),list)
    assert.equal(await manualLink.count(),0)
    await page.locator('article h3 a').click()
    await page.getByText('Back to results').waitFor()
    await page.getByText('Last checked (sample)').waitFor()
    await page.getByText('No verified business number').waitFor()
    assert.equal(await page.locator('a[href^="tel:"]').count(),0)
    const directions = page.getByRole('link',{name:'Directions to Rajinder Nagar'})
    assert.equal(new URL(await directions.getAttribute('href')).searchParams.get('destination'),'Rajinder Nagar, Delhi, India')
    assert.ok(await directions.evaluate(el=>el.relList.contains('noreferrer')))
    const issue = page.getByLabel('What needs correcting?')
    const send = page.getByRole('button',{name:'Report correction'})
    assert.equal(await send.getAttribute('aria-describedby'),'report-storage')
    await page.getByText(/issue category, report time, reference and review status until deleted/).waitFor()
    await issue.selectOption('price')
    await page.route('**/api/reports', route=>route.abort(),{times:1})
    await send.click()
    await page.getByText(/Couldn’t send report/).waitFor()
    assert.ok(await send.evaluate(el=>el===document.activeElement))
    const posted = page.waitForRequest('**/api/reports')
    await page.keyboard.press('Enter')
    assert.deepEqual((await posted).postDataJSON(),{listing_id:'in-04',category:'price'})
    const receipt = page.getByText(/Report received\. Reference/)
    await receipt.waitFor()
    assert.ok(await receipt.evaluate(el=>el===document.activeElement))
    await page.keyboard.press('Shift+Tab')
    assert.ok(await directions.evaluate(el=>el===document.activeElement))
    await check(1)
    if(process.env.PREVIEWS) await page.screenshot({path:process.env.PREVIEWS+'/details-'+width+'.png',fullPage:true})
    await verifyReportPrivacy(list+'&id=in-04')
    await page.reload()
    await page.getByText('Back to results').click()
    assert.equal(page.url(),list)
    await check(1)
    await page.getByText('Reset').click()
    await check(6)
    await page.locator('article h3 a').first().click()
    await page.getByText('Back to results').waitFor()
    await page.goBack()
    await check(6)
    await page.locator('article h3 a').last().click()
    await page.getByText('Price unknown').waitFor()
    await page.locator('nav a[href="/au"]').click()
    await check(6)
    if(process.env.PREVIEWS) await page.screenshot({path:process.env.PREVIEWS+'/sydney-'+width+'.png'})
    const day = page.locator('input[type=date]')
    assert.equal(await day.evaluate(el=>{
      el.value='10000-03-04'
      return el.validity.rangeOverflow
    }), true)
    await day.fill('2027-02-06')
    await page.getByPlaceholder('Any price').fill('0')
    await page.locator('form button').click()
    await check(2)
    await page.locator('select').selectOption({label:'Harris Park'})
    await page.locator('form button').click()
    await page.getByText('No matches in this sample').waitFor()
    await page.getByText('Show all Sydney examples').click()
    await check(6)
    await page.getByPlaceholder('Any price').fill('-1')
    await page.locator('form button').click()
    await page.getByRole('alert').waitFor()
    assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-invalid')),'true')
    await page.route('**/*.css', route=>route.abort())
    await page.goto(url+'/au')
    await page.getByText('Reload styles').waitFor()
    await page.unroute('**/*.css')
    await page.getByText('Reload styles').click()
    await check(6)
    assert.deepEqual(errors,[])
    await page.route('**/*.js', route=>route.abort())
    await page.goto(url+'/in')
    await page.getByText('try again').waitFor()
    await page.unroute('**/*.js')
    await page.getByText('try again').click()
    await check(6)
    await page.route('**/api/available', route=>route.abort(),{times:1})
    await page.goto(url+'/au?id=au-01&notes=ignored#private')
    await page.getByText(/Couldn’t load listings/).waitFor()
    assert.equal(await page.locator('article').count(),0)
    let release
    const pending = new Promise(resolve=>{ release=resolve })
    await page.route('**/api/available', async route=>{
      await pending
      await route.continue()
    },{times:1})
    await page.getByRole('button',{name:'Retry'}).click()
    await page.getByText(/Checking listings/).waitFor()
    assert.equal(await page.locator('article').count(),0)
    release()
    await page.getByRole('link',{name:'Directions to Parramatta'}).waitFor()
    let finish
    let requests = 0
    const countReports = request => {
      if (request.url() === url+'/api/reports') requests++
    }
    page.on('request',countReports)
    const delayed = new Promise(resolve=>{finish=resolve})
    await page.route('**/api/reports', async route=>{
      await delayed
      await route.continue()
    },{times:1})
    await issue.selectOption('price')
    await send.click()
    assert.equal(await page.getByRole('button',{name:'Sending…'}).getAttribute('aria-disabled'),'true')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Shift+Tab')
    const map = page.getByRole('link',{name:'Directions to Parramatta'})
    assert.ok(await map.evaluate(el=>el===document.activeElement))
    finish()
    await receipt.waitFor()
    page.off('request',countReports)
    assert.equal(requests,1)
    assert.ok(await map.evaluate(el=>el===document.activeElement))
    assert.ok(await map.evaluate(el=>el.relList.contains('noreferrer')))
    await verifyReportPrivacy(url+'/au?id=au-01')
    await page.reload()
    await map.waitFor()
    await page.route('**/api/available', route=>route.fulfill({json:{ids:['au-02']}}))
    await page.route('**/api/reports', route=>route.fulfill({status:404}))
    await issue.selectOption('hours')
    await send.click()
    await page.getByText(/This example/).waitFor()
    await check(1)
    assert.equal(page.url(),url+'/au')
    await page.goto(url+'/au?area=Blacktown&id=au-03')
    await page.getByText('No matches in this sample').waitFor()
    assert.equal(page.url(),url+'/au?area=Blacktown')
    await check(0)
    await page.getByText('Show all Sydney examples').click()
    await check(1)
    await page.route('**/api/available', route=>route.fulfill({json:{ids:[]}}))
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
    await page.getByText('No current examples in Sydney').waitFor()
    await check(0)
    assert.equal(await page.getByText('Show all Sydney examples').count(),0)
    assert.deepEqual(errors,[])
    await page.close()
    console.log('Guest journey passed at',width)
  }
} finally {
  await browser?.close()

}
