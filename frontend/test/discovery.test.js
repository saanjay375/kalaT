import assert from "node:assert/strict";
import test from "node:test";
import { matches, readFilters, searchParams } from "../src/discovery.js";

const library = {
  market: "in",
  area: "Old Rajinder Nagar",
  priceMinor: 120000,
  open: "08:00",
  close: "21:00",
};
const event = {
  market: "au",
  area: "Parramatta",
  priceMinor: 0,
  starts: "2028-02-29T00:15:00+11:00",
};
const empty = { area: "", max: "", time: "", date: "" };

test("empty links have a predictable shape and omit empty keys", () => {
  for (const market of ["in", "au"]) {
    assert.deepEqual(readFilters(market, new URLSearchParams()), empty);
    assert.equal(searchParams(market, empty).toString(), "");
  }
});

test("links are stable, market-specific and encode the area once", () => {
  const incoming = new URLSearchParams({
    extra: "ignored",
    time: "09:05",
    date: "2028-02-29",
    max: "0.50",
    area: "A + B & C",
  });
  incoming.append("max", "999");
  for (const [market, ending] of [["in", "time=09%3A05"], ["au", "date=2028-02-29"]]) {
    const filters = readFilters(market, incoming);
    const outgoing = searchParams(market, filters);
    assert.ok(outgoing instanceof URLSearchParams);
    assert.equal(outgoing.toString(), "area=A+%2B+B+%26+C&max=0.50&" + ending);
    assert.deepEqual(readFilters(market, outgoing), filters);
  }
});

test("malformed amounts are never partially parsed, rounded or serialized", () => {
  assert.equal(matches(event, { max: 1 }), false);
  for (const max of ["1e2", "0x10", "0.111", "-1", "+0", "2.", "1,000", " 2", "1x",
    "NaN", "Infinity", "90071992547409.92"]) {
    assert.deepEqual(readFilters("in", new URLSearchParams({ max })), empty, max);
    assert.equal(searchParams("au", { max }).toString(), "", max);
    assert.equal(matches(event, { max }), false, max);
  }
});

test("cap is inclusive in exact minor units and distinguishes free from unknown", () => {
  assert.ok(matches(library, { max: "1200" }));
  assert.ok(!matches(library, { max: "1199.99" }));
  assert.ok(matches({ ...event, priceMinor: 29 }, { max: "0.29" }));
  assert.ok(matches({ ...event, priceMinor: 30 }, { max: "0.3" }));
  assert.ok(matches(event, { max: "0" }));
  assert.ok(matches({ ...event, priceMinor: null }, empty));
  for (const priceMinor of [null, undefined, -1, 0.1, "0"]) {
    assert.ok(!matches({ ...event, priceMinor }, { max: "10" }));
  }
});

test("area is exact and all relevant filters must match", () => {
  const query = { area: library.area, max: "1200", time: "08:00", date: "invalid" };
  assert.ok(matches(library, query));
  assert.ok(!matches(library, { ...query, area: "Rajinder Nagar" }));
  assert.ok(!matches(library, { ...query, area: library.area.toLowerCase() }));
  assert.ok(!matches(library, { ...query, max: "0" }));
  assert.ok(!matches(library, { ...query, time: "07:59" }));
});

test("Delhi opening inclusive, closing exclusive, including midnight rollover", () => {
  const night = { ...library, open: "21:00", close: "08:00" };
  const always = { ...library, close: library.open };
  for (const time of ["00:00", "07:59", "08:00", "20:59", "21:00", "23:59"]) {
    const day = time === "08:00" || time === "20:59";
    assert.equal(matches(library, { time }), day, time);
    assert.equal(matches(night, { time }), !day, time);
    assert.ok(matches(always, { time }));
  }
  assert.ok(!matches({ ...library, open: "", close: "" }, { time: "11:00" }));
  for (const time of ["24:00", "8:00", "12:60", "00:00:00"]) {
    assert.deepEqual(readFilters("in", new URLSearchParams({ time })), empty);
    assert.ok(!matches(always, { time }));
  }
});

test("Sydney event filters use the local start day in summer and winter", () => {
  assert.ok(matches(event, { date: "2028-02-29", time: "invalid" }));
  assert.ok(!matches(event, { date: "2028-02-28" }));
  const winter = { ...event, starts: "2027-07-01T00:15:00+10:00" };
  assert.ok(matches(winter, { date: "2027-07-01" }));
  assert.ok(!matches(winter, { date: "2027-06-30" }));
  for (const date of ["2027-02-29", "2028-04-31", "2028-13-01", "2028-2-9", "0000-01-01"]) {
    assert.deepEqual(readFilters("au", new URLSearchParams({ date })), empty);
    assert.ok(!matches(event, { date }));
  }
});
