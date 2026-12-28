// @vitest-environment happy-dom
// ETF 折溢價排行面板：讀取中、四欄表格、點一列換商品、類型篩選、讀不到時的訊息；讀取間隔（15 秒）、資料日期、
// 成交值還沒到或讀不到時的狀態、股票目錄失敗後恢復、快照所有面板共用與收盤後停止、所有投信停更的提示、桌面版
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EtfPremData } from '../lib/etf-premium';
import type { ContractBase } from '../lib/types/contract';

const mocks = vi.hoisted(() => ({
    load: vi.fn(),
    catalog: vi.fn(),
    snapshots: vi.fn(),
    fetchJson: vi.fn(),
    native: false,
    quota: 'left' as 'left' | 'used' | 'unknown',
}));
vi.mock('../lib/etf-premium', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/etf-premium')>()),
    loadEtfPremium: mocks.load,
}));
vi.mock('../lib/public-metadata', () => ({ fetchPublicJson: mocks.fetchJson, isPublicMetadataUnavailable: () => false }));
vi.mock('../lib/stock-index', () => ({ loadStockCatalog: mocks.catalog }));
vi.mock('../ui', () => import('../ui/test-double'));
vi.mock('../lib/shioaji', () => ({ fetchSnapshots: mocks.snapshots }));
vi.mock('../lib/runtime', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    get isTauri() {
        return mocks.native;
    },
}));
// 空的快照要問流量：這裡直接用 mocks.quota 當答案，不打 API
vi.mock('../lib/quote-quota', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/quote-quota')>();
    return {
        ...real,
        confirmEmpty: async <T,>(answer: Promise<T>, isEmpty: (value: T) => boolean): Promise<T> => {
            const value = await answer;
            if (!isEmpty(value) || mocks.quota === 'left') return value;
            throw new real.EmptyAnswerError(mocks.quota);
        },
    };
});

import { resetEtfPremiumCache } from '../lib/etf-premium';
import { resetEtfQuotesCache } from '../lib/etf-premium-quotes';
import { EtfPremiumPanel } from './etf-premium';
import * as s from './etf-premium.css';

/** 台北時間 → epoch ms */
const tw = (at: string) => Date.parse(`${at}+08:00`);
const DATA: EtfPremData = {
    fetchedAt: tw('2026-12-24T10:12:30'),
    rows: [
        { code: '00909', name: null, price: 21.4, nav: 20.7, prem: 3.43, date: '2026-12-24', time: '10:12:15' },
        { code: '0050', name: '元大台灣50', price: 72.5, nav: 72.4, prem: 0.14, date: '2026-12-24', time: '10:12:15' },
        { code: '00679B', name: '元大美債20年', price: 28.1, nav: 28.3, prem: -1.2, date: '2026-12-24', time: '10:12:00' },
    ],
};
const CATALOG = [
    { code: '00909', name: '國泰數位支付服務', category: '', exchange: 'TSE', kind: 'ETF' },
    { code: '0050', name: '元大台灣50', category: '', exchange: 'TSE', kind: 'ETF' },
    { code: '00679B', name: '元大美債20年', category: '', exchange: 'OTC', kind: 'ETF' },
];
const SNAP = { code: '0050', datetime: '2026-12-24 10:12:00', close: 72.5, change_rate: 0.69, total_amount: 3e9 };
/** MIS 的原始 JSON（給真的 loadEtfPremium 解析） */
const MIS = { a1: [{ msgArray: [{ a: '0050', b: '元大台灣50', e: 72.5, f: 72.4, g: 0.14, h: 72.1, i: '20261224', j: '10:12:15' }] }] };

let renderers: ReactTestRenderer[] = [];
beforeEach(() => {
    mocks.catalog.mockResolvedValue(CATALOG);
    mocks.snapshots.mockResolvedValue([SNAP]);
});
afterEach(() => {
    act(() => renderers.forEach((r) => r.unmount()));
    renderers = [];
    localStorage.clear();
    vi.clearAllMocks();
    resetEtfPremiumCache();
    resetEtfQuotesCache();
    vi.useRealTimers();
    mocks.native = false;
    mocks.quota = 'left';
});

/** 讓讀取、目錄、快照的 promise 都跑完 */
async function settle() {
    for (let i = 0; i < 6; i++) await act(async () => {});
}

async function mount(onPick = vi.fn()) {
    await act(async () => {
        renderers.push(create(<EtfPremiumPanel onPick={onPick} />));
    });
    await settle();
    return onPick;
}

const renderer = () => renderers[0]!;
const text = () => JSON.stringify(renderer().toJSON());
const rows = () => renderer().root.findAll((n) => n.type === 'tr' && n.props.tabIndex === 0);
/** 按「篩選」選單裡的選項 */
const pickMenu = (label: string) =>
    act(() => renderer().root.find((n) => n.type === 'button' && n.props.role === 'menuitemradio' && n.children[0] === label).props.onClick());
