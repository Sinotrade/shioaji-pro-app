import { describe, expect, it } from 'vitest';
import { stockTickTable } from './background-view';
import { referenceExecutor, runScenario, type Executor, type Scenario } from './conformance';
import { alignPrice } from './core';

const files = import.meta.glob<Scenario>('./scenarios/*.json', { eager: true, import: 'default' });

describe('execution conformance scenarios (TS reference core)', () => {
    it('has scenarios', () => {
        expect(Object.keys(files).length).toBeGreaterThanOrEqual(20);
    });
    for (const [file, sc] of Object.entries(files)) {
        it(`${sc.name} — ${file}`, () => {
            expect(runScenario(sc)).toEqual([]);
        });
    }
});

describe('#479 sentLess notice (TS reference core)', () => {
    it('only an accepted send for fewer tells the user, once, with its detail', () => {
        const sc = files['./scenarios/intent-result-sent-less.json']!;
        const seen: { code: string; detail: string }[][] = [];
        const exec: Executor = {
            ...referenceExecutor,
            step: (s, e) => { const r = referenceExecutor.step(s, e); seen.push(r.notices.filter(n => n.code === 'sentLess')); return r; },
        };
        expect(runScenario(sc, exec)).toEqual([]);
        // step 5: sentQty 1 < 3; step 6: sentQty 4 is not smaller
        expect(seen[5]!.map(n => n.detail)).toEqual(['only 1 held']);
        expect(seen.flat()).toHaveLength(1);
    });
});

describe('#395 alignPrice (TS reference core, same cases as the Rust align_price test)', () => {
    const stock = stockTickTable('2330');
    const etf = stockTickTable('0050');
    it('leaves a price on the grid as is', () => {
        expect(alignPrice(stock, 600, 'Buy')).toBe(600);
        expect(alignPrice(stock, 12.35, 'Sell')).toBe(12.35);
    });
    it('rounds a buy down and a sell up', () => {
        expect(alignPrice(stock, 601.5, 'Buy')).toBe(601);
        expect(alignPrice(stock, 601.5, 'Sell')).toBe(602);
        expect(alignPrice(stock, 12.33, 'Buy')).toBe(12.3);
        expect(alignPrice(stock, 12.33, 'Sell')).toBe(12.35);
        expect(alignPrice(stock, 1002, 'Buy')).toBe(1000);
        expect(alignPrice(stock, 1002, 'Sell')).toBe(1005);
        expect(alignPrice(stock, 999.5, 'Sell')).toBe(1000);
        expect(alignPrice(stock, 49.97, 'Sell')).toBe(50);
        expect(alignPrice(etf, 150.03, 'Buy')).toBe(150);
        expect(alignPrice(etf, 150.03, 'Sell')).toBe(150.05);
        expect(alignPrice(etf, 49.995, 'Sell')).toBe(50);
    });
    it('has no legal buy below the smallest tick', () => {
        expect(alignPrice(stock, 0.004, 'Buy')).toBeNull();
        expect(alignPrice(stock, 0.004, 'Sell')).toBe(0.01);
    });
});
