const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const localDate = /^(?!0000)\d{4}-\d{2}-\d{2}$/;

function validDate(value) {
  if (!localDate.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

function priceLimit(value) {
  if (typeof value !== "string" || !/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
  // Convert the digits directly. Multiplying a float like 0.29 by 100 loses a cent.
  const [whole, fraction = ""] = value.split(".");
  const minor = Number(whole + fraction.padEnd(2, "0"));
  return Number.isSafeInteger(minor) ? minor : null;
}

// Accept local display formatting only at the form boundary. URLs stay strict.
export function budgetInput(market, value) {
  if (!["in", "au"].includes(market) || typeof value !== "string") return null;
  let amount = value.trim();
  if (!amount) return "";
  const prefix = market === "in" ? "₹" : "A$";
  if (amount.startsWith(prefix)) amount = amount.slice(prefix.length).replace(/^\p{Zs}+/u, "");
  if (amount.includes(",")) {
    const grouping = market === "in"
      ? /^[1-9]\d?(?:,\d{2})*,\d{3}(?:\.\d{1,2})?$/
      : /^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d{1,2})?$/;
    if (!grouping.test(amount)) return null;
    amount = amount.replaceAll(",", "");
  }
  return priceLimit(amount) === null ? null : amount;
}

const delhiAliases = new Map([
  ["rajendra nagar", "rajinder nagar"],
  ["old rajendra nagar", "old rajinder nagar"],
  ["orn", "old rajinder nagar"],
  ["rajender nagar", "rajinder nagar"],
  ["old rajender nagar", "old rajinder nagar"],
  ["mukerjee nagar", "mukherjee nagar"],
  ["mukherji nagar", "mukherjee nagar"],
]);

function areaKey(value) {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

// Use the selected market's complete area list, including temporarily empty areas.
export function resolveArea(market, value, areas) {
  if (!["in", "au"].includes(market) || typeof value !== "string" || !Array.isArray(areas)) {
    return "";
  }
  // Ignore pasted zero-width spaces and the catalogue's two variation selector ranges.
  const cleaned = value.replace(/[\u200b\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu, "");
  const key = areaKey(cleaned);
  if (!key) return "";
  const find = target => areas.find(area => typeof area === "string" && areaKey(area) === target);
  const exact = find(key);
  if (exact) return exact;
  // Expand ASCII separators before NFKC can fold other punctuation into a hyphen.
  const expanded = areaKey(cleaned.replace(/(\p{L})-(?=\p{L})/gu, "$1 "));
  if (expanded.includes("-")) return "";
  const label = expanded !== key && find(expanded);
  if (label) return label;
  const alias = market === "in" && delhiAliases.get(expanded);
  return alias ? find(alias) ?? "" : "";
}

export function readFilters(market, params) {
  const area = params.get("area") ?? "";
  const max = params.get("max") ?? "";
  const time = params.get("time") ?? "";
  const date = params.get("date") ?? "";
  return {
    area,
    max: priceLimit(max) === null ? "" : max,
    time: market === "in" && clock.test(time) ? time : "",
    date: market === "au" && validDate(date) ? date : "",
  };
}

export function searchParams(market, filters) {
  const params = new URLSearchParams();
  const clean = readFilters(market, new URLSearchParams(filters));
  for (const [key, value] of Object.entries(clean)) {
    if (value !== "") params.set(key, value);
  }
  return params;
}

function openAt(open, close, time) {
  if (![open, close, time].every((value) => typeof value === "string" && clock.test(value))) return false;
  if (open === close) return true;
  return open < close
    ? open <= time && time < close
    : time >= open || time < close;
}

// Recurring Delhi venue hours, measured from the applied local clock.
export function closingNote({ market, open, close }, time) {
  if (market !== "in" || open === close || !openAt(open, close, time)) return "";
  const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  const left = (minutes(close) - minutes(time) + 1440) % 1440;
  const hours = Math.floor(left / 60);
  const rest = left % 60;
  const parts = [];
  if (hours) parts.push(hours + (hours === 1 ? " hour" : " hours"));
  if (rest) parts.push(rest + (rest === 1 ? " minute" : " minutes"));
  return "From " + time + " · " + parts.join(" ") + " until closing";
}

// Only compare amounts in the billing unit shown by the market's budget filter.
export function validBilling(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const { market, currency, unit, priceMinor } = item;
  const supported =
    (market === "in" && currency === "INR" && unit === "month") ||
    (market === "au" && currency === "AUD" && unit === "person");
  return supported && (priceMinor === null || (Number.isSafeInteger(priceMinor) && priceMinor >= 0));
}

function priceParts(priceMinor) {
  // Split before dividing so floating-point rounding cannot change the final cent.
  const remainder = priceMinor % 100;
  const whole = (priceMinor - remainder) / 100;
  const fraction = remainder ? "." + String(remainder).padStart(2, "0") : "";
  return { whole, fraction };
}

export function formatCost(item) {
  if (!validBilling(item)) throw new TypeError("Unsupported billing");
  const { priceMinor, unit, market } = item;
  if (priceMinor === null) return "Price unknown";
  if (priceMinor === 0) return "Free";
  const { whole, fraction } = priceParts(priceMinor);
  const digits = whole.toLocaleString(market === "in" ? "en-IN" : "en-AU");
  return (market === "in" ? "₹" : "A$") + digits + fraction + " / " + unit;
}

export function matches(item, { area = "", max = "", time = "", date = "" }) {
  if (!validBilling(item) || (area && area !== item.area)) return false;
  if (max !== "") {
    const limit = priceLimit(max);
    const price = item.priceMinor;
    if (limit === null || price === null || price > limit) {
      return false;
    }
  }
  if (item.market === "in") return !time || openAt(item.open, item.close, time);
  if (item.market === "au") {
    // The feed supplies Sydney's offset. UTC conversion can change the calendar day.
    return !date || (validDate(date) && item.starts?.startsWith(date + "T") === true);
  }
  return false;
}

export function lowestPriceOption(market, rows, applied) {
  const limit = priceLimit(applied.max);
  if (limit === null) return null;
  const filters = { ...applied, max: "" };
  let cheapest = null;
  for (const row of rows) {
    if (row?.market !== market || !matches(row, filters) || row.priceMinor === null) continue;
    if (row.priceMinor <= limit) return null;
    if (!cheapest || row.priceMinor < cheapest.priceMinor) cheapest = row;
  }
  if (!cheapest) return null;
  const { whole, fraction } = priceParts(cheapest.priceMinor);
  filters.max = String(whole) + fraction;
  return { label: formatCost(cheapest), filters };
}

// Use only visible rows. The existing reset link handles clearing the last filter.
export function filterAlternatives(market, rows, applied) {
  const keys = [market === "in" ? "time" : "date", "area", "max"].filter(key => applied[key]);
  if (keys.length < 2) return [];
  const local = rows.filter(row => row.market === market);
  if (local.some(row => matches(row, applied))) return [];
  const alternatives = [];
  for (const key of keys) {
    const filters = { ...applied, [key]: "" };
    const count = local.filter(row => matches(row, filters)).length;
    if (count) alternatives.push({ key, filters, count });
  }
  return alternatives;
}
