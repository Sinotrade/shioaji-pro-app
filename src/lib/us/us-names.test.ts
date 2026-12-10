// 美股名稱搜尋：英文名表格式、中英文命中、排序、不該查的輸入；中文名讀自 shioaji-data（sha256 快取、讀取失敗）
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import table from '../data/us-names.json';
import companies from '../company-data/__fixtures__/us-companies.json';
import etfs from '../company-data/__fixtures__/us-etfs.json';
import { BASE, createFakeHost, type FakeHost } from '../company-data/__fixtures__/server';
import { MANIFEST_TTL_MS, OFFLINE_RETRY_MS, createCompanyDataClient } from '../company-data/client';
import { createMemoryStore } from '../company-data/store';
import type { UsNameRecord } from '../company-data/types';
import { ensureUsNames, hasUsNameHit, searchUsNames, setUsNamesForTest, setUsNamesSourceForTest, subscribeUsNames, usNamesVersion } from './us-names';

// 測試用的 shioaji-data 2026.12.10.1804 真實資料子集（37 檔個股、11 檔 ETF）
const loadFixtureNames = () => setUsNamesForTest(companies as UsNameRecord[], etfs as UsNameRecord[]);

beforeEach(() => {
    setUsNamesSourceForTest(null);
    loadFixtureNames();
});
afterEach(() => setUsNamesSourceForTest(null));

describe('us-names.json', () => {
    const names = table.names as unknown as [string, string, number][];

    it('has well-formed unique rows with English names only', () => {
        expect(names.length).toBeGreaterThanOrEqual(500);
        const codes = names.map(([code]) => code);
        expect(new Set(codes).size).toBe(codes.length);
        for (const row of names) {
            expect(row).toHaveLength(3);
            const [code, en, indexCount] = row;
            expect(code).toMatch(/^[A-Z][A-Z0-9.-]{0,9}$/);
            expect(en.trim()).not.toBe('');
            expect(/[一-鿿]/.test(en)).toBe(false);
            // 0 是人工補的熱門 ETF 與 ADR（不在三個指數裡），排在成分股後面
            expect([0, 1, 2, 3]).toContain(indexCount);
        }
    });

    it('records where the names came from', () => {
        expect(table.schemaVersion).toBe(2);
        expect(table.fields).toEqual(['code', 'en', 'indexCount']);
        expect(table.sources.length).toBeGreaterThan(0);
    });
});

