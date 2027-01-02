import { matches, readFilters } from './discovery.js'

const dayLabel = new Intl.DateTimeFormat('en-AU', {
  timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
})

// Compare Sydney calendar dates directly. Converting a start to UTC first
// could move a morning event onto the previous day.
export function nearbyDates(rows, applied) {
  const selected = applied.date
  if (!selected || readFilters('au', new URLSearchParams({date: selected})).date !== selected) return []
  const counts = new Map()
  let earlier, later
  for (const row of rows) {
    if (row?.market !== 'au' || typeof row.starts !== 'string') continue
    const date = row.starts.slice(0, 10)
    if (!date || !matches(row, {...applied, date})) continue
    if (date === selected) return []
    counts.set(date, (counts.get(date) ?? 0) + 1)
    if (date < selected && (!earlier || date > earlier)) earlier = date
    if (date > selected && (!later || date < later)) later = date
  }
  return [earlier, later].filter(Boolean).map(date => ({
    date, filters: {...applied, date}, count: counts.get(date),
    label: dayLabel.format(Date.parse(date + 'T00:00:00Z')),
  }))
}
