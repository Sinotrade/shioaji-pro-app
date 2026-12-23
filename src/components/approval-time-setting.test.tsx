import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { FEATURES } = vi.hoisted(() => ({ FEATURES: [] as { key: string }[] }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../lib/runtime', () => ({ isTauri: true }));
// 和真正的 featureState 一樣：沒有登記的 feature 回可用
vi.mock('../lib/features', () => ({ FEATURES, useFeature: () => ({ enabled: true }) }));

import { ApprovalTimeControl, ApprovalTimeSetting } from './approval-time-setting';

describe('下單核可時間', () => {
    beforeEach(() => {
        FEATURES.length = 0;
    });

    it('Agent Station 還沒登記成 feature 時不顯示，登記後顯示', () => {
        expect(renderToStaticMarkup(createElement(ApprovalTimeSetting))).toBe('');
        FEATURES.push({ key: 'agent_station' });
        expect(renderToStaticMarkup(createElement(ApprovalTimeSetting))).toContain('下單核可時間');
    });

    it('只有 15、30、45、60 秒，讀到設定前不能按', () => {
        const html = renderToStaticMarkup(createElement(ApprovalTimeControl));
        expect(html.match(/\d+ 秒(?=<)/g)).toEqual(['15 秒', '30 秒', '45 秒', '60 秒']);
        expect(html).not.toContain('aria-pressed="true"');
        expect(html).toContain('disabled');
    });
});
