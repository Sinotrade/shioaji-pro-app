// src/components/broadcast-panel.test.tsx
//
// 版面的回歸測試：控制項集中在「播報控制」、診斷頁是選配（預設關、打開才載入）。
// 這裡只驗「結構與接線」——點哪個控制會呼叫哪個 store；
// 播報規則本身（冷卻／去重／水位）在 src/lib/broadcast/*.test.ts 已完整覆蓋。
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    settings: {
        enabled: true,
        quoteEnabled: true,
        quotePlainEnabled: false,
        dealEnabled: false,
        noticeEnabled: false,
        rate: 4,
        cooldownSec: 4,
        voiceUri: '',
    },
    setSettings: vi.fn(),
    urgent: vi.fn(),
    setCodes: vi.fn(),
    clearCodes: vi.fn(),
    syncSwitches: vi.fn(),
    dump: vi.fn(),
    download: vi.fn(),
    setDiag: vi.fn(),
    diagOn: false,
    status: { speechBlocked: false, noQuote: [] as string[] },
    setSound: vi.fn(),
    log: [{ at: Date.now(), code: 'TXFR1', text: '臺股期貨 近月 39343' }],
    voices: [
        { uri: 'v-hanhan', name: 'Microsoft Hanhan', lang: 'zh-TW' },
        { uri: 'v-yating', name: 'Microsoft Yating', lang: 'zh-TW' },
    ],
    debug: {
        switches: { enabled: true, quote: true, deal: false, notice: false },
        queue: { pending: 0, speakingText: '' },
        counters: {
            ticks: 157,
            decisions: 157,
            spoke: 4,
            generalQuotes: 9,
            blockedCooldown: 147,
            duplicateSuppressed: 5,
            droppedStale: 0,
            dealEvents: 0,
            noticeEvents: 0,
            testAnnouncements: 0,
        },
        speech: { blocked: false, noStartCount: 0 },
        targets: {
            TXFR1: {
                code: 'TXFR1',
                name: '臺股期貨 近月',
                contractResolved: true,
                contractError: undefined,
                subscribedTypes: ['tick'],
                tickCount: 157,
                lastPrice: 39343,
                lastStatus: '一般報價',
                lastSkipReason: 'cooldown',
                lastSpokeText: '臺股期貨 近月 39343',
                noQuote: false,
                noQuoteReason: undefined,
            },
        },
    },
}));

vi.mock('../lib/broadcast/broadcast-hub', () => ({
    broadcastUrgent: m.urgent,
    clearBroadcastQuoteCodes: m.clearCodes,
    setBroadcastQuoteCodes: m.setCodes,
    syncBroadcastDebugSwitches: m.syncSwitches,
    useBroadcastLog: () => m.log,
}));

// 診斷頁（lazy 載入）才會用到 broadcast-debug
vi.mock('../lib/broadcast/broadcast-debug', () => ({
    // 診斷頁會把上限寫在「已記錄 N 筆（上限 2000）」；mock 必須提供這個常數
    TRACE_LIMIT: 2000,
    downloadBroadcastTrace: m.download,
    dumpBroadcastDebug: m.dump,
    getBroadcastTrace: () => [],
    useBroadcastDebug: () => m.debug,
}));

vi.mock('../lib/broadcast/broadcast-diagnostics', () => ({
    setBroadcastDiagnosticsEnabled: m.setDiag,
    useBroadcastDiagnosticsEnabled: () => m.diagOn,
    useBroadcastStatus: () => m.status,
}));

// react-test-renderer 跑不起 UI 套件：用 src/ui 的測試替身
vi.mock('../ui', () => import('../ui/test-double'));

vi.mock('../lib/broadcast/broadcast-settings', () => ({
    COOLDOWN_MAX: 60,
    COOLDOWN_MIN: 0,
    RATE_MAX: 20,
    RATE_MIN: -10,
    setBroadcastSettings: m.setSettings,
    useBroadcastSettings: () => m.settings,
}));

// 音效開關與設定頁共用同一個 store（lib/sounds.ts）——這裡只需要驗接線
vi.mock('../lib/sounds', () => ({
    useSoundEnabled: () => false,
    soundEnabled: () => false,
    setSoundEnabled: m.setSound,
}));

