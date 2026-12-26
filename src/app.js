(function () {
  "use strict";
  const U = window.CafeUtils;

  const OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  ];
  const DEFAULT_CENTER = { lat: 28.6315, lon: 77.2167, label: "Connaught Place, New Delhi" };
  const OLD_DEFAULT = { lat: 28.6139, lon: 77.209 };
  const MAX_RESULTS = 400;
  const RADIUS_STEPS = [500, 1000, 2000, 3000, 5000];

  const BASEMAPS = {
    street: { url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' },
    satellite: { url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", maxZoom: 19, attribution: "Tiles &copy; Esri &mdash; Maxar, Earthstar Geographics, and the GIS User Community", labels: true },
    terrain: { url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", maxZoom: 17, attribution: '&copy; OpenStreetMap contributors, SRTM | &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)' },
  };
  const SATELLITE_LABELS = "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}";
  const TRANSIT_URL = "https://tile.memomaps.de/tilegen/{z}/{x}/{y}.png";

  const store = {
    get(k, d) { try { const v = localStorage.getItem("brewmap:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem("brewmap:" + k, JSON.stringify(v)); } catch { /* ignore */ } },
  };

  // ---------- state ----------
  const state = {
    origin: null,
    originLabel: "",
    category: CategoryOrDefault(store.get("category", "cafe")),
    cafes: [],
    filters: { query: "", openNow: false, wifi: false, outdoor: false, takeaway: false, vegan: false, wheelchair: false, savedOnly: false, matchMode: "all" },
    sortBy: "distance",
    saved: new Set(store.get("saved", [])),
    activeId: null,
    requestSeq: 0,
    notice: "",
    cache: new Map(),
  };
  function CategoryOrDefault(c) { return U.CATEGORIES[c] ? c : "cafe"; }
  const cat = () => U.CATEGORIES[state.category];

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const els = {
    form: $("searchForm"), place: $("placeInput"), locate: $("locateBtn"), radius: $("radius"),
    list: $("list"), status: $("status"), count: $("count"), sort: $("sortBy"),
    nameFilter: $("nameFilter"), chips: $("chips"), matchMode: $("matchMode"), clearFilters: $("clearFilters"),
    theme: $("themeBtn"), cats: $("categories"),
    basemaps: $("basemaps"), transit: $("transitToggle"), fit: $("fitBtn"), panel: $("mapPanel"),
  };

  // ---------- map ----------
  // maxZoom must be set up-front: the marker-cluster plugin reads it when the layer is added.
  const map = L.map("map", { zoomControl: true, maxZoom: 20 }).setView([DEFAULT_CENTER.lat, DEFAULT_CENTER.lon], 14);
  L.control.scale({ imperial: false }).addTo(map);
  // Fall back to a plain layer group if the clustering plugin failed to load.
  const markerLayer = typeof L.markerClusterGroup === "function"
    ? L.markerClusterGroup({ maxClusterRadius: 45, disableClusteringAtZoom: 17, showCoverageOnHover: false })
    : Object.assign(L.layerGroup(), { addLayers(ls) { ls.forEach((l) => this.addLayer(l)); }, zoomToShowLayer(l, cb) { cb(); } });
  map.addLayer(markerLayer);
  let originMarker = null;
  let baseLayer = null, labelLayer = null;
  const transitLayer = L.tileLayer(TRANSIT_URL, { maxZoom: 18, opacity: 0.85, attribution: 'Map &copy; <a href="https://memomaps.de">MeMoMaps</a>, <a href="https://www.openstreetmap.org/copyright">OSM</a>' });
  const markers = new Map();
  L.DomEvent.disableClickPropagation(els.panel);
  L.DomEvent.disableScrollPropagation(els.panel);

  function setBasemap(name) {
    if (!BASEMAPS[name]) name = "street";
    const b = BASEMAPS[name];
    if (baseLayer) map.removeLayer(baseLayer);
    if (labelLayer) { map.removeLayer(labelLayer); labelLayer = null; }
    baseLayer = L.tileLayer(b.url, { maxZoom: b.maxZoom, maxNativeZoom: Math.min(b.maxZoom, 19), attribution: b.attribution, subdomains: "abc" }).addTo(map);
    baseLayer.bringToBack();
    if (b.labels) labelLayer = L.tileLayer(SATELLITE_LABELS, { maxZoom: 19, opacity: 0.9 }).addTo(map);
    els.basemaps.querySelectorAll("button").forEach((btn) => btn.classList.toggle("active", btn.dataset.base === name));
    store.set("basemap", name);
  }

  // ---------- helpers ----------
  function setStatus(msg, isError = false, icon = "", actions = []) {
    els.status.innerHTML = "";
    if (icon) { const s = document.createElement("span"); s.className = "big"; s.textContent = icon; els.status.appendChild(s); }
    els.status.appendChild(document.createTextNode(msg));
    if (actions.length) {
      const wrap = document.createElement("div");
      wrap.className = "status-actions";
      for (const a of actions) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "btn" + (a.primary ? " primary" : "");
        b.textContent = a.label;
        b.addEventListener("click", a.onClick);
        wrap.appendChild(b);
      }
      els.status.appendChild(wrap);
    }
    els.status.classList.toggle("error", isError);
  }

  async function fetchWithTimeout(url, opts = {}, ms = 30000) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    try { return await fetch(url, { ...opts, signal: ctrl.signal }); }
    finally { clearTimeout(t); }
  }

  // ---------- data ----------
  async function geocode(query) {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(query)}`;
    const res = await fetchWithTimeout(url, { headers: { Accept: "application/json" } }, 15000);
    if (!res.ok) throw new Error("Geocoding service is unavailable.");
    const data = await res.json();
    if (!data.length) throw new Error(`Couldn't find "${query}". Try a more specific place.`);
    return { lat: +data[0].lat, lon: +data[0].lon };
  }

  async function fetchPlaces(origin, radius, category) {
    const key = `${category}|${origin.lat.toFixed(4)},${origin.lon.toFixed(4)}|${radius}`;
    if (state.cache.has(key)) return state.cache.get(key);
    const body = "data=" + encodeURIComponent(U.buildOverpassQuery(origin.lat, origin.lon, radius, category));
    let lastErr;
    for (const endpoint of OVERPASS_ENDPOINTS) {
      try {
        const res = await fetchWithTimeout(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body,
        });
        if (!res.ok) throw new Error(`Server responded ${res.status}`);
        const json = await res.json();
        // Overpass reports overload/timeouts inside a 200 response with a 'remark'.
        if (json.remark && (!json.elements || !json.elements.length)) throw new Error(String(json.remark).slice(0, 120));
        if (!Array.isArray(json.elements)) throw new Error("Unexpected response");
        const places = U.sortCafes(json.elements.map((el) => U.normalizeElement(el, origin, category)).filter(Boolean))
          .slice(0, MAX_RESULTS);
        state.cache.set(key, places);
        return places;
      } catch (e) { lastErr = e; }
    }
    throw new Error("Couldn't load places right now (" + (lastErr?.message || "network error") + "). Please try again.");
  }

  async function load({ recenter = true } = {}) {
    if (!state.origin) return;
    const origin = state.origin;
    const seq = ++state.requestSeq; // ignore stale responses
    setStatus(`Looking for ${cat().label.toLowerCase()} near ${state.originLabel}…`, false, cat().emoji);
    els.list.innerHTML = "";
    els.count.textContent = "";
    state.cafes = [];
    updateChipCounts();
    markerLayer.clearLayers();
    markers.clear();

    if (recenter) map.setView([origin.lat, origin.lon], zoomFor(+els.radius.value));
    if (originMarker) originMarker.remove();
    originMarker = L.circleMarker([origin.lat, origin.lon], { radius: 9, color: "#fff", weight: 3, fillColor: "#2563eb", fillOpacity: 1 })
      .addTo(map).bindTooltip("Search centre");

    try {
      let places = await fetchPlaces(origin, +els.radius.value, state.category);
      if (seq !== state.requestSeq) return;
      // Nothing nearby? Widen the radius step by step (up to 5 km) instead of showing an empty list.
      const startRadius = +els.radius.value;
      while (!places.length) {
        const next = RADIUS_STEPS.find((s) => s > +els.radius.value);
        if (!next) break;
        els.radius.value = String(next);
        setStatus(`Nothing within ${startRadius >= 1000 ? startRadius / 1000 + " km" : startRadius + " m"} — trying ${next / 1000} km…`, false, cat().emoji);
        map.setView([origin.lat, origin.lon], zoomFor(next));
        places = await fetchPlaces(origin, next, state.category);
        if (seq !== state.requestSeq) return;
      }
      const widened = +els.radius.value !== startRadius;
      state.notice = widened && places.length ? `Widened search to ${+els.radius.value / 1000} km` : "";
      state.cafes = places;
      store.set("last", { lat: origin.lat, lon: origin.lon, label: state.originLabel });
      render();
      if (!places.length) setStatus(`No ${cat().label.toLowerCase()} found here. Try a larger radius or another place type.`, false, "🔍");
    } catch (e) {
      if (seq !== state.requestSeq) return;
      render();
      setStatus(e.message, true, "⚠️");
    }
  }

  function zoomFor(r) { return r <= 500 ? 17 : r <= 1000 ? 16 : r <= 2000 ? 15 : r <= 3000 ? 14 : 13; }

  // ---------- render ----------
  function activeFeatureCount() {
    return U.FEATURE_KEYS.filter((k) => state.filters[k]).length;
  }

  function hasAnyFilter() {
    return Boolean(state.filters.query.trim() || state.filters.savedOnly || activeFeatureCount() > 0);
  }

  function visiblePlaces() {
    const f = { ...state.filters, saved: state.saved };
    const filtered = U.filterCafes(state.cafes, f);
    let matchScores = null;
    if (state.filters.matchMode === "any" && activeFeatureCount() > 1) {
      matchScores = new Map();
      for (const c of filtered) matchScores.set(c.id, U.countFeatureMatches(c, f).matched);
    }
    return { places: U.sortCafes(filtered, state.sortBy, matchScores), matchScores };
  }

  function resetFilters() {
    state.filters = { query: "", openNow: false, wifi: false, outdoor: false, takeaway: false, vegan: false, wheelchair: false, savedOnly: false, matchMode: state.filters.matchMode };
    els.nameFilter.value = "";
    els.chips.querySelectorAll("input").forEach((i) => {
      i.checked = false;
      i.closest("label").classList.remove("active");
    });
    render();
  }

  function setMatchMode(mode) {
    state.filters.matchMode = mode === "any" ? "any" : "all";
    els.matchMode.querySelectorAll("button").forEach((b) => {
      const on = b.dataset.mode === state.filters.matchMode;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    });
    render();
  }

  const gmaps = (c) => `https://www.google.com/maps/search/?api=1&query=${c.lat},${c.lon}`;
  const gdir = (c) => `https://www.google.com/maps/dir/?api=1&origin=${state.origin.lat},${state.origin.lon}&destination=${c.lat},${c.lon}`;
  const gstreet = (c) => `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${c.lat},${c.lon}`;

  function cardHtml(c, matchInfo = null) {
    const open = U.isOpenNow(c.hours);
    const tags = [
      matchInfo && matchInfo.total > 1 ? `<span class="tag match">✓ ${matchInfo.matched}/${matchInfo.total} filters</span>` : "",
      open === true ? '<span class="tag open">● Open now</span>' : open === false ? '<span class="tag closed">● Closed</span>' : "",
      c.wifi ? `<span class="tag">📶 ${c.wifiFree ? "Free Wi-Fi" : "Wi-Fi"}</span>` : "",
      c.outdoor ? '<span class="tag">🌿 Outdoor</span>' : "",
      c.takeaway ? '<span class="tag">🥡 Takeaway</span>' : "",
      c.vegan ? '<span class="tag">🌱 Vegan</span>' : "",
      c.wheelchair ? '<span class="tag">♿ Accessible</span>' : "",
      ...c.cuisine.slice(0, 2).map((x) => `<span class="tag">${U.escapeHtml(x)}</span>`),
    ].join("");
    const saved = state.saved.has(c.id);
    return `
      <li class="card ${c.id === state.activeId ? "active" : ""}" data-id="${U.escapeHtml(c.id)}" tabindex="0">
        <div class="card-head">
          <h3>${U.escapeHtml(c.name)}</h3>
          <span class="dist">${U.formatDistance(c.distance)}</span>
        </div>
        ${c.address ? `<p class="line">📍 ${U.escapeHtml(c.address)}</p>` : ""}
        ${c.hours ? `<p class="line">🕒 ${U.escapeHtml(c.hours)}</p>` : ""}
        ${tags ? `<div class="tags">${tags}</div>` : ""}
        <div class="actions">
          <a href="${gdir(c)}" target="_blank" rel="noopener">➜ Directions</a>
          <a href="${gstreet(c)}" target="_blank" rel="noopener">🏙️ Street View</a>
          ${c.website ? `<a href="${U.escapeHtml(c.website)}" target="_blank" rel="noopener">🌐 Website</a>` : ""}
          ${c.phone ? `<a href="tel:${U.escapeHtml(c.phone.replace(/[^\d+]/g, ""))}">📞 Call</a>` : ""}
          <button class="fav" data-fav="${U.escapeHtml(c.id)}" aria-pressed="${saved}" aria-label="${saved ? "Remove from" : "Add to"} saved" title="${saved ? "Remove from saved" : "Save"}">${saved ? "❤️" : "🤍"}</button>
        </div>
      </li>`;
  }

  function pinIcon() {
    return L.divIcon({ className: "", html: `<div class="pin">${cat().emoji}</div>`, iconSize: [36, 36], iconAnchor: [18, 18], popupAnchor: [0, -18] });
  }

  function render() {
    const { places, matchScores } = visiblePlaces();
    const featTotal = activeFeatureCount();
    els.list.innerHTML = places.map((c) => cardHtml(c, matchScores ? { matched: matchScores.get(c.id), total: featTotal } : null)).join("");
    updateChipCounts();
    els.clearFilters.hidden = !hasAnyFilter();
    const noun = cat().label.toLowerCase();
    els.count.textContent = state.cafes.length ? `${places.length} of ${state.cafes.length} ${noun}${state.notice ? " · " + state.notice : ""}` : "";
    if (state.cafes.length && !places.length) {
      const on = [...els.chips.querySelectorAll("input:checked")].map((i) => i.closest("label").textContent.replace(/\(\d+\)/, "").trim());
      const actions = [];
      if (state.filters.matchMode === "all" && featTotal > 1) {
        const partial = U.filterCafes(state.cafes, { ...state.filters, matchMode: "any", saved: state.saved }).length;
        if (partial > 0) actions.push({ label: `Show partial matches (${partial})`, primary: true, onClick: () => setMatchMode("any") });
      }
      const nextRadius = RADIUS_STEPS.find((s) => s > +els.radius.value);
      if (nextRadius) {
        actions.push({
          label: `Search wider (${nextRadius / 1000} km)`,
          primary: actions.length === 0,
          onClick: () => { els.radius.value = String(nextRadius); load(); },
        });
      }
      if (hasAnyFilter()) actions.push({ label: "Clear filters", onClick: resetFilters });
      setStatus(on.length
        ? `No ${noun} in this area match all of: ${on.join(" + ")}. OpenStreetMap tags are volunteer-maintained, so many places don't list every detail.`
        : "Nothing matches your search text.", false, "🔍", actions);
    }
    else if (state.cafes.length) setStatus("");

    markerLayer.clearLayers();
    markers.clear();
    const icon = pinIcon();
    const batch = [];
    for (const c of places) {
      const m = L.marker([c.lat, c.lon], { icon, title: c.name })
        .bindPopup(`<strong>${U.escapeHtml(c.name)}</strong><br>${U.formatDistance(c.distance)} away` +
          `<div class="pop-links"><a href="${gdir(c)}" target="_blank" rel="noopener">Directions</a><a href="${gstreet(c)}" target="_blank" rel="noopener">Street View</a></div>`);
      m.on("click", () => setActive(c.id, { fromMap: true }));
      markers.set(c.id, m);
      batch.push(m);
    }
    markerLayer.addLayers(batch);
  }

  function updateChipCounts() {
    const matchAny = state.filters.matchMode === "any";
    els.chips.querySelectorAll("input").forEach((input) => {
      const key = input.dataset.f;
      const label = input.closest("label");
      label.classList.toggle("active", input.checked);
      let n = label.querySelector(".n");
      if (!n) { n = document.createElement("span"); n.className = "n"; label.appendChild(n); }
      if (!state.cafes.length) { n.textContent = ""; label.classList.remove("empty"); return; }
      // In "all" mode, show how many places remain if this filter is also on.
      // In "any" mode, show how many places in the current scope have this individual feature.
      const probe = matchAny && key !== "savedOnly"
        ? { query: state.filters.query, savedOnly: state.filters.savedOnly, saved: state.saved, [key]: true, matchMode: "all" }
        : { ...state.filters, [key]: true, saved: state.saved };
      const count = U.filterCafes(state.cafes, probe).length;
      n.textContent = `(${count})`;
      label.classList.toggle("empty", count === 0 && !input.checked);
    });
  }

  function setActive(id, { fromMap = false } = {}) {
    state.activeId = id;
    document.querySelectorAll(".card").forEach((n) => n.classList.toggle("active", n.dataset.id === id));
    const cafe = state.cafes.find((c) => c.id === id);
    const marker = markers.get(id);
    if (!cafe || !marker) return;
    if (fromMap) {
      document.querySelector(`.card[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } else {
      markerLayer.zoomToShowLayer(marker, () => { map.panTo([cafe.lat, cafe.lon]); marker.openPopup(); });
    }
  }

  function fitResults() {
    const pts = [...markers.values()].map((m) => m.getLatLng());
    if (state.origin) pts.push(L.latLng(state.origin.lat, state.origin.lon));
    if (pts.length > 1) map.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 17 });
  }

  function renderCategories() {
    els.cats.innerHTML = Object.entries(U.CATEGORIES).map(([key, c]) =>
      `<button type="button" class="cat" data-cat="${key}" aria-pressed="${key === state.category}">${c.emoji} ${c.label}</button>`).join("");
  }

  // ---------- events ----------
  async function searchPlace() {
    const q = els.place.value.trim();
    if (!q) return setStatus("Type a city or area to search.", true);
    try {
      setStatus("Finding that place…", false, "🧭");
      const origin = await geocode(q);
      state.origin = origin;
      state.originLabel = q;
      await load();
    } catch (err) { setStatus(err.message, true, "⚠️"); }
  }

  els.form.addEventListener("submit", (e) => { e.preventDefault(); searchPlace(); });

  els.locate.addEventListener("click", () => {
    if (!navigator.geolocation) return setStatus("Geolocation isn't supported by your browser.", true);
    setStatus("Getting your location…", false, "📍");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        state.origin = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        state.originLabel = "you";
        els.place.value = "";
        load();
      },
      (err) => setStatus(
        err.code === err.PERMISSION_DENIED ? "Location permission denied. Search for a place instead." : "Couldn't get your location.",
        true, "⚠️"),
      { enableHighAccuracy: false, timeout: 10000 }
    );
  });

  els.radius.addEventListener("change", () => load());

  els.cats.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-cat]");
    if (!btn || btn.dataset.cat === state.category) return;
    state.category = btn.dataset.cat;
    store.set("category", state.category);
    renderCategories();
    load({ recenter: false });
  });

  els.basemaps.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-base]");
    if (btn) setBasemap(btn.dataset.base);
  });
  els.transit.addEventListener("change", () => {
    if (els.transit.checked) transitLayer.addTo(map); else map.removeLayer(transitLayer);
    store.set("transit", els.transit.checked);
  });
  els.fit.addEventListener("click", fitResults);

  let debounce;
  els.nameFilter.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => { state.filters.query = els.nameFilter.value; render(); }, 150);
  });
  els.chips.addEventListener("change", (e) => {
    const key = e.target.dataset.f;
    if (key) {
      state.filters[key] = e.target.checked;
      e.target.closest("label")?.classList.toggle("active", e.target.checked);
      render();
    }
  });
  els.matchMode.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-mode]");
    if (btn && btn.dataset.mode !== state.filters.matchMode) setMatchMode(btn.dataset.mode);
  });
  els.clearFilters.addEventListener("click", resetFilters);
  els.sort.addEventListener("change", () => { state.sortBy = els.sort.value; render(); });

  els.list.addEventListener("click", (e) => {
    const fav = e.target.closest("[data-fav]");
    if (fav) {
      const id = fav.dataset.fav;
      state.saved.has(id) ? state.saved.delete(id) : state.saved.add(id);
      store.set("saved", [...state.saved]);
      render();
      return;
    }
    if (e.target.closest("a")) return;
    const card = e.target.closest(".card");
    if (card) setActive(card.dataset.id);
  });
  els.list.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.classList.contains("card")) setActive(e.target.dataset.id);
  });

  // theme
  const applyTheme = (t) => document.documentElement.setAttribute("data-theme", t);
  applyTheme(store.get("theme", matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  els.theme.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(next);
    store.set("theme", next);
  });

  // ---------- boot ----------
  // Sync state with browser-restored form inputs (prevents checked-but-inactive filters after F5 refresh).
  els.chips.querySelectorAll("input").forEach((i) => {
    const key = i.dataset.f;
    if (key) {
      state.filters[key] = i.checked;
      i.closest("label")?.classList.toggle("active", i.checked);
    }
  });
  state.filters.query = els.nameFilter.value || "";
  state.sortBy = els.sort.value || "distance";

  renderCategories();
  setBasemap(store.get("basemap", "street"));
  if (store.get("transit", false)) { els.transit.checked = true; transitLayer.addTo(map); }

  const last = store.get("last", null);
  const isOldDefault = last && Math.abs(last.lat - OLD_DEFAULT.lat) < 0.0005 && Math.abs(last.lon - OLD_DEFAULT.lon) < 0.0005;
  if (last && typeof last.lat === "number" && typeof last.lon === "number" && !isOldDefault) {
    state.origin = { lat: last.lat, lon: last.lon };
    state.originLabel = last.label || "your last search";
    els.place.value = last.label && last.label !== "you" ? last.label : "";
  } else {
    state.origin = { lat: DEFAULT_CENTER.lat, lon: DEFAULT_CENTER.lon };
    state.originLabel = DEFAULT_CENTER.label;
    els.place.value = DEFAULT_CENTER.label;
  }
  load();
})();
