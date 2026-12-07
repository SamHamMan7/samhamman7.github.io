// The site's look, applied before the page is drawn (load right after gate.js in <head>).
// Colours (Slate, Moss, Tide, Plum, Honey, Mono), panel style (Glass, Clear, Flat), light or dark
// (follow the device, follow the sun, or fixed) and Save battery. Kept per device in localStorage
// ('site-look'); Settings changes them (settings.js). The look itself is look.css.
// Design and much of the code follow Split Finish's dashboard (dash.splitfinish.com), with permission.
window.SiteLook = (() => {
  const KEY = 'site-look';
  const TONES = {slate: 'Slate', moss: 'Moss', tide: 'Tide', plum: 'Plum', honey: 'Honey', mono: 'Mono'};
  const FINISHES = {glass: 'Glass', clear: 'Clear', flat: 'Flat'};
  const MODES = {device: 'Device', sun: 'Follow the sun', light: 'Light', dark: 'Dark'};
  const POWER = {auto: 'When unplugged', on: 'Always', off: 'Never'};
  const DEFAULTS = {tone: 'slate', finish: 'glass', mode: 'device', power: 'auto'};
  const root = document.documentElement;
  const read = () => { let v = {}; try { v = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {} return clean(v); };
  const clean = v => ({tone: TONES[v.tone] ? v.tone : DEFAULTS.tone, finish: FINISHES[v.finish] ? v.finish : DEFAULTS.finish,
    mode: MODES[v.mode] ? v.mode : DEFAULTS.mode, power: POWER[v.power] ? v.power : DEFAULTS.power});
  let look = read(), unplugged = false;
  const dark = matchMedia('(prefers-color-scheme: dark)');

  // Sunrise and sunset, near enough to light a page: the sun's declination for the date, a mid-US
  // latitude, and solar noon from the clock (an hour later under daylight saving). No location is asked.
  function sky(now = new Date()) {
    const start = new Date(now.getFullYear(), 0, 1), day = Math.floor((now - start) / 864e5) + 1;
    const decl = 23.44 * Math.sin(2 * Math.PI * (284 + day) / 365) * Math.PI / 180, lat = 35 * Math.PI / 180;
    const half = Math.acos(Math.max(-1, Math.min(1, -Math.tan(lat) * Math.tan(decl)))) * 12 / Math.PI;
    const dst = now.getTimezoneOffset() < Math.max(start.getTimezoneOffset(), new Date(now.getFullYear(), 6, 1).getTimezoneOffset());
    const noon = 12 + (dst ? 1 : 0), h = now.getHours() + now.getMinutes() / 60;
    const rise = noon - half, set = noon + half;
    if (h >= rise - 0.5 && h < rise + 0.75) return 'dawn';
    if (h >= rise + 0.75 && h < set - 0.75) return 'day';
    if (h >= set - 0.75 && h < set + 0.5) return 'dusk';
    return 'night';
  }
  function apply() {
    const s = sky();
    const light = look.mode === 'light' || (look.mode === 'sun' && (s === 'dawn' || s === 'day')) || (look.mode === 'device' && !dark.matches);
    root.dataset.tone = look.tone;
    root.dataset.finish = look.finish;
    root.dataset.time = light ? 'day' : 'night';
    root.dataset.sky = s;
    root.classList.toggle('low-power', look.power === 'on' || (look.power === 'auto' && unplugged));
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = getComputedStyle(root).getPropertyValue('--bg').trim() || meta.content;
  }
  function set(patch) {
    look = clean({...look, ...patch});
    try { localStorage.setItem(KEY, JSON.stringify(look)); } catch {}
    apply();
    try { dispatchEvent(new Event('sitelook')); } catch {}
  }
  apply();
  dark.addEventListener?.('change', apply);
  setInterval(apply, 300000);
  addEventListener('storage', e => { if (e.key === KEY) { look = read(); apply(); } });
  document.addEventListener('DOMContentLoaded', apply);
  navigator.getBattery?.().then(b => { const f = () => { unplugged = !b.charging; apply(); }; f(); b.addEventListener('chargingchange', f); }).catch(() => {});
  return {get: () => ({...look}), set, apply, TONES, FINISHES, MODES, POWER};
})();
