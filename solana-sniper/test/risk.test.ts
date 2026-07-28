import { describe, expect, it } from 'vitest';
import {
  canOpenPosition,
  dayKey,
  initialRiskState,
  recordClose,
  recordOpen,
  rollDay,
} from '../src/trade/risk.js';
import { testConfig } from './helpers.js';

const NOW = Date.parse('2026-07-28T12:00:00Z');
const TOMORROW = Date.parse('2026-07-29T00:30:00Z');

const cfg = testConfig({
  BUY_AMOUNT_SOL: '0.1',
  PRIORITY_FEE_SOL: '0.001',
  MIN_WALLET_RESERVE_SOL: '0.05',
  MAX_CONCURRENT_POSITIONS: '2',
  MAX_DAILY_LOSS_SOL: '0.5',
  MAX_DAILY_TRADES: '5',
});

describe('canOpenPosition', () => {
  it('allows a trade with a healthy balance and no positions', () => {
    expect(canOpenPosition(initialRiskState(1, NOW), cfg, NOW).allowed).toBe(true);
  });

  it('blocks once max concurrent positions is reached', () => {
    const state = { ...initialRiskState(1, NOW), openPositions: 2 };
    const v = canOpenPosition(state, cfg, NOW);
    expect(v.allowed).toBe(false);
    expect(v.reason).toContain('max concurrent positions');
  });

  it('blocks once the daily trade cap is reached', () => {
    const state = { ...initialRiskState(1, NOW), dailyTrades: 5 };
    expect(canOpenPosition(state, cfg, NOW).reason).toContain('daily trade cap');
  });

  it('blocks once the daily loss limit is hit', () => {
    const state = { ...initialRiskState(1, NOW), dailyPnlSol: -0.5 };
    expect(canOpenPosition(state, cfg, NOW).reason).toContain('daily loss limit');
  });

  it('ignores daily profit when checking the loss limit', () => {
    const state = { ...initialRiskState(1, NOW), dailyPnlSol: 2 };
    expect(canOpenPosition(state, cfg, NOW).allowed).toBe(true);
  });

  it('requires buy amount plus fee plus reserve to be available', () => {
    // 0.1 + 0.001 + 0.05 = 0.151 needed
    expect(canOpenPosition(initialRiskState(0.15, NOW), cfg, NOW).allowed).toBe(false);
    expect(canOpenPosition(initialRiskState(0.16, NOW), cfg, NOW).allowed).toBe(true);
  });

  it('re-allows trading after the UTC day rolls over', () => {
    const blown = { ...initialRiskState(1, NOW), dailyPnlSol: -5, dailyTrades: 99 };
    expect(canOpenPosition(blown, cfg, NOW).allowed).toBe(false);
    expect(canOpenPosition(blown, cfg, TOMORROW).allowed).toBe(true);
  });
});

describe('state transitions', () => {
  it('debits the wallet and counts the trade on open', () => {
    const after = recordOpen(initialRiskState(1, NOW), 0.1, NOW);
    expect(after.walletSol).toBeCloseTo(0.9);
    expect(after.openPositions).toBe(1);
    expect(after.dailyTrades).toBe(1);
  });

  it('credits proceeds and records pnl on close', () => {
    const opened = recordOpen(initialRiskState(1, NOW), 0.1, NOW);
    const closed = recordClose(opened, 0.15, 0.05, NOW);
    expect(closed.walletSol).toBeCloseTo(1.05);
    expect(closed.openPositions).toBe(0);
    expect(closed.dailyPnlSol).toBeCloseTo(0.05);
  });

  it('accumulates losses across trades', () => {
    let s = initialRiskState(1, NOW);
    s = recordClose(recordOpen(s, 0.1, NOW), 0.06, -0.04, NOW);
    s = recordClose(recordOpen(s, 0.1, NOW), 0.05, -0.05, NOW);
    expect(s.dailyPnlSol).toBeCloseTo(-0.09);
    expect(s.openPositions).toBe(0);
  });

  it('never drives open positions below zero', () => {
    const s = recordClose(initialRiskState(1, NOW), 0.1, 0, NOW);
    expect(s.openPositions).toBe(0);
  });

  it('keeps the wallet balance across a day roll but resets counters', () => {
    const s = { ...initialRiskState(1, NOW), dailyPnlSol: -0.3, dailyTrades: 4 };
    const rolled = rollDay(s, TOMORROW);
    expect(rolled.walletSol).toBe(1);
    expect(rolled.dailyPnlSol).toBe(0);
    expect(rolled.dailyTrades).toBe(0);
    expect(rolled.day).toBe(dayKey(TOMORROW));
  });
});
