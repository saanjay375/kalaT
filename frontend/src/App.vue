<script setup>
import {onBeforeUnmount, onMounted, ref} from 'vue'
import {budgetInput, closingNote, lowestPriceOption, readFilters, resolveArea, searchParams, matches, formatCost, filterAlternatives} from './discovery.js'
import {areas as marketAreas, formatEventTime, marketRoute} from './catalogue.js'
import ListingDetails from './ListingDetails.vue'
import {nearbyDates} from './nearbyDates.js'
import ReportCorrection from './ReportCorrection.vue'

defineEmits(['recheck'])
const outcome = ref(null)
const skip = ref(null)
const recheck = ref(null)
defineExpose({focusOutcome: () => (recheck.value ?? outcome.value)?.focus()})
const props = defineProps({
  catalogue: { type: Array, required: true },
  correctionFor: { type: Function, required: true },
  draftFor: { type: Function, required: true },
  rememberNotices: { type: Function, required: true },
})

const route = marketRoute(location.pathname)
const {market} = route
const au = market === 'au'
const city = au ? 'Sydney' : 'Delhi'
const areas = marketAreas[market]
const params = new URLSearchParams(location.search)
const applied = readFilters(market, params)
applied.area = resolveArea(market, applied.area, areas)
const rows = props.catalogue
const filtered = rows.filter(item => matches(item, applied))
const alternatives = rows.length && !filtered.length ? filterAlternatives(market,rows,applied) : []
const budgetOption = filtered.length ? null : lowestPriceOption(market, rows, applied)
const dateOptions = au && !filtered.length ? nearbyDates(rows, applied) : []
const labels = {
  area: au ? 'Any suburb' : 'Any locality',
  date: 'Any date',
  time: 'Any time',
  max: 'No price limit',
}
const current = filtered.find(item => item.id === params.get('id'))
const correction = props.correctionFor(current?.id)
const link = (filters, id) => {
  const query = searchParams(market, filters)
  if (id) query.set('id', id)
  return '/' + market + (query.size ? '?' + query : '')
}
const listURL = link(applied)
const draft = props.draftFor(listURL, applied)
const {form, validation} = draft
const invalidArea = !!params.get('area') && !applied.area
const {unknownPath, invalidFilters, invalid} = props.rememberNotices({
  unknownPath: route.unknownPath,
  invalid: params.has('id') && !current,
  invalidFilters: invalidArea || ['time','date','max'].some(key =>
    params.get(key) && params.get(key) !== applied[key]),
})
const showSponsor = import.meta.env.VITE_SHOW_SPONSOR !== '0' && filtered.length > 0 &&
  !current && !invalid && !unknownPath && !invalidFilters
const warningIds = [unknownPath && 'page-warning', invalidFilters && 'filter-warning',
  invalid && 'listing-warning'].filter(Boolean).join(' ') || undefined
