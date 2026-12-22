// 面板崩潰時：標題列畫在面板內容裡的面板（自選清單）改畫 chrome，面板照樣能拖曳、關閉
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { PanelErrorBoundary } from './panel-error-boundary';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let r: ReactTestRenderer | null = null;
afterEach(() => {
    act(() => r?.unmount());
    r = null;
    vi.restoreAllMocks();
});

function Boom(): never {
    throw new Error('壞了');
}

it('崩潰時顯示 chrome 與錯誤卡；沒崩潰時不畫 chrome', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const chrome = createElement('div', { 'data-chrome': true }, '自選清單');
    const view = (child: ReturnType<typeof createElement>) => createElement(PanelErrorBoundary, { label: '自選清單', chrome, children: child });
    act(() => { r = create(view(createElement('span', null, 'ok'))); });
    expect(r!.root.findAllByProps({ 'data-chrome': true })).toHaveLength(0);
    act(() => r!.update(view(createElement(Boom))));
    expect(r!.root.findAllByProps({ 'data-chrome': true })).toHaveLength(1);
    expect(JSON.stringify(r!.toJSON())).toContain('發生錯誤');
});
