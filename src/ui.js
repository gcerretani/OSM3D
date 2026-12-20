import { NOMINATIM_URL, PHOTON_URL } from './constants.js';

/**
 * Search (with live suggestions), GPS, HUD, loading overlay, toasts.
 *
 * Search notes: browsers cannot set a custom User-Agent; the old code sent one,
 * which forced a CORS preflight that Nominatim rejects — search silently failed.
 * Now: Photon (komoot) for as-you-type suggestions, Nominatim as fallback,
 * both as simple GET requests. "lat, lon" input is accepted directly.
 *
 * @param {Function} onLoadArea  async (lat, lng) => void
 * @param {Function} getBias     () => {lat, lon} | null — bias results near the current view
 */
export function initUI(onLoadArea, getBias = () => null) {
  const $ = (id) => document.getElementById(id);
  const searchInput = $('search-input');
  const searchBtn   = $('search-btn');
  const gpsBtn      = $('gps-btn');
  const loadingEl   = $('loading-overlay');
  const loadingText = $('loading-text');
  const errorToast  = $('error-toast');
  const hudSpeed    = $('hud-speed');
  const hudOdo      = $('hud-odo');
  const hudGear     = $('hud-gear');
  const hudRpm      = $('hud-rpm-bar');
  const areaName    = $('area-name');
  const listEl      = $('search-results');

  let results = [], active = -1, debounce = null, reqId = 0;

  // ── Suggestions ──────────────────────────────────────────────────────────
  function render() {
    listEl.innerHTML = '';
    const items = [{ kind: 'gps', label: '📍 La mia posizione attuale', sub: 'Usa il GPS del dispositivo' }, ...results];
    items.forEach((r, i) => {
      const li = document.createElement('li');
      li.className = 'sr-item' + (i > 0 && i - 1 === active ? ' active' : '') + (i === 0 ? ' sr-gps' : '');
      const strong = document.createElement('div'); strong.className = 'sr-main'; strong.textContent = r.label;
      const small  = document.createElement('div'); small.className = 'sr-sub'; small.textContent = r.sub || '';
      li.append(strong, small);
      li.addEventListener('pointerdown', (e) => { e.preventDefault(); r.kind === 'gps' ? useGPS() : choose(r); });
      listEl.appendChild(li);
    });
    listEl.classList.toggle('visible', document.activeElement === searchInput);
  }
  function hideList() { listEl.classList.remove('visible'); }

  async function photon(q, limit = 6) {
    const p = new URLSearchParams({ q, limit: String(limit) });
    const b = getBias();
    if (b) { p.set('lat', b.lat.toFixed(4)); p.set('lon', b.lon.toFixed(4)); }
    const lang = (navigator.language || 'en').slice(0, 2);
    if (['de', 'en', 'fr', 'it'].includes(lang)) p.set('lang', lang);
    const res = await fetch(`${PHOTON_URL}?${p}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Photon HTTP ${res.status}`);
    const j = await res.json();
    return (j.features || []).map((f) => {
      const pr = f.properties || {};
      const [lon, lat] = f.geometry.coordinates;
      const label = pr.name || [pr.street, pr.housenumber].filter(Boolean).join(' ') || pr.city || q;
      const sub = [pr.city !== label ? pr.city : null, pr.state, pr.country].filter(Boolean).join(', ');
      return { lat, lon, label, sub };
    });
  }

  async function nominatim(q, limit = 6) {
    const p = new URLSearchParams({ q, format: 'jsonv2', limit: String(limit),
      'accept-language': navigator.language || 'en' });
    const res = await fetch(`${NOMINATIM_URL}?${p}`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
    return (await res.json()).map((r) => {
      const parts = r.display_name.split(',').map(s => s.trim());
      return { lat: parseFloat(r.lat), lon: parseFloat(r.lon), label: parts[0], sub: parts.slice(1, 4).join(', ') };
    });
  }

  async function geocode(q) {
    const coord = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (coord) {
      const lat = +coord[1], lon = +coord[2];
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return [{ lat, lon, label: `${lat}, ${lon}`, sub: 'Coordinate' }];
    }
    try {
      const r = await photon(q);
      if (r.length) return r;
    } catch (e) { console.warn('[search] Photon failed:', e.message); }
    return nominatim(q);
  }

  searchInput.addEventListener('input', () => {
    clearTimeout(debounce);
    const q = searchInput.value.trim();
    active = -1;
    if (q.length < 3) { results = []; render(); return; }
    debounce = setTimeout(async () => {
      const id = ++reqId;
      try {
        const r = await geocode(q);
        if (id === reqId) { results = r; render(); }
      } catch { /* keep previous suggestions */ }
    }, 280);
  });
  searchInput.addEventListener('focus', render);
  searchInput.addEventListener('blur', () => setTimeout(hideList, 120));
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { active = Math.min(results.length - 1, active + 1); render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(-1, active - 1); render(); e.preventDefault(); }
    else if (e.key === 'Escape') { searchInput.blur(); }
    else if (e.key === 'Enter') { e.preventDefault(); active >= 0 && results[active] ? choose(results[active]) : doSearch(); }
  });
  searchBtn.addEventListener('click', doSearch);

  async function doSearch() {
    const q = searchInput.value.trim();
    if (!q) return;
    showLoading('Ricerca…');
    try {
      const r = await geocode(q);
      if (!r.length) { showError('Luogo non trovato. Prova con un nome più preciso.'); return; }
      await choose(r[0]);
    } catch (err) {
      console.error(err);
      showError('Ricerca non riuscita: ' + err.message);
    } finally { hideLoading(); }
  }

  async function choose(r) {
    hideList();
    searchInput.blur();
    searchInput.value = r.label;
    showLoading('Caricamento dati OSM…');
    try {
      await onLoadArea(r.lat, r.lon);
      setAreaName([r.label, r.sub].filter(Boolean).join(' · '));
    } catch (err) {
      showError('Impossibile caricare la zona: ' + err.message);
    } finally { hideLoading(); }
  }

  // ── GPS ──────────────────────────────────────────────────────────────────
  function getPosition(highAccuracy) {
    return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: highAccuracy, timeout: highAccuracy ? 12000 : 20000, maximumAge: 60000,
    }));
  }

  async function useGPS() {
    hideList();
    searchInput.blur();
    if (!window.isSecureContext) { showError('Il GPS richiede HTTPS.'); return; }
    if (!navigator.geolocation) { showError('Geolocalizzazione non supportata dal browser.'); return; }
    gpsBtn?.classList.add('locating');
    showLoading('Rilevamento posizione…');
    try {
      let pos;
      try { pos = await getPosition(true); }
      catch (e) { if (e.code === 1) throw e; pos = await getPosition(false); } // retry with network location
      const { latitude, longitude, accuracy } = pos.coords;
      showLoading('Caricamento dati OSM…');
      await onLoadArea(latitude, longitude);
      const acc = accuracy < 1000 ? ` (±${Math.round(accuracy)} m)` : '';
      setAreaName(`📍 La tua posizione${acc}`);
      reverseName(latitude, longitude).then(n => n && setAreaName(`📍 ${n}${acc}`));
    } catch (err) {
      const msgs = { 1: 'Permesso GPS negato: consenti l\'accesso alla posizione e riprova.',
                     2: 'Posizione non disponibile.', 3: 'Timeout del GPS.' };
      showError(msgs[err.code] || 'Errore: ' + err.message);
    } finally {
      gpsBtn?.classList.remove('locating');
      hideLoading();
    }
  }
  gpsBtn?.addEventListener('click', useGPS);

  async function reverseName(lat, lon) {
    try {
      const res = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}&limit=1`, { signal: AbortSignal.timeout(6000) });
      const pr = (await res.json()).features?.[0]?.properties;
      return pr ? [pr.street || pr.name, pr.city].filter(Boolean).join(', ') : null;
    } catch { return null; }
  }

  // ── Public API ───────────────────────────────────────────────────────────
  function showLoading(text = 'Caricamento…') {
    loadingEl.classList.remove('failed');
    loadingText.textContent = text; loadingEl.classList.add('visible');
  }
  function hideLoading() { if (!loadingEl.classList.contains('failed')) loadingEl.classList.remove('visible'); }

  /** Blocking error with "retry" / "use GPS" instead of an empty world. */
  function showLoadFailed(text, onRetry) {
    loadingText.textContent = text;
    loadingEl.classList.add('visible', 'failed');
    $('loading-retry').onclick = () => { loadingEl.classList.remove('failed'); onRetry(); };
    $('loading-gps').onclick = () => { loadingEl.classList.remove('failed', 'visible'); useGPS(); };
  }

  let errorTimer = null;
  function toast(msg, ms = 5000, kind = 'error') {
    errorToast.textContent = msg;
    errorToast.dataset.kind = kind;
    errorToast.classList.add('visible');
    clearTimeout(errorTimer);
    errorTimer = setTimeout(() => errorToast.classList.remove('visible'), ms);
  }
  const showError = (msg) => toast(msg, 5000, 'error');
  const showInfo  = (msg, ms = 2500) => toast(msg, ms, 'info');

  let areaTimer = null;
  function setAreaName(text, ms = 6000) {
    areaName.textContent = text; areaName.style.display = 'block';
    clearTimeout(areaTimer);
    if (ms) areaTimer = setTimeout(() => { areaName.style.display = 'none'; }, ms);
  }

  const lamps = {}, lampUntil = {};
  function updateHUD(s) {
    hudSpeed.textContent = Math.abs(Math.round(Math.hypot(s.speed, s.lateral ?? 0) * 3.6));
    if (hudGear) hudGear.textContent = s.flying ? '✈' : s.gear;
    if (hudRpm) hudRpm.style.width = `${Math.min(100, (s.rpm / 7000) * 100)}%`;
    // Assist lights stay on briefly so a flicker is readable
    const now = performance.now();
    for (const [k, id] of [['abs', 'hud-abs'], ['tcs', 'hud-tcs'], ['escOn', 'hud-esc']]) {
      if (s[k]) lampUntil[id] = now + 350;
      const el = lamps[id] ??= document.getElementById(id);
      el?.classList.toggle('on', (lampUntil[id] ?? 0) > now);
    }
    if (hudOdo) {
      const m = s.odometer, km = m / 1000;
      hudOdo.textContent = m < 1000 ? Math.round(m) + ' m' : km < 10 ? km.toFixed(2) + ' km'
                         : km < 100 ? km.toFixed(1) + ' km' : Math.round(km) + ' km';
    }
  }

  return { updateHUD, showLoading, hideLoading, showLoadFailed, showError, showInfo, setAreaName, setStatus: (t) => setAreaName(t, 4000), useGPS };
}
