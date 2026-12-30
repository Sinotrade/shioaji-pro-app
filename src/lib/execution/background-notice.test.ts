// execution://notice → notification: the engine's note (`handledByUser`) is
// an internal code and never the body (QA 10/14: 平倉 showed 「handledByUser」).
import { expect, it, vi } from 'vitest';

const m = vi.hoisted(() => {
    const g = globalThis as Record<string, unknown>;
    g.window ??= { addEventListener: () => undefined, removeEventListener: () => undefined };
    g.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
    const handlers: Record<string, (e: { payload: unknown }) => void> = {};
    return {
        handlers,
        notify: vi.fn(),
        exitNotify: vi.fn(),
        unconfirmedNotify: vi.fn(),
        listen: async (name: string, fn: (e: { payload: unknown }) => void) => { handlers[name] = fn; return () => undefined; },
    };
});
vi.mock('../trade', () => ({ notify: m.notify }));
vi.mock('../system-notification', () => ({ sendExitProblemSystemNotification: m.exitNotify, sendUnconfirmedExitSystemNotification: m.unconfirmedNotify }));
vi.mock('../main-window-commands', () => ({ isMainWindow: () => true }));
vi.mock('@tauri-apps/api/event', () => ({ listen: m.listen }));
const bg = await import('./background');

const bracket = (id: string) => ({ id, kind: 'bracket', status: 'running', version: 1,
    binding: { env: 'simulation', serverId: 's', account: { accountType: 'F', brokerId: 'B', accountId: '1' },
        contract: { market: 'futures', quoteCode: 'TXFR1', orderCode: 'TXFJ6', securityType: 'FUT' } },
    levels: [{ id: 't0', phase: 'holding', exit: { type: 'oco' }, orders: [], entry: { type: 'external', orderId: 'x' } }], issues: [] });
const handledNotes = () => m.notify.mock.calls.map(c => c[0]).filter(n => n.title === '括號單已改由你自行處理');

/** Starts the main-window listener once (each test may run alone). */
async function started() {
    if (m.handlers['execution://notice']) return;
    bg.__setBackgroundInvokeForTest((async (cmd: string) => {
        if (cmd === 'execution_programs') return { revision: 1, programs: ['bkt-1', 'bkt-2'].map(bracket) };
        if (cmd === 'execution_status') return null;
        return { accepted: true, notices: [], revision: 2 };
    }) as never, { desktop: true });
    bg.startBackgroundExecution();
    await vi.waitFor(() => expect(bg.getBackgroundPrograms().length).toBe(2));
    await vi.waitFor(() => expect(m.handlers['execution://notice']).toBeTruthy());
}

it('平倉 ends a protection: the notice says why, never 「handledByUser」', async () => {
    await started();
    const fire = (programId: string, detail: string) =>
        m.handlers['execution://notice']!({ payload: [{ code: 'handled', programId, levelId: 't0', detail }] });

    await bg.markBackgroundHandled('bkt-1', 't0', { account: { accountType: 'F', brokerId: 'B', accountId: '1' }, codes: ['TXFR1'] });
    fire('bkt-1', 'handledByUser');
    expect(handledNotes().at(-1)).toEqual({ kind: 'info', title: '括號單已改由你自行處理', body: '平倉前先結束這筆的停損停利' });

    // 「我已自行處理」 (no scope): a Chinese explanation
    await bg.markBackgroundHandled('bkt-2', 't0');
    fire('bkt-2', 'handledByUser');
    expect(handledNotes().at(-1)).toEqual({ kind: 'info', title: '括號單已改由你自行處理', body: '不再追蹤這筆的停損停利；不會送出或刪除任何委託' });

    // the flatten mark is used once
    fire('bkt-1', 'handledByUser');
    expect(handledNotes().at(-1).body).toBe('不再追蹤這筆的停損停利；不會送出或刪除任何委託');
    expect(handledNotes()).toHaveLength(3);
    for (const [n] of m.notify.mock.calls) expect(JSON.stringify(n)).not.toContain('handledByUser');
});

