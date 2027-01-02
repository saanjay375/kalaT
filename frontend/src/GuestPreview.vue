<script setup>
import { onMounted, onUnmounted, reactive, shallowRef, ref, watch } from 'vue'
import App from './App.vue'
import { marketForPath, parseCatalogue } from './catalogue.js'
import { catalogueCycle } from './expiry.js'

const shellTitle = document.title
const catalogue = shallowRef(null)
const failed = ref(false)

const {refresh, clear, wake} = catalogueCycle({
  async load(signal) {
    const market = marketForPath(location.pathname)
    const response = await fetch('/api/catalogue/' + market, {
      cache: 'no-store', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    })
    if (!response.ok) throw new Error()
    const rows = parseCatalogue(await response.json(), market)
    return {rows, interval:response.headers.get('X-CityTau-Refresh-Ms')}
  },
  display(rows) {
    catalogue.value = rows
    failed.value = false
    if (!rows) document.title = shellTitle
  },
  fail() {
    if (draft) draft.edit = null
    if (correction) correction.focusTarget = ''
    failed.value = true
  },
})

// Never use a draft to build links or select results. The canonical list URL
// includes the market and only the filters the visitor has already applied.
let draft = null
function draftFor(listURL, applied) {
  if (draft?.listURL !== listURL) {
    draft = { listURL, form:reactive({...applied}), validation:ref(''), edit:null }
  }
  return draft
}

// App rewrites the address and unmounts during rechecks. Keep only the reasons
// for the fallback in this document, never the discarded query or listing ID.
const notices = {unknownPath:false, invalidFilters:false, invalid:false}
function rememberNotices(next) {
  notices.unknownPath ||= next.unknownPath
  notices.invalidFilters ||= next.invalidFilters
  notices.invalid ||= next.invalid
  return notices
}

const results = ref(null)
const retry = ref(null)
const reportNotSent = ref(false)
const reportNotice = ref(null)
let focusPendingReport = false
let focusAfterCheck = false
function manualCheck() {
  if (!failed.value && catalogue.value?.length !== 0) return
  focusAfterCheck = 'results'
  refresh()
}

// A stale response can trigger another fetch. Wait for the final view.
watch([catalogue, failed], () => {
  if (!focusAfterCheck || (!catalogue.value && !failed.value)) return
  const target = focusAfterCheck
  focusAfterCheck = false
  if (!document.hasFocus() || document.activeElement !== document.body) return
  if (failed.value) retry.value?.focus()
  else if (target === 'report') reportNotice.value?.focus()
  else results.value?.focusOutcome()
}, {flush:'post'})

function cancelFocus(event) {
  // Restoring the sending button is not a visitor moving away from the report.
  if (event?.type === 'focusin' && correction?.restoring) return
  if (correction) correction.focusTarget = ''
  focusPendingReport = false
  focusAfterCheck = false
  if (draft) draft.edit = null
}

// The results unmount while refreshing. Keep at most one correction in this
// document, scoped to the detail that survives the next catalogue check.
let correction = null
let pendingReport = null
function correctionFor(id) {
  if (!id) {
    correction = null
    return null
  }
  if (correction?.id !== id) {
    const state = reactive({
      id, category:'', sending:false, failedCategory:'', receipt:'',
      focusTarget:'', restoring:false,
      submitting() {
        if (correction !== state) return
        pendingReport = state
        reportNotSent.value = false
        focusPendingReport = true
      },
      settled() {
        if (pendingReport !== state) return
        pendingReport = null
        focusPendingReport = false
      },
      unavailable() {
        if (pendingReport !== state) return
        reportNotSent.value = true
        // Expiry already removed the detail. Leave the new form untouched.
        if (correction !== state) return
        if (focusPendingReport) focusAfterCheck = 'report'
        correction = null
        if (!document.hidden && !suspended && !failed.value) refresh()
      },
    })
    correction = state
  }
  return correction
}

let suspended = false
let departed = false
function visibilityChanged() {
  if (departed) return
  if (document.hidden) {
    cancelFocus()
    if (suspended || failed.value || catalogue.value?.length === 0) return
    suspended = true
    clear()
  } else if (suspended) {
    suspended = false
    refresh()
  }
}

function leave() {
  departed = true
  cancelFocus()
  pendingReport = null
  reportNotSent.value = false
  draft = null
  correction = null
  clear()
}

// A restored document can contain a listing that has since been withdrawn.
function restore(event) {
  if (!event.persisted) return
  departed = false
  suspended = document.hidden
  if (suspended) clear()
  else refresh()
}
const interruptions = ['pointerdown','keydown','focusin']
onMounted(() => {
  for (const event of interruptions) document.addEventListener(event, cancelFocus, true)
  window.addEventListener('blur', cancelFocus)
  window.addEventListener('pagehide', leave)
  window.addEventListener('pageshow', restore)
  window.addEventListener('focus', wake)
  document.addEventListener('visibilitychange', visibilityChanged)
  suspended = document.hidden
  if (!suspended) refresh()
})
onUnmounted(() => {
  for (const event of interruptions) document.removeEventListener(event, cancelFocus, true)
  window.removeEventListener('blur', cancelFocus)
  window.removeEventListener('pagehide', leave)
  window.removeEventListener('pageshow', restore)
  window.removeEventListener('focus', wake)
  document.removeEventListener('visibilitychange', visibilityChanged)
  leave()
})
</script>

<template>
  <p v-if="reportNotSent" ref="reportNotice" class="notice" role="alert" tabindex="-1">
    Report not sent on this attempt. The listing was unavailable.
  </p>
  <App v-if="catalogue" ref="results" :catalogue="catalogue" :correction-for="correctionFor"
    :draft-for="draftFor" :remember-notices="rememberNotices" @recheck="manualCheck" />
  <section v-else-if="failed">
    <p role="alert">Couldn’t load listings. Check your connection and retry.</p>
    <button ref="retry" class="primary" @click="manualCheck">Retry</button>
  </section>
  <p v-else role="status">Checking listings…</p>
</template>
