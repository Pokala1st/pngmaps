(function () {
  'use strict';
  const cfg = window.PNGMAPS_CONFIG;
  const $ = (id) => document.getElementById(id);
  const toastEl = $('toast');
  let toastTimer;
  function toast(msg) {
    toastEl.textContent = msg; toastEl.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3500);
  }

  // ---------- storage (saved places) ----------
  const KEY = 'pngmaps.saved.v1';
  const store = {
    get() { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { return []; } },
    set(v) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) { toast('Could not save on this device'); } }
  };

  // ---------- state ----------
  let resolveMap; const mapReady = new Promise((r) => { resolveMap = r; });
  let map, places = [], selected = null, marker = null, userPos = null, pickStart = false, routeStart = null, startMarker = null;

  // ---------- helpers ----------
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  function haversine(a, b) {
    const R = 6371000, r = Math.PI / 180;
    const dLat = (b[1] - a[1]) * r, dLon = (b[0] - a[0]) * r;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }
  const fmtDist = (m) => m < 1000 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km';
  function fmtTime(s) {
    const m = Math.round(s / 60); if (m < 60) return m + ' min';
    const h = Math.floor(m / 60); return h + ' h ' + (m % 60) + ' min';
  }
  const coordText = (ll) => ll[1].toFixed(5) + ', ' + ll[0].toFixed(5);

  // ---------- search ----------
  async function loadPlaces() {
    try {
      const r = await fetch(cfg.placesUrl);
      const raw = await r.json();
      places = raw.map((p) => ({ n: p.n, t: p.t || '', r: p.r || '', ll: [p.lon, p.lat], k: norm(p.n) }));
    } catch (e) { places = []; }
  }
  function search(q) {
    q = norm(q).trim(); if (!q) return [];
    const out = [];
    for (const p of places) {
      let s = 0;
      if (p.k === q) s = 100; else if (p.k.startsWith(q)) s = 60;
      else if (p.k.split(/[\s\-']/).some((w) => w.startsWith(q))) s = 40;
      else if (p.k.includes(q)) s = 20;
      if (s) out.push([s - Math.min(p.k.length, 30) / 100, p]);
    }
    out.sort((a, b) => b[0] - a[0]);
    return out.slice(0, 7).map((x) => x[1]);
  }
  function nearestPlace(ll, maxM) {
    let best = null, bd = maxM;
    for (const p of places) { const d = haversine(ll, p.ll); if (d < bd) { bd = d; best = p; } }
    return best ? { p: best, d: bd } : null;
  }
  const qEl = $('q'), resEl = $('results');
  qEl.addEventListener('input', () => {
    const list = search(qEl.value);
    resEl.innerHTML = '';
    if (!list.length) { resEl.hidden = !qEl.value.trim(); if (qEl.value.trim()) resEl.innerHTML = '<li>No match. Tap the map to pick a spot.</li>'; return; }
    list.forEach((p) => {
      const li = document.createElement('li'); li.tabIndex = 0;
      li.innerHTML = '<b>' + esc(p.n) + '</b><small>' + esc([p.t, p.r].filter(Boolean).join(' · ')) + '</small>';
      const go = () => { resEl.hidden = true; qEl.value = p.n; qEl.blur(); selectPoint(p.ll, p.n, [p.t, p.r].filter(Boolean).join(' · '), true); };
      li.addEventListener('click', go); li.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      resEl.appendChild(li);
    });
    resEl.hidden = false;
  });
  qEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const f = resEl.querySelector('li[tabindex]'); if (f) f.click(); } });

  // ---------- selection sheet ----------
  const sheet = $('sheet');
  let pickCb = null;
  function selectPoint(ll, title, sub, zoomTo) {
    if (pickCb) { const cb = pickCb; pickCb = null; if (marker) { marker.remove(); marker = null; } cb(ll, title); return; }
    selected = { ll, title: title || 'Dropped pin', sub: sub || coordText(ll) };
    if (!title) {
      const n = nearestPlace(ll, 8000);
      if (n) selected.sub = fmtDist(n.d) + ' from ' + n.p.n + ' · ' + coordText(ll);
    }
    if (marker) marker.remove();
    marker = new maplibregl.Marker({ color: '#c0392b' }).setLngLat(ll).addTo(map);
    $('sheet-title').textContent = selected.title;
    $('sheet-sub').textContent = selected.sub;
    $('route-info').hidden = true;
    refreshSaveBtn();
    sheet.hidden = false;
    if (zoomTo) map.flyTo({ center: ll, zoom: Math.max(map.getZoom(), 11), essential: true });
  }
  $('sheet-close').onclick = () => { sheet.hidden = true; if (marker) { marker.remove(); marker = null; } clearRoute(); };

  // ---------- saved places ----------
  const isSaved = () => selected && store.get().some((s) => Math.abs(s.lon - selected.ll[0]) < 1e-5 && Math.abs(s.lat - selected.ll[1]) < 1e-5);
  function refreshSaveBtn() { $('btn-save').textContent = isSaved() ? '★ Saved' : '☆ Save'; }
  $('btn-save').onclick = () => {
    if (!selected) return;
    let list = store.get();
    if (isSaved()) list = list.filter((s) => !(Math.abs(s.lon - selected.ll[0]) < 1e-5 && Math.abs(s.lat - selected.ll[1]) < 1e-5));
    else list.unshift({ name: selected.title, lon: selected.ll[0], lat: selected.ll[1] });
    store.set(list); refreshSaveBtn(); renderSaved();
  };
  function renderSaved() {
    const list = store.get(), ul = $('saved-list'); ul.innerHTML = '';
    $('saved-empty').hidden = list.length > 0;
    list.forEach((s, i) => {
      const li = document.createElement('li');
      const span = document.createElement('span'); span.innerHTML = '<b>' + esc(s.name) + '</b><small>' + coordText([s.lon, s.lat]) + '</small>';
      const del = document.createElement('button'); del.textContent = 'Remove';
      del.onclick = (e) => { e.stopPropagation(); const l = store.get(); l.splice(i, 1); store.set(l); renderSaved(); refreshSaveBtn(); };
      li.onclick = () => { $('saved-panel').hidden = true; selectPoint([s.lon, s.lat], s.name, '', true); };
      li.append(span, del); ul.appendChild(li);
    });
  }
  $('btn-saved').onclick = () => { renderSaved(); $('saved-panel').hidden = !$('saved-panel').hidden; };
  $('saved-close').onclick = () => { $('saved-panel').hidden = true; };

  $('btn-share').onclick = async () => {
    if (!selected) return;
    const url = location.origin + location.pathname + '#' + selected.ll[1].toFixed(5) + ',' + selected.ll[0].toFixed(5);
    try { if (navigator.share) await navigator.share({ title: selected.title, url }); else { await navigator.clipboard.writeText(url); toast('Link copied'); } }
    catch (e) { /* user cancelled */ }
  };

  // ---------- routing ----------
  function stepText(s) {
    const m = s.maneuver || {}, road = s.name ? ' onto ' + s.name : '', mod = m.modifier ? m.modifier : '';
    switch (m.type) {
      case 'depart': return 'Head ' + (mod || 'out') + (s.name ? ' on ' + s.name : '');
      case 'arrive': return 'Arrive at your destination';
      case 'turn': case 'end of road': return 'Turn ' + mod + road;
      case 'continue': return 'Continue ' + (mod || 'straight') + (s.name ? ' on ' + s.name : '');
      case 'roundabout': case 'rotary': return 'At the roundabout take exit ' + (m.exit || '') + road;
      case 'merge': return 'Merge ' + mod + road;
      case 'fork': return 'Keep ' + mod + road;
      default: return (m.type ? m.type[0].toUpperCase() + m.type.slice(1) : 'Continue') + (mod ? ' ' + mod : '') + road;
    }
  }
  function clearRoute() {
    const s = map && map.getSource('route'); if (s) s.setData({ type: 'FeatureCollection', features: [] });
    $('route-info').hidden = true;
    if (startMarker) { startMarker.remove(); startMarker = null; }
    pickStart = false; routeStart = null;
  }
  $('btn-clear-route').onclick = clearRoute;

  async function route(from, to) {
    toast('Finding route…');
    const url = cfg.routingUrl + '/' + from.join(',') + ';' + to.join(',') + '?overview=full&geometries=geojson&steps=true';
    let data;
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      data = await r.json();
    } catch (e) {
      toast(navigator.onLine ? 'Routing service is not reachable right now.' : 'You are offline. Routing needs a connection.');
      return;
    }
    if (!data.routes || !data.routes.length) { toast('No road route found between these points.'); return; }
    const rt = data.routes[0];
    map.getSource('route').setData({ type: 'Feature', geometry: rt.geometry });
    const b = rt.geometry.coordinates.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(rt.geometry.coordinates[0], rt.geometry.coordinates[0]));
    map.fitBounds(b, { padding: { top: 90, bottom: Math.round(innerHeight * 0.45), left: 40, right: 40 }, maxZoom: 15 });
    $('route-summary').textContent = fmtDist(rt.distance) + ' · ' + fmtTime(rt.duration) + ' by car';
    const ol = $('route-steps'); ol.innerHTML = '';
    rt.legs.forEach((leg) => leg.steps.forEach((s) => {
      const li = document.createElement('li'); li.textContent = stepText(s) + (s.distance > 0 ? ' (' + fmtDist(s.distance) + ')' : ''); ol.appendChild(li);
    }));
    $('route-info').hidden = false;
    if (haversine(from, to) > 400000) toast('Long route. Roads in some areas may be missing from the data.');
  }
  $('btn-dir').onclick = () => {
    if (!selected) return;
    if (userPos) { routeStart = userPos; route(userPos, selected.ll); }
    else { pickStart = true; toast('No GPS yet. Tap the map to choose your start point.'); }
  };

  // ---------- map ----------
  async function pmtilesAvailable() {
    try {
      const r = await fetch(cfg.pmtilesUrl, { headers: { Range: 'bytes=0-6' } });
      if (!r.ok) return false;
      const t = new TextDecoder().decode(new Uint8Array(await r.arrayBuffer()).slice(0, 7));
      return t === 'PMTiles';
    } catch (e) { return false; }
  }
  async function init() {
    const usePm = await pmtilesAvailable();
    let style;
    if (usePm) {
      const protocol = new pmtiles.Protocol();
      maplibregl.addProtocol('pmtiles', protocol.tile);
      style = window.buildVectorStyle(cfg, new URL(cfg.pmtilesUrl, location.href).href);
    } else {
      style = { version: 8, sources: { osm: { type: 'raster', tiles: [cfg.rasterFallback], tileSize: 256, maxzoom: 19, attribution: cfg.rasterAttribution } }, layers: [{ id: 'osm', type: 'raster', source: 'osm' }] };
    }
    map = new maplibregl.Map({ container: 'map', style, center: cfg.center, zoom: cfg.zoom, maxBounds: cfg.maxBounds, hash: false, attributionControl: { compact: true } });
    window.__map = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    const geo = new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true, showAccuracyCircle: true });
    map.addControl(geo, 'top-right');
    geo.on('geolocate', (e) => { userPos = [e.coords.longitude, e.coords.latitude]; });
    geo.on('error', () => toast('Could not get your location. Check location permission.'));
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
    map.on('load', () => {
      map.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 9 } });
      map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#1a73e8', 'line-width': 5 } });
      resolveMap(map);
      const m = location.hash.match(/^#(-?\d+\.?\d*),(-?\d+\.?\d*)$/);
      if (m) selectPoint([parseFloat(m[2]), parseFloat(m[1])], '', '', true);
      if (!usePm) toast('Test mode: using the public OpenStreetMap basemap. Add data/png.pmtiles for your own map.');
    });
    map.on('click', (e) => {
      resEl.hidden = true;
      const ll = [e.lngLat.lng, e.lngLat.lat];
      if (pickStart && selected) {
        pickStart = false; routeStart = ll;
        if (startMarker) startMarker.remove();
        startMarker = new maplibregl.Marker({ color: '#1a73e8' }).setLngLat(ll).addTo(map);
        route(ll, selected.ll); return;
      }
      selectPoint(ll);
    });
    map.on('error', (e) => { if (e && e.error && /Failed to fetch|NetworkError/i.test(String(e.error.message))) { /* tile fetch failed (offline); ignore */ } });
  }

  // ---------- offline, install ----------
  const offEl = $('offline');
  const setOnline = () => { offEl.hidden = navigator.onLine; };
  addEventListener('online', setOnline); addEventListener('offline', setOnline); setOnline();
  let deferred;
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; $('btn-install').hidden = false; });
  $('btn-install').onclick = async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; deferred = null; $('btn-install').hidden = true; };
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  window.PNGApp = { toast, esc, dist: haversine, fmtDist, mapReady, selectPoint: (ll, t, s) => selectPoint(ll, t, s, false), pick: (cb) => { pickCb = cb; toast('Search for a place, or tap the map, to choose the destination'); } };
  loadPlaces().then(init);
})();
