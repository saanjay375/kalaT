<script setup>
import { onMounted, onUnmounted, reactive, shallowRef, ref } from 'vue'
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
    cancelFocus()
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

function cancelFocus() {
  if (draft) draft.edit = null
}

// The results unmount while refreshing. Keep at most one correction in this
// document, scoped to the detail that survives the next catalogue check.
let correction = null
function correctionFor(id) {
  if (!id) {
    correction = null
    return null
  }
  if (correction?.id !== id) {
    const state = reactive({
      id, category:'', sending:false, failed:false, receipt:'',
      unavailable() {
        // A response can arrive after the original form has unmounted.
        if (correction !== state) return
        correction = null
        refresh()
      },
    })
    correction = state
  }
  return correction
}

function leave() {
  draft = null
  correction = null
  clear()
}

// A restored document can contain a listing that has since been withdrawn.
function restore(event) {
  if (event.persisted) refresh()
}
const interruptions = ['pointerdown','keydown','focusin']
onMounted(() => {
  for (const event of interruptions) document.addEventListener(event, cancelFocus, true)
  window.addEventListener('blur', cancelFocus)
  window.addEventListener('pagehide', leave)
  window.addEventListener('pageshow', restore)
  window.addEventListener('focus', wake)
  document.addEventListener('visibilitychange', wake)
  refresh()
})
onUnmounted(() => {
  for (const event of interruptions) document.removeEventListener(event, cancelFocus, true)
  window.removeEventListener('blur', cancelFocus)
  window.removeEventListener('pagehide', leave)
  window.removeEventListener('pageshow', restore)
  window.removeEventListener('focus', wake)
  document.removeEventListener('visibilitychange', wake)
  leave()
})
</script>

<template>
  <App v-if="catalogue" :catalogue="catalogue" :correction-for="correctionFor" :draft-for="draftFor" />
  <section v-else-if="failed">
    <p role="alert">Couldn’t load listings. Check your connection and retry.</p>
    <button class="primary" @click="refresh">Retry</button>
  </section>
  <p v-else role="status">Checking listings…</p>
</template>
