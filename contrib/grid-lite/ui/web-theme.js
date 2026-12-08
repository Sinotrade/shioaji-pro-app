/* 簡易蛛網：畫面配色跟著網頁版 Shioaji Pro 的主題。
   網頁版的「設定 → 外觀 → 主題」（深色／淺色／自訂、紅漲綠跌／綠漲紅跌）存在 localStorage「sj-pro-theme」；/gridlite/ 跟網頁版同一個網址，
   讀得到同一份。網頁版改主題時這一頁會收到 storage 事件、馬上跟著換（面板裡、新分頁都一樣）。讀不到（直接開主機的埠）用深色。
   webhost.py（webtheme.py）把這支整段插在頁首最前面；這裡把變數設在 <html> 上，app.css 只用這些變數。
   色票同網頁版 src/theme.css.ts、自訂配色的推算同 src/lib/custom-theme.ts（網頁版改了要跟著改）。
   底色、文字、邊框、主按鈕（強調色）跟著網頁版（自訂的也是）；紅綠＝漲跌、買賣與損益，用網頁版的漲跌色（漲色＝買進、跌色＝賣出）。
   本模組自己的功能色不跟自訂色走：磚紅＝正式環境與錯誤、琥珀＝提醒。 */
(function (factory) {
    var api = factory();
    if (typeof module === 'object' && module && module.exports) module.exports = api;
    else api.start(window);
})(function () {
    'use strict';
    var KEY = 'sj-pro-theme';
    var MODES = ['dark', 'light', 'custom'];
    var CONVENTIONS = ['tw', 'intl'];
    var FIELDS = ['background', 'panel', 'foreground', 'accent', 'red', 'green'];
    var HEX6 = /^#[0-9a-f]{6}$/i;

    // 網頁版 src/theme.css.ts 的色票（用得到的那些）
    var PALETTES = {
        dark: {
            background: '#000000', panel: '#0a0c10', panelRaised: '#10131a', inset: '#040508', foreground: '#d5dbe8',
            muted: '#14181f', mutedForeground: '#7e8798', border: '#1a1f29', borderBright: '#2a3140',
            accent: '#3d8bff', amber: '#e0a43c', red: '#f23645', green: '#16b389'
        },
        light: {
            background: '#eef0f3', panel: '#ffffff', panelRaised: '#f7f8fa', inset: '#f1f3f6', foreground: '#1c2433',
            muted: '#e9ecf1', mutedForeground: '#5f6b80', border: '#dde2e9', borderBright: '#c3ccd9',
            accent: '#2962ff', amber: '#b97f14', red: '#d6213a', green: '#0a8a66'
        }
    };
    // 本模組自己的功能色。shadow 是陰影、遮罩的「R,G,B」：淺色用灰藍，才不會一片髒黑
    var OWN = {
        dark: { warning: '#e0a43c', prod: '#a33a2e', prodLine: '#c85a4c', errText: '#ffb4aa', shadow: '0,0,0' },
        light: { warning: '#8a5c00', prod: '#a33a2e', prodLine: '#b8473a', errText: '#b3261e', shadow: '150,160,180' }
    };

    function rgb(hex) {
        var n = parseInt(hex.slice(1), 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    function triplet(hex) {
        return rgb(hex).join(',');
    }
    /** a→b 依 t（0～1）混色，回 #rrggbb（同網頁版 custom-theme.ts 的 mix） */
    function mix(a, b, t) {
        var x = rgb(a);
        var y = rgb(b);
        var out = '#';
        for (var i = 0; i < 3; i++) out += Math.round(x[i] + (y[i] - x[i]) * t).toString(16).padStart(2, '0');
        return out;
    }
    function luminance(hex) {
        var c = rgb(hex).map(function (v) {
            v /= 255;
            return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    }
    function contrast(a, b) {
        var x = luminance(a);
        var y = luminance(b);
        return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    }

    function isCustom(v) {
        if (!v || typeof v !== 'object' || (v.base !== 'dark' && v.base !== 'light')) return false;
        return FIELDS.every(function (k) {
            return typeof v[k] === 'string' && HEX6.test(v[k]);
        });
    }

    /** 網頁版的主題設定（同 src/lib/theme-store.ts 的 load()：壞掉、讀不到就深色＋紅漲綠跌） */
    function readSettings(storage) {
        var def = { mode: 'dark', convention: 'tw' };
        var s;
        try {
            s = JSON.parse((storage && storage.getItem(KEY)) || 'null');
        } catch (e) {
            return def;
        }
        if (!s || typeof s !== 'object') return def;
        var mode = s.mode === 'midnight' ? 'dark' : s.mode;
        if (MODES.indexOf(mode) < 0 || CONVENTIONS.indexOf(s.convention) < 0) return def;
        var custom = isCustom(s.custom) ? s.custom : null;
        if (mode === 'custom' && !custom) mode = 'dark';
        return mode === 'custom' ? { mode: mode, convention: s.convention, custom: custom } : { mode: mode, convention: s.convention };
    }

    /** 網頁版實際的顏色：深色／淺色＝色票；自訂＝六色推算（同 custom-theme.ts 的 customTokens），琥珀用起始底色的 */
    function webTokens(s) {
        if (s.mode === 'custom' && s.custom) {
            var c = s.custom;
            var dark = c.base === 'dark';
            var fg = c.foreground;
            return {
                base: c.base,
                t: {
                    background: c.background,
                    panel: c.panel,
                    panelRaised: mix(c.panel, fg, dark ? 0.04 : 0.02),
                    inset: mix(c.background, c.panel, 0.4),
                    foreground: fg,
                    muted: mix(c.panel, fg, dark ? 0.07 : 0.06),
                    mutedForeground: mix(fg, c.panel, dark ? 0.42 : 0.3),
                    border: mix(c.panel, fg, dark ? 0.1 : 0.12),
                    borderBright: mix(c.panel, fg, dark ? 0.18 : 0.22),
                    accent: c.accent,
                    amber: PALETTES[c.base].amber,
                    red: c.red,
                    green: c.green
                }
            };
        }
        var base = s.mode === 'light' ? 'light' : 'dark';
        return { base: base, t: Object.assign({}, PALETTES[base]) };
    }

    /** 主按鈕上的字：白字對強調色夠清楚（3:1 以上）就用白字，不然用深色字（自訂成亮黃、亮綠時） */
    function onAccent(accent) {
        return contrast(accent, '#ffffff') >= 3 ? '#ffffff' : '#0b0d12';
    }

    /** 畫面的顏色變數（設在 <html> 的 style 上，蓋過 app.css 的 :root 備用值） */
    function themeVars(s) {
        var w = webTokens(s);
        var t = w.t;
        var dark = w.base === 'dark';
        var o = OWN[w.base];
        var up = s.convention === 'intl' ? t.green : t.red;
        var down = s.convention === 'intl' ? t.red : t.green;
        var warn = dark ? o.warning : t.amber;
        return {
            base: w.base,
            vars: {
                '--bg': t.background,
                '--surface': t.panel,
                '--surface-2': t.panelRaised,
                '--raised': t.muted,
                '--well': t.inset,
                '--ink': t.foreground,
                '--muted': t.mutedForeground,
                '--line': t.border,
                '--line-strong': t.borderBright,
                '--edge': mix(t.panel, t.foreground, dark ? 0.42 : 0.5),     // 輸入框、按鈕的框：對面板 3:1 以上
                '--accent': t.accent,
                '--on-accent': onAccent(t.accent),
                '--focus': t.accent,
                '--up': up,
                '--down': down,
                '--warning': o.warning,
                '--prod': o.prod,
                '--prod-line': o.prodLine,
                '--err-text': o.errText,
                '--on-strong': '#ffffff',
                '--c-ink': triplet(t.foreground),
                '--c-sh': o.shadow,
                '--c-accent': triplet(t.accent),
                '--c-up': triplet(up),
                '--c-down': triplet(down),
                '--c-warn': triplet(warn),
                '--c-prod': triplet(o.prod)
            }
        };
    }

    function apply(root, s) {
        var g = themeVars(s);
        for (var k in g.vars) root.style.setProperty(k, g.vars[k]);
        root.style.colorScheme = g.base;
        root.setAttribute('data-gl-theme', g.base);
        return g;
    }

    function start(win) {
        var storage = null;
        try {
            storage = win.localStorage;
        } catch (e) {
            storage = null;
        }
        var run = function () {
            try {
                apply(win.document.documentElement, readSettings(storage));
            } catch (e) {
                /* 套不上就照 app.css 的深色備用值 */
            }
        };
        run();
        win.addEventListener('storage', function (e) {
            if (!e.key || e.key === KEY) run();
        });
    }

    return {
        KEY: KEY,
        PALETTES: PALETTES,
        OWN: OWN,
        mix: mix,
        contrast: contrast,
        onAccent: onAccent,
        readSettings: readSettings,
        webTokens: webTokens,
        themeVars: themeVars,
        apply: apply,
        start: start
    };
});
