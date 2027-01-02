<script setup>
import { computed } from 'vue'
import { listingDetails } from './details.js'

const props = defineProps({
  item: { type: Object, required: true },
  catalogue: { type: Array, required: true },
})
const details = computed(() => listingDetails(props.item, props.catalogue))
const dateFormat = new Intl.DateTimeFormat('en-AU', {
  timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric',
})
</script>

<template>
  <section class="listing-details" aria-label="Listing information">
    <dl>
      <div>
        <dt>Source</dt>
        <dd>{{ details.source }}</dd>
      </div>
      <div>
        <dt>Last checked (sample)</dt>
        <dd>
          <time v-if="details.checked" :datetime="details.checked">
            {{ dateFormat.format(new Date(details.checked)) }}
          </time>
          <span v-else>Unknown</span>
        </dd>
      </div>
      <div>
        <dt>Contact</dt>
        <dd>
          <a v-if="details.phone" :href="'tel:' + details.phone">Call {{ details.phone }}</a>
          <span v-else>No verified business number</span>
        </dd>
      </div>
    </dl>
    <template v-if="details.directions">
      <a :href="details.directions" rel="noreferrer" aria-describedby="route-scope">
        Directions to {{ item.area }}
      </a>
      <p id="route-scope">Google Maps opens the neighbourhood only. This example has no venue address.</p>
    </template>
    <p v-else>Directions unavailable</p>
  </section>
</template>

<style scoped>
.listing-details {
  width: 100%;
  margin-top: 18px;
  border-top: 1px solid #dbe4ef;
}
dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr));
  gap: 14px;
  margin: 16px 0 10px;
}
dt, p {
  color: #4f617a;
  font-size: 14px;
}
dd { margin: 2px 0 0; }
.listing-details a {
  display: inline-block;
  color: #1955ca;
  font-size: 16px;
  padding-block: 10px;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.listing-details a::after { content: none; }
p { margin: 0; }
</style>
