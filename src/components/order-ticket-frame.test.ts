// 窄面板的排法只看外層（order-ticket.css.ts 的 frame）的寬度；排法本身在 order-ticket.css.test.ts
import { expect, it, vi } from 'vitest';
import type { ContractInfo } from '../lib/types/contract';
import { frame } from './order-ticket.css';

// 面板的模組載入時要用到 window
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
const { OrderTicket } = await import('./order-ticket');
vi.unstubAllGlobals();

it('台股、期貨與美股的下單面板都包在量寬度的外層裡（少了這一層，窄面板的排法全部不生效，也不會報錯）', () => {
    const outer = (contract: Partial<ContractInfo>) => OrderTicket({ contract: contract as ContractInfo, onPlaced: () => {} }).props.className;
    expect(frame).toMatch(/frame/);
    expect(outer({ region: 'TW', security_type: 'STK', code: '2330' })).toBe(frame);
    expect(outer({ region: 'TW', security_type: 'FUT', code: 'TXFR1' })).toBe(frame);
    expect(outer({ region: 'US', security_type: 'STK', code: 'NVDA' })).toBe(frame);
});
