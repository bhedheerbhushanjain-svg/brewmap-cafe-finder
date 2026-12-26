const test = require("node:test");
const assert = require("node:assert");
const U = require("../src/utils.js");

test("haversine: Delhi -> Jaipur is ~237 km", () => {
  const d = U.haversine(28.6139, 77.209, 26.9124, 75.7873) / 1000;
  assert.ok(d > 230 && d < 245, `got ${d}`);
});

test("haversine: same point is 0", () => {
  assert.strictEqual(U.haversine(10, 10, 10, 10), 0);
});

test("formatDistance", () => {
  assert.strictEqual(U.formatDistance(420), "420 m");
  assert.strictEqual(U.formatDistance(1500), "1.5 km");
  assert.strictEqual(U.formatDistance(null), "");
});

test("escapeHtml prevents injection", () => {
  assert.strictEqual(U.escapeHtml('<img src=x onerror="a">'), "&lt;img src=x onerror=&quot;a&quot;&gt;");
});

test("safeUrl rejects javascript: and adds https", () => {
  assert.strictEqual(U.safeUrl("javascript:alert(1)"), "");
  assert.strictEqual(U.safeUrl("example.com"), "https://example.com/");
  assert.strictEqual(U.safeUrl(""), "");
});

test("normalizeElement handles node and way(center)", () => {
  const origin = { lat: 0, lon: 0 };
  const node = U.normalizeElement(
    { type: "node", id: 1, lat: 0, lon: 0.001, tags: { name: "A", internet_access: "wlan", outdoor_seating: "yes", cuisine: "coffee_shop;cake" } },
    origin
  );
  assert.strictEqual(node.wifi, true);
  assert.strictEqual(node.outdoor, true);
  assert.deepStrictEqual(node.cuisine, ["coffee shop", "cake"]);
  assert.ok(node.distance > 100 && node.distance < 120);

  const way = U.normalizeElement({ type: "way", id: 2, center: { lat: 1, lon: 1 }, tags: {} }, origin);
  assert.strictEqual(way.name, "Unnamed cafe");
  assert.strictEqual(U.normalizeElement({ type: "way", id: 3 }, origin), null);
});

// 2024-01-01 was a Monday
const at = (day, h, m = 0) => new Date(2024, 0, day, h, m);

test("isOpenNow: simple weekly rules", () => {
  const h = "Mo-Sa 08:00-20:00; Su 09:00-18:00";
  assert.strictEqual(U.isOpenNow(h, at(1, 12)), true);
  assert.strictEqual(U.isOpenNow(h, at(1, 7)), false);
  assert.strictEqual(U.isOpenNow(h, at(7, 8, 30)), false); // Sunday before 9
  assert.strictEqual(U.isOpenNow(h, at(7, 10)), true);
});

test("isOpenNow: off, 24/7, overnight, unsupported", () => {
  assert.strictEqual(U.isOpenNow("Mo-Fr 08:00-17:00; Mo off", at(1, 10)), false);
  assert.strictEqual(U.isOpenNow("24/7", at(3, 3)), true);
  assert.strictEqual(U.isOpenNow("Mo-Su 18:00-02:00", at(1, 1)), true);
  assert.strictEqual(U.isOpenNow("Mo-Fr sunrise-sunset", at(1, 10)), null);
  assert.strictEqual(U.isOpenNow("", at(1, 10)), null);
});

test("filterCafes and sortCafes", () => {
  const mk = (id, name, extra = {}) => ({ id, name, cuisine: [], address: "", hours: "", wifi: false, outdoor: false, takeaway: false, vegan: false, distance: 0, ...extra });
  const cafes = [
    mk("1", "Zed", { wifi: true, distance: 300 }),
    mk("2", "Alpha", { distance: 100 }),
    mk("3", "Mid", { wifi: true, vegan: true, distance: 200 }),
  ];
  assert.deepStrictEqual(U.filterCafes(cafes, { wifi: true }).map((c) => c.id), ["1", "3"]);
  assert.deepStrictEqual(U.filterCafes(cafes, { wifi: true, vegan: true }).map((c) => c.id), ["3"]);
  assert.deepStrictEqual(U.filterCafes(cafes, { query: "alp" }).map((c) => c.id), ["2"]);
  assert.deepStrictEqual(U.filterCafes(cafes, { savedOnly: true, saved: new Set(["2"]) }).map((c) => c.id), ["2"]);
  assert.deepStrictEqual(U.sortCafes(cafes, "distance").map((c) => c.id), ["2", "3", "1"]);
  assert.deepStrictEqual(U.sortCafes(cafes, "name").map((c) => c.name), ["Alpha", "Mid", "Zed"]);
});

test("openNow filter matches confirmed-open places", () => {
  const base = { cuisine: [], address: "", wifi: false, outdoor: false, takeaway: false, vegan: false, wheelchair: false, distance: 0 };
  const list = [
    { ...base, id: "open", name: "A", hours: "Mo-Su 08:00-20:00" },
    { ...base, id: "closed", name: "B", hours: "Mo-Su 08:00-09:00" },
    { ...base, id: "unknown", name: "C", hours: "" },
  ];
  assert.deepStrictEqual(U.filterCafes(list, { openNow: true }, at(1, 12)).map((c) => c.id), ["open"]);
});

