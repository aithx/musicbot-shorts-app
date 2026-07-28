import type { Config } from '../config.js';
import { log } from '../logger.js';
import type { TokenCandidate } from '../types.js';
import { ReconnectingWs } from './ws.js';

/** Raw shape of a pump.fun new-token / trade event as delivered by PumpPortal. */
export interface PumpEvent {
  txType?: string;
  mint?: string;
  name?: string;
  symbol?: string;
  traderPublicKey?: string;
  vSolInBondingCurve?: number;
  vTokensInBondingCurve?: number;
  marketCapSol?: number;
  pool?: string;
  [k: string]: unknown;
}

/** Bonding-curve price in SOL per whole token, or null if the event lacks reserves. */
export function priceFromCurve(evt: PumpEvent): number | null {
  const sol = evt.vSolInBondingCurve;
  const tokens = evt.vTokensInBondingCurve;
  if (typeof sol !== 'number' || typeof tokens !== 'number' || tokens <= 0 || sol <= 0) return null;
  return sol / tokens;
}

export function toCandidate(evt: PumpEvent, now: number): TokenCandidate | null {
  if (!evt.mint || typeof evt.mint !== 'string') return null;
  const migrated = evt.txType === 'migrate' || (typeof evt.pool === 'string' && evt.pool !== 'pump');
  return {
    mint: evt.mint,
    source: 'pumpfun',
    detectedAt: now,
    name: typeof evt.name === 'string' ? evt.name : undefined,
    symbol: typeof evt.symbol === 'string' ? evt.symbol : undefined,
    creator: typeof evt.traderPublicKey === 'string' ? evt.traderPublicKey : undefined,
    poolSol: typeof evt.vSolInBondingCurve === 'number' ? evt.vSolInBondingCurve : undefined,
    poolTokens: typeof evt.vTokensInBondingCurve === 'number' ? evt.vTokensInBondingCurve : undefined,
    bondingCurve: !migrated,
    raw: evt,
  };
}

export interface PumpFunWatcherHandlers {
  onCandidate: (c: TokenCandidate) => void;
  /** Live price updates for mints we subscribed to via watchToken. */
  onTrade?: (mint: string, priceSol: number, evt: PumpEvent) => void;
}

/**
 * Streams new pump.fun launches (and migrations to Raydium) plus per-token
 * trade updates for positions we hold.
 */
export class PumpFunWatcher {
  private ws: ReconnectingWs;
  private watched = new Set<string>();

  constructor(
    private readonly cfg: Config,
    private readonly handlers: PumpFunWatcherHandlers,
  ) {
    this.ws = new ReconnectingWs({
      url: cfg.PUMPPORTAL_WS_URL,
      name: 'pumpfun',
      onOpen: () => {
        this.ws.send({ method: 'subscribeNewToken' });
        this.ws.send({ method: 'subscribeMigration' });
        if (this.watched.size) {
          this.ws.send({ method: 'subscribeTokenTrade', keys: [...this.watched] });
        }
      },
      onMessage: (data) => this.handle(data as PumpEvent),
    });
  }

  start(): void {
    this.ws.start();
  }

  stop(): void {
    this.ws.close();
  }

  /** Subscribe to trade updates for a mint we now hold. */
  watchToken(mint: string): void {
    if (this.watched.has(mint)) return;
    this.watched.add(mint);
    this.ws.send({ method: 'subscribeTokenTrade', keys: [mint] });
  }

  unwatchToken(mint: string): void {
    if (!this.watched.delete(mint)) return;
    this.ws.send({ method: 'unsubscribeTokenTrade', keys: [mint] });
  }

  private handle(evt: PumpEvent): void {
    if (!evt || typeof evt !== 'object' || !evt.mint) return;

    // Trade updates for held tokens carry fresh bonding-curve reserves.
    if (this.watched.has(evt.mint)) {
      const price = priceFromCurve(evt);
      if (price !== null) this.handlers.onTrade?.(evt.mint, price, evt);
    }

    if (evt.txType === 'create' || evt.txType === 'migrate') {
      const candidate = toCandidate(evt, Date.now());
      if (candidate) {
        log.debug('pump.fun event', { mint: candidate.mint, type: evt.txType, symbol: candidate.symbol });
        this.handlers.onCandidate(candidate);
      }
    }
  }
}
