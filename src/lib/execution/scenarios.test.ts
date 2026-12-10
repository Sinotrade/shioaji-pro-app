import { describe, expect, it } from 'vitest';
import { referenceExecutor, runScenario, type Executor, type Scenario } from './conformance';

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
