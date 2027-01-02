import assert from "node:assert/strict";
import test from "node:test";
import { budgetInput, closingNote, filterAlternatives, formatCost, lowestPriceOption, matches, readFilters, resolveArea, searchParams, validBilling } from "../src/discovery.js";
import { examples } from "../src/examples.js";

const library = {
  market: "in",
  currency: "INR",
  unit: "month",
  area: "Old Rajinder Nagar",
  priceMinor: 120000,
  open: "08:00",
  close: "21:00",
};
const event = {
  market: "au",
  currency: "AUD",
  unit: "person",
  area: "Parramatta",
  priceMinor: 0,
  starts: "2028-02-29T00:15:00+11:00",
};
test("closing notes measure venue time left from an applied Delhi clock", () => {
  const late = { ...library, open: "18:00", close: "02:00" };
  assert.equal(closingNote(late, "18:00"), "From 18:00 · 8 hours until closing");
  assert.equal(closingNote(late, "23:58"), "From 23:58 · 2 hours 2 minutes until closing");
  assert.equal(closingNote(late, "00:59"), "From 00:59 · 1 hour 1 minute until closing");
  assert.equal(closingNote(late, "01:59"), "From 01:59 · 1 minute until closing");
  assert.equal(closingNote(library, "20:00"), "From 20:00 · 1 hour until closing");
  for (const time of ["02:00", "12:00", "", "24:00", "1:59", ["01:59"]]) {
    assert.equal(closingNote(late, time), "");
  }
  assert.equal(closingNote({ ...late, open: late.close }, "01:59"), "");
  assert.equal(closingNote(event, "01:59"), "");
});

const empty = { area: "", max: "", time: "", date: "" };

test("lowest Delhi price keeps the applied area and overnight time", () => {
  const applied = Object.freeze({ ...empty, area: library.area, time: "01:59", max: "999" });
  const night = { ...library, open: "18:00", close: "02:00" };
  const rows = Object.freeze([
    { ...night, priceMinor: 150000 },
    { ...night, area: "Mukherjee Nagar", priceMinor: 0 },
    { ...library, priceMinor: 100000 },
    { ...night, unit: "shift", priceMinor: 101000 },
    night,
  ]);
  assert.deepEqual(lowestPriceOption("in", rows, applied), {
    label: "₹1,200 / month", filters: { ...applied, max: "1200" },
  });
});

test("lowest Sydney fee uses the local date and suburb and preserves cents", () => {
  const applied = Object.freeze({ ...empty, area: event.area, date: "2028-02-29", max: "0" });
  const rows = [
    { ...event, starts: "2028-02-28T20:00:00+11:00" },
    { ...event, area: "Harris Park" },
    { ...event, priceMinor: null },
    { ...event, priceMinor: 1250 },
    { ...event, priceMinor: 1251 },
  ];
  assert.deepEqual(lowestPriceOption("au", rows, applied), {
    label: "A$12.50 / person", filters: { ...applied, max: "12.50" },
  });
  assert.equal(lowestPriceOption("au", [...rows, event], applied), null);
  assert.equal(lowestPriceOption("au", rows, { ...applied, max: "12.50" }), null);
});

test("price suggestions require a valid cap and an eligible known local fee", () => {
  assert.equal(lowestPriceOption("in", [library], {}), null);
  for (const max of ["", "-1", "0.001", "₹100", "90071992547409.92", null, 0]) {
    assert.equal(lowestPriceOption("in", [library], { ...empty, max }), null);
  }
  const applied = { ...empty, max: "0" };
  const invalid = [
    { ...event, priceMinor: 100 }, { ...library, priceMinor: null },
    { ...library, unit: "day" }, { ...library, currency: "AUD" },
    { ...library, priceMinor: Number.MAX_SAFE_INTEGER + 1 },
  ];
  assert.equal(lowestPriceOption("in", [], applied), null);
  assert.equal(lowestPriceOption("in", invalid, applied), null);
  assert.deepEqual(lowestPriceOption("in", [...invalid, event, library], applied), {
    label: formatCost(library), filters: { ...applied, max: "1200" },
  });
});

test("budget-only suggestions round-trip an exact cent and the safe integer boundary", () => {
  for (const [priceMinor, max] of [[1, "0.01"], [Number.MAX_SAFE_INTEGER, "90071992547409.91"]]) {
    const row = { ...event, priceMinor };
    const option = lowestPriceOption("au", [row], { ...empty, max: "0" });
    assert.deepEqual(option, { label: formatCost(row), filters: { ...empty, max } });
    assert.ok(matches(row, option.filters));
  }
});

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

