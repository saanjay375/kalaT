<script setup>
import { onMounted, onUnmounted, shallowRef, ref } from 'vue'
import App from './App.vue'
import { marketForPath, parseCatalogue } from './catalogue.js'

const shellTitle = document.title
const catalogue = shallowRef(null)
const failed = ref(false)
let generation = 0

function clear() {
  generation++
  catalogue.value = null
  failed.value = false
  document.title = shellTitle
}

async function refresh() {
  clear()
  const request = generation
  try {
    const market = marketForPath(location.pathname)
    const response = await fetch('/api/catalogue/' + market, {
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) throw new Error()
    const rows = parseCatalogue(await response.json(), market)
    if (request === generation) catalogue.value = rows
  } catch {
    if (request === generation) failed.value = true
  }
}

// A restored document can contain a listing that has since been withdrawn.
function restore(event) {
  if (event.persisted) refresh()
}
onMounted(() => {
  window.addEventListener('pagehide', clear)
  window.addEventListener('pageshow', restore)
  refresh()
})
onUnmounted(() => {
  window.removeEventListener('pagehide', clear)
  window.removeEventListener('pageshow', restore)
})
</script>

<template>
  <App v-if="catalogue" :catalogue="catalogue" @refresh="refresh" />
  <section v-else-if="failed">
    <p role="alert">Couldn’t load listings. Check your connection and retry.</p>
    <button class="primary" @click="refresh">Retry</button>
  </section>
  <p v-else role="status">Checking listings…</p>
</template>