describe('searchUsNames', () => {
    it('finds a company by English name, case-insensitively', () => {
        expect(searchUsNames('apple')).toEqual(['AAPL']);
        expect(searchUsNames('APPLE')).toEqual(['AAPL']);
        expect(searchUsNames('  nvidia ')).toEqual(['NVDA']);
    });

    it('finds a company by its shioaji-data Chinese name or alias, treating 臺 and 台 as the same', () => {
        expect(searchUsNames('蘋果')).toEqual(['AAPL']);
        expect(searchUsNames('輝達')).toEqual(['NVDA']);
        expect(searchUsNames('美鋁')).toEqual(['AA']);
        expect(searchUsNames('美國鋁業')).toEqual(['AA']);
        expect(searchUsNames('台積電')).toEqual(['TSM']);
        expect(searchUsNames('臺積電')).toEqual(['TSM']);
        expect(searchUsNames('台灣積體電路')).toEqual(['TSM']);
        expect(searchUsNames('臉書')).toEqual(['META']);
        expect(searchUsNames('強鹿')).toEqual(['DE']);
        expect(searchUsNames('約翰迪爾')).toEqual(['DE']);
    });

    it('lists every class of a company that shares a name, index members first', () => {
        expect(searchUsNames('谷歌')).toEqual(['GOOG', 'GOOGL']);
        expect(searchUsNames('波克夏')).toEqual(['BRK.B', 'BRK.A']);
        expect(searchUsNames('福斯')).toEqual(['FOX', 'FOXA', 'FLS']);
    });

    it('matches a full name or alias of any length, but a Chinese prefix only from 3 characters', () => {
        // 兩字完整名稱、別名都找得到
        for (const [query, code] of [['蘋果', 'AAPL'], ['美鋁', 'AA'], ['美航', 'AAL'], ['美銀', 'BAC'], ['運通', 'AXP'], ['微軟', 'MSFT'], ['阿里', 'BABA'], ['小摩', 'JPM']] as const) {
            expect(searchUsNames(query), query).toEqual([code]);
        }
        // 兩字前綴不算：美國鋁業、美國航空、美國銀行、美國客戶滿意度ETF 都以「美國」開頭
        for (const query of ['美國', '台積', '摩根', '洛克', '超']) expect(searchUsNames(query, 10), query).toEqual([]);
        // 三個字以上的前綴可以
        expect(searchUsNames('美國銀')).toEqual(['BAC']);
        expect(searchUsNames('美國運')).toEqual(['AXP']);
        expect(searchUsNames('洛克威')).toEqual(['ROK']);
        expect(searchUsNames('阿里巴')).toEqual(['BABA']);
    });

    it('does not let generic Taiwan search words pull in US rows', () => {
        // 這些詞台股、期貨、ETF 名稱也有；美股資料裡的名稱只是以它們開頭或包含它們
        for (const query of ['科技', '半導體', '銀行', '金融', '公司', '集團', '能源', '醫療', '電子', '國際', '美國', '第一', '聯合', '標普', '人工智慧', '電動車', '鴻海', '聯發科', '國泰金']) {
            expect(searchUsNames(query, 10), query).toEqual([]);
        }
    });

    it('can reach every fixture row by each of its Chinese names', () => {
        for (const record of [...companies, ...etfs] as UsNameRecord[]) {
            for (const name of [record.name_zh, ...record.aliases]) {
                if (!name) continue;
                expect(searchUsNames(name, 50), `${record.code} ${name}`).toContain(record.code);
            }
        }
    });

    it('ignores spaces, punctuation and a trailing 公司 or 集團 in a Chinese query', () => {
        for (const query of ['蘋果公司', '蘋 果', '蘋果，', ' 蘋果 ']) expect(searchUsNames(query), query).toEqual(['AAPL']);
        expect(searchUsNames('阿里巴巴集團')).toEqual(['BABA']);
        expect(searchUsNames('冬海集團')).toEqual(['SE']);
        expect(searchUsNames('集團')).toEqual([]);
    });

    it('finds ETFs by their Chinese name or alias', () => {
        expect(searchUsNames('美國客戶滿意度ETF')).toEqual(['ACSI']);
        expect(searchUsNames('美國客戶')).toEqual(['ACSI']);
        expect(searchUsNames('白銀正2ETF')).toEqual(['AGQ']);
        expect(searchUsNames('白銀正2')).toEqual(['AGQ']);
        expect(searchUsNames('貝萊德比特幣')).toEqual(['IBIT']);
        expect(searchUsNames('iShares比特幣')).toEqual(['IBIT']);
        expect(searchUsNames('ishares比特幣信託etf')).toEqual(['IBIT']);
        expect(searchUsNames('SPDR標普500')).toEqual(['SPY']);
    });

    it('ranks an exact name ahead of a longer name that starts with it, and stocks ahead of ETFs', () => {
        // 日月光：ASX 的別名完全相同；日月光投控ADR 也以它開頭，但同一檔只列一次
        expect(searchUsNames('日月光')).toEqual(['ASX']);
        expect(searchUsNames('美國客', 10)).toEqual(['ACSI']);
        expect(searchUsNames('超微')).toEqual(['AMD']);
    });

    it('uses English brand names from shioaji-data in English search', () => {
        expect(searchUsNames('ebay')).toEqual(['EBAY']);
        expect(searchUsNames('bofa')).toEqual(['BAC']);
        expect(searchUsNames('facebook')).toEqual(['META']);
        // Sea Group 去掉後綴是 SEA：完整名稱相同的 SE 排在開頭相同的 Seagate 前
        expect(searchUsNames('sea group')).toEqual(['SE', 'STX']);
    });

    it('finds no Chinese names before shioaji-data is loaded, while English still works', () => {
        setUsNamesSourceForTest(null);
        expect(searchUsNames('蘋果')).toEqual([]);
        expect(searchUsNames('apple')).toEqual(['AAPL']);
        expect(hasUsNameHit('蘋果')).toBe(false);
    });

    it('matches any word of the name and ignores accents and punctuation', () => {
        expect(searchUsNames('disney')).toEqual(['DIS']);
        expect(searchUsNames('estee')).toEqual(['EL']);
        expect(searchUsNames('coca cola')).toContain('KO');
        expect(searchUsNames('berkshire')).toEqual(['BRK.B', 'BRK.A']);
    });

    it('ranks name-prefix before word-prefix, then by how many indexes hold the stock, then by name length', () => {
        // 名稱開頭是 Micro：MU、MCHP 三個指數都有（Micron 名稱較短在前），MSFT 兩個，MSTR 一個；
        // Advanced Micro Devices、United Microelectronics 只是單字開頭，排後面；同級裡成分股（AMD）先於人工補的 ADR（UMC）
        expect(searchUsNames('micro', 10)).toEqual(['MU', 'MCHP', 'MSFT', 'MSTR', 'AMD', 'UMC']);
    });

    it('filters with accept before cutting to the limit', () => {
        const without = new Set(['MU', 'MCHP', 'MSFT', 'MSTR']);
        expect(searchUsNames('micro', 1, code => !without.has(code))).toEqual(['AMD']);
        expect(searchUsNames('micro', 2, code => code !== 'MU')).toEqual(['MCHP', 'MSFT']);
    });

    it('finds names typed without the apostrophe, dot, hyphen or space', () => {
        const expected: Record<string, string> = {
            mcdonalds: 'MCD', lowes: 'LOW', moodys: 'MCO', oreilly: 'ORLY', dominos: 'DPZ', caseys: 'CASY',
            tmobile: 'TMUS', spglobal: 'SPGI', jbhunt: 'JBHT', 'mt bank': 'MTB', "lowe's": 'LOW', 't-mobile': 'TMUS',
        };
        for (const [query, code] of Object.entries(expected)) expect(searchUsNames(query), query).toEqual([code]);
    });

    it('ignores a trailing company suffix on either side', () => {
        for (const query of ['microsoft corp', 'Microsoft Corporation', 'tesla, inc.', 'Apple Inc', 'NVIDIA Corp', 'Netflix Inc', 'meta platforms inc', 'booking holdings']) {
            expect(searchUsNames(query, 1), query).toHaveLength(1);
        }
        expect(searchUsNames('microsoft corp')).toEqual(['MSFT']);
        expect(searchUsNames('netflix inc')).toEqual(['NFLX']);
    });

    it('matches names with spaces and ampersands', () => {
        expect(searchUsNames('johnson & johnson')).toEqual(['JNJ']);
        expect(searchUsNames('berkshire hathaway')).toEqual(['BRK.B', 'BRK.A']);
        expect(searchUsNames('coca cola')).toContain('KO');
    });

    it('respects the limit', () => {
        expect(searchUsNames('micro', 2)).toHaveLength(2);
    });

    it('does not search one-character, numeric or company-suffix input', () => {
        expect(searchUsNames('a')).toEqual([]);
        expect(searchUsNames('蘋')).toEqual([]);
        expect(searchUsNames('2330')).toEqual([]);
        expect(searchUsNames('inc')).toEqual([]);
        expect(searchUsNames('corporation')).toEqual([]);
        expect(searchUsNames('holdings')).toEqual([]);
        expect(searchUsNames('the')).toEqual([]);
        expect(searchUsNames('')).toEqual([]);
        expect(searchUsNames('   ')).toEqual([]);
    });

    it('returns nothing for names it does not know', () => {
        expect(searchUsNames('zzzzqqq')).toEqual([]);
        expect(searchUsNames('不存在的公司')).toEqual([]);
    });
});

