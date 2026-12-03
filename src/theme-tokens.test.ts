// 設計系統 token（docs/DESIGN_SYSTEM.md）：新增的 ring、字級、控制項高度、陰影、
// z-index、motion 都在 theme contract 裡，四組主題共用同一份 contract
import { describe, expect, it } from 'vitest';
import { themeClasses, vars } from './theme.css';

describe('theme tokens', () => {
    it('四組主題都在', () => {
        expect(Object.keys(themeClasses).sort()).toEqual(['dark-intl', 'dark-tw', 'light-intl', 'light-tw']);
    });

    it('新增 token 群組與階層', () => {
        expect(vars.color.ring).toMatch(/^var\(--/);
        expect(Object.keys(vars.fontSize)).toEqual(['xs', 'sm', 'md', 'lg', 'xl']);
        expect(Object.keys(vars.controlHeight)).toEqual(['sm', 'md']);
        expect(Object.keys(vars.shadow)).toEqual(['sm', 'md', 'lg']);
        expect(Object.keys(vars.zIndex)).toEqual(['raised', 'sticky', 'dropdown', 'overlay', 'modal', 'toast']);
        expect(Object.keys(vars.motion)).toEqual(['fast', 'normal', 'easing']);
    });

    it('既有 token 名稱不變', () => {
        for (const k of ['background', 'panel', 'panelRaised', 'inset', 'foreground', 'muted', 'mutedForeground', 'border', 'borderBright', 'accent', 'accentDim', 'up', 'down', 'success', 'danger', 'dangerSolid']) {
            expect(vars.color).toHaveProperty(k);
        }
        expect(Object.keys(vars.space)).toEqual(['xs', 'sm', 'md', 'lg', 'xl']);
        expect(Object.keys(vars.radius)).toEqual(['sm', 'md', 'lg']);
    });
});
