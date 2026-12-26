(function () {
  "use strict";
  const U = window.CafeUtils;

  const OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
  ];
  const DEFAULT_CENTER = { lat: 28.6139, lon: 77.209, label: "New Delhi" };

  // ---------- state ----------
  const state = {
    origin: null,
    cafes: [],
    filters: { query: "", openNow: false, wifi: false, outdoor: false, takeaway: false, vegan: false, savedOnly: false },
    sortBy: "distance",
    saved: new Set(JSON.parse(localStorage.getItem("brewmap:saved") || "[]")),
    activeId: null,
    requestSeq: 0,
  };

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const els = {
    form: $("searchForm"), place: $("placeInput"), locate: $("locateBtn"), radius: $("radius"),
    list: $("list"), status: $("status"), count: $("count"), sort: $("sortBy"),
    nameFilter: $("nameFilter"), chips: $("chips"), theme: $("themeBtn"),
  };

  // ---------- map ----------
  const map = L.map("map").setView([DEFAULT_CENTER.lat, DEFAULT_CENTER.lon], 14);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  const markerLayer = L.layerGroup().addTo(map);
  let originMarker = null;
  const markers = new Map();

  // ---------- helpers ----------
  function setStatus(msg, isError = false) {
    els.status.textContent = msg;
    els.status.classList.toggle("error", isError);
  }

  function persistSaved() {
    localStorage.setItem("brewmap:saved", JSON.stringify([...state.saved]));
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
    return { lat: +data[0].lat, lon: +data[0].lon, label: data[0].display_name };
  }

  async function fetchCafes(origin, radius) {
    const body = "data=" + encodeURIComponent(U.buildOverpassQuery(origin.lat, origin.lon, radius));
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
        return json.elements.map((el) => U.normalizeElement(el, origin)).filter(Boolean);
      } catch (e) { lastErr = e; }
    }
    throw new Error("Couldn't load cafes right now (" + (lastErr?.message || "network error") + "). Please retry.");
  }

  async function searchAround(origin, label) {
    const seq = ++state.requestSeq; // ignore stale responses
    state.origin = origin;
    setStatus(`Looking for cafes near ${label}…`);
    els.list.innerHTML = "";
    els.count.textContent = "";

    map.setView([origin.lat, origin.lon], zoomFor(+els.radius.value));
    if (originMarker) originMarker.remove();
    originMarker = L.circleMarker([origin.lat, origin.lon], { radius: 8, color: "#2563eb", fillColor: "#3b82f6", fillOpacity: 0.9 })
      .addTo(map).bindTooltip("Search centre");

    try {
      const cafes = await fetchCafes(origin, +els.radius.value);
      if (seq !== state.requestSeq) return;
      state.cafes = cafes;
      localStorage.setItem("brewmap:last", JSON.stringify({ ...origin, label }));
      render();
      if (!cafes.length) setStatus("No cafes found here. Try a larger radius.");
    } catch (e) {
      if (seq !== state.requestSeq) return;
      state.cafes = [];
      render();
      setStatus(e.message, true);
    }
  }

  function zoomFor(r) { return r <= 500 ? 17 : r <= 1000 ? 16 : r <= 2000 ? 15 : 14; }

  // ---------- render ----------
  function visibleCafes() {
    const filtered = U.filterCafes(state.cafes, { ...state.filters, saved: state.saved });
    return U.sortCafes(filtered, state.sortBy);
  }

  function cardHtml(c) {
    const open = U.isOpenNow(c.hours);
    const tags = [
      open === true ? '<span class="tag open">Open now</span>' : open === false ? '<span class="tag closed">Closed</span>' : "",
      c.wifi ? '<span class="tag">📶 Wi-Fi</span>' : "",
      c.outdoor ? '<span class="tag">🌿 Outdoor</span>' : "",
      c.takeaway ? '<span class="tag">🥡 Takeaway</span>' : "",
      c.vegan ? '<span class="tag">🌱 Vegan</span>' : "",
      c.wheelchair ? '<span class="tag">♿ Accessible</span>' : "",
      ...c.cuisine.slice(0, 2).map((x) => `<span class="tag">${U.escapeHtml(x)}</span>`),
    ].join("");
    const dir = `https://www.openstreetmap.org/directions?from=${state.origin.lat},${state.origin.lon}&to=${c.lat},${c.lon}`;
    const saved = state.saved.has(c.id);
    return `
      <li class="card ${c.id === state.activeId ? "active" : ""}" data-id="${U.escapeHtml(c.id)}" tabindex="0">
        <div class="card-head">
          <h3>${U.escapeHtml(c.name)}</h3>
          <span class="dist">${U.formatDistance(c.distance)}</span>
        </div>
        ${c.address ? `<p class="addr">${U.escapeHtml(c.address)}</p>` : ""}
        <div class="tags">${tags}</div>
        ${c.hours ? `<p class="hours">🕒 ${U.escapeHtml(c.hours)}</p>` : ""}
        <div class="actions">
          <a href="${dir}" target="_blank" rel="noopener">Directions</a>
          ${c.website ? `<a href="${U.escapeHtml(c.website)}" target="_blank" rel="noopener">Website</a>` : ""}
          ${c.phone ? `<a href="tel:${U.escapeHtml(c.phone.replace(/[^\d+]/g, ""))}">Call</a>` : ""}
          <button class="fav" data-fav="${U.escapeHtml(c.id)}" aria-pressed="${saved}" aria-label="${saved ? "Remove from" : "Add to"} saved">${saved ? "❤️" : "🤍"}</button>
        </div>
      </li>`;
  }

  function render() {
    const cafes = visibleCafes();
    els.list.innerHTML = cafes.map(cardHtml).join("");
    els.count.textContent = state.cafes.length ? `${cafes.length} of ${state.cafes.length} cafes` : "";
    if (state.cafes.length && !cafes.length) setStatus("No cafes match your filters.");
    else if (state.cafes.length) setStatus("");

    markerLayer.clearLayers();
    markers.clear();
    for (const c of cafes) {
      const m = L.marker([c.lat, c.lon]).addTo(markerLayer)
        .bindPopup(`<strong>${U.escapeHtml(c.name)}</strong><br>${U.formatDistance(c.distance)} away`);
      m.on("click", () => setActive(c.id, { fromMap: true }));
      markers.set(c.id, m);
    }
  }

  function setActive(id, { fromMap = false } = {}) {
    state.activeId = id;
    document.querySelectorAll(".card").forEach((n) => n.classList.toggle("active", n.dataset.id === id));
    const cafe = state.cafes.find((c) => c.id === id);
    const marker = markers.get(id);
    if (!cafe || !marker) return;
    if (!fromMap) { map.flyTo([cafe.lat, cafe.lon], Math.max(map.getZoom(), 17), { duration: 0.6 }); marker.openPopup(); }
    else document.querySelector(`.card[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  // ---------- events ----------
  els.form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = els.place.value.trim();
    if (!q) return setStatus("Type a city or area to search.", true);
    try {
      setStatus("Finding that place…");
      const origin = await geocode(q);
      await searchAround(origin, q);
    } catch (err) { setStatus(err.message, true); }
  });

  els.locate.addEventListener("click", () => {
    if (!navigator.geolocation) return setStatus("Geolocation isn't supported by your browser.", true);
    setStatus("Getting your location…");
    navigator.geolocation.getCurrentPosition(
      (pos) => searchAround({ lat: pos.coords.latitude, lon: pos.coords.longitude }, "you"),
      (err) => setStatus(
        err.code === err.PERMISSION_DENIED ? "Location permission denied. Search for a place instead." : "Couldn't get your location.",
        true
      ),
      { enableHighAccuracy: false, timeout: 10000 }
    );
  });

  els.radius.addEventListener("change", () => {
    if (state.origin) searchAround(state.origin, els.place.value.trim() || "this area");
  });

  let debounce;
  els.nameFilter.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => { state.filters.query = els.nameFilter.value; render(); }, 150);
  });

  els.chips.addEventListener("change", (e) => {
    const key = e.target.dataset.f;
    if (key) { state.filters[key] = e.target.checked; render(); }
  });

  els.sort.addEventListener("change", () => { state.sortBy = els.sort.value; render(); });

  els.list.addEventListener("click", (e) => {
    const fav = e.target.closest("[data-fav]");
    if (fav) {
      const id = fav.dataset.fav;
      state.saved.has(id) ? state.saved.delete(id) : state.saved.add(id);
      persistSaved();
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
  applyTheme(localStorage.getItem("brewmap:theme") ||
    (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  els.theme.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(next);
    localStorage.setItem("brewmap:theme", next);
  });

  // ---------- boot ----------
  let last = null;
  try { last = JSON.parse(localStorage.getItem("brewmap:last")); } catch { /* ignore */ }
  if (last && typeof last.lat === "number") {
    els.place.value = last.label && last.label !== "you" ? last.label : "";
    searchAround({ lat: last.lat, lon: last.lon }, last.label || "last search");
  } else {
    els.place.value = DEFAULT_CENTER.label;
    searchAround(DEFAULT_CENTER, DEFAULT_CENTER.label);
  }
})();