it('#479 a reduced send (sentLess) tells the user what went out, quantities masked like the main window', async () => {
    const { plainText } = await import('../privacy');
    await started();
    const shown = '可賣出現股僅 2 張（含其他未成交的同向平倉單後），以 2 張送出，其餘 1 張未保護；另有 500 股零股未賣出，請自行處理';
    m.handlers['execution://notice']!({ payload: [{ code: 'sentLess', programId: 'chart:g1', levelId: 'S', detail: `背景執行：${shown}` }] });
    const n = m.notify.mock.calls.map(c => c[0]).find(x => x.title === '背景觸價單已減量送出：可賣出現股不足');
    expect(n).toBeTruthy();
    expect(n.kind).toBe('warn'); // a partial protection, not a failure
    expect(plainText(n.body)).toBe(shown); // 「背景執行：」 dropped: the title says it
    // every quantity (lots and the odd shares) is privacy-marked
    expect(n.body.match(/\u2061/g)).toHaveLength(4);
    // no detail (never expected from the engine): the title alone
    m.handlers['execution://notice']!({ payload: [{ code: 'sentLess', programId: 'chart:g1', levelId: 'S', detail: '' }] });
    expect(m.notify.mock.calls.at(-1)![0]).toEqual({ kind: 'warn', title: '背景觸價單已減量送出：可賣出現股不足', body: '' });
});

it('#571 a timed flatten that still waits is a warning', async () => {
    await started();
    m.handlers['execution://notice']!({ payload: [{ code: 'flatten.waiting', detail: '背景執行：TXFJ6 還沒開始' }] });
    expect(m.notify.mock.calls.at(-1)![0]).toEqual({ kind: 'warn', title: '收盤前平倉還沒開始', body: 'TXFJ6 還沒開始' });
});

it('#569 incomplete timed flatten warns and keeps the explanation', async () => {
    await started();
    const detail = 'TXFJ6 未平倉，剩餘部位沒有停損停利';
    m.handlers['execution://notice']!({ payload: [{ code: 'flatten.failed', detail }] });
    expect(m.notify.mock.calls.at(-1)![0]).toMatchObject({ kind: 'warn', body: detail });
});

it.each(['flatten.done', 'flatten.failed'])('#569 protects quantities in %s', async code => {
    await started();
    m.handlers['execution://notice']!({ payload: [{ code, detail: '送出平倉 TXFJ6 賣 2 口、2330 賣 3 張；未滿一張的 40 單位未平倉' }] });
    expect(m.notify.mock.calls.at(-1)![0].body.match(/\u2061/g)).toHaveLength(3);
});

it('the engine\'s English details are never shown', async () => {
    await started();
    const body = (code: string, detail: string, programId = 'x') => {
        m.handlers['execution://notice']!({ payload: [{ code, programId, levelId: 't0', detail }] });
        return m.notify.mock.calls.at(-1)![0].body as string;
    };
    expect(body('fired', 'entry @38528')).toBe('觸價 @38,528');
    expect(body('fired', 'entry @38528', 'bkt-1')).toBe('TXFJ6 觸價 @38,528');
    expect(body('fired', 'stop @101.55', 'bkt-1')).toBe('TXFJ6 停損 @101.55');
    expect(body('fired', 'take x2 after the other exit ended', 'bkt-1')).toBe('TXFJ6 停利：另一邊的出場結束後送出');
    expect(body('needsConfirm', 'entry restart @38528', 'bkt-1')).toBe('TXFJ6 觸價 @38,528：App 關閉或重新載入期間已穿價');
    expect(body('needsConfirm', 'stop disconnect @38528')).toBe('停損 @38,528：行情中斷期間已穿價');
    expect(body('needsConfirm', 'stop unknownNotSent @38528')).toBe('停損 @38,528：前一次送出結果不明，委託清單找不到');
    expect(body('needsConfirm', 'stop unknownNotSent', 'bkt-1')).toMatch(/^TXFR1 這筆出場單可能沒有送出.*委託清單找不到這筆/);
    expect(body('needsConfirm', 'stop someFutureReason @38528')).toBe('停損 @38,528');
    expect(body('expired', 'timeMissed')).toBe('');
    expect(body('protectionLapsed', '2 held, not protected in the new session')).toBe('');
    expect(body('protectedAgain', '2 → rearm:bkt-1')).toBe('');
    const maybe = '若是停損停利，部位可能沒有保護，請立刻核對委託與持倉';
    expect(body('notSent', 'notSent', '')).toBe(maybe);
    expect(body('unknown', 'unknown', '')).toBe(maybe);
    // the App's, the broker's and the server's own reason stays
    expect(body('notSent', '保證金不足', '')).toBe(`保證金不足；${maybe}`);
    expect(body('notSent', 'connection refused', '')).toBe(`connection refused；${maybe}`);
});

