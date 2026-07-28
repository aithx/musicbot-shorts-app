import type { Config } from '../config.js';

export interface RiskState {
  /** Realised PnL for the current UTC day, in SOL. Negative means a loss. */
  dailyPnlSol: number;
  /** Trades opened during the current UTC day. */
  dailyTrades: number;
  openPositions: number;
  /** Spendable SOL in the wallet (paper balance when simulating). */
  walletSol: number;
  /** UTC day key the counters belong to, e.g. "2026-07-28". */
  day: string;
}

export interface RiskVerdict {
  allowed: boolean;
  reason?: string;
}

export function dayKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function initialRiskState(walletSol: number, now: number): RiskState {
  return { dailyPnlSol: 0, dailyTrades: 0, openPositions: 0, walletSol, day: dayKey(now) };
}

/** Resets the per-day counters when the UTC date rolls over. */
export function rollDay(state: RiskState, now: number): RiskState {
  const today = dayKey(now);
  if (state.day === today) return state;
  return { ...state, day: today, dailyPnlSol: 0, dailyTrades: 0 };
}

/**
 * Gate every entry. This is the last line of defence between a noisy signal
 * feed and the wallet, so it is deliberately conservative and pure.
 */
export function canOpenPosition(state: RiskState, cfg: Config, now: number): RiskVerdict {
  const s = rollDay(state, now);

  if (s.openPositions >= cfg.MAX_CONCURRENT_POSITIONS) {
    return { allowed: false, reason: `max concurrent positions reached (${cfg.MAX_CONCURRENT_POSITIONS})` };
  }
  if (s.dailyTrades >= cfg.MAX_DAILY_TRADES) {
    return { allowed: false, reason: `daily trade cap reached (${cfg.MAX_DAILY_TRADES})` };
  }
  if (-s.dailyPnlSol >= cfg.MAX_DAILY_LOSS_SOL) {
    return {
      allowed: false,
      reason: `daily loss limit hit (${(-s.dailyPnlSol).toFixed(4)} / ${cfg.MAX_DAILY_LOSS_SOL} SOL)`,
    };
  }

  const needed = cfg.BUY_AMOUNT_SOL + cfg.PRIORITY_FEE_SOL + cfg.MIN_WALLET_RESERVE_SOL;
  if (s.walletSol < needed) {
    return {
      allowed: false,
      reason: `insufficient balance: ${s.walletSol.toFixed(4)} SOL, need ${needed.toFixed(4)} (buy + fee + reserve)`,
    };
  }

  return { allowed: true };
}

export function recordOpen(state: RiskState, costSol: number, now: number): RiskState {
  const s = rollDay(state, now);
  return {
    ...s,
    dailyTrades: s.dailyTrades + 1,
    openPositions: s.openPositions + 1,
    walletSol: s.walletSol - costSol,
  };
}

export function recordClose(state: RiskState, proceedsSol: number, pnlSol: number, now: number): RiskState {
  const s = rollDay(state, now);
  return {
    ...s,
    openPositions: Math.max(0, s.openPositions - 1),
    walletSol: s.walletSol + proceedsSol,
    dailyPnlSol: s.dailyPnlSol + pnlSol,
  };
}
