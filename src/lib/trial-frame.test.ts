import { expect, it } from 'vitest';
import { isTrialFrame, realTrade, trialTick } from './trial-frame';

const f = (time: string, simtrade?: boolean, date = '2026/12/22') => ({ date, time, simtrade });

it('only the exchange flag makes a frame a trial', () => {
    expect([isTrialFrame(f('08:45:00', true)), isTrialFrame(f('08:45:00', false)), isTrialFrame(f('08:45:00')), isTrialFrame(undefined)]).toEqual([true, false, false, false]);
});

it('realTrade: the trade itself, the same day trade before a trial, never the trial or an earlier day', () => {
    const real = f('10:00:00', false), trial = f('13:25:05', true);
    expect(realTrade({ tick: real })).toBe(real);
    expect(realTrade({ tick: trial, lastTrade: real })).toBe(real);
    expect(realTrade({ tick: trial })).toBeUndefined();
    expect(realTrade({ tick: trial, lastTrade: f('13:30:00', false, '2026/12/21') })).toBeUndefined();
    expect(realTrade(undefined)).toBeUndefined();
});

it('trialTick: gone once a real book arrives after it', () => {
    const trial = f('08:59:55', true);
    expect(trialTick({ tick: trial, bidask: f('08:59:55', true) })).toBe(trial);
    expect(trialTick({ tick: trial, bidask: f('09:00:05', false) })).toBeUndefined();
    expect(trialTick({ tick: f('09:10:05', false) })).toBeUndefined();
});
