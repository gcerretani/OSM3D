import { NOMINATIM_URL } from './constants.js';

/**
 * Initialise the search panel, HUD, loading overlay and error toast.
 *
 * @param {Function} onLoadArea  Called with (lat: number, lng: number)
 * @returns {{ updateHUD, showLoading, hideLoading }}
 */
export function initUI(onLoadArea) {
  const searchInput = document.getElementById('search-input');
  const searchBtn   = document.getElementById('search-btn');
  const loadingEl   = document.getElementById('loading-overlay');
  const loadingText = document.getElementById('loading-text');
  const errorToast  = document.getElementById('error-toast');
  const hudSpeed    = document.getElementById('hud-speed');
  const areaName    = document.getElementById('area-name');

  // ── Search ──────────────────────────────────────────────────────────────
  async function doSearch() {
    const query = searchInput.value.trim();
    if (!query) return;

    showLoading('Searching…');

    try {
      const url = `${NOMINATIM_URL}?q=${encodeURIComponent(query)}&format=json&limit=1`;
      const res  = await fetch(url, {
        headers: {
          'Accept-Language': 'en',
          'User-Agent': 'OSM3D-Simulator/1.0 (https://github.com/gcerretani/OSM3D)',
        },
      });
      const results = await res.json();

      if (!results.length) {
        showError('Location not found. Try a more specific search.');
        hideLoading();
        return;
      }

      const { lat, lon, display_name } = results[0];
      showLoading('Loading OSM data…');
      await onLoadArea(parseFloat(lat), parseFloat(lon), display_name);

      areaName.textContent = display_name.split(',').slice(0, 2).join(', ');
      areaName.style.display = 'block';
    } catch (err) {
      console.error(err);
      showError('Error loading area: ' + err.message);
    } finally {
      hideLoading();
    }
  }

  searchBtn.addEventListener('click', doSearch);
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doSearch();
  });

  // ── Public API ───────────────────────────────────────────────────────────
  function showLoading(text = 'Loading…') {
    loadingText.textContent = text;
    loadingEl.classList.add('visible');
  }

  function hideLoading() {
    loadingEl.classList.remove('visible');
  }

  let errorTimer = null;
  function showError(msg) {
    errorToast.textContent = msg;
    errorToast.classList.add('visible');
    clearTimeout(errorTimer);
    errorTimer = setTimeout(() => errorToast.classList.remove('visible'), 5000);
  }

  function updateHUD(carState) {
    const kmh = Math.abs(Math.round(carState.speed * 3.6));
    hudSpeed.textContent = kmh;
  }

  return { updateHUD, showLoading, hideLoading, showError };
}