describe('popular ETFs and ADRs', () => {
    it('finds ETFs by issuer or theme words', () => {
        expect(searchUsNames('vanguard s&p')).toEqual(['VOO']);
        expect(searchUsNames('semiconductor bull')).toEqual(['SOXL']);
        expect(searchUsNames('bitcoin')).toEqual(['IBIT']);
        expect(searchUsNames('ishares', 10)).toEqual(expect.arrayContaining(['IVV', 'SOXX', 'TLT', 'IBIT']));
    });

    it('finds ADRs by their Chinese names', () => {
        expect(searchUsNames('阿里巴巴')).toEqual(['BABA']);
        expect(searchUsNames('聯電')).toEqual(['UMC']);
        expect(searchUsNames('日月光投控')).toEqual(['ASX']);
        expect(searchUsNames('中華電信')).toEqual(['CHT']);
        expect(searchUsNames('蔚來')).toEqual(['NIO']);
        expect(searchUsNames('南茂')).toEqual(['IMOS']);
        expect(searchUsNames('alibaba')).toEqual(['BABA']);
    });

    it('ranks index members ahead of hand-picked ETFs in the same tier', () => {
        // Semiconductor 開頭：成分股（無）→ 單字開頭的成分股 → ETF；成分股的 indexCount 較高
        const hits = searchUsNames('semiconductor', 10);
        expect(hits.slice(0, 2)).not.toContain('SOXL');
        expect(hits).toContain('SOXX');
    });
});

describe('hasUsNameHit', () => {
    it('tells whether a query is worth loading the US catalog for', () => {
        expect(hasUsNameHit('蘋果')).toBe(true);
        expect(hasUsNameHit('apple')).toBe(true);
        expect(hasUsNameHit('2330')).toBe(false);
        expect(hasUsNameHit('鴻海')).toBe(false);
    });
});

