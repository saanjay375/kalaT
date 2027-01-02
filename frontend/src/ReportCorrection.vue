<script setup>
import { nextTick, ref, toRefs, watch } from 'vue'

const props = defineProps({ state: { type: Object, required: true } })
const { category, sending, failed, receipt } = toRefs(props.state)
const confirmation = ref(null)
const submitButton = ref(null)

watch(receipt, async value => {
  if (!value || document.activeElement !== submitButton.value) return
  await nextTick()
  confirmation.value?.focus()
})

async function submit() {
  if (!category.value || sending.value || receipt.value) return
  submitButton.value.focus()
  props.state.submitting()
  sending.value = true
  failed.value = false
  try {
    const response = await fetch('/api/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ listing_id: props.state.id, category: category.value }),
      signal: AbortSignal.timeout(10000),
    })
    if (response.status === 404) {
      props.state.unavailable()
      return
    }
    if (!response.ok) throw new Error()
    const { reference } = await response.json()
    if (typeof reference !== 'string' || !/^[a-f0-9]{32}$/.test(reference)) throw new Error()
    receipt.value = reference
  } catch {
    failed.value = true
  } finally {
    props.state.settled()
    sending.value = false
  }
}
</script>

<template>
  <section aria-label="Report a correction">
    <form v-if="!receipt" @submit.prevent="submit">
      <label>What needs correcting?
        <select v-model="category" :disabled="sending" required @change="failed = false">
          <option value="" disabled>Select a reason</option>
          <option value="price">Price</option>
          <option value="hours">Hours or time</option>
          <option value="location">Location</option>
          <option value="contact">Contact details</option>
          <option value="unavailable">No longer available</option>
          <option value="other">Other</option>
        </select>
      </label>
      <button ref="submitButton" aria-describedby="report-storage" class="primary" :aria-disabled="sending">{{ sending ? 'Sending…' : 'Report correction' }}</button>
    </form>
    <p v-if="failed" role="alert">We couldn’t confirm your report. Send it again with the same reason. Repeat reports share one receipt.</p>
    <div role="status">
      <p v-if="receipt" ref="confirmation" tabindex="-1">Report received. Reference {{ receipt }}</p>
    </div>
    <small id="report-storage">This computer keeps the listing ID, issue category, report time, reference and review status until deleted.</small>
  </section>
</template>

<style scoped>
section {
  width: 100%;
  border-top: 1px solid #dbe4ef;
  padding-top: 16px;
  margin-top: 16px;
  overflow-wrap: anywhere;
}
form { display: flex; }
label { min-width: min(180px, 100%); }
small { display: block; font-size: 14px; margin: 8px 0 0; }
p:focus { outline: 2px solid #1955ca; outline-offset: 3px; }
button[aria-disabled="true"] { cursor: wait; }
</style>
