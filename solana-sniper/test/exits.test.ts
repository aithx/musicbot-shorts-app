import { describe, expect, it } from 'vitest';
import { drawdownPct, pnlPct, shouldExit, withPeak, type ExitRules } from '../src/trade/exits.js';
import { position } from './helpers.js';

const RULES: ExitRules = {
  takeProfitPct: 60,
  stopLossPct: 35,
  trailingStopPct: 25,
  maxHoldSeconds: 300,
};

const ENTRY = 0.00005;
const at = (mult: number) => ENTRY * mult;

describe('pnlPct', () => {
  it('computes gains and losses', () => {
    expect(pnlPct(100, 150)).toBeCloseTo(50);
    expect(pnlPct(100, 60)).toBeCloseTo(-40);
  });

  it('returns 0 for a non-positive entry rather than dividing by zero', () => {
    expect(pnlPct(0, 10)).toBe(0);
  });
});

describe('drawdownPct', () => {
  it('measures the fall from peak and never goes negative', () => {
    expect(drawdownPct(100, 75)).toBeCloseTo(25);
    expect(drawdownPct(100, 120)).toBe(0);
  });
});

describe('shouldExit', () => {
  const p = position({ entryPriceSol: ENTRY, peakPriceSol: ENTRY, openedAt: 0 });

  it('holds while inside every threshold', () => {
    expect(shouldExit(p, at(1.1), 10_000, RULES).shouldExit).toBe(false);
  });

  it('takes profit at the target', () => {
    expect(shouldExit(p, at(1.6), 10_000, RULES)).toEqual({ shouldExit: true, reason: 'take_profit' });
  });

  it('stops out at the loss limit', () => {
    expect(shouldExit(p, at(0.65), 10_000, RULES)).toEqual({ shouldExit: true, reason: 'stop_loss' });
  });

  it('prefers the stop loss when a move would trip both rules', () => {
    // peak far above entry, but current price is below the stop
    const spiked = { ...p, peakPriceSol: at(3) };
    expect(shouldExit(spiked, at(0.5), 10_000, RULES).reason).toBe('stop_loss');
  });

  it('fires the trailing stop after a run-up', () => {
    const runUp = { ...p, peakPriceSol: at(2) }; // +100% peak
    // 25% off the peak is 1.5x entry: still profitable, but the trail is hit
    expect(shouldExit(runUp, at(1.5), 10_000, RULES)).toEqual({ shouldExit: true, reason: 'trailing_stop' });
  });

  it('fires the trailing stop exactly at the threshold despite float error', () => {
    // (2E - 1.5E) / 2E computes to 24.999999999999996, not 25.
    const runUp = { ...p, peakPriceSol: at(2) };
    expect(drawdownPct(at(2), at(1.5))).toBeLessThan(25);
    expect(shouldExit(runUp, at(1.5), 10_000, RULES).reason).toBe('trailing_stop');
  });

  it('fires take profit exactly at the threshold despite float error', () => {
    expect(shouldExit(p, ENTRY * 1.6, 10_000, RULES).reason).toBe('take_profit');
  });

  it('does not arm the trailing stop before the peak clears the trail distance', () => {
    const smallRunUp = { ...p, peakPriceSol: at(1.1) }; // +10%, below the 25% trail
    expect(shouldExit(smallRunUp, at(1.0), 10_000, RULES).shouldExit).toBe(false);
  });

  it('times out a stagnant position', () => {
    expect(shouldExit(p, at(1.0), 300_001, RULES)).toEqual({ shouldExit: true, reason: 'timeout' });
  });

  it('never times out when maxHoldSeconds is 0', () => {
    const rules = { ...RULES, maxHoldSeconds: 0 };
    expect(shouldExit(p, at(1.0), 10_000_000, rules).shouldExit).toBe(false);
  });

  it('exits on a total collapse', () => {
    expect(shouldExit(p, at(0.0001), 1_000, RULES).reason).toBe('stop_loss');
  });
});

describe('withPeak', () => {
  it('advances the peak only on new highs', () => {
    const p = position({ entryPriceSol: ENTRY, peakPriceSol: ENTRY });
    expect(withPeak(p, at(2)).peakPriceSol).toBe(at(2));
    expect(withPeak(p, at(0.5))).toBe(p); // unchanged reference
  });
});