const showCopy = import.meta.env.VITE_SHOW_COPY !== '0'
const shareURL = new URL(link(applied,current?.id), location.origin).href
history.replaceState(null,'',shareURL)
const budget = ref(null)
const filters = ref(null)
const share = ref('')
const copyFailed = ref(false)
const results = current ? [current] : filtered
document.title = (current?.name || (au ? 'Weekend events' : 'Study libraries')) + ' · ' + city + ' | CityTau'
onBeforeUnmount(() => {
  if (document.hidden) return
  const field = document.activeElement
  if (document.hasFocus() && (field === skip.value || field === outcome.value)) {
    draft.edit = {target:field === skip.value ? 'skip' : 'heading'}
    return
  }
  if (!filters.value?.contains(field) || !field.name || !document.hasFocus()) return
  draft.edit = { name:field.name }
  if (field === budget.value) {
    draft.edit.range = [field.selectionStart, field.selectionEnd, field.selectionDirection]
  }
})
onMounted(() => {
  const edit = draft.edit
  draft.edit = null
  if (!edit || !document.hasFocus() || document.activeElement !== document.body) return
  if (edit.target) {
    (edit.target === 'skip' ? skip.value : outcome.value)?.focus()
    return
  }
  const field = filters.value?.elements.namedItem(edit.name)
  if (!field) return
  field.focus()
  if (edit.range && field === budget.value) field.setSelectionRange(...edit.range)
})
function submit() {
  const max = budgetInput(market, form.max)
  if (max === null) {
    validation.value = 'Enter zero or more with up to two decimal places, for example ' + (au ? 'A$12.50' : '₹1,250') + '.'
    budget.value.focus()
    return
  }
  location.assign(link({...form, max}))
}
function when(item) {
  if (!au) {
    if (item.open === item.close) return 'Open 24 hours'
    return item.open + ' – ' + item.close + (item.close < item.open ? ' next day' : '')
  }
  return formatEventTime(item)
}
async function copy() {
  if (!showCopy) return
  try {
    await navigator.clipboard.writeText(shareURL)
    copyFailed.value = false
    share.value = 'Link copied for this preview.'
  } catch {
    copyFailed.value = true
    share.value = 'Copy the address below to save this view.'
  }
}
</script>
<template>
  <a ref="skip" class="skip" href="#listing-content" @click.prevent="outcome?.focus()">
    {{ current ? 'Skip to listing' : 'Skip to results' }}
  </a>
  <header>
    <a class="logo" :href="'/'+market">
      <svg viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2">
        <path d="M12 22Q3 14 4 9A8 8 0 1 1 20 9Q21 14 12 22Z"/><circle cx="12" cy="9" r="3"/>
      </svg>CityTau
    </a>
    <nav aria-label="City">
      <a href="/in" :aria-current="!au?'page':null">Delhi</a>
      <a href="/au" :aria-current="au?'page':null">Sydney</a>
    </nav>
  </header>
  <section class="hero" :class="{sydney:au}">
    <strong>{{ city }} &nbsp; / &nbsp; {{ au?'Weekend guide':'Student guide' }}</strong>
    <h1>{{ au?'Your weekend, sorted.':'Find a study spot that fits.' }}</h1>
    <p v-if="au">Dates and times in Sydney</p>
    <p v-else id="venue-hours">Venue hours in Delhi time · Monthly plans may limit access</p>
  </section>
  <p class="notice">Guest preview · Fictional listings and prices</p>
  <form v-if="!current && rows.length" ref="filters" autocomplete="off" @submit.prevent="submit">
    <label>{{ au?'Suburb':'Locality' }}
      <select name="area" v-model="form.area">
        <option value="">All {{ city }}</option>
        <option v-for="area in areas" :key="area">{{ area }}</option>
      </select>
    </label>
    <label v-if="au">Event date<input name="date" type="date" min="0001-01-01" max="9999-12-31" v-model="form.date"></label>
    <label v-else>Open at<input name="time" type="time" aria-describedby="venue-hours" v-model="form.time"></label>
    <label>{{ au?'Max A$ per person':'Max ₹ per month' }}
      <input ref="budget" name="max" type="text" inputmode="decimal" v-model="form.max" placeholder="Any price"
        :aria-invalid="!!validation" :aria-describedby="validation ? 'amount-error' : undefined"
        @input="validation=''">
    </label>
    <button class="primary">Apply filters</button>
    <a :href="'/'+market">Reset</a>
    <span v-if="validation" id="amount-error" role="alert">{{ validation }}</span>
  </form>
  <aside v-if="showSponsor && !validation" class="sponsor" aria-label="Sponsored placement">
    <div id="sponsor-disclosure">
      <strong>Sponsored by CogTeo</strong>
      <p>{{ au ? 'Preparing for a school entrance test in Sydney?' : 'Preparing for the UPSC exam in Delhi?' }}</p>
      <p>CityTau and CogTeo share the same owner.</p>
    </div>
    <a :href="au ? 'https://cogteo.com/au' : 'https://cogteo.com/in'"
      rel="noreferrer sponsored" aria-describedby="sponsor-disclosure">
      Explore CogTeo {{ au ? 'Australia' : 'India' }}
    </a>
  </aside>
  <div class="row">
    <a v-if="current" :href="listURL">Back to results</a>
    <h2 v-else ref="outcome" id="listing-content" tabindex="-1" :aria-describedby="warningIds">{{ au?'Weekend events':'Study libraries' }} <small>{{ filtered.length }}</small></h2>
    <button v-if="showCopy" aria-describedby="share-scope" @click="copy">{{ invalid ? 'Copy results link' : 'Copy link' }}</button>
  </div>
  <template v-if="showCopy">
    <p id="share-scope" v-if="current">Links show your selected listing and applied filters, including any budget.</p>
    <p id="share-scope" v-else>Results links include your applied filters, including any budget. They contain no individual listing.</p>
    <p role="status">{{ share }}</p>
    <input v-if="copyFailed" aria-label="Preview link" readonly :value="shareURL" @focus="$event.target.select()">
  </template>
  <p v-if="unknownPath" id="page-warning">Page unavailable. Showing the {{ city }} guide.</p>
  <p v-if="invalidFilters" id="filter-warning">Some filters in this link were invalid and have been cleared.</p>
  <p v-if="invalid" id="listing-warning">This example isn’t in your results. It may no longer be available.</p>
  <p v-if="!current && applied.max">Listings with unknown prices are excluded.</p>
  <div class="grid" :class="{detail:current}">
    <article v-for="item in results" :key="item.id">
      <strong>{{ item.area }}</strong>
      <h2 v-if="current" :ref="el => outcome = el" id="listing-content" tabindex="-1" :aria-describedby="warningIds">{{ item.name }}</h2>
      <h3 v-else><a :href="link(applied,item.id)">{{ item.name }}</a></h3>
      <p><template v-if="!au">Venue hours · </template>{{ when(item) }}</p>
      <p v-if="!au && applied.time && item.open !== item.close" class="until-close">
        {{ closingNote(item, applied.time) }}
      </p>
      <p v-if="item.summary">{{ item.summary }}</p>
      <div class="features"><span v-for="feature in item.features" :key="feature">{{ feature }}</span></div>
      <b>{{ formatCost(item) }}</b>
      <p v-if="!au" class="plan-access">
        <template v-if="item.monthlyAccess === 'full'">Monthly access · All opening hours</template>
        <template v-else-if="item.monthlyAccess">Monthly access · {{ item.monthlyAccess.slot }}</template>
        <template v-else>Monthly access unknown. Confirm included hours.</template>
      </p>
      <ListingDetails v-if="current" :item="item" :catalogue="rows" />
      <ReportCorrection v-if="current" :state="correction" />
    </article>
  </div>
  <section class="empty" v-if="!rows.length">
    <h3 id="empty-market">No current examples in {{ city }}</h3>
    <p>Check for new listings without losing your filters.</p>
    <button ref="recheck" class="primary" aria-describedby="empty-market" @click="$emit('recheck')">Check again</button>
  </section>
  <section class="empty" v-else-if="!filtered.length">
    <h3>No matches in this sample</h3>
    <template v-if="dateOptions.length">
      <p id="other-dates">Other dates matching your filters</p>
      <ul class="date-options" aria-labelledby="other-dates">
        <li v-for="option in dateOptions" :key="option.date">
          <a :href="link(option.filters)">
            {{ option.label }} · {{ option.count }} {{ option.count === 1 ? 'event' : 'events' }}
          </a>
        </li>
      </ul>
    </template>
    <div v-if="budgetOption" class="budget-option">
      <p>Lowest listed price that fits your other filters</p>
      <a :href="link(budgetOption.filters)">Set limit to {{ budgetOption.label }}</a>
    </div>
    <template v-if="alternatives.length">
      <p>Remove one filter and keep the others.</p>
      <ul class="alternatives">
        <li v-for="option in alternatives" :key="option.key">
          <a :href="link(option.filters)" :aria-describedby="option.key === 'max' ? 'price-note' : undefined">
            {{ labels[option.key] }} · {{ option.count }} {{ option.count === 1 ? 'result' : 'results' }}
          </a>
        </li>
      </ul>
      <p v-if="alternatives.some(option => option.key === 'max')" id="price-note">
        Removing the price limit may include listings with unknown prices.
      </p>
    </template>
    <p v-else-if="!budgetOption && !dateOptions.length">Try a different {{ au?'date or suburb':'time or locality' }}, or increase your budget.</p>
    <a :href="'/'+market">Show all {{ city }} examples</a>
  </section>
  <footer>CityTau · Local preview only</footer>
