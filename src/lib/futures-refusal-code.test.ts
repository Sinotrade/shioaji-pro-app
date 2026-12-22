// 期貨 New 回報的代碼：正式環境只有 99 開頭（VPN 是 "99"）確定是拒單。其他代碼
// 不認得，委託可能還在；模擬環境的拒單代碼不是 99 開頭，帶原因就是拒單。
import { beforeEach, describe, expect, it } from 'vitest';
import { projectOrderReport } from './order-projection';
import { mayBeWorking } from './order-refusal';
import { normalizeOrderEvent, orderFailureTitle, type OrderEventReport } from './order-report';
import { reportBody } from './portfolio-projection';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from './server-info-store';
import { getApiBase } from './runtime';
import type { ServerInfo } from './shioaji';
import fixture from './fixtures/native-simulation-event-id-1.7.6.json';

type Wire = { event_id: string; operation: { op_type: string; op_code: string; op_msg: string } };
const report = (op_code: string, op_msg: string): OrderEventReport => {
    const e = structuredClone((fixture as unknown as { events: { state: string; data: Record<string, Wire> }[] }).events
        .find(x => x.data[x.state]?.event_id === 'v1:FO:FSTREAM:RESET1:9')!);
    Object.assign(e.data[e.state]!.operation, { op_code, op_msg });
    return normalizeOrderEvent(e)!;
};
const row = (r: OrderEventReport) => {
    const { broker_id, account_id } = (reportBody(r) as { order: { account: { broker_id: string; account_id: string } } }).order.account;
    return projectOrderReport([], r, [{ account_type: 'F', broker_id, account_id, signed: true, username: '', person_id: '' }], 'TMFL6')![0]!;
};
const mode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as ServerInfo);
beforeEach(() => forgetServerInfo(getApiBase()));

describe('正式環境', () => {
    beforeEach(() => mode(false));
    it.each([['9921', '保證金不足'], ['99', '預約委託失敗'], ['9999', '']])('%s 是拒單', (code, msg) => {
        expect(row(report(code, msg)).status.status).toBe('Failed');
        expect(orderFailureTitle(report(code, msg) as never)).toBe('委託失敗');
    });
    it.each([['1234', '沒見過的文字'], ['8', ''], ['8014', '預約']])('%s 不認得：未確認，仍算可能在場上', (code, msg) => {
        const t = row(report(code, msg));
        expect(t.status.status).toBe('Inactive');
        expect(mayBeWorking(t)).toBe(true);
        expect(orderFailureTitle(report(code, msg) as never)).toBe('委託結果未確認');
    });
});

it('模擬環境：其他代碼帶原因是拒單，沒有原因或 0000／8014 不是', () => {
    mode(true);
    expect(row(report('1234', '保證金不足')).status.status).toBe('Failed');
    expect(row(report('1234', '')).status.status).toBe('Inactive');
    for (const code of ['0000', '8014']) expect(row(report(code, '已收')).status.status).toBe('Inactive');
});

it('還不知道是哪個環境時，照正式環境', () => {
    expect(row(report('1234', '保證金不足')).status.status).toBe('Inactive');
    expect(row(report('9921', '保證金不足')).status.status).toBe('Failed');
});