test("budget input preserves decimal precision and distinguishes zero from a blank cap", () => {
  for (const [market, prefix] of [["in", "₹"], ["au", "A$"]]) {
    for (const raw of ["", "  \t "]) assert.equal(budgetInput(market, raw), "");
    for (const amount of ["0", "0.00", "0.29", "12.5", "12.50", "90071992547409.91"]) {
      for (const raw of [amount, "  " + amount + " ", prefix + amount, " " + prefix + "  " + amount + " "]) {
        assert.equal(budgetInput(market, raw), amount, raw);
      }
    }
    for (const raw of [prefix, prefix + "  ", prefix + prefix + "1", "1" + prefix,
      "1 000", "1,,000", "1,00", "1,000,", "1,000.001", "1.2,00", "1e3", ".5", "1.",
      "-1", "+1", "90071992547409.92", null, 0]) {
      assert.equal(budgetInput(market, raw), null, String(raw));
    }
  }
});

test("budget input accepts only local currency and grouping", () => {
  assert.equal(budgetInput("in", "₹\u00a01,250.00"), "1250.00");
  assert.equal(budgetInput("au", "A$\u202f1,250.00"), "1250.00");
  assert.equal(budgetInput("in", "₹ 1,23,45,678.90"), "12345678.90");
  assert.equal(budgetInput("in", "12,34,567"), "1234567");
  assert.equal(budgetInput("au", "A$ 12,345,678.90"), "12345678.90");
  assert.equal(budgetInput("au", "123,456"), "123456");
  for (const raw of ["A$1", "$1", "INR 1", "123,456", "₹1,234,567"]) {
    assert.equal(budgetInput("in", raw), null, raw);
  }
  for (const raw of ["₹1", "$1", "a$1", "AUD 1", "1,23,456", "A$12,34,567"]) {
    assert.equal(budgetInput("au", raw), null, raw);
  }
});

