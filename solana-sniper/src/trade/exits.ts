import type { Config } from '../config.js';
import type { ExitDecision, Position } from '../types.js';

export interface ExitRules {
  takeProfitPct: number;
  stopLossPct: number;
  trailingStopPct: number;
  maxHoldSeconds: number;
}

export function rulesFromConfig(cfg: Config): ExitRules {
  return {
    takeProfitPct: cfg.TAKE_PROFIT_PCT,
    stopLossPct: cfg.STOP_LOSS_PCT,
    trailingStopPct: cfg.TRAILING_STOP_PCT,
    maxHoldSeconds: cfg.MAX_HOLD_SECONDS,
  };
}

/**
 * Memecoin prices are tiny floats, so a percentage computed from them lands a
 * few ulps either side of a round threshold. Comparing exactly would make a
 * stop fire or not fire essentially at random when price sits on the level.
 */
const EPSILON = 1e-9;

/** True when `value` reaches `threshold`, tolerating float representation error. */
function reaches(value: number, threshold: number): boolean {
  return value >= threshold - EPSILON;
}

export function pnlPct(entryPriceSol: number, currentPriceSol: number): number {
  if (entryPriceSol <= 0) return 0;
  return ((currentPriceSol - entryPriceSol) / entryPriceSol) * 100;
}

/** Percent below the running peak, always >= 0. */
export function drawdownPct(peakPriceSol: number, currentPriceSol: number): number {
  if (peakPriceSol <= 0) return 0;
  return Math.max(0, ((peakPriceSol - currentPriceSol) / peakPriceSol) * 100);
}

/**
 * Decides whether an open position should be closed.
 *
 * Order matters: stop loss is evaluated before take profit so that a violent
 * candle that trips both rules exits at the protective level rather than
 * optimistically assuming the profitable fill.
 */
export function shouldExit(
  position: Position,
  currentPriceSol: number,
  now: number,
  rules: ExitRules,
): ExitDecision {
  const change = pnlPct(position.entryPriceSol, currentPriceSol);

  if (reaches(-change, rules.stopLossPct)) {
    return { shouldExit: true, reason: 'stop_loss' };
  }

  // Only arm the trailing stop once the position has actually run up, otherwise
  // normal entry noise would close every trade immediately.
  const peakGain = pnlPct(position.entryPriceSol, position.peakPriceSol);
  if (rules.trailingStopPct > 0 && reaches(peakGain, rules.trailingStopPct)) {
    if (reaches(drawdownPct(position.peakPriceSol, currentPriceSol), rules.trailingStopPct)) {
      return { shouldExit: true, reason: 'trailing_stop' };
    }
  }

  if (reaches(change, rules.takeProfitPct)) {
    return { shouldExit: true, reason: 'take_profit' };
  }

  if (rules.maxHoldSeconds > 0 && (now - position.openedAt) / 1000 >= rules.maxHoldSeconds) {
    return { shouldExit: true, reason: 'timeout' };
  }

  return { shouldExit: false };
}

/** Returns the position with its peak price advanced, if the new price is higher. */
export function withPeak(position: Position, currentPriceSol: number): Position {
  if (currentPriceSol <= position.peakPriceSol) return position;
  return { ...position, peakPriceSol: currentPriceSol };
}