it('a bracket exit with an unknown result says the position may have no protection, also when the order is not found', async () => {
    await started();
    const fire = (code: string, detail: string) => {
        m.handlers['execution://notice']!({ payload: [{ code, programId: 'bkt-1', levelId: 't0', detail }] });
        return m.notify.mock.lastCall![0];
    };
    m.exitNotify.mockClear();
    const n = fire('unknown', '背景執行：送出結果不明，請到委託查詢確認（HTTP 500）');
    expect(n).toMatchObject({ kind: 'err', title: '背景括號單出場送出結果不明（不會自動重送）' });
    expect(n.body).toContain('TXFR1 這筆出場單可能沒有送出，部位可能沒有保護，請立刻核對委託');
    expect(m.exitNotify).toHaveBeenLastCalledWith('TXFR1', '出場單', 'unknown');
    // it went out: never 「未自動送單」
    const later = fire('needsConfirm', 'stop unknownNotSent');
    expect(later).toMatchObject({ kind: 'err', title: '背景括號單出場送出結果不明（不會自動重送）' });
    expect(later.body).toContain('請到「委託待確認」處理');
    expect(m.exitNotify).toHaveBeenCalledTimes(1); // the system says it once
    expect(fire('notSent', '背景執行：券商拒單（x）').body).toBe('TXFR1 部位可能沒有保護，請立刻處理（券商拒單（x））');
    expect(m.exitNotify).toHaveBeenLastCalledWith('TXFR1', '出場單', 'not-sent');
});

it('an exit whose report has an unknown code: told at once and once more, on the system too', async () => {
    await started();
    const fire = (code: string, detail: string, programId = 'bkt-1') => {
        m.handlers['execution://notice']!({ payload: [{ code, programId, levelId: 't0', detail }] });
        return m.notify.mock.lastCall![0];
    };
    m.exitNotify.mockClear(); m.unconfirmedNotify.mockClear();
    const risk = 'TXFR1：可能沒送出，部位可能沒有保護。請先到委託分頁核對，不要重送。';
    expect(fire('unconfirmed', '委託處理中')).toEqual({ kind: 'err', title: '停損停利單結果不明',
        body: `${risk}\n券商回覆：委託處理中。正在查詢，仍不明會再通知。` });
    const again = { title: '停損停利單仍無法確認', body: 'TXFR1：部位可能沒有保護。請立刻到委託分頁和持倉分頁核對，不要重送。之後不會再通知。' };
    expect(fire('stillUnconfirmed', '')).toEqual({ kind: 'err', ...again });
    // the system one has the same text without the broker's words
    expect(m.unconfirmedNotify.mock.calls).toEqual([
        [{ title: '停損停利單結果不明', body: `${risk}\n正在查詢，仍不明會再通知。` }], [again]]);
    expect(m.exitNotify).not.toHaveBeenCalled();
    // no program known: still told, without a product
    expect(fire('unconfirmed', '', '')).toEqual({ kind: 'err', title: '條件單結果不明',
        body: '可能沒送出。若是停損停利，部位可能沒有保護。請先到委託分頁核對，不要重送。\n正在查詢，仍不明會再通知。' });
    expect(m.unconfirmedNotify).toHaveBeenCalledTimes(2);
});