</template>

<style scoped>
.skip {
  position: fixed;
  top: 10px;
  left: 10px;
  z-index: 2;
  transform: translateY(calc(-100% - 20px));
  padding: 12px 16px;
  border-radius: 10px;
  background: #fff6e8;
  color: #683914;
}
.skip:focus { transform: none; }
.skip:focus, #listing-content:focus { outline: 3px solid #1955ca; outline-offset: 3px; }
article > p { overflow-wrap: anywhere; }
#share-scope { font-size: 14px; }
.alternatives, .date-options {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  list-style: none;
  padding: 0;
  margin: 0 0 12px;
}
.empty a { display: inline-flex; align-items: center; min-height: 44px; }
.empty a:focus-visible { outline: 3px solid currentColor; outline-offset: 3px; }
.budget-option p { margin-bottom: 0; }
.budget-option a { font-weight: 700; overflow-wrap: anywhere; }
.alternatives a, .date-options a {
  background: #fff6e8;
  border: 1px solid #dfbd99;
  border-radius: 12px;
  padding: 10px 14px;
  color: #683914;
}
.alternatives a:hover, .date-options a:hover { background: #ffebce; }
#price-note { font-size: 14px; margin-bottom: 4px; }
@media (max-width: 670px) {
  .alternatives li, .alternatives a, .date-options li, .date-options a { width: 100%; }
}
.sponsor {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  column-gap: 16px;
  margin-top: 16px;
  padding: 10px 16px;
  border: 1px solid #ecd9c4;
  border-radius: 14px;
  background: #fffbf5;
  color: #683914;
  font-size: 15px;
}
.sponsor p { margin: 0; font-size: 14px; color: #664f42; }
.sponsor a {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: #803912;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.sponsor a:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
</style>
