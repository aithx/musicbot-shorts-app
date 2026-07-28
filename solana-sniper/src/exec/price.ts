import type { PriceFeed, PriceQuery } from '../types.js';
import type { JupiterClient } from './jupiter.js';

/** Prices from Jupiter, sized to the position so impact is included. */
export class JupiterPriceFeed implements PriceFeed {
  constructor(private readonly jupiter: JupiterClient) {}

  async getPriceSol(q: PriceQuery): Promise<number | null> {
    const amount = q.tokenAmount > 0 ? q.tokenAmount : 1;
    return this.jupiter.sellPriceSol(q.mint, amount, q.decimals);
  }
}

/**
 * Bonding-curve prices pushed in from the pump.fun trade stream. Fresh launches
 * have no Jupiter route for the first few seconds, so this is the only price
 * source that works at entry time.
 */
export class CurvePriceFeed implements PriceFeed {
  private prices = new Map<string, { price: number; at: number }>();

  constructor(private readonly maxAgeMs = 30_000) {}

  update(mint: string, priceSol: number, now = Date.now()): void {
    if (priceSol > 0) this.prices.set(mint, { price: priceSol, at: now });
  }

  forget(mint: string): void {
    this.prices.delete(mint);
  }

  async getPriceSol(q: PriceQuery): Promise<number | null> {
    const entry = this.prices.get(q.mint);
    if (!entry) return null;
    if (Date.now() - entry.at > this.maxAgeMs) return null;
    return entry.price;
  }
}

/**
 * Tries feeds in order and returns the first usable price. Order is chosen per
 * query: bonding-curve tokens ask the curve feed first, migrated tokens ask
 * Jupiter first.
 */
export class CompositePriceFeed implements PriceFeed {
  constructor(
    private readonly curve: CurvePriceFeed,
    private readonly jupiter: JupiterPriceFeed,
  ) {}

  async getPriceSol(q: PriceQuery): Promise<number | null> {
    const order = q.bondingCurve ? [this.curve, this.jupiter] : [this.jupiter, this.curve];
    for (const feed of order) {
      const price = await feed.getPriceSol(q);
      if (price !== null && price > 0) return price;
    }
    return null;
  }
}