vi.mock('../lib/product-search', () => ({
    searchProducts: async () => [],
}));

// 必須回傳「同一個」engine 物件：面板的 effect 依賴 engine 身分，
// 每次回新物件會讓 probe 無限重跑（真實的 getTtsEngine() 是 singleton）。
vi.mock('../lib/tts', () => {
    const engine = {
        id: 'web-speech',
        available: true,
        probe: async () => ({ available: true }),
        speak: async () => undefined,
        cancelAll: () => undefined,
        speaking: false,
        listVoices: () => m.voices,
        subscribeVoices: (cb: (v: unknown) => void) => {
            cb(m.voices);
            return () => undefined;
        },
    };
    return { getTtsEngine: () => engine };
});

vi.mock('../lib/contracts-cache', () => ({
    useContract: () => ({ code: 'TXFR1', name: '臺股期貨 近月' }),
}));

vi.mock('../hooks/use-stream', () => ({
    useQuote: () => ({ tick: { close: 39343 } }),
}));

// React 19 的 act() 需要這個旗標；repo 內其他元件測試同樣在 beforeEach 設定。
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const { BroadcastPanel } = await import('./broadcast-panel');

// react-test-renderer 的 toJSON() 把子節點放在 `children`（不是 props.children），
// 兩種都吃，才不會只取到空字串。
function textOf(node: unknown): string {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    const n = node as { children?: unknown; props?: { children?: unknown } };
    if (n.children !== undefined) return textOf(n.children);
    return n.props ? textOf(n.props.children) : '';
}

async function render(): Promise<ReactTestRenderer> {
    let r!: ReactTestRenderer;
    await act(async () => {
        r = create(
            createElement(BroadcastPanel, {
                codes: ['TXFR1'],
                onCodesChange: () => undefined,
            }),
        );
    });
    return r;
}

function at<T>(arr: readonly T[], index: number, what: string): T {
    const value = arr[index];
    if (value === undefined) throw new Error(`找不到 ${what}[${index}]`);
    return value;
}

function buttonByText(r: ReactTestRenderer, label: string) {
    const found = r.root.findAll(
        (n) => n.type === 'button' && textOf(n.props.children).includes(label),
    );
    const first = found[0];
    if (!first) throw new Error(`找不到按鈕：${label}`);
    return first;
}

async function openTab(r: ReactTestRenderer, label: string) {
    await act(async () => {
        buttonByText(r, label).props.onClick();
    });
}

function switchByLabel(r: ReactTestRenderer, label: string) {
    const found = r.root.findAll(
        (n) => n.type === 'button' && n.props.role === 'switch' && n.props['aria-label'] === label,
    );
    const first = found[0];
    if (!first) throw new Error(`找不到開關：${label}`);
    return first;
}

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    m.setSettings.mockClear();
    m.urgent.mockClear();
    m.dump.mockClear();
    m.download.mockClear();
    m.setDiag.mockClear();
    m.setSound.mockClear();
    m.diagOn = false;
    m.status = { speechBlocked: false, noQuote: [] };
    m.settings.enabled = true;
    m.settings.dealEnabled = false;
    m.settings.quoteEnabled = true;
    m.settings.quotePlainEnabled = false;
});