test("only normalized form budgets enter shared links", () => {
  for (const [market, prefix] of [["in", "₹"], ["au", "A$"]]) {
    for (const max of ["1,200.50", prefix + "1200.50", " 1200.50 "]) {
      assert.deepEqual(readFilters(market, new URLSearchParams({ max })), empty);
      assert.equal(searchParams(market, { max }).toString(), "");
      const params = searchParams(market, { max: budgetInput(market, max) });
      assert.equal(params.toString(), "max=1200.50");
      assert.equal(readFilters(market, params).max, "1200.50");
    }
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

test("unsupported billing cannot match or display even without a budget", () => {
  for (const sample of [library, event]) {
    const other = sample === library ? event : library;
    const changes = [
      { market: "other" }, { currency: undefined }, { unit: undefined },
      { currency: other.currency }, { unit: other.unit },
      { unit: sample === library ? "day" : "group", priceMinor: null },
      { unit: sample === library ? "shift" : "group", priceMinor: 0 },
      ...[undefined, -1, 0.5, "0", false, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]
        .map((priceMinor) => ({ priceMinor })),
    ];
    for (const change of changes) {
      const item = { ...sample, ...change };
      assert.equal(validBilling(item), false);
      assert.equal(matches(item, empty), false);
      assert.equal(matches(item, { max: "1500" }), false);
      assert.throws(() => formatCost(item));
    }
  }
});

test("billing labels preserve the currency, unit and exact minor amount", () => {
  for (const sample of [library, event]) {
    assert.equal(formatCost({ ...sample, priceMinor: null }), "Price unknown");
    assert.equal(formatCost({ ...sample, priceMinor: 0 }), "Free");
    assert.equal(validBilling({ ...sample, priceMinor: null }), true);
    assert.equal(validBilling({ ...sample, priceMinor: 0 }), true);
  }
  assert.equal(formatCost(library), "₹1,200 / month");
  assert.equal(formatCost({ ...library, priceMinor: 1 }), "₹0.01 / month");
  assert.equal(formatCost({ ...event, priceMinor: 123450 }), "A$1,234.50 / person");
});

test("safe integer boundary preserves adjacent paise and cents in labels and filters", () => {
  for (const [sample, prefix, unit] of [
    [library, "₹9,00,71,99,25,47,409", "month"],
    [event, "A$90,071,992,547,409", "person"],
  ]) {
    const highest = { ...sample, priceMinor: Number.MAX_SAFE_INTEGER };
    const lower = { ...sample, priceMinor: Number.MAX_SAFE_INTEGER - 1 };
    assert.equal(formatCost(highest), prefix + ".91 / " + unit);
    assert.equal(formatCost(lower), prefix + ".90 / " + unit);
    assert.equal(matches(highest, { max: "90071992547409.91" }), true);
    assert.equal(matches(highest, { max: "90071992547409.90" }), false);
    assert.equal(matches(lower, { max: "90071992547409.90" }), true);
  }
});

const delhi = ["Rajinder Nagar", "Old Rajinder Nagar", "Mukherjee Nagar"];
const sydney = ["Harris Park", "Parramatta", "Blacktown", "Westmead"];

test("Delhi aliases match catalogue spellings and keep Old Rajinder Nagar distinct", () => {
  for (const [canonical, variants] of [
    ["Rajinder Nagar", ["Rajendra Nagar", "Rajender Nagar"]],
    ["Old Rajinder Nagar", ["Old Rajendra Nagar", "Old Rajender Nagar", "ORN"]],
    ["Mukherjee Nagar", ["Mukerjee Nagar", "Mukherji Nagar"]],
  ]) {
    for (const value of [canonical, ...variants]) {
      assert.equal(resolveArea("in", value, delhi), canonical);
      assert.equal(resolveArea("in", value.toUpperCase(), delhi), canonical);
    }
  }
  assert.equal(resolveArea("in", "ORN", ["Rajinder Nagar"]), "");
  assert.equal(resolveArea("in", "Rajendra Nagar", ["Old Rajinder Nagar"]), "");
});

test("shared locality slugs resolve to exact market labels and canonical links", () => {
  for (const [market, areas, slug, label] of [
    ["in", delhi, "old-rajinder-nagar", "Old Rajinder Nagar"],
    ["in", delhi, "Old-Rajender-Nagar", "Old Rajinder Nagar"],
    ["in", delhi, "rajendra-nagar", "Rajinder Nagar"],
    ["in", delhi, "Mukherji-Nagar", "Mukherjee Nagar"],
    ["au", sydney, " Harris-Park ", "Harris Park"],
  ]) {
    const area = resolveArea(market, slug, areas);
    assert.equal(area, label);
    assert.equal(searchParams(market, { area }).get("area"), label);
  }
  assert.equal(resolveArea("au", "harris-park", [...sydney, "Harris-Park"]), "Harris-Park");
  assert.equal(resolveArea("in", "rajendra-nagar", [...delhi, "Rajendra-Nagar"]), "Rajendra-Nagar");
  assert.equal(resolveArea("in", "rajendra-nagar", [...delhi, "Rajendra Nagar"]), "Rajendra Nagar");
});

test("area slug recovery rejects malformed separators, partial names and other markets", () => {
  for (const value of ["-Harris-Park", "Harris-Park-", "Harris--Park", "Harris -Park",
    "Harris- Park", "Harris\u2013Park", "Harris\uff0dPark", "Harris_Park", "Harris-Park-East"]) {
    assert.equal(resolveArea("au", value, sydney), "", value);
  }
  assert.equal(resolveArea("in", "old-rajinder-nagar", ["Rajinder Nagar"]), "");
  assert.equal(resolveArea("in", "Harris-Park", delhi), "");
  assert.equal(resolveArea("au", "rajendra-nagar", ["Rajinder Nagar"]), "");
  assert.equal(resolveArea("au", "Area-2", ["Area 2"]), "");
});

test("pasted zero-width spaces preserve area boundaries and market rules", () => {
  assert.equal(resolveArea("in", "O\u200bR\u200bN", delhi), "Old Rajinder Nagar");
  assert.equal(resolveArea("in", "Mukherji\u200b Nagar", delhi), "Mukherjee Nagar");
  assert.equal(resolveArea("au", "Harris\u200b-\u200bPark", sydney), "Harris Park");
  assert.equal(resolveArea("au", "Harris-\u200b-Park", sydney), "");
  assert.equal(resolveArea("au", "Harris\u200bPark", sydney), "");
  assert.equal(resolveArea("au", "O\u200bRN", ["Old Rajinder Nagar"]), "");
  assert.equal(resolveArea("in", "O\u200bRN", ["Rajinder Nagar"]), "");
  assert.equal(resolveArea("in", "\u200b", delhi), "");
});

test("pasted variation selectors preserve locality filters and word boundaries", () => {
  for (const selector of ["\ufe00", "\ufe0f", "\u{e0100}", "\u{e01ef}"]) {
    const orn = "O" + selector + "RN";
    assert.equal(resolveArea("in", orn, delhi), "Old Rajinder Nagar");
    assert.equal(resolveArea("au", orn, ["Old Rajinder Nagar"]), "");
    assert.equal(resolveArea("in", orn, ["Rajinder Nagar"]), "");
    assert.equal(resolveArea("au", "Harris" + selector + "-Park", sydney), "Harris Park");
    assert.equal(resolveArea("au", "Harris-" + selector + "-Park", sydney), "");
    assert.equal(resolveArea("au", "Harris" + selector + "Park", sydney), "");
  }
  assert.equal(resolveArea("in", "O\ufe0f\u200bR\u{e0110}N", delhi), "Old Rajinder Nagar");
  for (const other of ["\ufdff", "\ufe10", "\u{e00ff}", "\u{e01f0}", "\u200d"]) {
    assert.equal(resolveArea("in", "O" + other + "RN", delhi), "");
  }
});

test("area matching folds whitespace, case and compatibility characters", () => {
  assert.equal(resolveArea("in", "  old\tRAJENDRA  nagar ", delhi), "Old Rajinder Nagar");
  assert.equal(resolveArea("in", "\uff2f\uff32\uff2e", delhi), "Old Rajinder Nagar");
  assert.equal(resolveArea("au", " hARRIS\u00a0  park ", sydney), "Harris Park");
  assert.equal(resolveArea("au", "\uff30arramatta", sydney), "Parramatta");
  for (const label of sydney) assert.equal(resolveArea("au", label, sydney), label);
});

test("area resolution stays within the supplied market and avoids partial matches", () => {
  assert.equal(resolveArea("au", "ORN", sydney), "");
  assert.equal(resolveArea("in", "Harris Park", delhi), "");
  assert.equal(resolveArea("au", "ORN", ["Old Rajinder Nagar"]), "");
  assert.equal(resolveArea("in", "ORN", []), "");
  for (const value of ["", "  ", "Nagar", "Rajinder", "Old Rajinder Nagar East"]) {
    assert.equal(resolveArea("in", value, delhi), "");
  }
});

test("Delhi overnight search recovers only by dropping the cap and keeps the alias canonical", () => {
  const area = resolveArea("in", "Rajendra Nagar", delhi);
  const applied = Object.freeze({ ...empty, area, time: "01:00", max: "1000" });
  const choices = filterAlternatives("in", examples, applied);
  assert.deepEqual(choices, [{ key: "max", filters: { ...applied, max: "" }, count: 1 }]);
  assert.deepEqual(examples.filter(row => matches(row, choices[0].filters)).map(row => row.id), ["in-04"]);
  assert.deepEqual(filterAlternatives("in", examples, { ...applied, max: "1100" }), []);
  assert.deepEqual(filterAlternatives("in", examples, { ...applied, time: "02:00", max: "1100" }),
    [{ key: "time", filters: { ...empty, area, max: "1100" }, count: 1 }]);
});

test("Sydney suggests date, suburb and budget independently using only current rows", () => {
  const applied = Object.freeze({ ...empty, area: "Harris Park", date: "2027-02-06", max: "0" });
  const rows = Object.freeze([...examples]);
  const choices = filterAlternatives("au", rows, applied);
  assert.deepEqual(choices, [
    { key: "date", filters: { ...applied, date: "" }, count: 1 },
    { key: "area", filters: { ...applied, area: "" }, count: 2 },
    { key: "max", filters: { ...applied, max: "" }, count: 1 },
  ]);
  assert.deepEqual(choices.map(({ filters }) =>
    rows.filter(row => matches(row, filters)).map(row => row.id)
  ), [["au-06"], ["au-01", "au-03"], ["au-02"]]);
  const remaining = rows.filter(row => row.area !== applied.area);
  assert.deepEqual(filterAlternatives("au", remaining, applied), [choices[1]]);
  assert.deepEqual(filterAlternatives("au", [], applied), []);
});

test("no full reset duplicate, foreign matches or unknown fees under a cap", () => {
  assert.deepEqual(filterAlternatives("in", examples, { ...empty, max: "0" }), []);
  const applied = { ...empty, area: library.area, max: "0" };
  const rows = [event, { ...library, area: "Mukherjee Nagar", priceMinor: null }];
  assert.deepEqual(filterAlternatives("in", rows, applied), []);
});
