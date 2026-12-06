// Accounts, live location sharing, people on the map, and the admin screen.
(function () {
  'use strict';
  const cfg = window.PNGMAPS_CONFIG, A = window.PNGApp, $ = (id) => document.getElementById(id);
  const sb = supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true } });
  const emailFor = (u) => String(u).trim().toLowerCase() + '@users.pngmaps.app';
  const STALE_MIN = 30, OLD_MIN = 5;

  let me = null;                       // { id, username, display_name, role }
  const profiles = new Map();          // id -> profile
  const people = new Map();            // id -> location row (other people only)
  const markers = new Map();           // id -> maplibre marker
  let channel = null, watchId = null, lastSent = null, wakeLock = null, tick = null;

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
    clearInterval(tick); tick = setInterval(renderPeople, 30000);
    // location sharing: ask once, then remember the choice
    const share = lsGet(key('share'));
    if (share === null) $('consent').hidden = false;
    else setSharing(share === '1', false);
    refreshShareUi();
  }

  async function leave() {
    await stopSharing(true);
    if (channel) { sb.removeChannel(channel); channel = null; }
    clearInterval(tick);
    people.clear(); renderPeople();
    me = null; $('account').hidden = true; $('admin').hidden = true;
    showLogin();
  }
  $('btn-logout').onclick = async () => { await leave(); await sb.auth.signOut(); };
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT' && me) leave(); });

  // ---------- consent and sharing ----------
  $('consent-yes').onclick = () => { $('consent').hidden = true; lsSet(key('share'), '1'); setSharing(true, true); };
  $('consent-no').onclick = () => { $('consent').hidden = true; lsSet(key('share'), '0'); refreshShareUi(); };
  $('share-toggle').onchange = (e) => { lsSet(key('share'), e.target.checked ? '1' : '0'); setSharing(e.target.checked, true); };

  function refreshShareUi() {
    const on = watchId !== null;
    $('share-toggle').checked = on;
    $('share-status').textContent = on ? 'Others can see where you are while this app is open.' : 'Your location is private. Nobody can see where you are.';
    $('btn-account').style.filter = on ? 'none' : 'grayscale(1)';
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
  }
  async function stopSharing(removeRow) {
    if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
    lastSent = null;
    try { if (wakeLock) { await wakeLock.release(); wakeLock = null; } } catch (e) { /* ignore */ }
    if (removeRow && me) await sb.from('locations').delete().eq('user_id', me.id);
  }
  async function keepAwake() {
    try { if ('wakeLock' in navigator && watchId !== null && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch (e) { /* not supported */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { keepAwake(); if (me) loadPeople(); } });

  async function onPos(p) {
    if (!me) return;
    const c = p.coords, now = Date.now(), pt = [c.longitude, c.latitude];
    if (lastSent && (now - lastSent.t < 4000 || (now - lastSent.t < 20000 && A.dist(pt, lastSent.pt) < 15))) return;
    lastSent = { t: now, pt };
    const num = (v) => (Number.isFinite(v) ? v : null);
    const { error } = await sb.from('locations').upsert({
      user_id: me.id, lat: c.latitude, lon: c.longitude, accuracy: num(c.accuracy), heading: num(c.heading), speed: num(c.speed), updated_at: new Date().toISOString()
    });
    if (error) { lastSent = null; if (navigator.onLine) A.toast('Could not send your location.'); }
  }

  // ---------- people on the map ----------
  async function loadProfiles() {
    const { data } = await sb.from('profiles').select('id, username, display_name, role, active');
    profiles.clear(); (data || []).forEach((p) => profiles.set(p.id, p));
  }
  async function loadPeople() {
    const { data, error } = await sb.from('locations').select('*');
    if (error) return;
    people.clear(); (data || []).forEach((r) => { if (me && r.user_id !== me.id) people.set(r.user_id, r); });
    renderPeople();
  }
  function subscribe() {
    if (channel) sb.removeChannel(channel);
    channel = sb.channel('locations-live').on('postgres_changes', { event: '*', schema: 'public', table: 'locations' }, async (pl) => {
      if (pl.eventType === 'DELETE') { people.delete(pl.old.user_id); }
      else if (me && pl.new.user_id !== me.id) {
        if (!profiles.has(pl.new.user_id)) await loadProfiles();
        people.set(pl.new.user_id, pl.new);
      }
      renderPeople();
    }).subscribe();
  }
  function renderPeople() {
    A.mapReady.then((map) => {
      const live = [];
      people.forEach((r, id) => { if (ageMin(r.updated_at) <= STALE_MIN) live.push([id, r]); });
      const liveIds = new Set(live.map((x) => x[0]));
      markers.forEach((m, id) => { if (!liveIds.has(id)) { m.remove(); markers.delete(id); } });
      live.forEach(([id, r]) => {
        let m = markers.get(id);
        if (!m) {
          const el = document.createElement('div'); el.className = 'person';
          const av = document.createElement('div'); av.className = 'avatar'; const tag = document.createElement('div'); tag.className = 'tag';
          el.append(av, tag);
          el.addEventListener('click', (ev) => { ev.stopPropagation(); showPersonSheet(id); });
          m = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([r.lon, r.lat]).addTo(map);
          markers.set(id, m);
        }
        m.setLngLat([r.lon, r.lat]);
        const el = m.getElement();
        el.classList.toggle('old', ageMin(r.updated_at) > OLD_MIN);
        el.children[0].textContent = initials(nameOf(id)); el.children[1].textContent = nameOf(id);
      });
      // list in the account panel
      const ul = $('people-list'); ul.innerHTML = '';
      live.sort((a, b) => new Date(b[1].updated_at) - new Date(a[1].updated_at)).forEach(([id, r]) => {
        const li = document.createElement('li');
        const av = document.createElement('div'); av.className = 'avatar'; av.textContent = initials(nameOf(id));
        const t = document.createElement('div'); const b = document.createElement('b'); b.textContent = nameOf(id);
        const s = document.createElement('small'); s.textContent = 'Updated ' + ago(r.updated_at);
        t.append(b, s); li.append(av, t);
        li.onclick = () => { $('account').hidden = true; map.flyTo({ center: [r.lon, r.lat], zoom: Math.max(map.getZoom(), 14) }); };
        ul.appendChild(li);
      });
      $('people-empty').hidden = live.length > 0;
    });
  }
  function showPersonSheet(id) {
    const r = people.get(id); if (!r) return;
    const note = ' · updated ' + ago(r.updated_at) + (r.accuracy ? ' · accurate to about ' + Math.round(r.accuracy) + ' m' : '');
    A.selectPoint([r.lon, r.lat], nameOf(id), r.lat.toFixed(5) + ', ' + r.lon.toFixed(5) + note);
  }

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
      await api('create', { username, display_name: $('c-name').value, password, role: $('c-admin').checked ? 'admin' : 'user' });
      msg.style.color = '#0b6b4f';
      msg.textContent = 'Created. Give this person: username ' + username + ' and password ' + password + ' (write it down now; it is not shown again).';
      $('c-user').value = ''; $('c-name').value = ''; $('c-admin').checked = false; $('c-pass').value = genPass();
      await loadProfiles(); refreshUsers();
    } catch (err) { msg.textContent = err.message; }
  });

  async function refreshUsers() {
    const ul = $('user-list'); ul.textContent = 'Loading…';
    let users;
    try { users = (await api('list')).users; } catch (err) { ul.textContent = err.message; return; }
    ul.innerHTML = '';
    users.forEach((u) => {
      const li = document.createElement('li');
      const top = document.createElement('div');
      const b = document.createElement('b'); b.textContent = u.display_name;
      const badge = document.createElement('span'); badge.className = 'badge' + (u.active ? '' : ' off'); badge.textContent = !u.active ? 'disabled' : u.role === 'admin' ? 'admin' : 'user';
      const sm = document.createElement('small'); sm.textContent = u.username + (me && u.id === me.id ? ' (you)' : '');
      top.append(b, badge, sm); li.appendChild(top);
      if (!(me && u.id === me.id)) {
        const btns = document.createElement('div'); btns.className = 'ubtns';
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
          try { await api('delete', { user_id: u.id }); people.delete(u.id); renderPeople(); refreshUsers(); } catch (err) { A.toast(err.message); }
        };
        btns.append(reset, tog, del); li.appendChild(btns);
      }
      ul.appendChild(li);
    });
  }

  // ---------- start ----------
  (async function boot() {
    const { data } = await sb.auth.getSession();
    if (data.session) await enter(); else showLogin();
  })();
})();
