<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, toRefs, watch } from 'vue'

const props = defineProps({ state: { type: Object, required: true } })
const { category, sending, failedCategory, receipt } = toRefs(props.state)
const reasons = {
  price: 'Price',
  hours: 'Hours or time',
  location: 'Location',
  contact: 'Contact details',
  unavailable: 'No longer available',
  other: 'Other',
}
const confirmation = ref(null)
const submitButton = ref(null)
const reasonField = ref(null)

// The catalogue temporarily removes this form even if another listing expired.
// Remember only the control, scoped to this listing's in-memory report.
onBeforeUnmount(() => {
  if (document.hidden || !document.hasFocus()) return
  const active = document.activeElement
  if (active === reasonField.value) props.state.focusTarget = 'reason'
  else if (active === submitButton.value || active === confirmation.value) {
    props.state.focusTarget = 'submission'
  }
})

onMounted(() => {
  const target = props.state.focusTarget
  props.state.focusTarget = ''
  if (!target || document.hidden || !document.hasFocus() || document.activeElement !== document.body) return
  const field = target === 'reason' ? reasonField.value : confirmation.value ?? submitButton.value
  props.state.restoring = true
  try {
    field?.focus()
  } finally {
    props.state.restoring = false
  }
})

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
  const reason = category.value
  failedCategory.value = ''
  try {
    const response = await fetch('/api/reports', {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ listing_id: props.state.id, category: reason }),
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
    failedCategory.value = reason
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
        <select ref="reasonField" v-model="category" :disabled="sending" required>
          <option value="" disabled>Select a reason</option>
          <option v-for="(label, code) in reasons" :key="code" :value="code">{{ label }}</option>
        </select>
      </label>
      <button ref="submitButton" aria-describedby="report-storage" class="primary" :aria-disabled="sending">{{ sending ? 'Sending…' : 'Report correction' }}</button>
    </form>
    <p v-if="failedCategory && failedCategory !== category" role="alert">
      Your previous report may already be saved. Select “{{ reasons[failedCategory] }}” to retry it.
      Sending with a different reason reports a separate issue.
    </p>
    <p v-else-if="failedCategory" role="alert">We couldn’t confirm your report. Send it again with the same reason. Repeat reports share one receipt.</p>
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