test("normalizeElement detects real-world OSM wifi, outdoor, vegan & wheelchair variants", () => {
  const mk = (tags) => U.normalizeElement({ type: "node", id: 1, lat: 0, lon: 0, tags }, null);
  assert.strictEqual(mk({ "internet_access:fee": "no" }).wifi, true);
  assert.strictEqual(mk({ "internet_access:fee": "no" }).wifiFree, true);
  assert.strictEqual(mk({ internet_access: "WLAN;terminal" }).wifi, true);
  assert.strictEqual(mk({ wifi: "free" }).wifiFree, true);
  assert.strictEqual(mk({ internet_access: "no", "internet_access:fee": "no" }).wifi, false);
  assert.strictEqual(mk({ outdoor_seating: "terrace" }).outdoor, true);
  assert.strictEqual(mk({ outdoor_seating: "no" }).outdoor, false);
  assert.strictEqual(mk({ "diet:vegan": "limited" }).vegan, true);
  assert.strictEqual(mk({ cuisine: "coffee;vegan_bakery" }).vegan, true);
  assert.strictEqual(mk({ wheelchair: "limited" }).wheelchair, true);
  assert.strictEqual(mk({ wheelchair: "no" }).wheelchair, false);
});

test("multi-filter matchMode: 'all' (AND) vs 'any' (OR) + match-score sorting", () => {
  const mk = (id, name, extra = {}) => ({ id, name, cuisine: [], address: "", hours: "", wifi: false, outdoor: false, takeaway: false, vegan: false, wheelchair: false, distance: 100, ...extra });
  const list = [
    mk("both", "Both", { wifi: true, outdoor: true, distance: 500 }),
    mk("wifiOnly", "WifiOnly", { wifi: true, distance: 50 }),
    mk("outOnly", "OutOnly", { outdoor: true, distance: 100 }),
    mk("neither", "Neither", { distance: 10 }),
  ];
  // Strict ALL
  assert.deepStrictEqual(U.filterCafes(list, { wifi: true, outdoor: true, matchMode: "all" }).map((c) => c.id), ["both"]);
  // Flexible ANY
  const any = U.filterCafes(list, { wifi: true, outdoor: true, matchMode: "any" });
  assert.deepStrictEqual(any.map((c) => c.id), ["both", "wifiOnly", "outOnly"]);
  // Score sorting puts 2/2 ahead of closer 1/2
  const scores = new Map(any.map((c) => [c.id, U.countFeatureMatches(c, { wifi: true, outdoor: true }).matched]));
  assert.deepStrictEqual(U.sortCafes(any, "distance", scores).map((c) => c.id), ["both", "wifiOnly", "outOnly"]);
  // Text query still narrows in ANY mode
  assert.deepStrictEqual(U.filterCafes(list, { wifi: true, outdoor: true, matchMode: "any", query: "out" }).map((c) => c.id), ["outOnly"]);
});

test("isOpenNow handles PH rules, 'closed', en-dash, spaces and comma-separated day rules", () => {
  assert.strictEqual(U.isOpenNow("Mo-Su 09:00-22:00; PH off", at(1, 12)), true);
  assert.strictEqual(U.isOpenNow("Mo-Sa,PH 09:00-22:00", at(1, 12)), true);
  assert.strictEqual(U.isOpenNow("Mo-Fr 09:00-17:00; Mo closed", at(1, 12)), false);
  assert.strictEqual(U.isOpenNow("Mo-Fr 09:00 – 18:00+, Sa-Su 10:00-16:00", at(1, 12)), true);
  assert.strictEqual(U.isOpenNow("Mo-Fr 09:00-18:00, Sa-Su 10:00-16:00", at(7, 11)), true);
});

test("buildOverpassQuery supports multiple categories", () => {
  const q = U.buildOverpassQuery(1, 2, 500, "study");
  assert.match(q, /amenity"="library"/);
  assert.match(q, /amenity"="coworking_space"/);
  assert.match(U.buildOverpassQuery(1, 2, 500, "bakery"), /shop"="bakery"/);
  assert.match(U.buildOverpassQuery(1, 2, 500, "nonsense"), /amenity"="cafe"/); // falls back
});

test("wheelchair filter and category naming", () => {
  const base = { cuisine: [], address: "", hours: "", wifi: false, outdoor: false, takeaway: false, vegan: false, distance: 0 };
  const list = [{ ...base, id: "1", name: "A", wheelchair: true }, { ...base, id: "2", name: "B", wheelchair: false }];
  assert.deepStrictEqual(U.filterCafes(list, { wheelchair: true }).map((c) => c.id), ["1"]);
  const el = { type: "node", id: 9, lat: 0, lon: 0, tags: {} };
  assert.strictEqual(U.normalizeElement(el, null, "bakery").name, "Unnamed bakery");
});

test("buildOverpassQuery contains cafe tag and radius", () => {
  const q = U.buildOverpassQuery(1.5, 2.5, 1000);
  assert.match(q, /amenity"="cafe"/);
  assert.match(q, /around:1000,1.5,2.5/);
});
