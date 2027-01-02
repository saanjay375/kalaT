<script setup>
import { onMounted, onUnmounted, shallowRef, ref } from 'vue'
import App from './App.vue'

const shellTitle = document.title
const available = shallowRef(null)
const failed = ref(false)
let generation = 0

function clear() {
  generation++
  available.value = null
  failed.value = false
  document.title = shellTitle
}

async function refresh() {
  clear()
  const request = generation
  try {
    const response = await fetch('/api/available', {
      cache: 'no-store', signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) throw new Error()
    const { ids } = await response.json()
    if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) throw new Error()
    if (request === generation) available.value = new Set(ids)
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
  <App v-if="available" :available="available" @refresh="refresh" />
  <section v-else-if="failed">
    <p role="alert">Couldn’t load listings. Check your connection and retry.</p>
    <button class="primary" @click="refresh">Retry</button>
  </section>
  <p v-else role="status">Checking listings…</p>
</template>
