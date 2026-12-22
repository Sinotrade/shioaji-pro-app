import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../hooks/use-esc-close', () => ({ useEscClose: () => undefined }));
vi.mock('../lib/stream', () => ({ getQuote: () => undefined, subscribeQuoteStore: () => () => undefined }));
vi.mock('../lib/conditional/demo', () => ({ conditionalDemoActive: () => false, DEMO_PRICES: {} }));
vi.mock('../lib/trigger-engine', () => ({ getDisplayTriggers: () => [], useTriggers: () => [] }));
vi.mock('../lib/bracket', () => ({ getBrackets: () => [], useBrackets: () => [] }));
vi.mock('../lib/execution/background', () => {
    const none: unknown[] = [];
    return { getBackgroundPrograms: () => none, subscribeBackground: () => () => undefined };
});
vi.mock('../lib/execution/bracket-contract', () => ({ bracketViews: () => [] }));
vi.mock('../lib/protection-env', () => ({ currentProtectionEnv: () => null, envBase: (env: string) => env }));
vi.mock('../lib/odd-spread-service', () => ({ runningSpreadExecutions: () => 0, subscribeSpreadExecutions: () => () => undefined }));
vi.mock('../lib/tauri', () => ({ isTauri: false, restartAndInstallUpdate: vi.fn() }));

const { QuitConfirmHost } = await import('./quit-confirm');
const { confirmLeaving } = await import('../lib/conditional/quit-guard');

const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
afterEach(() => vi.unstubAllGlobals());

it('names how many, what they protect, and what quitting means', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let r!: ReactTestRenderer;
    act(() => { r = create(createElement(QuitConfirmHost)); });
    expect(r.root.findAllByType('button')).toHaveLength(0);
    let quit!: Promise<boolean>;
    act(() => { quit = confirmLeaving('quit', { total: 3, protective: 2, running: [{ name: '鋪單跟隨', count: 1 }] }); });
    const all = text(r.root);
    expect(all).toContain('還有 3 張條件單在盯價');
    expect(all).toContain('其中至少 2 張是停損停利。');
    expect(all).toContain('另有 1 個鋪單跟隨在執行，也會停止。');
    expect(all).toContain('結束後沒有人盯價，這些條件單不會觸發');
    act(() => { r.root.findAllByType('button').find(b => text(b) === '仍要結束')!.props.onClick(); });
    await expect(quit).resolves.toBe(true);
    let update!: Promise<boolean>;
    act(() => { update = confirmLeaving('update', { total: 1, protective: 0, running: [] }); });
    expect(text(r.root)).toContain('仍要更新並重新啟動');
    expect(text(r.root)).not.toContain('張是停損停利');
    act(() => { r.root.findAllByType('button').find(b => text(b) === '取消')!.props.onClick(); });
    await expect(update).resolves.toBe(false);
});
