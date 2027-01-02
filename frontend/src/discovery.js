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
  if (![open, close, time].every((value) => clock.test(value))) return false;
  if (open === close) return true;
  return open < close
    ? open <= time && time < close
    : time >= open || time < close;
}

export function matches(item, { area = "", max = "", time = "", date = "" }) {
  if (area && area !== item.area) return false;
  if (max !== "") {
    const limit = priceLimit(max);
    const price = item.priceMinor;
    if (limit === null || !Number.isSafeInteger(price) || price < 0 || price > limit) {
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
