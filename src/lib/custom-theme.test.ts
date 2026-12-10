import { describe, expect, it } from 'vitest';
import { vars } from '../theme.css';
import { CUSTOM_BASES, CUSTOM_COLOR_FIELDS, CUSTOM_PRESETS, customPresets, customThemeHints, customTokens, isCustomTheme, mix } from './custom-theme';
import { BLUE_ACCENT, FIXED, STANDARD, contrast, hueSat, themeColors } from './theme-palette';

describe('custom theme', () => {
    it('內建基底與 preset 的引線色對面板對比至少 3:1', () => {
        // 只守 JS 推算與內建色票，不假裝驗證任意自訂色或另一份 CSS 公式。
        const luminance = (hex: string) => {
            const linear = [1, 3, 5].map(start => {
                const s = parseInt(hex.slice(start, start + 2), 16) / 255;
                return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            });
            return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
        };
        for (const theme of [...Object.values(CUSTOM_BASES), ...customPresets('dark').map(preset => preset.theme), ...customPresets('light').map(preset => preset.theme)]) {
            for (const convention of ['tw', 'intl'] as const) {
                const tokens = customTokens(theme, convention);
                for (const key of ['wickUp', 'wickDown']) {
                    const values = [luminance(tokens[key]!), luminance(tokens.panel!)].sort((a, b) => a - b);
                    expect((values[1]! + 0.05) / (values[0]! + 0.05), `${theme.panel}/${convention}/${key}`).toBeGreaterThanOrEqual(3);
                }
            }
        }
    });

    it('mixes colors and validates saved themes', () => {
        expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
        expect(isCustomTheme(CUSTOM_BASES.light)).toBe(true);
        expect(CUSTOM_PRESETS.every(p => isCustomTheme(p.theme))).toBe(true);
        expect(isCustomTheme({ ...CUSTOM_BASES.dark, accent: 'blue' })).toBe(false);
        expect(isCustomTheme({ ...CUSTOM_BASES.dark, base: 'midnight' })).toBe(false);
    });

    it('derives every token and follows the price-color convention', () => {
        const t = CUSTOM_PRESETS[0]!.theme;
        const tw = customTokens(t, 'tw');
        expect(tw.up).toBe(t.red);
        expect(tw.down).toBe(t.green);
        expect(customTokens(t, 'intl').up).toBe(t.green);
        expect(tw.background).toBe(t.background);
        expect(tw.border).toMatch(/^#[0-9a-f]{6}$/);
        expect(tw.accentDim).toMatch(/^rgba\(/);
    });

    it('引線色跟著自訂的漲跌色走：深底往次要文字色混一半、淺底往底色混兩成', () => {
        const darkTheme = { ...CUSTOM_BASES.dark, red: '#f23645', green: '#16b389' };
        const d = customTokens(darkTheme, 'tw');
        expect(d.wickUp).toBe(mix('#f23645', d.mutedForeground!, 0.5));
        expect(d.wickDown).toBe(mix('#16b389', d.mutedForeground!, 0.5));
        expect(customTokens(darkTheme, 'intl').wickUp).toBe(mix('#16b389', d.mutedForeground!, 0.5));
        const lightTheme = { ...CUSTOM_BASES.light, red: '#d6213a', panel: '#ffffff' };
        expect(customTokens(lightTheme, 'tw').wickUp).toBe('#de4d61');
        // 底色不是白色時也真的往底色混
        const tinted = customTokens({ ...CUSTOM_BASES.light, green: '#0a8a66', panel: '#f5f5f5' }, 'tw');
        expect(tinted.wickDown).toBe(mix('#0a8a66', '#f5f5f5', 0.2));
    });

    it('covers every theme color token so custom themes never fall back to the base palette', () => {
        const t = CUSTOM_PRESETS[0]!.theme;
        for (const convention of ['tw', 'intl'] as const) {
            expect(Object.keys(customTokens(t, convention)).sort()).toEqual(Object.keys(vars.color).sort());
        }
    });

    it('狀態色固定，不跟自訂顏色與漲跌配色；success 不是顏色', () => {
        const t = CUSTOM_PRESETS[0]!.theme;
        for (const convention of ['tw', 'intl'] as const) {
            const k = customTokens(t, convention);
            expect(k.danger).toBe(FIXED.dark.danger);
            expect(k.warning).toBe(FIXED.dark.warning);
            expect(k.info).toBe(FIXED.dark.info);
            expect(k.ok).toBe(FIXED.dark.ok);
            // 成功不是顏色：沒有 success、successDim；警示也沒有舊名稱 amber
            expect(k).not.toHaveProperty('success');
            expect(k).not.toHaveProperty('successDim');
            expect(k).not.toHaveProperty('amber');
            expect(k.danger).not.toBe(k.up);
        }
        expect(customTokens(CUSTOM_BASES.light, 'tw').dangerSolid).toBe('#dc2626');
    });

    it('連線正常色 ok 在面板上看得清楚，而且和跌（台式）／漲（國際）的綠分得開', () => {
        for (const base of ['dark', 'light'] as const) {
            const ok = FIXED[base].ok;
            const panel = STANDARD[base].panel;
            // 指示點是圖形：對面板與浮起層至少 3:1（實際深色約 11、淺色約 5）
            expect(contrast(ok, panel), `${base} ok on panel`).toBeGreaterThanOrEqual(3);
            expect(contrast(ok, STANDARD[base].panelRaised), `${base} ok on panelRaised`).toBeGreaterThanOrEqual(3);
            // 和行情的綠色相差 ≥ 15°（emerald 只差約 6°，所以用 green）
            const diff = Math.abs(hueSat(ok).hue - hueSat(STANDARD[base].green).hue);
            expect(diff, `${base} ok vs green hue`).toBeGreaterThanOrEqual(15);
            for (const convention of ['tw', 'intl'] as const) {
                const k = themeColors(STANDARD[base], convention);
                expect(k.ok).not.toBe(k.down);
                expect(k.ok).not.toBe(k.up);
                expect(contrast(k.okForeground, k.okBg)).toBeGreaterThanOrEqual(4.5);
            }
        }
    });

    it('標準主題與自訂起點讀同一張表；預設強調色是 shadcn neutral，藍是預設組', () => {
        expect(CUSTOM_BASES.dark.accent).toBe('#e5e5e5');
        expect(CUSTOM_BASES.light.accent).toBe('#171717');
        for (const base of ['dark', 'light'] as const) {
            expect(CUSTOM_BASES[base].red).toBe(STANDARD[base].red);
            const blue = customPresets(base)[0]!;
            expect(blue.name).toBe('藍');
            expect(blue.theme).toEqual({ ...CUSTOM_BASES[base], accent: BLUE_ACCENT[base] });
        }
        // 暖灰的強調色不再等於警示色
        expect(CUSTOM_PRESETS.find(p => p.name === '暖灰')!.theme.accent).toBe('#d9825b');
    });

    it('主要按鈕的字、買賣實心鈕的白字都 ≥ 4.5:1', () => {
        const themes = [...Object.values(CUSTOM_BASES), ...customPresets('dark').map(p => p.theme), ...customPresets('light').map(p => p.theme)];
        for (const t of themes) {
            for (const convention of ['tw', 'intl'] as const) {
                const k = customTokens(t, convention);
                expect(contrast(k.accentForeground!, k.accent!), `${t.accent}`).toBeGreaterThanOrEqual(4.5);
                expect(contrast(k.accentForeground!, k.accentHover!), `${t.accent} hover`).toBeGreaterThanOrEqual(4.5);
                expect(contrast('#ffffff', k.upSolid!)).toBeGreaterThanOrEqual(4.5);
                expect(contrast('#ffffff', k.downSolid!)).toBeGreaterThanOrEqual(4.5);
                // 滑過不用 filter: brightness()：買賣、危險實心鈕的滑過底也要 ≥ 4.5
                expect(contrast(k.upForeground!, k.upSolidHover!)).toBeGreaterThanOrEqual(4.5);
                expect(contrast(k.downForeground!, k.downSolidHover!)).toBeGreaterThanOrEqual(4.5);
                expect(contrast(k.dangerSolidForeground!, k.dangerSolid!)).toBeGreaterThanOrEqual(4.5);
                expect(contrast(k.dangerSolidForeground!, k.dangerSolidHover!)).toBeGreaterThanOrEqual(4.5);
                // Agent 程式碼區塊的語法色在程式碼底（inset）上 ≥ 4.5
                for (const c of [k.codeKeyword!, k.codeNumber!, k.codeString!]) expect(contrast(c, k.inset!), c).toBeGreaterThanOrEqual(4.5);
            }
        }
        // 中間亮度的自訂底色（例：灰 #bbbbbb）也要挑對方向，不能一律往白混
        const grey = customTokens({ ...CUSTOM_BASES.dark, background: '#bbbbbb', panel: '#bbbbbb' }, 'tw');
        for (const c of [grey.codeKeyword!, grey.codeNumber!, grey.codeString!]) expect(contrast(c, grey.inset!), c).toBeGreaterThanOrEqual(4.5);
    });

    it('標準主題的衍生值符合規格', () => {
        const d = themeColors(STANDARD.dark, 'tw');
        const l = themeColors(STANDARD.light, 'tw');
        expect([d.accentForeground, d.accentHover]).toEqual(['#171717', '#cfcfd0']);
        expect([l.accentForeground, l.accentHover]).toEqual(['#fafafa', '#2e2e2e']);
        expect([d.upSolid, d.downSolid, l.upSolid, l.downSolid]).toEqual(['#df323f', '#118667', '#d6213a', '#0a8764']);
        // main 的 color-mix() 改成 JS 算好的 hex，值相同
        expect(l.wickUp).toBe('#de4d61');
        expect(d.wickUp).toMatch(/^#[0-9a-f]{6}$/);
        expect(themeColors(STANDARD.dark, 'intl').upSolid).toBe('#118667');
        // 危險實心鈕：紅 600 上白字 4.83，字用白
        expect([d.dangerSolidForeground, l.dangerSolidForeground]).toEqual(['#ffffff', '#ffffff']);
        // 不透明淡底＝ upDim 疊在面板上；透明淡色的 'r, g, b'
        expect(d.upBg).toMatch(/^#[0-9a-f]{6}$/);
        expect(d.upRgb).toBe('242, 54, 69');
        expect(l.warningRgb).toBe('180, 83, 9');
        // 所有值都是算好的色碼、rgba() 或 'r, g, b'，沒有 color-mix()
        for (const v of [...Object.values(d), ...Object.values(l)]) expect(v).not.toMatch(/color-mix/);
    });

    it('編輯器：六色標籤與「會影響」說明；只提示不擋', () => {
        expect(CUSTOM_COLOR_FIELDS.map(f => f.label)).toEqual(['背景', '面板', '文字', '強調色', '紅（台式漲／國際跌）', '綠（台式跌／國際漲）']);
        expect(CUSTOM_COLOR_FIELDS.every(f => f.affects.length > 0)).toBe(true);
        expect(customThemeHints(CUSTOM_BASES.dark)).toEqual([]);
        expect(customThemeHints(CUSTOM_BASES.light)).toEqual([]);
        expect(customThemeHints({ ...CUSTOM_BASES.dark, foreground: '#202020' })).toContain('文字和面板太接近，可能看不清楚');
        expect(customThemeHints({ ...CUSTOM_BASES.dark, red: '#ff0000', green: '#ff3300' })).toContain('漲跌顏色太接近');
        expect(customThemeHints({ ...CUSTOM_BASES.dark, accent: '#fbbf24' })).toContain('強調色和警示／漲跌色接近，選中狀態可能被誤認');
    });
});
