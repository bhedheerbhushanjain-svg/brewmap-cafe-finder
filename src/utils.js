/**
 * Pure helper functions (no DOM access) so they can be unit-tested in Node
 * and reused in the browser. Exposed as `CafeUtils` in the browser and via
 * module.exports in Node.
 */
(function (root) {
  "use strict";

  const DAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

  /** Great-circle distance in metres between two lat/lon points. */
  function haversine(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  function formatDistance(m) {
    if (m == null || Number.isNaN(m)) return "";
    return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
  }

  function escapeHtml(str) {
    return String(str ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  /** Place types the app can search for (OpenStreetMap tag selectors). */
  const CATEGORIES = {
    cafe: { label: "Cafés", noun: "cafe", emoji: "☕", selectors: ['["amenity"="cafe"]'] },
    restaurant: { label: "Restaurants", noun: "restaurant", emoji: "🍽️", selectors: ['["amenity"="restaurant"]'] },
    fastfood: { label: "Fast food", noun: "fast food place", emoji: "🍔", selectors: ['["amenity"="fast_food"]'] },
    bakery: { label: "Bakeries", noun: "bakery", emoji: "🥐", selectors: ['["shop"="bakery"]'] },
    dessert: { label: "Desserts", noun: "dessert shop", emoji: "🍦", selectors: ['["amenity"="ice_cream"]', '["shop"="pastry"]'] },
    study: { label: "Study spots", noun: "study spot", emoji: "📚", selectors: ['["amenity"="library"]', '["amenity"="coworking_space"]', '["office"="coworking"]'] },
  };

  /** Build an Overpass QL query for a category within `radius` metres. */
  function buildOverpassQuery(lat, lon, radius, category = "cafe") {
    const cat = CATEGORIES[category] || CATEGORIES.cafe;
    const around = `(around:${radius},${lat},${lon})`;
    const parts = cat.selectors.map((s) => `node${s}${around};way${s}${around};`).join("");
    return `[out:json][timeout:25];(${parts});out center tags;`;
  }

  /** Only allow http(s) links coming from untrusted OSM data. */
  function safeUrl(url) {
    if (!url) return "";
    const withProto = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    try {
      const u = new URL(withProto);
      return u.protocol === "http:" || u.protocol === "https:" ? u.href : "";
    } catch {
      return "";
    }
  }

  /** Turn a raw Overpass element into a clean cafe object. */
  function normalizeElement(el, origin, category = "cafe") {
    const tags = el.tags || {};
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (lat == null || lon == null) return null;

    const addr = [
      [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" "),
      tags["addr:suburb"] || tags["addr:neighbourhood"],
      tags["addr:city"],
    ].filter(Boolean).join(", ");

    const normVal = (k) => String(tags[k] || "").trim().toLowerCase();
    const tokens = (k) => normVal(k).split(";").map((s) => s.trim()).filter(Boolean);
    const isTruthyTag = (k) => {
      const v = normVal(k);
      return Boolean(v) && !["no", "false", "0", "none"].includes(v);
    };
    const ia = tokens("internet_access");
    const wf = tokens("wifi");
    const iaFee = normVal("internet_access:fee");
    const wifiDenied = ia.includes("no") || wf.includes("no");
    const wifi = !wifiDenied && (
      ia.some((v) => ["wlan", "yes", "wifi", "free", "customers", "wireless"].includes(v)) ||
      wf.some((v) => ["yes", "true", "1", "free", "wlan", "wifi", "customers"].includes(v)) ||
      ["no", "customers", "yes"].includes(iaFee)
    );
    const wifiFree = wifi && (iaFee === "no" || wf.includes("free") || ia.includes("free"));
    const cuisines = tags.cuisine ? tags.cuisine.split(";").map((s) => s.replace(/_/g, " ").trim()).filter(Boolean) : [];
    const veganTag = normVal("diet:vegan");
    const wheelchairTag = normVal("wheelchair");

    return {
      id: `${el.type}/${el.id}`,
      name: tags.name || `Unnamed ${(CATEGORIES[category] || CATEGORIES.cafe).noun}`,
      category,
      lat,
      lon,
      address: addr,
      phone: tags.phone || tags["contact:phone"] || "",
      website: safeUrl(tags.website || tags["contact:website"]),
      hours: tags.opening_hours || "",
      cuisine: cuisines,
      wifi,
      wifiFree,
      outdoor: isTruthyTag("outdoor_seating"),
      takeaway: isTruthyTag("takeaway"),
      vegan: ["yes", "true", "1", "only", "limited"].includes(veganTag) || cuisines.some((c) => c.toLowerCase().includes("vegan")),
      wheelchair: ["yes", "limited", "designated"].includes(wheelchairTag),
      distance: origin ? haversine(origin.lat, origin.lon, lat, lon) : null,
    };
  }

  function expandDays(spec) {
    const out = new Set();
    for (const part of spec.split(",")) {
      const [a, b] = part.split("-").map((s) => DAYS.indexOf(s.trim()));
      if (a < 0 || (b !== undefined && b < 0)) return null;
      if (b === undefined) { out.add(a); continue; }
      for (let i = a; ; i = (i + 1) % 7) { out.add(i); if (i === b) break; }
    }
    return out;
  }

  /**
   * Minimal opening_hours evaluator. Handles "24/7" and rules like
   * "Mo-Sa 08:00-20:00; Su 09:00-18:00" / "Mo-Fr off". Returns true/false,
   * or null when the string is missing or uses syntax we don't support.
   */
  function isOpenNow(hours, date = new Date()) {
    if (!hours) return null;
    if (hours.trim() === "24/7") return true;

    // Normalize common real-world variants (en-dash, spaces around '-', trailing '+', comma before day rules, PH/SH).
    hours = hours
      .replace(/[–—]/g, "-")
      .replace(/\s*-\s*/g, "-")
      .replace(/(\d:\d{2})\+/g, "$1")
      .replace(/(\d|off|closed)\s*,\s*(?=(?:Mo|Tu|We|Th|Fr|Sa|Su)\b)/gi, "$1; ")
      .split(";")
      .map((r) => r.trim().replace(/\bclosed\b/gi, "off").replace(/,\s*(PH|SH)\b/g, ""))
      .filter((r) => r && !/^(PH|SH)\b/.test(r))
      .join(";");
    if (!hours) return null;

    const ruleRe =
      /^\s*((?:Mo|Tu|We|Th|Fr|Sa|Su)(?:[-,](?:Mo|Tu|We|Th|Fr|Sa|Su))*)?\s*((?:\d{1,2}:\d{2}-\d{1,2}:\d{2})(?:\s*,\s*\d{1,2}:\d{2}-\d{1,2}:\d{2})*|off)?\s*$/;
    const minutes = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };

    const today = date.getDay();
    const now = date.getHours() * 60 + date.getMinutes();
    let result = null;

    for (const rule of hours.split(";")) {
      if (!rule.trim()) continue;
      const m = ruleRe.exec(rule);
      if (!m || (!m[1] && !m[2])) return null;
      const days = m[1] ? expandDays(m[1]) : new Set([0, 1, 2, 3, 4, 5, 6]);
      if (!days) return null;
      if (!days.has(today)) continue;
      if (!m[2] || m[2] === "off") { result = false; continue; }
      result = m[2].split(",").some((r) => {
        const [s, e] = r.trim().split("-").map(minutes);
        return e > s ? now >= s && now < e : now >= s || now < e; // crosses midnight
      });
    }
    return result;
  }

  const FEATURE_KEYS = ["openNow", "wifi", "outdoor", "takeaway", "vegan", "wheelchair"];

  function matchesFeature(c, key, date) {
    if (key === "openNow") return isOpenNow(c.hours, date) === true;
    return Boolean(c[key]);
  }

  /** Count how many of the active feature filters a place satisfies. */
  function countFeatureMatches(c, f = {}, date = new Date()) {
    const active = FEATURE_KEYS.filter((k) => f[k]);
    let matched = 0;
    for (const k of active) if (matchesFeature(c, k, date)) matched++;
    return { matched, total: active.length };
  }

  /**
   * Apply text query, saved-only, and feature filters.
   * `f.matchMode`: "all" (default, AND) requires every active feature filter;
   * "any" (OR) keeps places matching at least one active feature filter.
   */
  function filterCafes(cafes, f = {}, date = new Date()) {
    const q = (f.query || "").trim().toLowerCase();
    const activeFeatures = FEATURE_KEYS.filter((k) => f[k]);
    const matchAny = f.matchMode === "any";
    return cafes.filter((c) => {
      if (f.savedOnly && !(f.saved || new Set()).has(c.id)) return false;
      if (q && !`${c.name} ${c.cuisine.join(" ")} ${c.address}`.toLowerCase().includes(q)) return false;
      if (activeFeatures.length) {
        if (matchAny) {
          if (!activeFeatures.some((k) => matchesFeature(c, k, date))) return false;
        } else {
          if (!activeFeatures.every((k) => matchesFeature(c, k, date))) return false;
        }
      }
      return true;
    });
  }

  function sortCafes(cafes, by = "distance", matchScores = null) {
    const arr = [...cafes];
    arr.sort((a, b) => {
      if (matchScores) {
        const diff = (matchScores.get(b.id) || 0) - (matchScores.get(a.id) || 0);
        if (diff !== 0) return diff;
      }
      if (by === "name") return a.name.localeCompare(b.name);
      return (a.distance ?? Infinity) - (b.distance ?? Infinity);
    });
    return arr;
  }

  const api = {
    CATEGORIES, FEATURE_KEYS, haversine, formatDistance, escapeHtml, buildOverpassQuery, safeUrl,
    normalizeElement, isOpenNow, countFeatureMatches, filterCafes, sortCafes,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CafeUtils = api;
})(typeof window !== "undefined" ? window : globalThis);
