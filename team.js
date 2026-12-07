// Accounts, live location sharing, people on the map, and the admin screen.
(function () {
  'use strict';
  const cfg = window.PNGMAPS_CONFIG, A = window.PNGApp, $ = (id) => document.getElementById(id);
  const sb = supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true } });
  const emailFor = (u) => String(u).trim().toLowerCase() + '@users.pngmaps.app';

  let me = null;                       // { id, username, display_name, role }
  const profiles = new Map();          // id -> profile
  let channel = null, watchId = null, lastSent = null, lastPoint = null, lastKnown = null, hbTimer = null, hiddenAt = 0, wakeLock = null, tick = null;

  // ---------- server function ----------
  async function api(action, payload) {
    const { data } = await sb.auth.getSession();
    const headers = { 'Content-Type': 'application/json', apikey: cfg.supabaseKey };
    if (data.session) headers.Authorization = 'Bearer ' + data.session.access_token;
    let r;
    try { r = await fetch(cfg.supabaseUrl + '/functions/v1/pngmaps-admin', { method: 'POST', headers, body: JSON.stringify(Object.assign({ action }, payload || {})) }); }
    catch (e) { throw new Error('No connection. Check your internet and try again.'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong. Try again.');
    return j;
  }

  // ---------- small helpers ----------
  const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  const nameOf = (id) => (profiles.get(id) || {}).display_name || 'Someone';
  function ago(iso) {
    const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago';
  }
  const ageMin = (iso) => (Date.now() - new Date(iso).getTime()) / 60000;
  const key = (k) => 'pngmaps.' + k + '.' + (me ? me.id : '');
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } };

  // ---------- sign in / first-time setup ----------
  const authEl = $('auth');
  function showLogin() {
    authEl.hidden = false; $('login-form').hidden = false; $('setup-form').hidden = true;
    $('login-err').textContent = '';
    api('needs_setup').then((r) => { $('show-setup').hidden = !r.needs_setup; })
      .catch((err) => { $('show-setup').hidden = false; $('login-err').textContent = 'Cannot reach the server: ' + err.message; });
  }
  $('show-setup').onclick = () => { $('login-form').hidden = true; $('setup-form').hidden = false; };
  $('back-login').onclick = showLogin;

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.submitter || $('login-form').querySelector('button.primary'); btn.disabled = true;
    $('login-err').textContent = '';
    const { error } = await sb.auth.signInWithPassword({ email: emailFor($('l-user').value), password: $('l-pass').value });
    btn.disabled = false;
    if (error) {
      $('login-err').textContent = /network|fetch/i.test(error.message) ? 'No connection. Check your internet.' : 'Wrong username or password, or the account is disabled.';
      return;
    }
    $('l-pass').value = '';
    await enter();
  });

  $('setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.submitter || $('setup-form').querySelector('button.primary'); btn.disabled = true;
    $('setup-err').textContent = '';
    const username = $('s-user').value.trim().toLowerCase(), password = $('s-pass').value;
    try {
      await api('setup', { code: $('s-code').value, username, display_name: $('s-name').value, password });
      const { error } = await sb.auth.signInWithPassword({ email: emailFor(username), password });
      if (error) throw new Error('Account created. Please sign in.');
      $('s-pass').value = ''; $('s-code').value = '';
      await enter();
    } catch (err) { $('setup-err').textContent = err.message; }
    btn.disabled = false;
  });

  // ---------- entering and leaving the app ----------
  async function enter() {
    const { data: u } = await sb.auth.getUser();
    if (!u || !u.user) return showLogin();
    const { data: p, error } = await sb.from('profiles').select('id, username, display_name, role, active').eq('id', u.user.id).maybeSingle();
    if (error || !p || !p.active) { await sb.auth.signOut(); showLogin(); $('login-err').textContent = 'This account is not active.'; return; }
    me = p;
    authEl.hidden = true;
    $('acc-name').textContent = p.display_name;
    $('acc-role').textContent = (p.role === 'admin' ? 'Administrator' : 'User') + ' · ' + p.username;
    $('btn-admin').hidden = p.role !== 'admin';
    await loadProfiles();
    await A.mapReady;
    await loadPeople();
    subscribe();
    clearInterval(tick); tick = setInterval(renderPeople, 5000); setPill();
    // location sharing: ask once, then remember the choice
    const share = lsGet(key('share2'));
    if (share === null) $('consent').hidden = false;
    else setSharing(share === '1', false);
    refreshShareUi();
  }

  async function leave() {
    await stopSharing(true);
    if (channel) { sb.removeChannel(channel); channel = null; }
    clearInterval(tick); clearInterval(pollTimer); liveConn = false;
    [...P.keys()].forEach(removePerson); closeTrack(); renderPeople();
    $('trail').hidden = true; trailFor = null; clearTrail();
    me = null; setPill(); $('sharing-bar').hidden = true; document.body.classList.remove('sharing'); $('account').hidden = true; $('admin').hidden = true;
    showLogin();
  }
  $('btn-logout').onclick = async () => { await leave(); await sb.auth.signOut(); };
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT' && me) leave(); });

  // ---------- consent and sharing ----------
  $('consent-yes').onclick = () => { $('consent').hidden = true; lsSet(key('share2'), '1'); setSharing(true, true); };
  $('consent-no').onclick = () => { $('consent').hidden = true; lsSet(key('share2'), '0'); refreshShareUi(); };
  $('share-toggle').onchange = (e) => { lsSet(key('share2'), e.target.checked ? '1' : '0'); setSharing(e.target.checked, true); };

  function refreshShareUi() {
    const on = watchId !== null;
    $('share-toggle').checked = on;
    $('share-status').textContent = on ? 'Others can see where you are while this app is open.' : 'Your location is private. Nobody can see where you are.';
    $('btn-account').style.filter = on ? 'none' : 'grayscale(1)';
    $('sharing-bar').hidden = !on; document.body.classList.toggle('sharing', on);
  }
  async function setSharing(on, announce) {
    if (on) { startSharing(); if (announce) A.toast('Sharing your location'); }
    else { await stopSharing(true); if (announce) A.toast('Location sharing is off'); }
    refreshShareUi();
  }
  function startSharing() {
    if (!navigator.geolocation) { A.toast('This device cannot share its location.'); return; }
    if (watchId !== null) return;
    watchId = navigator.geolocation.watchPosition(onPos, (err) => {
      A.toast(err.code === 1 ? 'Location permission is blocked. Allow it in your browser settings.' : 'Could not get your location.');
      if (err.code === 1) stopSharing(true).then(refreshShareUi);
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
    keepAwake();
    clearInterval(hbTimer); hbTimer = setInterval(heartbeat, 30000);
  }
  async function stopSharing(removeRow) {
    if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
    lastSent = null; lastPoint = null; lastKnown = null; clearInterval(hbTimer);
    try { if (wakeLock) { await wakeLock.release(); wakeLock = null; } } catch (e) { /* ignore */ }
    if (removeRow && me) await sb.from('locations').delete().eq('user_id', me.id);
  }
  // While sharing, send the last known position every 30 s so "Live" stays accurate when stopped.
  async function heartbeat() {
    if (!me || !lastKnown || document.visibilityState === 'hidden') return;
    if (lastSent && Date.now() - lastSent.t < 25000) return;
    const c = lastKnown, num = (v) => (Number.isFinite(v) ? v : null);
    lastSent = { t: Date.now(), pt: [c.longitude, c.latitude] };
    await sb.from('locations').upsert({ user_id: me.id, lat: c.latitude, lon: c.longitude, accuracy: num(c.accuracy), heading: num(c.heading), speed: 0, updated_at: new Date().toISOString() });
  }
  async function keepAwake() {
    try { if ('wakeLock' in navigator && watchId !== null && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch (e) { /* not supported */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
    keepAwake(); if (me) loadPeople();
    if (watchId !== null && hiddenAt && Date.now() - hiddenAt > 60000) A.toast('Sharing pauses while the app is in the background. Keep this screen open to keep sharing.');
    hiddenAt = 0; heartbeat();
  });

  async function onPos(p) {
    if (!me) return;
    const c = p.coords, now = Date.now(), pt = [c.longitude, c.latitude];
    lastKnown = c;
    if (lastSent && (now - lastSent.t < 4000 || (now - lastSent.t < 20000 && A.dist(pt, lastSent.pt) < 15))) return;
    lastSent = { t: now, pt };
    const num = (v) => (Number.isFinite(v) ? v : null);
    const { error } = await sb.from('locations').upsert({
      user_id: me.id, lat: c.latitude, lon: c.longitude, accuracy: num(c.accuracy), heading: num(c.heading), speed: num(c.speed), updated_at: new Date().toISOString()
    });
    if (error) { lastSent = null; if (navigator.onLine) A.toast('Could not send your location.'); return; }
    // save a point in the route history: when you have moved 25 m, or once a minute
    if (!lastPoint || A.dist(pt, lastPoint.pt) >= 25 || now - lastPoint.t >= 60000) {
      lastPoint = { t: now, pt };
      sb.from('location_points').insert({ user_id: me.id, lat: c.latitude, lon: c.longitude, speed: num(c.speed) }).then(() => {});
    }
  }

  // ---------- people on the map (live) ----------
  const STALE_HIDE_MIN = 720, LIVE_SEC = 75;
  const PALETTE = ['#e91e63', '#3f51b5', '#009688', '#ff9800', '#795548', '#9c27b0', '#607d8b', '#4caf50'];
  const colorOf = (id) => { let h = 0; for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const P = new Map();                 // id -> { id, row, marker, shown:[lng,lat], trail:[[lng,lat]], anim }
  let mapRef = null, followId = null, liveConn = false, pollTimer = null;
  const backfilled = new Set();
  A.mapReady.then((m) => { mapRef = m; });

  async function loadProfiles() {
    const { data } = await sb.from('profiles').select('id, username, display_name, role, active');
    profiles.clear(); (data || []).forEach((p) => profiles.set(p.id, p));
  }
  function statusOf(row) {
    const s = (Date.now() - new Date(row.updated_at).getTime()) / 1000;
    if (s <= LIVE_SEC) return { cls: 'live', text: 'Live' };
    const m = Math.round(s / 60);
    return m < 5 ? { cls: 'recent', text: m + ' min ago' } : { cls: 'stale', text: 'Last seen ' + ago(row.updated_at) };
  }
  const speedKmh = (row) => (row.speed && row.speed > 1 ? Math.round(row.speed * 3.6) : 0);

  function ensureTrailLayer(map) {
    if (map.getSource('live-trails')) return;
    map.addSource('live-trails', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'live-trails-line', type: 'line', source: 'live-trails', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 4, 'line-opacity': 0.85 } });
  }
  function drawTrails() {
    if (!mapRef) return;
    ensureTrailLayer(mapRef);
    const feats = [];
    P.forEach((p, id) => { if (p.trail.length >= 2) feats.push({ type: 'Feature', properties: { color: colorOf(id) }, geometry: { type: 'LineString', coordinates: p.trail } }); });
    mapRef.getSource('live-trails').setData({ type: 'FeatureCollection', features: feats });
  }

  function glide(p, to, ms) {
    if (p.anim) cancelAnimationFrame(p.anim);
    const from = p.shown.slice(), t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      p.shown = [from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e];
      p.marker.setLngLat(p.shown);
      if (followId === p.id && mapRef) mapRef.jumpTo({ center: p.shown });
      p.anim = k < 1 ? requestAnimationFrame(step) : null;
    };
    p.anim = requestAnimationFrame(step);
  }
  function makeMarker(p) {
    const el = document.createElement('div'); el.className = 'person';
    const av = document.createElement('div'); av.className = 'avatar'; av.style.background = colorOf(p.id);
    const tag = document.createElement('div'); tag.className = 'tag';
    el.append(av, tag);
    el.addEventListener('click', (ev) => { ev.stopPropagation(); if (me && me.role === 'admin') openTrack(p.id); else showPersonSheet(p.id); });
    p.marker = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(p.shown).addTo(mapRef);
  }
  function paintMarker(p) {
    const el = p.marker.getElement(), st = statusOf(p.row), k = speedKmh(p.row);
    el.classList.remove('live', 'recent', 'stale'); el.classList.add(st.cls);
    el.children[0].textContent = initials(nameOf(p.id));
    el.children[1].textContent = nameOf(p.id) + (st.cls === 'live' ? (k ? ' · ' + k + ' km/h' : '') : ' · ' + st.text.toLowerCase());
  }
  function applyRow(row) {
    if (!me || !mapRef || row.user_id === me.id) return;
    const id = row.user_id, pos = [row.lon, row.lat];
    let p = P.get(id);
    if (!p) { p = { id, row, marker: null, shown: pos, trail: [pos], anim: null }; P.set(id, p); makeMarker(p); }
    else {
      if (new Date(row.updated_at) < new Date(p.row.updated_at)) return;
      const lastUpdate = new Date(p.row.updated_at).getTime(), moved = A.dist(p.shown, pos);
      p.row = row;
      if (A.dist(p.trail[p.trail.length - 1], pos) >= 5) { p.trail.push(pos); if (p.trail.length > 300) p.trail.shift(); }
      if (moved > 2000) { p.shown = pos; p.marker.setLngLat(pos); }
      else if (moved > 1) glide(p, pos, clamp((new Date(row.updated_at).getTime() - lastUpdate) * 0.9, 1000, 6000));
    }
    paintMarker(p);
  }
  function removePerson(id) {
    const p = P.get(id); if (!p) return;
    if (p.anim) cancelAnimationFrame(p.anim);
    p.marker.remove(); P.delete(id); backfilled.delete(id);
    if (followId === id) followId = null;
  }
  async function backfillTrails() {                      // administrators: show the last 45 minutes of each trail
    if (!me || me.role !== 'admin') return;
    const ids = [...P.keys()].filter((id) => !backfilled.has(id)); if (!ids.length) return;
    ids.forEach((id) => backfilled.add(id));
    const since = new Date(Date.now() - 45 * 60000).toISOString();
    const { data } = await sb.from('location_points').select('user_id, lat, lon, recorded_at').in('user_id', ids).gte('recorded_at', since).order('recorded_at').limit(1000);
    (data || []).forEach((r) => { const p = P.get(r.user_id); if (p) { p.trail.splice(p.trail.length - 1, 0, [r.lon, r.lat]); } });
    drawTrails();
  }
  async function loadPeople() {
    if (!me || document.visibilityState === 'hidden') return;
    const { data, error } = await sb.from('locations').select('*');
    if (error) return;
    const seen = new Set();
    (data || []).forEach((r) => { if (r.user_id !== me.id) { seen.add(r.user_id); if (!profiles.has(r.user_id)) profiles.set(r.user_id, { id: r.user_id, display_name: 'Someone' }); applyRow(r); } });
    [...P.keys()].forEach((id) => { if (!seen.has(id)) removePerson(id); });
    backfillTrails(); renderPeople();
  }
  function setPill() {
    const el = $('live-pill'); el.hidden = !me;
    el.textContent = liveConn ? '● Live updates' : '↻ Refreshing every 10 s'; el.classList.toggle('on', liveConn);
  }
  function subscribe() {
    if (channel) sb.removeChannel(channel);
    channel = sb.channel('locations-live').on('postgres_changes', { event: '*', schema: 'public', table: 'locations' }, async (pl) => {
      if (pl.eventType === 'DELETE') removePerson(pl.old.user_id);
      else if (pl.new.user_id !== (me && me.id)) {
        if (!profiles.has(pl.new.user_id)) await loadProfiles();
        applyRow(pl.new); backfillTrails();
      }
      renderPeople();
    }).subscribe((status) => { liveConn = status === 'SUBSCRIBED'; setPill(); });
    clearInterval(pollTimer); pollTimer = setInterval(loadPeople, 10000);   // safety refresh if the live connection drops
  }
  function renderPeople() {
    if (!mapRef) { A.mapReady.then(renderPeople); return; }
    P.forEach((p, id) => { if (ageMin(p.row.updated_at) > STALE_HIDE_MIN) removePerson(id); else paintMarker(p); });
    drawTrails();
    const ul = $('people-list'); ul.innerHTML = '';
    [...P.values()].sort((a, b) => new Date(b.row.updated_at) - new Date(a.row.updated_at)).forEach((p) => {
      const st = statusOf(p.row), li = document.createElement('li');
      const av = document.createElement('div'); av.className = 'avatar'; av.style.background = colorOf(p.id); av.textContent = initials(nameOf(p.id));
      const t = document.createElement('div'); t.style.flex = '1';
      const b = document.createElement('b'); b.textContent = nameOf(p.id);
      const s = document.createElement('small'); const dot = document.createElement('span'); dot.className = 'dot ' + st.cls;
      s.append(dot, document.createTextNode(st.text + (speedKmh(p.row) ? ' · ' + speedKmh(p.row) + ' km/h' : '')));
      t.append(b, s); li.append(av, t);
      if (me && me.role === 'admin') { const tb = document.createElement('button'); tb.textContent = 'Track'; tb.onclick = (e) => { e.stopPropagation(); openTrack(p.id); }; li.appendChild(tb); }
      li.onclick = () => { $('account').hidden = true; mapRef.flyTo({ center: p.shown, zoom: Math.max(mapRef.getZoom(), 14) }); };
      ul.appendChild(li);
    });
    $('people-empty').hidden = P.size > 0;
    if (trackFor) updateTrack();
    renderAlerts();
  }
  function showPersonSheet(id) {
    const p = P.get(id); if (!p) return; const r = p.row;
    A.selectPoint([r.lon, r.lat], nameOf(id), r.lat.toFixed(5) + ', ' + r.lon.toFixed(5) + ' · ' + statusOf(r).text + (r.accuracy ? ' · accurate to about ' + Math.round(r.accuracy) + ' m' : ''));
  }

  // ---------- trip tracking (administrators): destination, route, % done, ETA ----------
  let trackFor = null, destMarker = null;
  const hmm = (d) => pad(d.getHours()) + ':' + pad(d.getMinutes());
  async function fetchRoute(from, to) {
    const r = await fetch(cfg.routingUrl + '/' + from.join(',') + ';' + to.join(',') + '?overview=full&geometries=geojson');
    if (!r.ok) throw new Error('routing');
    const j = await r.json(); if (!j.routes || !j.routes.length) throw new Error('none');
    const c = j.routes[0].geometry.coordinates, cum = [0];
    for (let i = 1; i < c.length; i++) cum.push(cum[i - 1] + A.dist(c[i - 1], c[i]));
    return { coords: c, cum, total: cum[cum.length - 1] || j.routes[0].distance, dur: j.routes[0].duration };
  }
  function drawPlan(route) {
    if (!mapRef) return;
    if (!mapRef.getSource('plan-route')) {
      mapRef.addSource('plan-route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      mapRef.addLayer({ id: 'plan-route-line', type: 'line', source: 'plan-route', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#7b1fa2', 'line-width': 5, 'line-dasharray': [2, 1.5], 'line-opacity': 0.85 } }, mapRef.getLayer('live-trails-line') ? 'live-trails-line' : undefined);
    }
    mapRef.getSource('plan-route').setData(route ? { type: 'Feature', geometry: { type: 'LineString', coordinates: route.coords } } : { type: 'FeatureCollection', features: [] });
  }
  function openTrack(id) {
    trackFor = { id, dest: null, destName: '', route: null, orig: 0, lastReroute: 0, busy: false };
    $('track').hidden = false; $('account').hidden = true; $('sheet').hidden = true; $('trail').hidden = true;
    const p = P.get(id); if (p && mapRef) mapRef.flyTo({ center: p.shown, zoom: Math.max(mapRef.getZoom(), 13) });
    drawPlan(null); if (destMarker) { destMarker.remove(); destMarker = null; }
    $('track-follow').classList.toggle('on', followId === id);
    updateTrack();
  }
  function closeTrack() {
    $('track').hidden = true; trackFor = null; followId = null; $('track-follow').classList.remove('on');
    drawPlan(null); if (destMarker) { destMarker.remove(); destMarker = null; }
  }
  async function setDestination(ll, name) {
    if (!trackFor) return;
    const p = P.get(trackFor.id); if (!p) { A.toast('That person is not sharing right now.'); return; }
    trackFor.dest = ll; trackFor.destName = name || 'Destination';
    if (destMarker) destMarker.remove();
    const el = document.createElement('div'); el.className = 'pin'; el.style.background = '#7b1fa2'; el.textContent = 'B'; el.title = trackFor.destName;
    destMarker = new maplibregl.Marker({ element: el }).setLngLat(ll).addTo(mapRef);
    A.toast('Finding the road to ' + trackFor.destName + '…');
    try {
      const route = await fetchRoute([p.row.lon, p.row.lat], ll);
      trackFor.route = route; trackFor.orig = route.total; trackFor.lastReroute = Date.now(); drawPlan(route);
      const b = route.coords.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(route.coords[0], route.coords[0]));
      mapRef.fitBounds(b, { padding: { top: 90, bottom: Math.round(innerHeight * 0.45), left: 40, right: 40 }, maxZoom: 15 });
    } catch (e) { A.toast('Could not find a road route. Check your internet.'); }
    updateTrack();
  }
  async function reroute(p) {
    if (trackFor.busy) return; trackFor.busy = true; trackFor.lastReroute = Date.now();
    try { const route = await fetchRoute([p.row.lon, p.row.lat], trackFor.dest); trackFor.route = route; drawPlan(route); } catch (e) { /* keep old route */ }
    trackFor.busy = false;
  }
  function recentSpeed(p) {                                   // metres per second
    if (p.row.speed && p.row.speed > 1) return p.row.speed;
    return null;
  }
  function updateTrack() {
    if (!trackFor) return;
    const p = P.get(trackFor.id), t = trackFor;
    $('track-title').textContent = nameOf(t.id);
    if (!p) { $('track-status').textContent = 'Not sharing their location right now.'; $('track-prog').hidden = true; return; }
    const st = statusOf(p.row), k = speedKmh(p.row);
    $('track-status').textContent = st.text + (k ? ' · ' + k + ' km/h' : st.cls === 'live' ? ' · stopped' : '') + ' · ' + p.row.lat.toFixed(4) + ', ' + p.row.lon.toFixed(4);
    $('track-dest').textContent = t.dest ? 'Change destination' : 'Set destination';
    if (!t.route) { $('track-prog').hidden = true; return; }
    const pos = [p.row.lon, p.row.lat];
    let bi = 0, bd = Infinity; t.route.coords.forEach((c, i) => { const d = A.dist(c, pos); if (d < bd) { bd = d; bi = i; } });
    const remaining = Math.max(0, t.route.total - t.route.cum[bi]);
    const arrived = A.dist(pos, t.dest) < 80;
    p.offRoute = !arrived && bd > 200;
    if (!arrived && bd > 200 && Date.now() - t.lastReroute > 60000) reroute(p);
    const pct = arrived ? 100 : clamp(Math.round(((t.orig - remaining) / t.orig) * 100), 0, 99);
    const mps = recentSpeed(p) || (t.route.total / t.route.dur);
    const eta = new Date(Date.now() + (remaining / Math.max(mps, 1)) * 1000);
    $('track-prog').hidden = false; $('track-bar').style.width = pct + '%';
    $('track-stats').textContent = (t.destName ? 'To ' + t.destName + ' · ' : '') + (arrived ? 'Arrived' : A.fmtDist(remaining) + ' left · ETA ' + hmm(eta)) + ' · ' + pct + '% done' + (!arrived && bd > 200 ? ' · off the planned route, updating' : '');
  }
  $('track-close').onclick = closeTrack;
  $('track-dest').onclick = () => { if (trackFor) A.pick((ll, title) => setDestination(ll, title)); };
  $('track-follow').onclick = () => {
    if (!trackFor) return; followId = followId === trackFor.id ? null : trackFor.id;
    $('track-follow').classList.toggle('on', followId === trackFor.id);
    const p = P.get(trackFor.id); if (followId && p && mapRef) mapRef.jumpTo({ center: p.shown });
  };
  $('track-trips').onclick = () => { if (trackFor) { const id = trackFor.id, n = nameOf(id); closeTrack(); openTrail(id, n); } };

  // ---------- account panel ----------
  $('btn-account').onclick = () => { if (!me) return showLogin(); $('account').hidden = !$('account').hidden; $('saved-panel').hidden = true; renderPeople(); };
  $('account-close').onclick = () => { $('account').hidden = true; };

  // ---------- admin panel ----------
  const genPass = () => { const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'; const b = new Uint32Array(10); crypto.getRandomValues(b); return Array.from(b, (n) => a[n % a.length]).join(''); };
  $('btn-admin').onclick = () => { $('account').hidden = true; $('admin').hidden = false; $('c-pass').value = genPass(); refreshUsers(); };
  $('admin-close').onclick = () => { $('admin').hidden = true; };
  $('c-gen').onclick = () => { $('c-pass').value = genPass(); };

  $('create-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('create-msg'); msg.style.color = ''; msg.textContent = '';
    const username = $('c-user').value.trim().toLowerCase(), password = $('c-pass').value;
    try {
      await api('create', { username, display_name: $('c-name').value, password, role: $('c-admin').checked ? 'admin' : 'user', phone: $('c-phone').value, vehicle: $('c-vehicle').value, notes: $('c-notes').value, group_name: $('c-group').value });
      msg.style.color = '#0b6b4f';
      msg.textContent = 'Created. Give this person: username ' + username + ' and password ' + password + ' (write it down now; it is not shown again).';
      $('c-user').value = ''; $('c-name').value = ''; $('c-phone').value = ''; $('c-vehicle').value = ''; $('c-notes').value = ''; $('c-group').value = ''; $('c-admin').checked = false; $('c-pass').value = genPass();
      await loadProfiles(); refreshUsers();
    } catch (err) { msg.textContent = err.message; }
  });

  async function refreshUsers() {
    const ul = $('user-list'); ul.textContent = 'Loading…';
    try { allUsers = (await api('list')).users; } catch (err) { ul.textContent = err.message; return; }
    renderUsers();
  }
  let allUsers = [];
  $('user-search').addEventListener('input', () => renderUsers());
  function renderUsers() {
    const ul = $('user-list'); ul.innerHTML = '';
    const q = $('user-search').value.trim().toLowerCase();
    const users = allUsers.filter((u) => !q || [u.display_name, u.username, u.phone, u.vehicle, u.group_name].some((v) => (v || '').toLowerCase().includes(q)));
    $('group-opts').innerHTML = ''; [...new Set(allUsers.map((u) => u.group_name).filter(Boolean))].forEach((g) => { const o = document.createElement('option'); o.value = g; $('group-opts').appendChild(o); });
    $('user-count').textContent = users.length + ' of ' + allUsers.length + ' users';
    users.forEach((u) => {
      const li = document.createElement('li');
      const top = document.createElement('div');
      const b = document.createElement('b'); b.textContent = u.display_name;
      const badge = document.createElement('span'); badge.className = 'badge' + (u.active ? '' : ' off'); badge.textContent = !u.active ? 'disabled' : u.role === 'admin' ? 'admin' : 'user';
      const sm = document.createElement('small'); sm.textContent = u.username + (me && u.id === me.id ? ' (you)' : '');
      top.append(b, badge, sm); li.appendChild(top);
      const extra = [u.group_name ? 'Group: ' + u.group_name : '', u.phone, u.vehicle].filter(Boolean).join(' · ');
      if (extra) { const ex = document.createElement('small'); ex.className = 'ujoin'; ex.textContent = extra; li.appendChild(ex); }
      const isMe = !!(me && u.id === me.id);
      const edit = document.createElement('button'); edit.textContent = 'Edit'; edit.onclick = () => openEdit(u);
      if (isMe) { const bx = document.createElement('div'); bx.className = 'ubtns'; bx.appendChild(edit); li.appendChild(bx); }
      if (!isMe) {
        const btns = document.createElement('div'); btns.className = 'ubtns';
        const rt = document.createElement('button'); rt.textContent = 'Routes'; rt.onclick = () => openTrail(u.id, u.display_name);
        const reset = document.createElement('button'); reset.textContent = 'New password';
        const tog = document.createElement('button'); tog.textContent = u.active ? 'Disable' : 'Enable';
        const del = document.createElement('button'); del.textContent = 'Delete'; del.className = 'danger';
        reset.onclick = async () => {
          const pw = genPass();
          try { await api('reset_password', { user_id: u.id, password: pw }); A.toast('New password for ' + u.username + ': ' + pw); sm.textContent = u.username + ' · new password: ' + pw; }
          catch (err) { A.toast(err.message); }
        };
        tog.onclick = async () => { try { await api('set_active', { user_id: u.id, active: !u.active }); refreshUsers(); } catch (err) { A.toast(err.message); } };
        let armed = false;
        del.onclick = async () => {
          if (!armed) { armed = true; del.textContent = 'Tap again to delete'; setTimeout(() => { armed = false; del.textContent = 'Delete'; }, 4000); return; }
          try { await api('delete', { user_id: u.id }); removePerson(u.id); renderPeople(); refreshUsers(); } catch (err) { A.toast(err.message); }
        };
        btns.append(edit, rt, reset, tog, del); li.appendChild(btns);
      }
      ul.appendChild(li);
    });
  }

  // ---------- edit a user (administrators) ----------
  let editing = null;
  function openEdit(u) {
    editing = u; const isMe = !!(me && u.id === me.id);
    $('edit-title').textContent = 'Edit ' + u.display_name;
    $('e-name').value = u.display_name; $('e-user').value = u.username;
    $('e-phone').value = u.phone || ''; $('e-vehicle').value = u.vehicle || ''; $('e-notes').value = u.notes || ''; $('e-group').value = u.group_name || '';
    $('e-role').value = u.role; $('e-active').checked = u.active;
    $('e-role').disabled = isMe; $('e-active').disabled = isMe;       // you cannot demote or disable yourself
    $('e-pass').value = ''; $('e-pass').type = 'password'; $('e-show').textContent = 'Show'; $('e-pw').open = false;
    $('edit-msg').textContent = ''; $('edit-user').hidden = false;
  }
  const closeEdit = () => { $('edit-user').hidden = true; editing = null; };
  $('edit-close').onclick = closeEdit; $('edit-cancel').onclick = closeEdit;
  $('e-show').onclick = () => { const p = $('e-pass'); p.type = p.type === 'password' ? 'text' : 'password'; $('e-show').textContent = p.type === 'password' ? 'Show' : 'Hide'; };
  $('edit-form').addEventListener('submit', async (e) => {
    e.preventDefault(); if (!editing) return;
    const btn = $('edit-form').querySelector('button.primary'); btn.disabled = true; $('edit-msg').textContent = '';
    const payload = {
      user_id: editing.id, display_name: $('e-name').value, username: $('e-user').value.trim().toLowerCase(),
      phone: $('e-phone').value, vehicle: $('e-vehicle').value, notes: $('e-notes').value, group_name: $('e-group').value
    };
    if (!$('e-role').disabled) { payload.role = $('e-role').value; payload.active = $('e-active').checked; }
    if ($('e-pass').value) payload.password = $('e-pass').value;
    try {
      await api('update_user', payload);
      if (me && editing.id === me.id) { me.display_name = payload.display_name.trim(); me.username = payload.username; $('acc-name').textContent = me.display_name; }
      closeEdit(); A.toast('Saved'); await loadProfiles(); renderPeople(); refreshUsers();
    } catch (err) { $('edit-msg').textContent = err.message; }
    btn.disabled = false;
  });

  // ---------- routes (trips) ----------
  let trailFor = null, trailMarkers = [], tripData = [];
  const pad = (n) => String(n).padStart(2, '0');
  const todayStr = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  const hhmm = (iso) => { const d = new Date(iso); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const fmtDur = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min'; };

  async function fetchPoints(id, from, to) {
    const out = [];
    for (let off = 0; off <= 20000; off += 1000) {
      const { data, error } = await sb.from('location_points').select('lat, lon, recorded_at').eq('user_id', id)
        .gte('recorded_at', from.toISOString()).lt('recorded_at', to.toISOString()).order('recorded_at').range(off, off + 999);
      if (error) throw error;
      out.push(...data); if (data.length < 1000) break;
    }
    return out;
  }
  // A trip ends when there is a gap of 10+ minutes, or about 5 minutes without moving.
  function splitTrips(pts) {
    const trips = []; let cur = [], still = 0, prev = null;
    const close = () => { if (cur.length >= 2) trips.push(cur); cur = []; still = 0; };
    for (const p of pts) {
      if (prev) {
        const gap = new Date(p.recorded_at) - new Date(prev.recorded_at);
        const d = A.dist([prev.lon, prev.lat], [p.lon, p.lat]);
        if (gap > 10 * 60000) { close(); }
        else if (d < 40) {
          still++;
          if (still >= 5) { cur = cur.slice(0, cur.length - (still - 1)); still = 0; close(); prev = p; continue; }
        } else still = 0;
      }
      cur.push(p); prev = p;
    }
    close();
    return trips.map((pts2) => {
      let dist = 0; for (let i = 1; i < pts2.length; i++) dist += A.dist([pts2[i - 1].lon, pts2[i - 1].lat], [pts2[i].lon, pts2[i].lat]);
      return { pts: pts2, dist, start: pts2[0].recorded_at, end: pts2[pts2.length - 1].recorded_at };
    }).filter((t) => t.dist >= 150);
  }
  function clearTrail() {
    trailMarkers.forEach((m) => m.remove()); trailMarkers = [];
    const s = mapRef && mapRef.getSource('trail'); if (s) s.setData({ type: 'FeatureCollection', features: [] });
  }
  async function drawTrip(trip) {
    const map = await A.mapReady;
    if (!map.getSource('trail')) {
      map.addSource('trail', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'trail-casing', type: 'line', source: 'trail', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 9 } });
      map.addLayer({ id: 'trail-line', type: 'line', source: 'trail', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#7b1fa2', 'line-width': 5 } });
    }
    clearTrail();
    const coords = trip.pts.map((p) => [p.lon, p.lat]);
    map.getSource('trail').setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords } });
    [['A', coords[0], '#2e7d32', 'Start ' + hhmm(trip.start)], ['B', coords[coords.length - 1], '#c62828', 'End ' + hhmm(trip.end)]].forEach(([l, c, col, tip]) => {
      const el = document.createElement('div'); el.className = 'pin'; el.style.background = col; el.textContent = l; el.title = tip;
      trailMarkers.push(new maplibregl.Marker({ element: el }).setLngLat(c).addTo(map));
    });
    const b = coords.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
    map.fitBounds(b, { padding: { top: 90, bottom: Math.round(innerHeight * 0.5), left: 40, right: 40 }, maxZoom: 16 });
  }
  async function loadTrips() {
    if (!trailFor) return;
    const ul = $('trip-list'), st = $('trail-status'); ul.innerHTML = ''; clearTrail(); st.textContent = 'Loading…';
    const [y, m, d] = ($('trail-date').value || todayStr()).split('-').map(Number);
    const from = new Date(y, m - 1, d, 0, 0, 0), to = new Date(y, m - 1, d + 1, 0, 0, 0);
    let pts;
    try { pts = await fetchPoints(trailFor.id, from, to); } catch (e) { st.textContent = 'Could not load routes. Check your internet.'; return; }
    tripData = splitTrips(pts);
    st.textContent = tripData.length ? tripData.length + (tripData.length === 1 ? ' trip' : ' trips') + ' on this day. Tap one to see it on the map.' : 'No saved routes for this day.';
    tripData.forEach((trip, i) => {
      const li = document.createElement('li');
      const b = document.createElement('b'); b.textContent = hhmm(trip.start) + ' → ' + hhmm(trip.end);
      const s = document.createElement('small'); s.textContent = A.fmtDist(trip.dist) + ' · ' + fmtDur(new Date(trip.end) - new Date(trip.start)) + ' · A = start, B = end';
      li.append(b, s);
      li.onclick = () => { ul.querySelectorAll('li').forEach((x) => x.classList.remove('on')); li.classList.add('on'); drawTrip(trip); };
      ul.appendChild(li);
      if (tripData.length === 1) li.click();
    });
  }
  function openTrail(id, name) {
    trailFor = { id, name }; $('trail-title').textContent = 'Routes: ' + name; $('trail-date').value = todayStr();
    $('admin').hidden = true; $('account').hidden = true; $('trail').hidden = false; loadTrips();
  }
  $('trail-date').onchange = loadTrips;
  $('trail-close').onclick = () => { $('trail').hidden = true; trailFor = null; clearTrail(); };
  $('btn-mytrips').onclick = () => { if (me) openTrail(me.id, 'my routes'); };
  let delArmed = false;
  $('btn-delhist').onclick = async () => {
    const b = $('btn-delhist');
    if (!delArmed) { delArmed = true; b.textContent = 'Tap again to delete all my saved routes'; setTimeout(() => { delArmed = false; b.textContent = 'Delete my saved route history'; }, 4000); return; }
    delArmed = false; b.textContent = 'Delete my saved route history';
    const { error } = await sb.from('location_points').delete().eq('user_id', me.id);
    A.toast(error ? 'Could not delete. Try again.' : 'Your saved routes were deleted.');
  };

  // ---------- start ----------
  (async function boot() {
    const { data } = await sb.auth.getSession();
    if (data.session) await enter(); else showLogin();
  })();

  $('clean-btn').onclick = async () => {
    const d = Number($('clean-days').value);
    if (!confirm('Delete all saved route points older than ' + d + ' days? This cannot be undone.')) return;
    try { const r = await api('cleanup_routes', { days: d }); A.toast('Cleared ' + r.deleted + ' old route points'); } catch (err) { A.toast(err.message); }
  };
  // ---------- change my own password ----------
  $('pw-form').addEventListener('submit', async (e) => {
    e.preventDefault(); const msg = $('pw-msg'); msg.textContent = '';
    const o = $('pw-old').value, n = $('pw-new').value;
    if (n !== $('pw-new2').value) { msg.textContent = 'The two new passwords do not match.'; return; }
    if (n === o) { msg.textContent = 'Choose a password different from the current one.'; return; }
    try {
      const chk = await sb.auth.signInWithPassword({ email: me.username + '@users.pngmaps.app', password: o });
      if (chk.error) { msg.textContent = 'Your current password is not correct.'; return; }
      const up = await sb.auth.updateUser({ password: n });
      if (up.error) { msg.textContent = up.error.message; return; }
      ['pw-old', 'pw-new', 'pw-new2'].forEach((i) => { $(i).value = ''; });
      $('pw-box').open = false; A.toast('Password changed');
    } catch (err) { msg.textContent = err.message; }
  });

  // ---------- admin alerts: stopped sharing / off route ----------
  const alertState = new Map(), alertDismissed = new Set();
  function renderAlerts() {
    const box = $('alerts');
    if (!me || me.role !== 'admin') { box.hidden = true; return; }
    const items = [];
    P.forEach((p, id) => {
      const mins = ageMin(p.row.updated_at);
      if (mins >= 3 && mins <= STALE_HIDE_MIN && !alertDismissed.has(id + ':stop')) items.push({ k: id + ':stop', id, text: nameOf(id) + ' stopped sharing ' + Math.round(mins) + ' min ago' });
      if (trackFor === id && p.offRoute && !alertDismissed.has(id + ':off')) items.push({ k: id + ':off', id, text: nameOf(id) + ' is off route' });
    });
    box.innerHTML = ''; box.hidden = !items.length;
    items.forEach((a) => {
      const d = document.createElement('div'); d.className = 'alert';
      const s = document.createElement('span'); s.textContent = a.text;
      const v = document.createElement('button'); v.textContent = 'View'; v.onclick = () => { const p = P.get(a.id); if (p && mapRef) mapRef.flyTo({ center: p.shown, zoom: 14 }); };
      const x = document.createElement('button'); x.textContent = 'OK'; x.onclick = () => { alertDismissed.add(a.k); renderAlerts(); };
      d.append(s, v, x); box.appendChild(d);
    });
  }
  setInterval(renderAlerts, 15000);
})();
