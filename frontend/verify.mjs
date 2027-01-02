import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {examples} from './src/examples.js'
import {readdir,readFile} from 'node:fs/promises'
import {verifyCollection} from './checks/collection.mjs'
import {verifyAttribution} from './checks/journeys.mjs'
import {verifyReopen} from './checks/reopen.mjs'
import {verifyNoCopy} from './checks/no-copy.mjs'
import {checkShareValue} from './checks/share.mjs'

const url = process.env.PREVIEW_URL
assert.match(url ?? '', /^http:\/\/127\.0\.0\.1:\d+$/, 'Run backend/verify_ui.py')

const sponsorEnabled = process.env.VITE_SHOW_SPONSOR !== '0'

async function localOnly(page, errors) {
  await page.route(uri => uri.origin !== url, route => {
    errors.push('Unexpected outbound request')
    return route.abort()
  })
}

async function verifyIndexing(page, response) {
  if (response) assert.equal(response.headers()['x-robots-tag'],'noindex, nofollow',response.url())
  const tags = await page.evaluate(()=>({
    robots:Array.from(document.querySelectorAll('meta[name="robots" i]'),meta=>meta.content),
    canonical:document.querySelectorAll('link[rel~="canonical" i]').length,
  }))
  assert.deepEqual(tags,{robots:['noindex,nofollow'],canonical:0},page.url())
}

async function verifyMarketPages(browser) {
  const page = await browser.newPage({javaScriptEnabled:false})
  const errors = []
  try {
    await localOnly(page, errors)
    for (const [path,title,city,status=200] of [
      ['/in','Study libraries · Delhi | CityTau','Delhi'],
      ['/au','Weekend events · Sydney | CityTau','Sydney'],
      ['/%69n/','Study libraries · Delhi | CityTau','Delhi'],
      ['/%61u','Weekend events · Sydney | CityTau','Sydney'],
      ['/%61u%2Fmissing','CityTau | Guest preview',null,404],
      ['/','CityTau | Guest preview'],
      ['/in/missing','CityTau | Guest preview',null,404],
      ['/au/missing','CityTau | Guest preview',null,404],
    ]) {
      const response = await page.goto(url+path+'?id=private-marker&max=12345')
      assert.equal(response.status(),status,path)
      assert.equal(await page.title(),title)
      await verifyIndexing(page,response)
      const description = page.locator('meta[name=description]')
      assert.equal(await description.count(),city ? 1 : 0)
      if (city) {
        const text = await description.getAttribute('content')
        assert.ok(text.includes(city))
        assert.match(text,city==='Delhi' ? /study libraries/i : /weekend events/i)
        assert.match(text,/fictional/i)
        assert.doesNotMatch(text,/private-marker|12345/)
      }
    }
    assert.deepEqual(errors,[])
  } finally {
    await page.close()
  }
}

async function verifySponsor(page, market) {
  const slot = page.locator('aside[aria-label="Sponsored placement"]')
  const expected = sponsorEnabled && !!market
  assert.equal(await slot.count(), expected ? 1 : 0)
  assert.equal(await page.locator('a[href^="https://cogteo.com/"]').count(), expected ? 1 : 0)
  if (!expected) return

  assert.ok(await slot.getByText('Sponsored by CogTeo',{exact:true}).isVisible())
  assert.ok(await slot.getByText('CityTau and CogTeo share the same owner.',{exact:true}).isVisible())
  const name = market === 'in' ? 'Explore CogTeo India' : 'Explore CogTeo Australia'
  const action = slot.getByRole('link',{name,exact:true})
  assert.equal(await action.getAttribute('aria-describedby'),'sponsor-disclosure')
  assert.equal(await page.locator('#sponsor-disclosure').count(),1)
  const question = market === 'in' ? 'Preparing for the UPSC exam in Delhi?' :
    'Preparing for a school entrance test in Sydney?'
  assert.equal((await slot.locator('#sponsor-disclosure').innerText()).replace(/\s+/g,' '),
    'Sponsored by CogTeo '+question+' CityTau and CogTeo share the same owner.')
  assert.equal(await action.getAttribute('href'),'https://cogteo.com/'+market)
  assert.ok(await action.evaluate(el => {
    const rect = el.getBoundingClientRect()
    return el.relList.contains('noreferrer') && el.relList.contains('sponsored') &&
      (!el.target || el.target === '_self') &&
      rect.width >= 44 && rect.height >= 44 && rect.left >= 0 && rect.right <= innerWidth
  }), 'Expected a same-tab, no-referrer sponsor link with a 44px target')
  assert.ok(await slot.evaluate(el => {
    const box = el.getBoundingClientRect()
    return box.top >= document.querySelector('form').getBoundingClientRect().bottom &&
      box.bottom <= document.querySelector('article').getBoundingClientRect().top
  }), 'Expected sponsor between filters and results')
  return action
}

