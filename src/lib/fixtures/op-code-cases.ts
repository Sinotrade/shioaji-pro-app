// The shared op_code table (bracket-finality-scenarios.json), for tests only.
import shared from '../bracket-finality-scenarios.json';

interface OpCodeCase { code: string; New: string; mutation: string; futuresNew?: string; UpdatePrice?: string; Reject?: string; reads?: string[] }

export const opCodes: OpCodeCase[] = shared.opCodes;

export function expectedOutcome(c: OpCodeCase, op: string, futures = false): string {
    if (op === 'New') return (futures && c.futuresNew) || c.New;
    return (op === 'UpdatePrice' && c.UpdatePrice) || (op === 'Reject' && c.Reject) || c.mutation;
}
