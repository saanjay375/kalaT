import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {preview} from 'vite'

const server = await preview({preview:{host:'127.0.0.1',port:0}})
const url = 'http://127.0.0.1:' + server.httpServer.address().port
let browser
try {
  browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || undefined})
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
    await page.goto(url+'/au/missing')
    await page.getByText(/Page unavailable/).waitFor()
    assert.equal(page.url(),url+'/au')
    await page.goto(url+'/in?area=Bad&max=-1&id=missing')
    await page.getByText(/Some filters/).waitFor()
    await page.getByText(/This example/).waitFor()
    assert.equal(page.url(),url+'/in')
    await page.goto(url+'/in')
    await check(6)
    if(process.env.PREVIEWS) await page.screenshot({path:process.env.PREVIEWS+'/delhi-'+width+'.png'})
    await page.locator('select').selectOption({label:'Rajinder Nagar'})
    await page.locator('input[type=time]').fill('01:00')
    await page.getByPlaceholder('Any price').fill('1100')
    await page.locator('form button').click()
    await check(1)
    const list = page.url()
    await page.getByText('Copy link').click()
    assert.equal(await page.evaluate(()=>window.savedLink),list)
    await page.evaluate(()=>{window.denyCopy=true})
    await page.getByText('Copy link').click()
    await page.getByText(/Copy the address/).waitFor()
    await page.locator('article a').click()
    await page.getByText('Back to results').waitFor()
    await page.reload()
    await page.getByText('Back to results').click()
    assert.equal(page.url(),list)
    await check(1)
    await page.getByText('Reset').click()
    await check(6)
    await page.locator('article a').first().click()
    await page.getByText('Back to results').waitFor()
    await page.goBack()
    await check(6)
    await page.locator('article a').last().click()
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
    await page.route('**/*.js',async route=>{
      await new Promise(resolve=>setTimeout(resolve,350))
      await route.continue()
    })
    await page.getByText('try again').click()
    await check(6)
    await page.close()
    console.log('Guest journey passed at',width)
  }
} finally {
  await browser?.close()
  await server.close()
}
