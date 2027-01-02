import assert from "node:assert/strict";
import test from "node:test";
import { examples } from "../src/examples.js";

const libraries = examples.filter((item) => item.market === "in");
const events = examples.filter((item) => item.market === "au");
const common = ["id", "name", "market", "area", "currency", "unit", "priceMinor", "summary", "features"];
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

test("fixtures stay visibly fictional, have unique IDs and contain only display fields", () => {
  assert.equal(examples.length, 12);
  assert.equal(new Set(examples.map((item) => item.id)).size, examples.length);
  for (const item of examples) {
    assert.match(item.id, new RegExp(`^${item.market}-[0-9]+$`));
    assert.match(item.name, /^Demo · \S/);
    assert.ok(item.summary.trim());
    assert.equal(item.features.length, 2);
    assert.equal(new Set(item.features).size, 2);
    assert.ok(item.features.every((feature) => feature.trim().length > 0 && feature.length <= 20));
    assert.doesNotMatch([item.name, item.summary, ...item.features].join(" "), /https?:|www\.|@|\d{7}/i);
    const fields = item.market === "in" ? ["open", "close"] : ["starts", "ends"];
    if (item.market === "in" && Object.hasOwn(item, "monthlyAccess")) {
      fields.push("monthlyAccess");
      const access = item.monthlyAccess;
      if (access !== null && access !== "full") {
        assert.deepEqual(Object.keys(access), ["slot"]);
        assert.match(access.slot, /\S/);
        assert.doesNotMatch(access.slot, /https?:|www\.|@|\d{7}/i);
      }
    }
    assert.deepEqual(Object.keys(item).sort(), [...common, ...fields].sort());
    assert.ok(item.priceMinor === null || (Number.isSafeInteger(item.priceMinor) && item.priceMinor >= 0));
  }
});

test("Delhi covers three neighbourhoods, ordinary hours, overnight and 24-hour access", () => {
  assert.equal(libraries.length, 6);
  assert.deepEqual(
    new Set(libraries.map((item) => item.area)),
    new Set(["Old Rajinder Nagar", "Rajinder Nagar", "Mukherjee Nagar"]),
  );
  for (const item of libraries) {
    assert.equal(item.currency, "INR");
    assert.equal(item.unit, "month");
    assert.match(item.open, clock);
    assert.match(item.close, clock);
    assert.ok(item.priceMinor === null || item.priceMinor > 0);
  }
  assert.ok(libraries.some((item) => item.open < item.close));
  assert.ok(libraries.some((item) => item.open > item.close));
  assert.ok(libraries.some((item) => item.open === item.close));
  assert.ok(libraries.some((item) => item.priceMinor === null));
  assert.ok(libraries.some((item) => item.priceMinor > 0));
});

test("Sydney covers both weekend dates in local summer time with distinct offer types", () => {
  assert.equal(events.length, 6);
  assert.deepEqual(
    new Set(events.map((item) => item.area)),
    new Set(["Parramatta", "Harris Park", "Blacktown", "Westmead"]),
  );
  assert.deepEqual(new Set(events.map((item) => item.starts.slice(8, 10))), new Set(["06", "07"]));
  for (const item of events) {
    assert.equal(item.currency, "AUD");
    assert.equal(item.unit, "person");
    for (const point of [item.starts, item.ends]) {
      assert.match(point, /^2027-02-0[67]T(?:[01]\d|2[0-3]):[0-5]\d:00\+11:00$/);
    }
    assert.ok(Date.parse(item.starts) < Date.parse(item.ends));
  }
  assert.ok(events.some((item) => item.priceMinor === null));
  assert.ok(events.some((item) => item.priceMinor === 0));
  assert.ok(events.some((item) => item.priceMinor > 0));
  assert.ok(events.some((item) => item.features.includes("Culture")));
  assert.ok(events.some((item) => item.features.includes("Outdoors")));
});