describe('廣播面板版面', () => {
    it('分三個分頁：預設「播報商品設定」；參數控制集中在「參數設定」', async () => {
        const r = await render();
        const body = textOf(r.toJSON());
        // 總開關仍在 header；分頁為「播報商品設定 / 參數設定 / 診斷」
        expect(body).toContain('播報中');
        expect(body).toContain('播報商品設定');
        expect(body).toContain('參數設定');
        expect(body).toContain('診斷');
        expect(buttonByText(r, '播報商品設定').props['aria-selected']).toBe(true);
        expect(buttonByText(r, '參數設定').props['aria-selected']).toBe(false);
        expect(buttonByText(r, '診斷').props['aria-selected']).toBe(false);
        // 預設分頁：商品清單與最近播報；不含參數控制
        expect(body).toContain('播報商品');
        expect(body).toContain('最近播報');
        expect(body).not.toContain('播報控制');

        await openTab(r, '參數設定');
        const params = textOf(r.toJSON());
        expect(params).toContain('播報控制');
        // 三個事件類別都在卡片裡（不再散落成獨立區塊）
        expect(params).toContain('行情狀態');
        expect(params).toContain('成交／委託');
        expect(params).toContain('通知／條件單');
        expect(params).not.toContain('最近播報');
        r.unmount();
    });

    it('事件開關反映目前設定，切換會寫入該類事件', async () => {
        const r = await render();
        await openTab(r, '參數設定');
        const quoteSwitch = switchByLabel(r, '行情狀態');
        const dealSwitch = switchByLabel(r, '成交／委託');
        expect(quoteSwitch.props['aria-checked']).toBe(true);
        expect(dealSwitch.props['aria-checked']).toBe(false);

        await act(async () => {
            dealSwitch.props.onClick();
        });
        expect(m.setSettings).toHaveBeenCalledWith({ dealEnabled: true });
        r.unmount();
    });

    it('語速滑桿直接寫入設定；冷卻只在「一般報價」打開時出現', async () => {
        const r = await render();
        await openTab(r, '參數設定');
        let sliders = r.root.findAll((n) => n.type === 'input' && n.props.type === 'range');
        // 預設只念狀態詞：沒有冷卻滑桿
        expect(sliders).toHaveLength(1);
        await act(async () => {
            at(sliders, 0, '語速滑桿').props.onChange({ target: { value: '12' } });
        });
        expect(m.setSettings).toHaveBeenCalledWith({ rate: 12 });
        r.unmount();

        m.settings.quotePlainEnabled = true;
        const r2 = await render();
        await openTab(r2, '參數設定');
        sliders = r2.root.findAll((n) => n.type === 'input' && n.props.type === 'range');
        expect(sliders).toHaveLength(2);
        const cooldown = sliders.find((n) => n.props['aria-label'] === '冷卻');
        expect(cooldown).toBeDefined();
        await act(async () => {
            cooldown!.props.onChange({ target: { value: '7' } });
        });
        expect(m.setSettings).toHaveBeenCalledWith({ cooldownSec: 7 });
        r2.unmount();
    });

    it('一般報價是獨立選項、預設關；行情狀態關著時不能開', async () => {
        const r = await render();
        await openTab(r, '參數設定');
        const plain = switchByLabel(r, '一般報價');
        expect(plain.props['aria-checked']).toBe(false);
        expect(plain.props.disabled).toBeFalsy();
        await act(async () => {
            plain.props.onClick();
        });
        expect(m.setSettings).toHaveBeenCalledWith({ quotePlainEnabled: true });
        r.unmount();

        m.settings.quoteEnabled = false;
        const r2 = await render();
        await openTab(r2, '參數設定');
        expect(switchByLabel(r2, '一般報價').props.disabled).toBe(true);
        r2.unmount();
    });

    it('測試語音不受總開關影響（關閉時仍會發聲）', async () => {
        m.settings.enabled = false;
        const r = await render();
        await openTab(r, '參數設定');
        await act(async () => {
            buttonByText(r, '測試語音').props.onClick();
        });
        expect(m.urgent).toHaveBeenCalledTimes(1);
        expect(String(at(m.urgent.mock.calls, 0, '急件呼叫')[0])).toContain('語速');
        r.unmount();
    });

    it('音效開關放在播報面板，與設定頁共用同一個 store', async () => {
        const r = await render();
        await openTab(r, '參數設定');
        const body = textOf(r.toJSON());
        // 音效與播報是兩套機制：同一頁要能看出「音效關了，播報仍會念」
        expect(body).toContain('成交／警示音效');
        expect(body).toContain('音效已關');
        const sound = switchByLabel(r, '成交／警示音效');
        expect(sound.props['aria-checked']).toBe(false);
        await act(async () => {
            sound.props.onClick();
        });
        expect(m.setSound).toHaveBeenCalledWith(true);
        r.unmount();
    });

    it('診斷是選配：預設關，診斷頁只有「診斷記錄」開關，不載入計數', async () => {
        const r = await render();
        expect(textOf(r.toJSON())).toContain('播報商品');
        expect(textOf(r.toJSON())).not.toContain('冷卻擋');

        const diagTab = buttonByText(r, '診斷');
        expect(diagTab.props['aria-selected']).toBe(false);
        // 籤上不得出現計數（tick 數對使用者沒有意義）
        expect(textOf(diagTab.props.children)).toBe('診斷');
        await openTab(r, '診斷');
        const body = textOf(r.toJSON());
        expect(body).not.toContain('冷卻擋');
        expect(body).not.toContain('播報控制');
        expect(body).not.toContain('最近播報');
        expect(body).not.toContain('加入商品');
        const diagSwitch = switchByLabel(r, '診斷記錄');
        expect(diagSwitch.props['aria-checked']).toBe(false);
        await act(async () => {
            diagSwitch.props.onClick();
        });
        expect(m.setDiag).toHaveBeenCalledWith(true);
        r.unmount();
    });

    it('診斷打開時，診斷頁載入計數與 trace 工具（工具在計數之前）', async () => {
        m.diagOn = true;
        const r = await render();
        await act(async () => {
            buttonByText(r, '診斷').props.onClick();
        });
        // lazy 載入診斷頁
        await act(async () => {
            await import('./broadcast-diagnostics-pane');
        });
        const body = textOf(r.toJSON());
        expect(body).toContain('冷卻擋');
        expect(body.indexOf('診斷工具')).toBeGreaterThan(-1);
        expect(body.indexOf('診斷工具')).toBeLessThan(body.indexOf('TICK'));
        expect(body).toContain('已記錄');
        expect(body).toContain('一般報價');
        expect(body).not.toContain('播報控制');
        // 開關狀態用 Switch 表示；診斷工具的按鈕都是同一種樣式
        const diagSwitch = switchByLabel(r, '診斷記錄');
        expect(diagSwitch.props['aria-checked']).toBe(true);
        await act(async () => {
            diagSwitch.props.onClick();
        });
        expect(m.setDiag).toHaveBeenCalledWith(false);
        r.unmount();
    });

    it('診斷頁的「診斷（丟到 console）」按鈕會把快照丟出去（接線）', async () => {
        m.diagOn = true;
        const r = await render();
        await act(async () => {
            buttonByText(r, '診斷').props.onClick();
        });
        await act(async () => {
            await import('./broadcast-diagnostics-pane');
        });
        await act(async () => {
            buttonByText(r, '丟到 console').props.onClick();
        });
        // 只驗接線：按一下＝呼叫一次 dumpBroadcastDebug
        expect(m.dump).toHaveBeenCalledTimes(1);
        r.unmount();
    });

    it('偵測到發聲被瀏覽器擋下時，控制卡顯示「先點一下畫面」的提示（診斷關著也要有）', async () => {
        m.status = { speechBlocked: true, noQuote: [] };
        const r = await render();
        await openTab(r, '參數設定');
        expect(textOf(r.toJSON())).toContain('瀏覽器尚未允許語音');
        r.unmount();
    });

    it('已訂閱但沒有即時報價的商品會提示（診斷關著也要有）', async () => {
        m.status = { speechBlocked: false, noQuote: ['TXFR1'] };
        const r = await render();
        expect(textOf(r.toJSON())).toContain('TXFR1 已訂閱但沒有即時報價');
        r.unmount();
    });

    it('最近播報顯示時依遮金額開關處理、帳號不顯示', async () => {
        const original = m.log;
        m.log = [{ at: Date.now(), code: '', text: '損益 \u20615000\u2063，帳號 （已隱藏）' }];
        try {
            const r = await render();
            const body = textOf(r.toJSON());
            expect(body).toContain('損益 5000');
            expect(body).not.toMatch(/[\u2061-\u2063]/);
            r.unmount();
        } finally {
            m.log = original;
        }
    });

    it('多個語音時才顯示語音選擇（選項含自動挑選）', async () => {
        const r = await render();
        await openTab(r, '參數設定');
        const selects = r.root.findAll((n) => n.type === 'select');
        expect(selects).toHaveLength(1);
        // 自動挑選 + 2 個語音
        expect(r.root.findAll((n) => n.type === 'option')).toHaveLength(3);
        r.unmount();
    });
});