const savePrefs = (prefs: object) => localStorage.setItem('sj-pro-etfprem-v1', JSON.stringify(prefs));

describe('ETF 折溢價排行面板', () => {
    it('依溢價排序，名稱用股票目錄；點一列或按 Enter 換商品', async () => {
        mocks.load.mockResolvedValue(DATA);
        const onPick = await mount();
        expect(rows().map((r) => r.props['data-code'])).toEqual(['00909', '0050', '00679B']);
        expect(text()).toContain('國泰數位支付服務');
        expect(text()).toContain('+3.43%');
        expect(text()).toContain('共 3 檔，折溢價高於 3% 的有 1 檔');
        // 今天的資料只寫時間
        expect(text()).toContain('更新 10:12');
        act(() => rows()[1]!.props.onClick());
        act(() => rows()[2]!.props.onKeyDown({ key: 'Enter' }));
        expect(onPick.mock.calls).toEqual([['0050'], ['00679B']]);
        expect(mocks.snapshots).toHaveBeenCalled();
    });

    it('類型篩選存起來，下次打開照用', async () => {
        mocks.load.mockResolvedValue(DATA);
        await mount();
        pickMenu('債券');
        expect(rows()).toHaveLength(1);
        expect(JSON.parse(localStorage.getItem('sj-pro-etfprem-v1')!)).toMatchObject({ kind: 'bond' });
        expect(renderer().root.findAll((n) => n.type === 'button' && n.props['aria-label'] === '篩選：債券')).toHaveLength(1);
    });

    it('四欄：代號帶類型、市價帶漲跌、折溢價帶淨值；淨值停更的寫出時間；高於 3% 才標', async () => {
        mocks.load.mockResolvedValue({
            ...DATA,
            rows: DATA.rows.map((r) => (r.code === '0050' ? { ...r, time: '10:05:30' } : r)),
        });
        mocks.snapshots.mockResolvedValue([SNAP, { ...SNAP, code: '00679B', close: 28.1, change_rate: -0.1, total_amount: 195_000 }]);
        await mount();
        expect(renderer().root.findAll((n) => n.type === 'th').map((n) => n.children[0])).toEqual(['ETF', '成交值(億)', '市價', '折溢價']);
        const words = (n: ReactTestInstance | string): string[] => (typeof n === 'string' ? [n] : n.children.flatMap(words));
        const row = (code: string) => rows().find((r) => r.props['data-code'] === code)!;
        const cells = (code: string) => row(code).findAll((n) => n.type === 'td').map((td) => words(td).join('|').replaceAll('\u00a0', ' '));
        // 成交值單位是億：30 億、19.5 萬、沒有快照
        expect(cells('0050')).toEqual(['元大台灣50|0050', '30.00', '72.50|+0.69%', '+0.14%|10:05 淨值 72.40']);
        expect(cells('00679B')).toEqual(['元大美債20年|00679B 債', '<0.01', '28.10|-0.10%', '-1.20%|淨值 28.30']);
        expect(cells('00909')).toEqual(['國泰數位支付服務|00909', '—', '21.40|—', '+3.43%|淨值 20.70']);
        const alerted = (code: string) => row(code).findAll((n) => n.type === 'span' && n.props.className === s.premAlert).length;
        expect(['00909', '0050', '00679B'].map(alerted)).toEqual([1, 0, 0]);
    });

    it('讀不到時顯示原因，不顯示空表格', async () => {
        mocks.load.mockRejectedValue(new Error('這個環境沒有證交所資料的轉送路徑'));
        await mount();
        expect(text()).toContain('這個環境沒有證交所資料的轉送路徑');
        expect(rows()).toHaveLength(0);
    });

    it('每 15 秒讀一次證交所：回應要 200ms 時，假時鐘走 60 秒讀 5 次', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(tw('2026-12-24T10:00:00'));
        // 這一項用真的 loadEtfPremium（面板的計時器加上共用快取），只把證交所的回應換成延遲 200ms 的假資料
        const actual = await vi.importActual<typeof import('../lib/etf-premium')>('../lib/etf-premium');
        mocks.load.mockImplementation(actual.loadEtfPremium);
        mocks.fetchJson.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(MIS), 200)));
        await mount();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(60_000);
        });
        expect(mocks.fetchJson).toHaveBeenCalledTimes(5);
    });

    it('資料不是今天的（開盤前、假日）：底下寫出日期', async () => {
        mocks.load.mockResolvedValue({
            fetchedAt: tw('2026-12-24T08:30:00'),
            rows: DATA.rows.map((r) => ({ ...r, date: '2026-12-23', time: '17:09:54' })),
        });
        await mount();
        expect(text()).toContain('更新 12/23 17:09');
    });

    it('存了成交值下限、成交值還沒到：顯示讀取中，不說沒有符合條件', async () => {
        savePrefs({ minAmount: 1e8 });
        mocks.load.mockResolvedValue(DATA);
        mocks.snapshots.mockReturnValue(new Promise(() => undefined));
        await mount();
        expect(text()).toContain('讀取成交值');
        expect(text()).not.toContain('沒有符合條件');
        expect(rows()).toHaveLength(0);
    });

    it('流量用完、快照回空的：寫出原因，不說沒有符合條件', async () => {
        savePrefs({ minAmount: 1e8 });
        mocks.load.mockResolvedValue(DATA);
        mocks.quota = 'used';
        mocks.snapshots.mockResolvedValue([]);
        await mount();
        expect(text()).toContain('今日 API 查詢流量已用完');
        expect(text()).not.toContain('沒有符合條件');
    });

    it('沒有設成交值下限時，成交值讀不到也寫出原因，清單照列', async () => {
        mocks.load.mockResolvedValue(DATA);
        mocks.snapshots.mockRejectedValue(new Error('503 Service Unavailable'));
        await mount();
        expect(text()).toContain('成交值暫時讀不到');
        expect(rows()).toHaveLength(3);
    });

    it('股票目錄先讀失敗（伺服器切換中）再成功：自己重試後名稱、成交值都恢復', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(tw('2026-12-24T10:12:30'));
        savePrefs({ minAmount: 1e8 });
        mocks.load.mockResolvedValue(DATA);
        mocks.catalog.mockReset();
        mocks.catalog.mockRejectedValueOnce(new Error('股票目錄載入期間伺服器已切換')).mockResolvedValue(CATALOG);
        await mount();
        expect(text()).toContain('股票目錄讀不到');
        expect(mocks.snapshots).not.toHaveBeenCalled();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(30_000);
        });
        await settle();
        expect(mocks.catalog).toHaveBeenCalledTimes(2);
        expect(mocks.snapshots).toHaveBeenCalled();
        expect(rows().map((r) => r.props['data-code'])).toEqual(['0050']);
        expect(text()).toContain('30.00');
        expect(text()).not.toContain('股票目錄讀不到');
    });

    it('快照所有面板共用一份：開三個面板盤中只讀一次、一分鐘後再一次；收盤後讀一次就停', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(tw('2026-12-24T10:00:00'));
        mocks.load.mockResolvedValue(DATA);
        mocks.snapshots.mockImplementation(async (contracts: ContractBase[]) => contracts.map((c) => ({ ...SNAP, code: c.code })));
        await mount();
        await mount();
        await mount();
        expect(mocks.snapshots).toHaveBeenCalledTimes(1);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(60_000);
        });
        expect(mocks.snapshots).toHaveBeenCalledTimes(2);

        // 收盤後才打開：讀一次（收盤價、全日成交值），之後不讀
        act(() => renderers.forEach((r) => r.unmount()));
        renderers = [];
        resetEtfQuotesCache();
        mocks.snapshots.mockClear();
        vi.setSystemTime(tw('2026-12-24T13:40:00'));
        await mount();
        await mount();
        expect(mocks.snapshots).toHaveBeenCalledTimes(1);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(10 * 60_000);
        });
        expect(mocks.snapshots).toHaveBeenCalledTimes(1);
    });

    it('盤中所有投信都停更：清單上方提示停在幾點', async () => {
        mocks.load.mockResolvedValue({
            fetchedAt: tw('2026-12-24T10:06:00'),
            rows: DATA.rows.map((r, i) => ({ ...r, time: i === 0 ? '10:02:10' : '09:58:00' })),
        });
        await mount();
        expect(text()).toContain('各投信的預估淨值 10:02 後都沒有更新');
    });

    it('剛好 3.00% 不算高於 3%', async () => {
        mocks.load.mockResolvedValue({
            ...DATA,
            rows: DATA.rows.map((r, i) => ({ ...r, prem: [3, 3.01, 1][i]! })),
        });
        await mount();
        expect(text()).toContain('共 3 檔，折溢價高於 3% 的有 1 檔');
    });

    it('桌面版：寫明暫不提供，不讀資料，也不當成錯誤', async () => {
        mocks.native = true;
        await mount();
        expect(text()).toContain('桌面版暫不提供 ETF 折溢價排行');
        expect(renderer().root.findAll((n) => n.props.role === 'alert')).toHaveLength(0);
        expect(mocks.load).not.toHaveBeenCalled();
        expect(mocks.catalog).not.toHaveBeenCalled();
        expect(mocks.snapshots).not.toHaveBeenCalled();
    });
});
