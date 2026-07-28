import { WSOL_MINT, LAMPORTS_PER_SOL } from '../constants.js';
import { log } from '../logger.js';

export interface JupiterQuote {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  priceImpactPct: string;
  routePlan: unknown[];
  [k: string]: unknown;
}

export function toRawAmount(whole: number, decimals: number): bigint {
  // Round rather than truncate through the float, then clamp at zero.
  const raw = Math.round(whole * 10 ** decimals);
  return BigInt(Math.max(0, raw));
}

export function fromRawAmount(raw: string | bigint, decimals: number): number {
  return Number(raw) / 10 ** decimals;
}

export class JupiterClient {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async quote(params: {
    inputMint: string;
    outputMint: string;
    amount: bigint;
    slippageBps: number;
  }): Promise<JupiterQuote | null> {
    if (params.amount <= 0n) return null;
    const url = new URL(`${this.baseUrl}/quote`);
    url.searchParams.set('inputMint', params.inputMint);
    url.searchParams.set('outputMint', params.outputMint);
    url.searchParams.set('amount', params.amount.toString());
    url.searchParams.set('slippageBps', String(params.slippageBps));
    url.searchParams.set('onlyDirectRoutes', 'false');

    try {
      const res = await this.fetchImpl(url.toString(), { headers: { accept: 'application/json' } });
      if (!res.ok) {
        log.debug('jupiter quote failed', { status: res.status, mint: params.outputMint });
        return null;
      }
      const body = (await res.json()) as JupiterQuote;
      return body?.outAmount ? body : null;
    } catch (err) {
      log.debug('jupiter quote error', { error: (err as Error).message });
      return null;
    }
  }

  /** Returns a base64 serialised VersionedTransaction ready to sign. */
  async swapTransaction(params: {
    quote: JupiterQuote;
    userPublicKey: string;
    priorityFeeSol: number;
  }): Promise<string | null> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/swap`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          quoteResponse: params.quote,
          userPublicKey: params.userPublicKey,
          wrapAndUnwrapSol: true,
          dynamicComputeUnitLimit: true,
          prioritizationFeeLamports: Math.round(params.priorityFeeSol * LAMPORTS_PER_SOL),
        }),
      });
      if (!res.ok) {
        log.warn('jupiter swap build failed', { status: res.status, body: await res.text().catch(() => '') });
        return null;
      }
      const body = (await res.json()) as { swapTransaction?: string };
      return body.swapTransaction ?? null;
    } catch (err) {
      log.warn('jupiter swap build error', { error: (err as Error).message });
      return null;
    }
  }

  /**
   * SOL per whole token for a hypothetical sell of `tokenAmount`. Quoting the
   * real size means the number already accounts for price impact, which is what
   * matters for thin memecoin pools.
   */
  async sellPriceSol(mint: string, tokenAmount: number, decimals: number, slippageBps = 0): Promise<number | null> {
    const raw = toRawAmount(tokenAmount, decimals);
    if (raw <= 0n) return null;
    const quote = await this.quote({ inputMint: mint, outputMint: WSOL_MINT, amount: raw, slippageBps });
    if (!quote) return null;
    const solOut = Number(quote.outAmount) / LAMPORTS_PER_SOL;
    if (!Number.isFinite(solOut) || solOut <= 0) return null;
    return solOut / tokenAmount;
  }
}
