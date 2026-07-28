import type { Config } from '../config.js';
import { log } from '../logger.js';
import type { Journal } from '../store/journal.js';
import type { ClosedPosition, ExitReason, Executor, Position, PriceFeed } from '../types.js';
import { rulesFromConfig, shouldExit, withPeak, pnlPct, type ExitRules } from './exits.js';

export interface PositionManagerHooks {
  onClosed?: (position: ClosedPosition) => void;
}

/**
 * Owns every open position: polls prices, advances trailing peaks, and fires
 * exits. Exits are serialised per mint so a slow sell cannot be issued twice.
 */
export class PositionManager {
  private positions = new Map<string, Position>();
  private closing = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private rules: ExitRules;

  constructor(
    private readonly cfg: Config,
    private readonly executor: Executor,
    private readonly priceFeed: PriceFeed,
    private readonly journal: Journal,
    private readonly hooks: PositionManagerHooks = {},
  ) {
    this.rules = rulesFromConfig(cfg);
  }

  get openCount(): number {
    return this.positions.size;
  }

  has(mint: string): boolean {
    return this.positions.has(mint);
  }

  list(): Position[] {
    return [...this.positions.values()];
  }

  async add(position: Position): Promise<void> {
    this.positions.set(position.mint, position);
    await this.journal.write({
      type: 'open',
      at: position.openedAt,
      simulated: this.executor.simulated,
      position,
    });
    log.info('opened position', {
      mint: position.mint,
      symbol: position.symbol,
      costSol: +position.costSol.toFixed(5),
      entry: position.entryPriceSol.toExponential(3),
    });
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.cfg.PRICE_POLL_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Closes everything at market, used on shutdown. */
  async closeAll(reason: ExitReason = 'shutdown'): Promise<void> {
    await Promise.all(this.list().map((p) => this.close(p, reason)));
  }

  private async tick(): Promise<void> {
    await Promise.all(this.list().map((p) => this.evaluate(p)));
  }

  private async evaluate(position: Position): Promise<void> {
    if (this.closing.has(position.mint)) return;

    const price = await this.priceFeed.getPriceSol({
      mint: position.mint,
      decimals: position.decimals,
      tokenAmount: position.tokenAmount,
      bondingCurve: position.bondingCurve,
    });

    if (price === null || price <= 0) {
      log.debug('no price for open position', { mint: position.mint });
      return;
    }

    const updated = withPeak(position, price);
    if (updated !== position) this.positions.set(position.mint, updated);

    const decision = shouldExit(updated, price, Date.now(), this.rules);
    if (!decision.shouldExit) {
      log.debug('holding', {
        mint: position.mint,
        pnlPct: +pnlPct(position.entryPriceSol, price).toFixed(1),
      });
      return;
    }

    await this.close(updated, decision.reason ?? 'manual');
  }

  private async close(position: Position, reason: ExitReason): Promise<void> {
    if (this.closing.has(position.mint)) return;
    this.closing.add(position.mint);

    try {
      const result = await this.executor.swap({
        mint: position.mint,
        side: 'sell',
        amount: position.tokenAmount,
        decimals: position.decimals,
        slippageBps: this.cfg.SLIPPAGE_BPS,
        bondingCurve: position.bondingCurve,
      });

      if (!result.ok) {
        // Keep the position open so the next tick can retry the exit.
        log.warn('sell failed, will retry', { mint: position.mint, error: result.error });
        return;
      }

      const proceeds = result.received;
      const closed: ClosedPosition = {
        ...position,
        closedAt: Date.now(),
        exitReason: reason,
        exitPriceSol: result.priceSol,
        proceedsSol: proceeds,
        pnlSol: proceeds - position.costSol,
        pnlPct: position.costSol > 0 ? ((proceeds - position.costSol) / position.costSol) * 100 : 0,
        sellSignature: result.signature,
      };

      this.positions.delete(position.mint);
      await this.journal.write({
        type: 'close',
        at: closed.closedAt,
        simulated: this.executor.simulated,
        position: closed,
      });

      const sign = closed.pnlSol >= 0 ? '+' : '';
      log.info(`closed position (${reason})`, {
        mint: closed.mint,
        symbol: closed.symbol,
        pnlSol: `${sign}${closed.pnlSol.toFixed(5)}`,
        pnlPct: `${sign}${closed.pnlPct.toFixed(1)}%`,
      });
      this.hooks.onClosed?.(closed);
    } finally {
      this.closing.delete(position.mint);
    }
  }
}