it.each([['price', '觸價單'], ['time', '條件單']])('an entry (%s) with an unknown code says nothing about protection', async (type, what) => {
    await started();
    const id = `trg-${type}`;
    const entry = { ...bracket(id), kind: 'trigger', opens: true, levels: [{ id: 't0', phase: 'firing', exit: null, orders: [], entry: { type } }] };
    bg.__setBackgroundInvokeForTest((async (cmd: string) => cmd === 'execution_programs' ? { revision: id, programs: [entry] } : null) as never, { desktop: true });
    m.unconfirmedNotify.mockClear(); m.notify.mockClear();
    m.handlers['execution://notice']!({ payload: [{ code: 'unconfirmed', programId: id, levelId: 't0', detail: '委託處理中' }] });
    // the 待確認 list cannot be read here (no App) and says so on its own
    const shown = () => m.notify.mock.calls.map(c => c[0]).filter(n => n.title.includes('結果不明'));
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    expect(shown()[0]).toEqual({ kind: 'err', title: `${what}結果不明`,
        body: 'TXFR1：委託可能已成立。請先到委託分頁核對，不要重送。\n券商回覆：委託處理中。正在查詢，仍不明會再通知。' });
    expect(m.unconfirmedNotify).not.toHaveBeenCalled();
});

it.each(['flatten', 'trigger'])('a close (%s) with an unknown code says the position may still be open', async kind => {
    await started();
    const id = `close-${kind}`;
    const close = { ...bracket(id), kind, levels: [{ id: 't0', phase: 'firing', exit: null, orders: [], entry: { type: 'time' } }] };
    bg.__setBackgroundInvokeForTest((async (cmd: string) => cmd === 'execution_programs' ? { revision: id, programs: [close] } : null) as never, { desktop: true });
    m.unconfirmedNotify.mockClear(); m.notify.mockClear();
    const fire = (code: string) => m.handlers['execution://notice']!({ payload: [{ code, programId: id, levelId: 't0', detail: '' }] });
    const first = { title: '平倉單結果不明', body: 'TXFR1：可能沒送出，部位可能還沒平倉。請先到委託分頁核對，不要重送。\n正在查詢，仍不明會再通知。' };
    const again = { title: '平倉單仍無法確認', body: 'TXFR1：部位可能還沒平倉。請立刻到委託分頁和持倉分頁核對，不要重送。之後不會再通知。' };
    fire('unconfirmed');
    await vi.waitFor(() => expect(m.unconfirmedNotify).toHaveBeenCalledTimes(1));
    fire('stillUnconfirmed');
    await vi.waitFor(() => expect(m.unconfirmedNotify.mock.calls).toEqual([[first], [again]]));
    const shown = m.notify.mock.calls.map(c => c[0]).filter(n => n.title.startsWith('平倉單'));
    expect(shown).toEqual([{ kind: 'err', ...first }, { kind: 'err', ...again }]);
});

it('a notice of a program not in the list yet: the list is read again, else a neutral warning', async () => {
    await started();
    let list = [bracket('bkt-1')];
    bg.__setBackgroundInvokeForTest((async (cmd: string) => cmd === 'execution_programs' ? { revision: list.length, programs: list } : null) as never, { desktop: true });
    const fire = (programId: string) => m.handlers['execution://notice']!({ payload: [{ code: 'unknown', programId, levelId: 't0', detail: '背景執行：送出結果不明' }] });
    const shown = () => m.notify.mock.calls.map(c => c[0]).filter(n => n.title.includes('送出結果不明'));
    list = [...list, bracket('bkt-new')];
    m.notify.mockClear();
    fire('bkt-new');
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    expect(shown()[0].body).toContain('這筆出場單可能沒有送出');
    fire('gone');
    await vi.waitFor(() => expect(shown()).toHaveLength(2));
    expect(shown()[1].body).toBe('背景執行：送出結果不明；若是停損停利，部位可能沒有保護，請立刻核對委託與持倉');
});
