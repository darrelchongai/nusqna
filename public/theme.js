// Appearance: light/dark (Auto follows the device) and a colour gradient theme. Both are remembered in this browser.
(function () {
  var root = document.documentElement;
  var PALETTES = {
    sunset: ['Sunset', '#e8700a', '#c2410c'],
    ocean:  ['Ocean',  '#0e7490', '#1d4ed8'],
    forest: ['Forest', '#15803d', '#0f766e'],
    violet: ['Violet', '#7c3aed', '#4338ca'],
    rose:   ['Rose',   '#db2777', '#be123c']
  };
  function get(k, d) { try { return localStorage.getItem(k) || d; } catch (e) { return d; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function applyMode(t) {
    if (t === 'light' || t === 'dark') root.setAttribute('data-theme', t); else root.removeAttribute('data-theme');
  }
  function applyPalette(p) {
    if (p !== 'sunset' && PALETTES[p]) root.setAttribute('data-palette', p); else root.removeAttribute('data-palette');
  }
  applyMode(get('qa-theme', 'auto'));      // applied in <head>, before the page paints
  applyPalette(get('qa-palette', 'sunset'));

  document.addEventListener('DOMContentLoaded', function () {
    var box = document.createElement('div'); box.className = 'theme-box';

    // Light / dark / auto
    var labels = { auto: '🌓 Auto', light: '☀️ Light', dark: '🌙 Dark' };
    var next = { auto: 'light', light: 'dark', dark: 'auto' };
    var mode = document.createElement('button'); mode.type = 'button';
    function paintMode() {
      var t = get('qa-theme', 'auto');
      mode.textContent = labels[t];
      mode.setAttribute('aria-label', 'Light or dark mode: ' + t + '. Tap to change.');
    }
    mode.onclick = function () { var n = next[get('qa-theme', 'auto')]; set('qa-theme', n); applyMode(n); paintMode(); };

    // Colour gradient theme
    var pal = document.createElement('button'); pal.type = 'button'; pal.textContent = '🎨 Colours';
    pal.setAttribute('aria-haspopup', 'true'); pal.setAttribute('aria-expanded', 'false');
    var pop = document.createElement('div'); pop.className = 'palette-pop'; pop.hidden = true;
    var title = document.createElement('div'); title.className = 'name'; pop.appendChild(title);
    var swatches = {};
    function paintPalette() {
      var cur = get('qa-palette', 'sunset');
      title.textContent = 'Colour theme: ' + PALETTES[cur][0];
      Object.keys(swatches).forEach(function (k) { swatches[k].className = 'swatch' + (k === cur ? ' sel' : ''); swatches[k].setAttribute('aria-pressed', String(k === cur)); });
    }
    Object.keys(PALETTES).forEach(function (k) {
      var b = document.createElement('button'); b.type = 'button';
      b.style.background = 'linear-gradient(135deg,' + PALETTES[k][1] + ',' + PALETTES[k][2] + ')';
      b.title = PALETTES[k][0]; b.setAttribute('aria-label', PALETTES[k][0] + ' colour theme');
      b.onclick = function () { set('qa-palette', k); applyPalette(k); paintPalette(); };
      swatches[k] = b; pop.appendChild(b);
    });
    function toggle(open) { pop.hidden = !open; pal.setAttribute('aria-expanded', String(open)); }
    pal.onclick = function (e) { e.stopPropagation(); toggle(pop.hidden); };
    pop.onclick = function (e) { e.stopPropagation(); };
    document.addEventListener('click', function () { toggle(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') toggle(false); });

    box.appendChild(pal); box.appendChild(mode); box.appendChild(pop);
    paintMode(); paintPalette();
    document.body.appendChild(box);
  });
})();
