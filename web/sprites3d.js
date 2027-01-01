// Animated 3D sprites, streamed from Pokemon Showdown's own server while you are online. Nothing is added to the
// offline pack: without a connection, or if a sprite is missing there, the bundled 2D sprite is used.
(() => {
  const KEY = 'site-3d-sprites', HOST = 'https://play.pokemonshowdown.com', ANI = /^\/sprites\/(ani(?:-back)?(?:-shiny)?)\/([^/?]+)\.gif/;
  let failed = 0, inner = false;
  const wanted = () => { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } };
  const on = () => wanted() && navigator.onLine !== false && failed < 4;
  window.Sprites3D = {
    wanted, on,
    set(v) { failed = 0; try { localStorage.setItem(KEY, v ? '1' : '0'); } catch {} },
    // prefs: the page's own Dex.prefs override; flat: the bundled 2D lookup.
    wrap(Dex, native, flat) {
      const prefs = Dex.prefs;
      Dex.prefs = function (key) { return inner && (key === 'bwgfx' || key === 'nogif') ? false : prefs.apply(this, arguments); };
      const lookup = function (...args) {
        const still = flat(...args); if (!on()) return still;
        let data; inner = true; // the 2D scene asks for generation 5 art
         try { data = native(args[0], args[1], {...args[2], gen: 9}); } catch { return still; } finally { inner = false; }
        if (!ANI.test(data.url)) return still;
        const url = HOST + data.url; missing.set(url, still.url); return Object.assign(data, {url, cryurl: '', still: still.url});
      };
      return lookup;
    },
  };
  const missing = new Map();
  addEventListener('error', e => {
    const img = e.target; if (!(img instanceof HTMLImageElement)) return;
    // Some new Megas have no 2D art yet: show the Pokemon as it was before.
    const plain = img.src.replace(/(\/sprites\/gen5(?:-back)?(?:-shiny)?\/[a-z0-9]+)-mega[a-z]?\.png$/, '$1.png'); if (plain !== img.src) { img.src = plain; return; }
    if (!img.src.startsWith(HOST)) return; const still = missing.get(img.src); failed++; if (still) { img.src = still; img.style.imageRendering = 'pixelated'; } }, true);
})();
