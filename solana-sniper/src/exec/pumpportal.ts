import { log } from '../logger.js';

/**
 * Builds an unsigned pump.fun bonding-curve trade using PumpPortal's local
 * transaction endpoint. Local mode returns raw transaction bytes and never sees
 * the private key -- signing happens here.
 */
export class PumpPortalTradeClient {
  constructor(
    private readonly url: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async buildTrade(params: {
    publicKey: string;
    action: 'buy' | 'sell';
    mint: string;
    /** SOL for buys, whole tokens for sells. */
    amount: number;
    slippagePct: number;
    priorityFeeSol: number;
  }): Promise<Uint8Array | null> {
    try {
      const res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          publicKey: params.publicKey,
          action: params.action,
          mint: params.mint,
          amount: params.amount,
          denominatedInSol: params.action === 'buy' ? 'true' : 'false',
          slippage: params.slippagePct,
          priorityFee: params.priorityFeeSol,
          pool: 'auto',
        }),
      });
      if (!res.ok) {
        log.warn('pumpportal trade build failed', {
          status: res.status,
          body: await res.text().catch(() => ''),
        });
        return null;
      }
      return new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      log.warn('pumpportal trade build error', { error: (err as Error).message });
      return null;
    }
  }
}