// Gate actual requests rather than guessing how long a slow device takes.
async function holdNext(page, pattern) {
  const gate = Promise.withResolvers()
  await page.route(url+'/'+pattern, async route => {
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
  await localOnly(page, errors)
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
  async function skipToContent(detail) {
    const skip = named('link',detail ? 'Skip to listing' : 'Skip to results')
    await skip.waitFor()
    const before = page.url()
    const length = await page.evaluate(()=>history.length)
    await key('Tab')
    await visibleFocus(skip)
    await fits()
    await key('Enter')
    await visibleFocus(page.locator(detail ? 'article h2' : '.row h2'))
    checkShareValue(page.url(),before)
    assert.equal(await page.evaluate(()=>history.length),length)
    await key('Tab')
    await visibleFocus(detail ? page.locator('a[aria-describedby="route-scope"]') :
      process.env.VITE_SHOW_COPY==='0' ? first : named('button','Copy link'))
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
  const sponsor = await verifySponsor(page,market)
  await skipToContent(false)
  await tabTo(area,'Shift+Tab')
  await tabTo(page.getByLabel(au ? 'Event date' : 'Open at',{exact:true}))
  await tabTo(budget)
  await page.keyboard.type('-1')
  await tabTo(named('button','Apply filters'))
  await key('Enter')
  await page.getByRole('alert').waitFor()
  await verifySponsor(page)
  await visibleFocus(budget)
  assert.equal(await budget.getAttribute('aria-describedby'),'amount-error')
  await key('ControlOrMeta+a')
  await key('Backspace')
  if (sponsor) await tabTo(sponsor)
  await tabTo(first)
  const delivered = page.waitForResponse('**/*.jpg')
  photo.release()
  assert.ok((await delivered).ok())
  await page.waitForLoadState('load')
  await visibleFocus(first)

  await key('Enter')
  await skipToContent(true)
  await tabTo(back,'Shift+Tab')
  await verifySponsor(page)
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
  const assets = new URL('./dist/assets/',import.meta.url)
  const scripts = (await readdir(assets)).filter(name=>name.endsWith('.js'))
  assert.ok(scripts.length)
  for (const name of scripts) {
    const code = await readFile(new URL(name,assets),'utf8')
    for (const item of examples) {
      assert.ok(!code.includes(item.summary) && !code.includes(item.name.split(' · ').at(-1)),
        'Unexpected fixture text in browser asset')
    }
  }
  await verifyMarketPages(browser)
  await verifyCollection(browser,url)
  await verifyAttribution(browser,url)
  for (const width of [320,375]) {
    for (const market of ['in','au']) await keyboardJourney(browser,market,width)
  }
  for (const width of [375,1280]) {
    if (process.env.VITE_SHOW_COPY==='0') {
      await verifyNoCopy(browser,url,width)
      console.log('Copy controls disabled at',width)
      continue
    }
    const recipient = await browser.newPage({viewport:{width,height:840},serviceWorkers:'block'})
    try {
      await verifyReopen(recipient,url)
      console.log('Reopened links passed at',width)
    } finally {
      await recipient.close()
    }
    const page = await browser.newPage({viewport:{width,height:840}, timezoneId:'America/Los_Angeles'})
    page.setDefaultTimeout(4000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await localOnly(page, errors)
    async function check(count) {
      await page.waitForFunction(n => document.querySelectorAll('article').length===n,count)
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width)
    }
    async function verifySummaries(ids) {
      const cards = page.locator('article')
      assert.equal(await cards.count(),ids.length)
      const text = await page.locator('body').innerText()
      for (const item of examples) {
        const index = ids.indexOf(item.id)
        assert.equal(text.split(item.summary).length - 1,index < 0 ? 0 : 1,item.id)
        if (index < 0) continue
        const card = cards.nth(index)
        assert.ok(await card.getByRole('heading',{name:item.name,exact:true}).isVisible())
        assert.ok(await card.getByText(item.summary,{exact:true}).isVisible())
      }
    }
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {value:{
        writeText: async value => {
          if (window.denyCopy) {
            window.deniedLinks?.push(value)
            throw new Error('denied')
          }
          window.savedLink = value
        }
      }})
    })
    const copy = page.getByRole('button',{name:'Copy link',exact:true})
    const copyResults = page.getByRole('button',{name:'Copy results link',exact:true})
    async function verifyShare(expected,action=copy) {
      checkShareValue(page.url(),expected)
      assert.equal(await page.locator('button[aria-describedby="share-scope"]').count(),1)
      assert.equal(await action.getAttribute('aria-describedby'),'share-scope')
      const scope = await page.locator('#share-scope').innerText()
      assert.match(scope,/applied filters, including any budget/i)
      if (new URL(expected).searchParams.has('id')) assert.match(scope,/selected listing/i)
      else assert.match(scope,/no individual listing/i)
      await page.evaluate(()=>{ window.savedLink = null })
      await action.click()
      checkShareValue(await page.evaluate(()=>window.savedLink),expected)
    }
    const manualLink = page.getByLabel('Preview link')
    async function verifyDeniedShare(expected) {
      await page.evaluate(()=>{
        window.savedLink = null
        window.deniedLinks = []
        window.denyCopy = true
      })
      await copy.press('Enter')
      await page.getByText(/Copy the address/).waitFor()
      checkShareValue(page.url(),expected)
      checkShareValue(await page.evaluate(()=>window.deniedLinks),[expected])
      checkShareValue(await page.evaluate(()=>window.savedLink),null)
      checkShareValue(await manualLink.inputValue(),expected)
      await page.keyboard.press('Tab')
      assert.ok(await manualLink.evaluate(el=>el===document.activeElement && el.readOnly &&
        el.selectionStart===0 && el.selectionEnd===el.value.length))
      await page.evaluate(()=>{window.denyCopy=false})
      await verifyShare(expected)
      await page.getByText('Link copied for this preview.').waitFor()
      assert.equal(await manualLink.count(),0)
    }
    async function verifyReportPrivacy(expected) {
      const reference = (await receipt.innerText()).match(/[a-f0-9]{32}/)?.[0]
      assert.ok(reference)
      assert.ok(await page.locator('a').evaluateAll((links,ref)=>links.every(a=>!a.href.includes(ref)),reference))
      await verifyDeniedShare(expected)
      assert.ok((await receipt.innerText()).includes(reference))
    }
    for (const [market,city,encoded] of [['in','Delhi','/%69n'],['au','Sydney','/%61u']]) {
      const guide = url+'/'+market
      const item = examples.find(row=>row.id===market+'-01')
      const detail = await page.goto(url+encoded+'?id='+item.id)
      assert.equal(detail.status(),200)
      await page.getByRole('heading',{name:item.name,exact:true}).waitFor()
      assert.equal(await page.title(),item.name+' · '+city+' | CityTau')
      await verifyIndexing(page,detail)
      assert.ok((await page.locator('meta[name=description]').getAttribute('content')).includes(city))
      assert.equal(await page.locator('nav [aria-current="page"]').getAttribute('href'),'/'+market)
      assert.equal(await page.getByText(/Page unavailable/).count(),0)
      await verifyShare(guide+'?id='+item.id)

      const encodedMissing = await page.goto(url+encoded+'%2Fmissing')
      assert.equal(encodedMissing.status(),404)
      await page.getByText('Page unavailable. Showing the '+city+' guide.',{exact:true}).waitFor()
      await check(6)
      await verifySponsor(page)
      await verifyShare(guide)

      const missing = await page.goto(guide+'/missing')
      assert.equal(missing.status(),404)
      await page.getByText('Page unavailable. Showing the '+city+' guide.',{exact:true}).waitFor()
      await check(6)
      assert.equal(await page.locator('nav [aria-current="page"]').getAttribute('href'),'/'+market)
      await verifySponsor(page)
      await verifyShare(guide)
      await page.locator('article h3 a').first().click()
      await page.getByRole('link',{name:'Back to results'}).waitFor()
      assert.equal(page.url(),guide+'?id='+market+'-01')
      await check(1)

      const invalidQuery = await page.goto(guide+'?id=missing&max=-1')
      assert.equal(invalidQuery.status(),200)
      await page.getByText(/Some filters/).waitFor()
      await page.getByText(/This example isn/).waitFor()
      assert.equal(await page.getByText(/Page unavailable/).count(),0)
      await verifyShare(guide,copyResults)
    }
    for (const [input,canonical,count] of [
      ['/in?area=ORN&max=1300','/in?area=Old+Rajinder+Nagar&max=1300',1],
      ['/in?area=O%E2%80%8BRN&max=1300','/in?area=Old+Rajinder+Nagar&max=1300',1],
      ['/in?area=O%EF%B8%8FRN&max=1300','/in?area=Old+Rajinder+Nagar&max=1300',1],
      ['/au?area=Harris-%F3%A0%84%80Park','/au?area=Harris+Park',2],
      ['/au?area=Har%E2%80%8Bris+Park','/au?area=Harris+Park',2],
      ['/in?area=Rajendra+Nagar','/in?area=Rajinder+Nagar',2],
      ['/au?area=+harris++park+','/au?area=Harris+Park',2],
    ]) {
      await page.goto(url+input)
      await check(count)
      assert.equal(await page.getByText(/Some filters/).count(),0)
      await verifyShare(url+canonical)
    }
    for (const [market,slug,area,filters,id,withoutArea] of [
      ['in','old-rajinder-nagar','Old Rajinder Nagar','max=1250&time=21%3A00','in-02',['in-02','in-04']],
      ['au','Harris-Park','Harris Park','max=12.50&date=2027-02-06','au-02',['au-01','au-02','au-03']],
    ]) {
      const base = url+'/'+market+'?'
      const canonical = base+new URLSearchParams({area})+'&'+filters
      const filtered = await page.goto(base+'area='+slug+'&'+filters)
      await check(1)
      await verifyIndexing(page,filtered)
      assert.equal(await page.getByText(/Some filters/).count(),0)
      assert.equal(await page.locator('select[name=area]').inputValue(),area)
      assert.equal(await page.locator('article h3 a').evaluate(a=>a.href),canonical+'&id='+id)
      await verifyShare(canonical)

      // A broken separator clears only the area and retains the other constraints.
      await page.goto(base+'area='+slug.replace('-','--')+'&'+filters)
      await page.getByText(/Some filters/).waitFor()
      await check(withoutArea.length)
      assert.equal(await page.locator('select[name=area]').inputValue(),'')
      assert.deepEqual(await page.locator('article h3 a').evaluateAll(links=>links.map(a=>a.href)),
        withoutArea.map(key=>base+filters+'&id='+key))
      await verifyShare(base+filters)
    }
    {
      const overnight = url+'/in?time=01%3A59'
      const detail = overnight+'&id=in-04'
      const remaining = page.locator('article .until-close')
      const always = page.getByText('Venue hours · Open 24 hours',{exact:true})
      async function verifyClosing() {
        assert.equal(await remaining.count(),1)
        assert.equal(await remaining.innerText(),'From 01:59 · 1 minute until closing')
        assert.ok(await remaining.isVisible())
      }
      await page.goto(overnight)
      await check(3)
      await verifySummaries(['in-01','in-04','in-05'])
      assert.equal(await always.count(),2)
      const night = page.locator('article h3 a[href$="&id=in-04"]')
      assert.equal(await night.evaluate(a=>a.href),detail)
      assert.ok(await page.locator('article:has(h3 a[href$="&id=in-04"]) .until-close').isVisible())
      await verifyClosing()
      await night.click()
      await check(1)
      await verifySummaries(['in-04'])
      await verifyClosing()
      await verifyShare(detail)
      const back = page.getByRole('link',{name:'Back to results'})
      assert.equal(await back.evaluate(a=>a.href),overnight)
      await back.click()
      await check(3)
      await page.locator('input[name=time]').fill('02:00')
      await verifyClosing()
      await verifyShare(overnight)
      await page.getByRole('button',{name:'Apply filters'}).click()
      await check(2)
      await verifySummaries(['in-01','in-05'])
      assert.equal(await always.count(),2)
      assert.equal(await remaining.count(),0)
      await verifyShare(url+'/in?time=02%3A00')
    }
    await page.goto(url+'/in?area=ORN&max=-1')
    await page.getByText(/Some filters/).waitFor()
    await check(2)
    await verifySponsor(page)
    await verifyShare(url+'/in?area=Old+Rajinder+Nagar')
    async function verifyBudgetOption(cost,path,id) {
      const current = page.url()
      const option = page.locator('.budget-option').getByRole('link',{name:'Set limit to '+cost,exact:true})
      assert.equal(await option.getAttribute('href'),path)
      await page.getByPlaceholder('Any price').fill('9999')
      await page.locator('select[name=area]').selectOption('')
      await page.locator('input[type=time],input[type=date]').fill(id.startsWith('in')?'12:00':'2027-02-07')
      await verifyShare(current)
      assert.equal(await option.getAttribute('href'),path)
      await option.click()
      await check(1)
      await verifySummaries([id])
      await verifyShare(url+path)
      assert.equal(await page.locator('.budget-option').count(),0)
    }
    await page.goto(url+'/in?area=ORN&max=0')
    await page.getByText('No matches in this sample').waitFor()
    await check(0)
    await verifySponsor(page)
    await verifyBudgetOption('₹1,250 / month','/in?area=Old+Rajinder+Nagar&max=1250','in-02')
    const nearby = page.getByRole('list',{name:'Other dates matching your filters'})
    assert.equal(await nearby.count(),0)
    for (const [filters,count] of [['',3],['area=Harris+Park&max=0&',1]]) {
      const path = '/au?'+filters+'date='
      await page.goto(url+path+'2027-02-08')
      await nearby.waitFor()
      const suggestion = nearby.getByRole('link')
      assert.equal(await suggestion.count(),1)
      assert.match(await suggestion.innerText(),new RegExp('7 Feb 2027 · '+count+(count===1?' event$':' events$')))
      assert.ok(await suggestion.evaluate(a=>a.getBoundingClientRect().height>=44))
      await page.getByPlaceholder('Any price').fill('9999')
      await verifyShare(url+path+'2027-02-08')
      assert.equal(await suggestion.getAttribute('href'),path+'2027-02-07')
      await suggestion.press('Enter')
      await check(count)
      assert.equal(page.url(),url+path+'2027-02-07')
      if (count===1) await verifySummaries(['au-06'])
      assert.equal(await nearby.count(),0)
    }
    for (const [query,choices,expected,budget] of [
      ['/in?area=Rajinder+Nagar&max=1000&time=01%3A00',[
        ['No price limit',1,'/in?area=Rajinder+Nagar&time=01%3A00'],
      ],'in-04',['₹1,100 / month','/in?area=Rajinder+Nagar&max=1100&time=01%3A00','in-04']],
      ['/au?area=Harris+Park&max=0&date=2027-02-06',[
        ['Any date',1,'/au?area=Harris+Park&max=0'],
        ['Any suburb',2,'/au?max=0&date=2027-02-06'],
        ['No price limit',1,'/au?area=Harris+Park&date=2027-02-06'],
      ],'au-06',['A$12.50 / person','/au?area=Harris+Park&max=12.50&date=2027-02-06','au-02']],
    ]) {
      await page.goto(url+query)
      await page.getByText('No matches in this sample').waitFor()
      await check(0)
      await verifySponsor(page)
      const choicesShown = page.locator('.alternatives a')
      assert.equal(await choicesShown.count(),choices.length)
      for (const [label,count,path] of choices) {
        const name = label+' · '+count+(count===1?' result':' results')
        const choice = page.getByRole('link',{name,exact:true})
        assert.equal(await choice.getAttribute('href'),path)
        assert.ok(await choice.evaluate(a=>a.getBoundingClientRect().height>=44))
      }
      await page.getByPlaceholder('Any price').fill('9999')
      await verifyShare(url+query)
      await choicesShown.first().press('Enter')
      await check(1)
      await verifySummaries([expected])
      assert.equal(page.url(),url+choices[0][2])
      assert.equal(new URL(await page.locator('article h3 a').getAttribute('href'),url)
        .searchParams.get('id'),expected)
      await page.goBack()
      await page.getByText('No matches in this sample').waitFor()
      await verifyIndexing(page)
      assert.equal(page.url(),url+query)
      await verifyBudgetOption(...budget)
    }
    await page.goto(url+'/in?max=0')
    await page.getByText('No matches in this sample').waitFor()
    assert.equal(await page.locator('.alternatives a').count(),0)
    await verifyBudgetOption('₹1,100 / month','/in?max=1100','in-04')
    await page.goto(url+'/in?area=Bad&max=-1&id=missing&notes=ignored#private')
    await page.getByText(/Some filters/).waitFor()
    await page.getByText(/This example isn/).waitFor()
    await verifySponsor(page)
    await verifyShare(url+'/in',copyResults)
    await page.goto(url+'/in?area=Rajinder+Nagar&id=in-01')
    await page.getByText(/This example isn/).waitFor()
    await check(2)
    await verifyShare(url+'/in?area=Rajinder+Nagar',copyResults)
    await page.goto(url+'/in?max=-1')
    await page.getByText(/Some filters/).waitFor()
    await verifySponsor(page)
    await page.goto(url+'/in')
    await check(6)
    await verifySummaries(examples.filter(item=>item.market==='in').map(item=>item.id))
    const access = page.locator('article .plan-access')
    const full = 'Monthly access · All opening hours'
    const limited = 'Monthly access · 8 hours per day'
    const unknown = 'Monthly access unknown. Confirm included hours.'
    assert.deepEqual(await access.allTextContents(),[full,limited,unknown,unknown,unknown,unknown])
    assert.equal(await page.locator('input[type=time]').getAttribute('aria-describedby'),'venue-hours')
    await page.goto(url+'/in?area=Old+Rajinder+Nagar&max=1250&time=21%3A00')
    await check(1)
    assert.equal(await access.innerText(),limited)
    await page.locator('article h3 a').click()
    await page.getByText('Back to results').waitFor()
    await check(1)
    assert.equal(await access.innerText(),limited)
    await page.getByText('Venue hours · 06:00 – 22:00',{exact:true}).waitFor()
    await page.goto(url+'/in')
    await check(6)
    if(process.env.PREVIEWS) await page.screenshot({path:process.env.PREVIEWS+'/delhi-'+width+'.png'})
    await page.locator('select').selectOption({label:'Rajinder Nagar'})
    await page.locator('input[type=time]').fill('01:00')
    await page.getByPlaceholder('Any price').fill('1100')
    await page.locator('form button').click()
    await check(1)
    assert.deepEqual(await page.locator('article b').allTextContents(),['₹1,100 / month'])
    await verifySponsor(page,'in')
    const list = page.url()
    await verifyShare(list)
    await page.evaluate(()=>{window.denyCopy=true; location.hash='private'})
    await page.getByText('Copy link').click()
    await page.getByText(/Copy the address/).waitFor()
    checkShareValue(await manualLink.inputValue(),list)
    await page.keyboard.press('Tab')
    assert.ok(await manualLink.evaluate(el=>el===document.activeElement &&
      el.selectionStart===0 && el.selectionEnd===el.value.length))
    await page.evaluate(()=>{window.denyCopy=false; window.savedLink=null})
    await copy.click()
    await page.getByText('Link copied for this preview.').waitFor()
    checkShareValue(await page.evaluate(()=>window.savedLink),list)
    assert.equal(await manualLink.count(),0)
    await page.locator('article h3 a').click()
    await page.getByText('Back to results').waitFor()
    await page.getByText('Last checked (sample)').waitFor()
    await verifySummaries(['in-04'])
    assert.equal(await access.innerText(),unknown)
    await verifySponsor(page)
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
    const reportsURL = url+'/api/reports'
    const receipt = page.getByText(/Report received\. Reference/)
    const unconfirmed = page.getByText('We couldn’t confirm your report. Send it again with the same reason. Repeat reports share one receipt.',{exact:true})
    await page.route(reportsURL, route=>route.abort(),{times:1})
    await send.click()
    await unconfirmed.waitFor()
    assert.ok(await send.evaluate(el=>el===document.activeElement))

    // Let the local handler save the report but drop its reply. The first
    // alert must clear before the second failure can satisfy the wait.
    async function dropSavedReply(reason) {
      let reference
      await page.route(reportsURL,async route=>{
        const response = await route.fetch({maxRedirects:0})
        assert.equal(response.status(),200)
        reference = (await response.json()).reference
        await unconfirmed.waitFor({state:'hidden'})
        await route.abort()
      },{times:1})
      const dropped = page.waitForEvent('requestfailed',request=>request.url()===reportsURL)
      await send.press('Enter')
      await dropped
      await unconfirmed.waitFor()
      assert.ok(/^[a-f0-9]{32}$/.test(reference))
      assert.equal(await issue.inputValue(),reason)
      assert.ok(await send.evaluate(el=>el===document.activeElement))
      assert.equal(await receipt.count(),0)
      return reference
    }
    const savedReference = await dropSavedReply('price')

    const redirected = url+'/unexpected-report-destination'
    const destinations = []
    const observeReport = request => {
      if ([reportsURL,redirected].includes(request.url())) destinations.push(request.url())
    }
    page.on('request',observeReport)
    try {
      await page.route(reportsURL, async route=>{
        await unconfirmed.waitFor({state:'hidden'})
        await route.fulfill({status:307,headers:{location:redirected}})
      },{times:1})
      const rejected = page.waitForEvent('requestfailed',request=>request.url()===reportsURL)
      await send.press('Enter')
      await rejected
      await unconfirmed.waitFor()
      assert.deepEqual(destinations,[reportsURL])
      assert.equal(await receipt.count(),0)
      assert.equal(await issue.inputValue(),'price')
      assert.ok(await send.evaluate(el=>el===document.activeElement))
    } finally {
      page.off('request',observeReport)
    }

    const posted = page.waitForRequest(reportsURL)
    await page.keyboard.press('Enter')
    assert.deepEqual((await posted).postDataJSON(),{listing_id:'in-04',category:'price'})
    await receipt.waitFor()
    assert.ok((await receipt.innerText())==='Report received. Reference '+savedReference)
    assert.equal(await unconfirmed.count(),0)
    assert.ok(await receipt.evaluate(el=>el===document.activeElement))
    await page.keyboard.press('Shift+Tab')
    assert.ok(await directions.evaluate(el=>el===document.activeElement))
    await check(1)
    if(process.env.PREVIEWS) await page.screenshot({
      path:process.env.PREVIEWS+'/details-'+width+'.png',fullPage:true,mask:[receipt],
    })
    await verifyReportPrivacy(list+'&id=in-04')
    await page.reload()
    await issue.selectOption('hours')
    const hoursReference = await dropSavedReply('hours')
    destinations.length = 0
    page.on('request',observeReport)
    try {
      const separate = page.getByText(/Select “Hours or time” to retry it/)
      await issue.selectOption('location')
      await separate.waitFor()
      await issue.selectOption('hours')
      await unconfirmed.waitFor()
      await issue.selectOption('location')
      await separate.waitFor()
      assert.deepEqual(destinations,[])
      const changed = page.waitForRequest(reportsURL)
      await send.click()
      assert.equal((await changed).postDataJSON().category,'location')
      await receipt.waitFor()
      assert.ok(!(await receipt.innerText()).includes(hoursReference))
      assert.deepEqual(destinations,[reportsURL])
      assert.equal(await separate.count(),0)
    } finally {
      page.off('request',observeReport)
    }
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
    await verifySummaries(examples.filter(item=>item.market==='au').map(item=>item.id))
    assert.equal(await access.count(),0)
    assert.deepEqual(await page.locator('article b').allTextContents(),
      ['Free','A$12.50 / person','Free','A$5 / person','Price unknown','Free'])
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
    await verifySponsor(page,'au')
    await verifySummaries(['au-01','au-03'])
    await page.getByRole('link',{name:/Twilight Kite Picnic/}).click()
    await page.getByText('Back to results').waitFor()
    await verifySummaries(['au-03'])
    await page.getByText('Back to results').click()
    await check(2)
    await page.locator('select').selectOption({label:'Harris Park'})
    await page.locator('form button').click()
    await page.getByText('No matches in this sample').waitFor()
    await verifySummaries([])
    await verifySponsor(page)
    await page.getByText('Show all Sydney examples').click()
    await check(6)
    await page.getByPlaceholder('Any price').fill('-1')
    await page.locator('form button').click()
    await page.getByRole('alert').waitFor()
    await verifySponsor(page)
    assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-invalid')),'true')
    await page.route(url+'/**/*.css', route=>route.abort())
    await page.goto(url+'/au')
    await page.getByText('Reload styles').waitFor()
    await page.unroute(url+'/**/*.css')
    await page.getByText('Reload styles').click()
    await check(6)
    assert.deepEqual(errors,[])
    await page.route(url+'/**/*.js', route=>route.abort())
    await page.goto(url+'/in')
    await page.getByText('try again').waitFor()
    await page.unroute(url+'/**/*.js')
    await page.getByText('try again').click()
    await check(6)
    const auCatalogue = url+'/api/catalogue/au'
    const items = id => ({items:examples.filter(item=>item.id===id)})
    const headers = {'X-CityTau-Refresh-Ms':'3600000'}
    // The browser runs in Los Angeles. Filter on the Sydney start date even
    // when an event crosses midnight or the clock moves back during the event.
    const sessions = [
      {...items('au-01').items[0],starts:'2027-02-06T23:30:00+11:00',ends:'2027-02-07T00:30:00+11:00'},
      {...items('au-02').items[0],starts:'2027-04-04T02:50:00+11:00',ends:'2027-04-04T02:05:00+10:00'},
    ]
    await page.route(auCatalogue,route=>route.fulfill({headers,json:{items:sessions}}),{times:5})
    for (const [date,id,label] of [
      ['2027-02-06','au-01',/^Sat,? 6 Feb 2027 · 23:30 – Sun,? 7 Feb 2027 · 00:30 UTC\+11$/],
      ['2027-04-04','au-02',/^Sun,? 4 Apr 2027 · 02:50 UTC\+11 – 02:05 UTC\+10$/],
    ]) {
      const listURL = url+'/au?date='+date
      const detailURL = listURL+'&id='+id
      await page.goto(listURL)
      await check(1)
      await page.locator('.hero').getByText('Dates and times in Sydney',{exact:true}).waitFor()
      await page.locator('article').getByText(label).waitFor()
      await verifyShare(listURL)
      const link = page.locator('article h3 a')
      checkShareValue(await link.evaluate(a=>a.href),detailURL)
      await link.click()
      await page.getByText('Back to results').waitFor()
      await check(1)
      await page.locator('article').getByText(label).waitFor()
      await verifyShare(detailURL)
    }
    await page.goto(url+'/au?date=2027-02-07')
    await page.getByText('No matches in this sample').waitFor()
    await check(0)
    await verifyShare(url+'/au?date=2027-02-07')
    await page.route(auCatalogue, route=>route.abort(),{times:1})
    await page.goto(url+'/%61u?id=au-01&notes=ignored#private')
    await page.getByText(/Couldn’t load listings/).waitFor()
    assert.equal(await page.locator('article').count(),0)
    let release
    const pending = new Promise(resolve=>{ release=resolve })
    await page.route(auCatalogue, async route=>{
      await pending
      await route.continue()
    },{times:1})
    await page.getByRole('button',{name:'Retry'}).click()
    await page.getByText(/Checking listings/).waitFor()
    assert.equal(await page.title(),'Weekend events · Sydney | CityTau')
    assert.equal(await page.locator('article').count(),0)
    release()
    await page.getByRole('link',{name:'Directions to Parramatta'}).waitFor()
    await verifyShare(url+'/au?id=au-01')
    let finish
    let requests = 0
    const countReports = request => {
      if (request.url() === url+'/api/reports') requests++
    }
    page.on('request',countReports)
    const delayed = new Promise(resolve=>{finish=resolve})
    await page.route(url+'/api/reports', async route=>{
      await delayed
      await route.continue()
    },{times:1})
    await issue.selectOption('price')
    const pendingSubmission = page.waitForRequest(reportsURL)
    await send.click()
    assert.equal(await page.getByRole('button',{name:'Sending…'}).getAttribute('aria-disabled'),'true')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Shift+Tab')
    const map = page.getByRole('link',{name:'Directions to Parramatta'})
    assert.ok(await map.evaluate(el=>el===document.activeElement))
    // Hiding removes the stale detail, but the pending POST belongs to this listing.
    const sendingReport = page.getByRole('button',{name:'Sending…'})
    const setHidden = hidden => page.evaluate(value=>{
      Object.defineProperties(document,{
        hidden:{configurable:true,value},
        visibilityState:{configurable:true,value:value?'hidden':'visible'},
      })
      document.dispatchEvent(new Event('visibilitychange'))
    },hidden)
    try {
      assert.deepEqual((await pendingSubmission).postDataJSON(),{listing_id:'au-01',category:'price'})
      await setHidden(true)
      await page.locator('article').waitFor({state:'detached'})
      assert.equal(await map.count(),0)
      assert.equal(await sendingReport.count(),0)
      const reloaded = page.waitForResponse(auCatalogue)
      await setHidden(false)
      assert.ok((await reloaded).ok())
      await sendingReport.waitFor()
      checkShareValue(page.url(),url+'/au?id=au-01')
      assert.equal(await issue.inputValue(),'price')
      assert.ok(await issue.isDisabled())
      assert.equal(await sendingReport.getAttribute('aria-disabled'),'true')
      assert.equal(requests,1)
      await sendingReport.press('Shift+Tab')
      assert.ok(await map.evaluate(el=>el===document.activeElement))
    } finally {
      finish()
      await page.evaluate(()=>{
        delete document.hidden
        delete document.visibilityState
      })
    }
    await receipt.waitFor()
    page.off('request',countReports)
    assert.equal(requests,1)
    assert.ok(await map.evaluate(el=>el===document.activeElement))
    assert.ok(await map.evaluate(el=>el.relList.contains('noreferrer')))
    await verifyReportPrivacy(url+'/au?id=au-01')
    await page.reload()
    await map.waitFor()
    assert.equal(await receipt.count(),0)
    await page.goto(url+'/au?max=15&id=au-01&notes=ignored#private')
    await map.waitFor()
    // The first attempt reached the queue. A withdrawal before the retry
    // only confirms that the second attempt could not be accepted.
    await issue.selectOption('contact')
    const lostReference = await dropSavedReply('contact')
    await page.route(auCatalogue, route=>route.fulfill({headers,json:items('au-02')}))
    await page.route(reportsURL, route=>route.fulfill({status:404}))
    const notSent = page.getByText('Report not sent on this attempt. The listing was unavailable.',{exact:true})
    const retryReport = page.waitForRequest(reportsURL)
    await page.keyboard.press('Enter')
    assert.deepEqual((await retryReport).postDataJSON(),{listing_id:'au-01',category:'contact'})
    await page.getByText(/This example isn/).waitFor()
    await notSent.waitFor()
    assert.ok(await notSent.evaluate(el=>el===document.activeElement))
    assert.equal(await unconfirmed.count(),0)
    assert.ok(!(await page.locator('body').innerText()).includes(lostReference))
    assert.equal(await receipt.count(),0)
    assert.equal(await issue.count(),0)
    await verifySponsor(page)
    await check(1)
    await page.getByPlaceholder('Any price').fill('123')
    const resultsURL = url+'/au?max=15'
    await verifyShare(resultsURL,copyResults)
    await page.evaluate(()=>{ window.denyCopy=true; window.savedLink=null; location.hash='private' })
    await copyResults.press('Enter')
    await page.getByText(/Copy the address/).waitFor()
    checkShareValue(await page.evaluate(()=>window.savedLink),null)
    checkShareValue(await manualLink.inputValue(),resultsURL)
    await page.keyboard.press('Tab')
    assert.ok(await manualLink.evaluate(el=>el===document.activeElement && el.readOnly &&
      el.selectionStart===0 && el.selectionEnd===el.value.length))

    async function reopenForReport() {
      await page.route(auCatalogue,route=>route.fulfill({headers,json:items('au-01')}),{times:1})
      await page.goto(url+'/au?id=au-01')
      await issue.selectOption('hours')
      assert.equal(await notSent.count(),0)
    }
    // A failed catalogue refresh must not obscure the failed submission.
    await reopenForReport()
    await page.route(auCatalogue,route=>route.fulfill({status:503}),{times:1})
    await send.press('Enter')
    const retryAfterReport = page.getByRole('button',{name:'Retry'})
    await retryAfterReport.waitFor()
    await notSent.waitFor()
    assert.ok(await retryAfterReport.evaluate(el=>el===document.activeElement))
    assert.equal(await page.locator('article').count(),0)
    await retryAfterReport.press('Enter')
    await page.getByText(/This example isn/).waitFor()
    await check(1)
    assert.equal(await receipt.count(),0)

    // A late rejection must not restart a failed catalogue behind a hidden tab.
    await reopenForReport()
    const late = Promise.withResolvers()
    await page.route(reportsURL,async route=>{
      await late.promise
      await route.fulfill({status:404})
    },{times:1})
    let reads = 0
    const countReads = request=>{ if (request.url()===auCatalogue) reads++ }
    page.on('request',countReads)
    try {
      await page.route(auCatalogue,route=>route.fulfill({status:503}),{times:1})
      const started = page.waitForRequest(reportsURL)
      await send.click()
      await started
      await setHidden(true)
      await setHidden(false)
      await retryAfterReport.waitFor()
      await setHidden(true)
    } finally {
      late.resolve()
    }
    await notSent.waitFor()
    await setHidden(false)
    assert.equal(await retryAfterReport.count(),1)
    assert.equal(reads,1)
    await retryAfterReport.click()
    await page.getByText(/This example isn/).waitFor()
    assert.equal(reads,2)
    page.off('request',countReads)

    // Moving away from the pending button cancels automatic notice focus.
    await reopenForReport()
    const withdrawn = Promise.withResolvers()
    await page.route(url+'/api/reports',async route=>{
      await withdrawn.promise
      await route.fulfill({status:404})
    },{times:1})
    try {
      await send.press('Enter')
      await page.getByRole('button',{name:/Sending/}).waitFor()
      await page.keyboard.press('Shift+Tab')
      assert.ok(await map.evaluate(el=>el===document.activeElement))
    } finally {
      withdrawn.resolve()
    }
    await page.getByText(/This example isn/).waitFor()
    await notSent.waitFor()
    assert.equal(await notSent.evaluate(el=>el===document.activeElement),false)
    await page.goto(url+'/au?area=Blacktown&id=au-03')
    await page.getByText('No matches in this sample').waitFor()
    assert.equal(await notSent.count(),0)
    await verifySponsor(page)
    assert.equal(page.url(),url+'/au?area=Blacktown')
    await check(0)
    await page.getByText('Show all Sydney examples').click()
    await check(1)
    await page.locator('article h3 a').click()
    const detailName = await page.locator('article h2').innerText()
    assert.ok((await page.title()).includes(detailName))
    await page.route(auCatalogue, route=>route.fulfill({json:{items:[]}}))
    const restoredTitle = await page.evaluate(()=>{
      window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
      return document.title
    })
    assert.equal(restoredTitle,'Weekend events · Sydney | CityTau')
    await page.getByText('No current examples in Sydney').waitFor()
    await verifyIndexing(page)
    await verifySponsor(page)
    await check(0)
    assert.equal(await page.locator('.alternatives a').count(),0)
    assert.equal(await page.getByText('Show all Sydney examples').count(),0)
    await page.route(auCatalogue, route=>route.fulfill({headers,json:items('in-01')}),{times:1})
    await page.goto(url+'/au')
    await page.getByRole('button',{name:'Retry'}).waitFor()
    await check(0)
    await page.route(url+'/api/catalogue/in', route=>route.fulfill({headers,json:items('in-01')}))
    await page.goto(url+'/au')
    await page.getByText('No current examples in Sydney').waitFor()
    await verifySponsor(page)
    await page.locator('nav a[href="/in"]').click()
    await check(1)
    await verifySponsor(page,'in')

    // Leave an event open across its deadline. Hold the next response to
    // check that the old detail and directions disappear before it arrives.
    await page.clock.install()
    let refreshes = 0
    let resume
    const nextCatalogue = new Promise(resolve=>{ resume=resolve })
    await page.route(auCatalogue, async route=>{
      if (++refreshes===1) return route.fulfill({headers,json:items('au-01')})
      await nextCatalogue
      await route.fulfill({json:{items:[]}})
    })
    await page.goto(url+'/au?id=au-01')
    await map.waitFor()
    try {
      await page.clock.fastForward(3600001)
      await page.getByText(/Checking listings/).waitFor()
      assert.equal(await page.locator('article').count(),0)
      assert.equal(await map.count(),0)
      assert.equal(await page.title(),'Weekend events · Sydney | CityTau')
    } finally {
      resume()
    }
    await page.getByText('No current examples in Sydney').waitFor()
    await page.clock.fastForward(3600001)
    assert.equal(refreshes,2)

    // The expired event's summary must disappear even while the list reloads.
    await page.route(auCatalogue, route=>route.fulfill({
      headers,json:{items:[...items('au-01').items,...items('au-02').items]},
    }),{times:1})
    await page.goto(url+'/au')
    await check(2)
    await verifySummaries(['au-01','au-02'])
    let releaseList
    const listPending = new Promise(resolve=>{ releaseList=resolve })
    await page.route(auCatalogue, async route=>{
      await listPending
      await route.fulfill({headers,json:items('au-02')})
    },{times:1})
    try {
      await page.clock.fastForward(3600001)
      await page.getByText(/Checking listings/).waitFor()
      await verifySummaries([])
    } finally {
      releaseList()
    }
    await check(1)
    await verifySummaries(['au-02'])

    // A report can finish after its detail has already expired. Keep the
    // visitor's new budget edit and announce the failed submission in place.
    const lateReport = Promise.withResolvers()
    await page.route(url+'/api/reports',async route=>{
      await lateReport.promise
      await route.fulfill({status:404})
    },{times:1})
    await page.route(auCatalogue,route=>route.fulfill({
      headers:{'X-CityTau-Refresh-Ms':'5000'},json:items('au-01'),
    }),{times:1})
    await page.goto(url+'/au?id=au-01')
    await issue.selectOption('hours')
    await page.route(auCatalogue,route=>route.fulfill({headers,json:items('au-02')}),{times:1})
    const draftBudget = page.getByPlaceholder('Any price')
    try {
      const posting = page.waitForRequest(url+'/api/reports')
      await send.press('Enter')
      await posting
      await page.clock.fastForward(5001)
      await page.getByText(/This example isn/).waitFor()
      assert.equal(await notSent.count(),0)
      await draftBudget.fill('9.50')
    } finally {
      lateReport.resolve()
    }
    await notSent.waitFor()
    assert.equal(await receipt.count(),0)
    assert.equal(await issue.count(),0)
    assert.equal(await map.count(),0)
    assert.equal(page.url(),url+'/au')
    await verifySummaries(['au-02'])
    assert.equal(await draftBudget.inputValue(),'9.50')
    assert.ok(await draftBudget.evaluate(el=>el===document.activeElement))

    // Expiry elsewhere in the market must not lose a pending report or
    // the acknowledgement for a detail that remains available.
    let reports = 0
    let releaseReport
    const holdReport = new Promise(resolve=>{ releaseReport=resolve })
    await page.route(url+'/api/reports', async route=>{
      reports++
      await holdReport
      await route.fulfill({json:{reference:'a'.repeat(32)}})
    })
    let expired = -1
    await page.route(auCatalogue, route=>route.fulfill({
      headers:{'X-CityTau-Refresh-Ms':'5000'},
      json:{items:examples.filter(row=>row.market==='au').slice(Math.max(0,expired++))},
    }))
    await page.goto(url+'/au?id=au-03')
    await issue.focus()
    const categoryRefresh = page.waitForResponse(auCatalogue)
    await page.clock.fastForward(5001)
    await categoryRefresh
    assert.ok(await issue.evaluate(el=>el===document.activeElement))
    await issue.selectOption('price')
    const postedReport = page.waitForRequest(url+'/api/reports')
    await send.click()
    await postedReport
    const advance = async () => {
      const response = page.waitForResponse(auCatalogue)
      await page.clock.fastForward(5001)
      await response
      await page.locator('article').first().waitFor()
    }
    try {
      await advance()
      assert.equal(await issue.isDisabled(),true)
      assert.ok(await sendingReport.evaluate(el=>el===document.activeElement))
    } finally {
      releaseReport()
    }
    await receipt.waitFor()
    const savedReceipt = await receipt.innerText()
    assert.ok(await receipt.evaluate(el=>el===document.activeElement))
    await advance()
    checkShareValue(await receipt.innerText(),savedReceipt)
    assert.ok(await receipt.evaluate(el=>el===document.activeElement))
    assert.equal(reports,1)
    await advance()
    await page.getByText(/This example isn/).waitFor()
    assert.equal(await receipt.count(),0)
    await verifyShare(url+'/au',copyResults)

    // The report can finish while the replacement catalogue is still loading.
    // Interacting during that gap cancels the pending focus transfer.
    for (const interrupt of [false,true]) {
      const catalogueGate = Promise.withResolvers()
      const reportGate = Promise.withResolvers()
      let submissions = 0
      const completeReport = async route=>{
        submissions++
        await reportGate.promise
        await route.fulfill({json:{reference:'b'.repeat(32)}})
      }
      await page.route(reportsURL,completeReport)
      try {
        // Refresh before the pending report reaches its ten-second timeout.
        await page.route(auCatalogue,route=>route.fulfill({
          headers:{'X-CityTau-Refresh-Ms':'5000'},json:items('au-01'),
        }),{times:1})
        await page.goto(url+'/au?id=au-01')
        await issue.selectOption('hours')
        await page.route(auCatalogue,async route=>{
          await catalogueGate.promise
          await route.fulfill({headers,json:items('au-01')})
        },{times:1})
        const submitted = page.waitForRequest(reportsURL)
        await send.press('Enter')
        await submitted
        await page.clock.fastForward(5001)
        await page.getByText(/Checking listings/).waitFor()
        assert.equal(await sendingReport.count(),0)
        if (interrupt) await page.keyboard.press('Escape')
        const reply = page.waitForResponse(reportsURL)
        reportGate.resolve()
        await (await reply).finished()
        catalogueGate.resolve()
        await receipt.waitFor()
        assert.equal(await receipt.evaluate(el=>el===document.activeElement),!interrupt)
        assert.equal(submissions,1)
      } finally {
        reportGate.resolve()
        catalogueGate.resolve()
        await page.unroute(reportsURL,completeReport)
      }
    }

    for (const [market,area,other,type,value] of [
      ['in','Rajinder Nagar','Mukherjee Nagar','time','18:30'],
      ['au','Parramatta','Blacktown','date','2027-02-07'],
    ]) {
      const endpoint = url+'/api/catalogue/'+market
      const appliedURL = url+'/'+market+'?'+new URLSearchParams({area})
      const rows = examples.filter(row=>row.market===market)
      await page.route(endpoint,route=>route.fulfill({headers,json:{items:rows}}))
      await page.goto(appliedURL)
      await check(2)
      const locality = page.locator('form select')
      const when = page.locator('input[type='+type+']')
      const amount = page.getByPlaceholder('Any price')
      await locality.selectOption({label:other})
      await when.fill(value)
      await amount.fill('123.45')
      await amount.evaluate(el=>el.setSelectionRange(1,3))
      const refreshed = page.waitForResponse(endpoint)
      await page.clock.fastForward(3600001)
      await refreshed
      await check(2)
      assert.deepEqual(await amount.evaluate(el=>[
        el.value,document.activeElement===el,el.selectionStart,el.selectionEnd,
      ]),['123.45',true,1,3])
      assert.equal(await locality.inputValue(),other)
      assert.equal(await when.inputValue(),value)
      assert.deepEqual(await page.locator('article > strong').allTextContents(),[area,area])
      await verifyShare(appliedURL)

      // A visitor interacting elsewhere during a slow refresh should not
      // be pulled back into the budget field when results reappear.
      await amount.focus()
      let continueLoad
      const waiting = new Promise(resolve=>{ continueLoad=resolve })
      await page.route(endpoint,async route=>{
        await waiting
        await route.fulfill({headers,json:{items:rows}})
      },{times:1})
      try {
        await page.clock.fastForward(3600001)
        await page.getByText(/Checking listings/).click()
      } finally {
        continueLoad()
      }
      await check(2)
      assert.equal(await amount.evaluate(el=>document.activeElement===el),false)
      assert.equal(await amount.inputValue(),'123.45')

      // Expiring the whole catalogue hides the form but keeps its draft.
      await page.route(endpoint,route=>route.fulfill({json:{items:[]}}),{times:1})
      await page.clock.fastForward(3600001)
      const recheck = page.getByRole('button',{name:'Check again',exact:true})
      await recheck.waitFor()
      await check(0)
      assert.equal(await amount.count(),0)
      await verifyShare(appliedURL)

      let resumeRecheck
      const pendingRecheck = new Promise(resolve=>{ resumeRecheck=resolve })
      await page.route(endpoint,async route=>{
        await pendingRecheck
        await route.fulfill({headers,json:{items:rows}})
      },{times:1})
      try {
        await recheck.press('Enter')
        await page.getByText(/Checking listings/).waitFor()
        assert.equal(await recheck.count(),0)
        assert.equal(await page.locator('article').count(),0)
        // Interaction during the wait cancels the requested heading focus.
        await page.keyboard.press('Escape')
      } finally {
        resumeRecheck()
      }
      await check(2)
      assert.equal(await page.evaluate(()=>document.activeElement===document.body),true)
      assert.equal(await locality.inputValue(),other)
      assert.equal(await when.inputValue(),value)
      assert.equal(await amount.inputValue(),'123.45')
      assert.deepEqual(await page.locator('article > strong').allTextContents(),[area,area])
      await verifyDeniedShare(appliedURL)

      await amount.fill('-1')
      await page.getByRole('button',{name:'Apply filters'}).click()
      await page.locator('#amount-error').waitFor()
      await page.route(endpoint,route=>route.abort(),{times:1})
      await page.clock.fastForward(3600001)
      await page.getByRole('button',{name:'Retry'}).click()
      await check(2)
      await page.locator('#amount-error').waitFor()
      assert.equal(await amount.inputValue(),'-1')
      await verifySponsor(page)
      await verifyShare(appliedURL)
      await page.getByRole('link',{name:'Reset',exact:true}).click()
      await check(6)
      assert.equal(await amount.inputValue(),'')
      assert.equal(await locality.inputValue(),'')
      assert.equal(await when.inputValue(),'')

      // Accept the local amount shown on a card. Only digits and an optional
      // decimal fraction should reach the applied filter and copied link.
      const delhi = market==='in'
      await amount.fill(delhi?'A$12.50':'₹1,250')
      await amount.press('Enter')
      await page.locator('#amount-error').waitFor()
      assert.ok(await amount.evaluate(el=>document.activeElement===el))
      await amount.fill(delhi?'₹1,250':'A$12.50')
      await amount.press('Enter')
      const plain = delhi?'1250':'12.50'
      await page.waitForURL(url+'/'+market+'?max='+plain)
      await check(delhi?2:5)
      assert.equal(await amount.inputValue(),plain)
      await verifyShare(url+'/'+market+'?max='+plain)
    }
    assert.deepEqual(errors,[])
    await page.close()
    console.log('Guest journey passed at',width)
  }
} finally {
  await browser?.close()

}
