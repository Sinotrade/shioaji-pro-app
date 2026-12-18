// src/ui/tab-group/tab-group-test-double.test.tsx — 頁面測試用的分割版面替身（src/ui/test-double.tsx）：
// 分隔線替身送 onSplitRatioChange、拖曳替身直接送 onDropTab／onReorderTabs、聚焦送 onFocusGroup

import { createElement as h } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { TabGroupPanel, TabGroupSplitLayout } from '../test-double';
import type { TabGroupLayoutNode } from '../types';

describe('TabGroupSplitLayout 替身', () => {
    it('照樹平鋪格子，回呼都接得到', () => {
        const layout: TabGroupLayoutNode = {
            type: 'split', direction: 'horizontal', ratio: 0.5,
            first: { type: 'leaf', groupId: 'a' },
            second: { type: 'split', direction: 'vertical', first: { type: 'leaf', groupId: 'b' }, second: { type: 'leaf', groupId: 'c' } },
        };
        const spies = { onSplitRatioChange: vi.fn(), onDropTab: vi.fn(), onReorderTabs: vi.fn(), onFocusGroup: vi.fn() };
        let r: ReactTestRenderer;
        act(() => {
            r = create(h(TabGroupSplitLayout<string, string>, {
                layout,
                groups: [
                    { id: 'a', activeTabId: 'x', tabOrder: ['x', 'y'] },
                    { id: 'b', activeTabId: 'z', tabOrder: ['z'] },
                    { id: 'c', activeTabId: null, tabOrder: [] },
                ],
                renderGroup: (g: string) => h(TabGroupPanel<string>, { groupId: g, strip: h('span', null, `strip-${g}`) }),
                ...spies,
            }));
        });
        const byLabel = (label: string) => r!.root.find((n) => n.type === 'button' && n.props['aria-label'] === label);
        const seps = r!.root.findAll((n) => n.type === 'button' && n.props['aria-label'] === '調整分割大小');
        expect(seps.map((s) => s.props['data-node-path'])).toEqual(['', 'second']);
        act(() => seps[1]!.props.onClick());
        expect(spies.onSplitRatioChange).toHaveBeenCalledWith('second', 0.6);
        act(() => byLabel('把 x 拖到 b').props.onClick());
        expect(spies.onDropTab).toHaveBeenCalledWith('x', { groupId: 'b' });
        act(() => byLabel('把 y 拖到 a 的右邊').props.onClick());
        expect(spies.onDropTab).toHaveBeenLastCalledWith('y', { groupId: 'a', splitDirection: 'right' });
        act(() => byLabel('把 y 移到 a 最前面').props.onClick());
        expect(spies.onReorderTabs).toHaveBeenCalledWith('a', ['y', 'x']);
        act(() => byLabel('聚焦 c').props.onClick());
        expect(spies.onFocusGroup).toHaveBeenCalledWith('c');
        expect(JSON.stringify(r!.toJSON())).toContain('strip-c');
    });
});