describe('loading Chinese names from shioaji-data', () => {
    let host: FakeHost;
    let clock: number;
    const fileRequests = () => host.requests.filter(url => url.includes('/us/'));
    const useHost = () => {
        const store = createMemoryStore();
        const client = createCompanyDataClient({ baseUrl: BASE, fetch: host.fetch, store, now: () => clock });
        setUsNamesSourceForTest(client, () => clock);
        return { client, store };
    };

    beforeEach(() => {
        host = createFakeHost();
        clock = 1_000_000;
    });

    it('reads us/company_info and us/etf_info from the manifest paths and notifies subscribers', async () => {
        useHost();
        let notified = 0;
        const off = subscribeUsNames(() => { notified += 1; });
        const before = usNamesVersion();
        expect(searchUsNames('蘋果')).toEqual([]);
        await ensureUsNames();
        off();
        expect(searchUsNames('蘋果')).toEqual(['AAPL']);
        expect(searchUsNames('美鋁')).toEqual(['AA']);
        expect(searchUsNames('白銀正2')).toEqual(['AGQ']);
        expect(usNamesVersion()).toBe(before + 1);
        expect(notified).toBe(1);
        expect(fileRequests()).toEqual([
            `${BASE}v1/us/companies/info.json?v=${host.manifest.files['us/company_info']!.sha256}`,
            `${BASE}v1/us/etfs/info.json?v=${host.manifest.files['us/etf_info']!.sha256}`,
        ]);
    });

    it('reuses the loaded names while the sha256 is unchanged, and reloads when it changes', async () => {
        const { store } = useHost();
        await ensureUsNames();
        const version = usNamesVersion();
        // TTL 內不再檢查
        await ensureUsNames();
        expect(host.requests.filter(url => url.includes('manifest.json'))).toHaveLength(1);
        // TTL 過後重查 manifest：sha256 沒變，不重新下載、不重建索引
        clock += MANIFEST_TTL_MS + 1;
        await ensureUsNames();
        expect(host.requests.filter(url => url.includes('manifest.json'))).toHaveLength(2);
        expect(fileRequests()).toHaveLength(2);
        expect(usNamesVersion()).toBe(version);
        // 新的 App 啟動（同一份持久快取）也不重新下載
        setUsNamesSourceForTest(createCompanyDataClient({ baseUrl: BASE, fetch: host.fetch, store, now: () => clock }), () => clock);
        await ensureUsNames();
        expect(fileRequests()).toHaveLength(2);
        expect(searchUsNames('蘋果')).toEqual(['AAPL']);
        // 資料改版：sha256 變了才重新下載並重建
        const updated = (companies as UsNameRecord[]).map(row => (row.code === 'AAPL' ? { ...row, aliases: ['蘋果電腦'] } : row));
        host.setFile('v1/us/companies/info.json', JSON.stringify(updated), true);
        clock += MANIFEST_TTL_MS + 1;
        const beforeUpdate = usNamesVersion();
        await ensureUsNames();
        expect(fileRequests()).toHaveLength(3);
        expect(usNamesVersion()).toBe(beforeUpdate + 1);
        expect(searchUsNames('蘋果電腦')).toEqual(['AAPL']);
    });

    it('falls back to code and English search without throwing when shioaji-data cannot be fetched', async () => {
        useHost();
        host.offline = true;
        await expect(ensureUsNames()).resolves.toBeUndefined();
        expect(searchUsNames('蘋果')).toEqual([]);
        expect(hasUsNameHit('蘋果')).toBe(false);
        expect(searchUsNames('apple')).toEqual(['AAPL']);
        // 失敗後 OFFLINE_RETRY_MS 內不再打網路，之後恢復就讀得到
        const before = host.requests.length;
        await ensureUsNames();
        expect(host.requests.length).toBe(before);
        host.offline = false;
        clock += OFFLINE_RETRY_MS + 1;
        await ensureUsNames();
        expect(searchUsNames('蘋果')).toEqual(['AAPL']);
    });

    it('keeps the names it has when a later check fails', async () => {
        useHost();
        await ensureUsNames();
        host.offline = true;
        clock += MANIFEST_TTL_MS + 1;
        await ensureUsNames();
        expect(searchUsNames('蘋果')).toEqual(['AAPL']);
    });

    it('still uses one file when the other is missing from the manifest', async () => {
        delete host.manifest.files['us/etf_info'];
        host.publish();
        useHost();
        await ensureUsNames();
        expect(searchUsNames('蘋果')).toEqual(['AAPL']);
        expect(searchUsNames('白銀正2')).toEqual([]);
        // 資料集不在 manifest 是永久性的：照 TTL 再查，不是每 60 秒重試
        const requests = host.requests.length;
        clock += OFFLINE_RETRY_MS + 1;
        await ensureUsNames();
        expect(host.requests.length).toBe(requests);
    });
});
