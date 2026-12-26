# ☕ BrewMap – Cafe Finder

A responsive web app that finds cafes near you (or any city) on an interactive map, with filters for Wi-Fi, outdoor seating, takeaway, vegan options and "open now". No API keys, no backend, no build step.

**Live demo:** https://bhedheerbhushanjain-svg.github.io/brewmap-cafe-finder/
**Screenshot:** _add a screenshot at `docs/screenshot.png`_

## Features
- 📍 Geolocation ("Near me") **or** search any place by name (Nominatim geocoding)
- 🍽️ 6 place types: cafés, restaurants, fast food, bakeries, desserts, study spots (libraries / co-working)
- 🗺️ 3 real-world map views: street, **satellite imagery** and terrain/topographic, plus a **public-transport overlay**
- 📌 Clustered markers, "fit all results", scale bar; clicking a card focuses its marker and vice versa
- 🏙️ One-click Google **Street View**, directions and Maps links for every place
- 🔎 Live filters with match counts: Wi-Fi, outdoor, takeaway, vegan, wheelchair accessible, open now, saved, text search; combine filters in **Match All** or **Match Any** (ranked) mode; sort by distance or name
- 🕒 Custom `opening_hours` parser to compute "Open now / Closed" (handles day ranges, `off`, `24/7`, overnight hours)
- ❤️ Favourites saved in `localStorage`; last search and theme are remembered
- 🌙 Dark mode (respects system preference), mobile-friendly layout, keyboard accessible
- 🛡️ XSS-safe rendering of untrusted OSM data (HTML escaping, URL protocol allow-list)
- ♻️ Resilience: request timeouts, automatic fallback between two Overpass servers, stale-response protection

## Tech
Vanilla JavaScript (ES2020), HTML5, CSS (custom properties, grid), Leaflet, OpenStreetMap Overpass API, Nominatim, Node's built-in test runner.

## Run locally
```bash
npx serve .          # or: python -m http.server 8000
# open http://localhost:3000 (or :8000)
npm test             # runs unit tests (Node 18+)
```
You can also just open `index.html` directly in a browser.

## Project structure
```
index.html       # markup
styles.css       # theming + responsive layout
src/utils.js     # pure, unit-tested logic (distance, parsing, filtering, opening hours)
src/app.js       # UI, map, network calls, state
tests/           # node:test unit tests
```

## How it works
1. The place is geocoded (Nominatim) or taken from the browser's geolocation.
2. An Overpass QL query fetches `amenity=cafe` nodes and ways within the chosen radius.
3. Raw OSM elements are normalised into cafe objects (distance via the Haversine formula).
4. Filtering/sorting is done client-side so the UI reacts instantly.

## Ideas for future work
- Cache Overpass responses (IndexedDB) for offline use
- Marker clustering for dense areas
- User ratings backed by Supabase/Firebase
- Convert to React/TypeScript + Vite

## Data & credits
© OpenStreetMap contributors (ODbL). Map library: Leaflet. Please respect the Nominatim and Overpass usage policies.

## Resume bullets (copy/tweak)
- Built **BrewMap**, a responsive cafe-discovery web app using Leaflet, OpenStreetMap Overpass and Nominatim APIs; supports geolocation, radius search and real-time filtering across 6+ attributes.
- Implemented a custom `opening_hours` parser and Haversine distance ranking, covered by a Node unit test suite.
- Hardened the app against XSS from untrusted API data and added timeout/fallback handling across redundant API servers, with persisted favourites and dark mode.
