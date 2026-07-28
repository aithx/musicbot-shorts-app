import {
  Connection,
  Keypair,
  PublicKey,
  VersionedTransaction,
} from '@solana/web3.js';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import type { Config } from '../config.js';
import { LAMPORTS_PER_SOL, WSOL_MINT } from '../constants.js';
import { log } from '../logger.js';
import type { Executor, PriceFeed, SwapRequest, SwapResult } from '../types.js';
import { JupiterClient, fromRawAmount, toRawAmount } from './jupiter.js';
import { PumpPortalTradeClient } from './pumpportal.js';

const fail = (error: string, simulated: boolean): SwapResult => ({
  ok: false,
  received: 0,
  priceSol: 0,
  error,
  simulated,
});

/**
 * Simulates fills against live quotes. Prices and price impact are real; only
 * the settlement is imaginary. Network latency and the fact that a real order
 * would move the pool are NOT modelled, so paper results still flatter reality.
 */
export class DryRunExecutor implements Executor {
  readonly simulated = true;

  constructor(
    private readonly cfg: Config,
    private readonly jupiter: JupiterClient,
    private readonly priceFeed: PriceFeed,
  ) {}

  async swap(req: SwapRequest): Promise<SwapResult> {
    const price = await this.resolvePrice(req);
    if (price === null || price <= 0) {
      return fail('no price available for simulated fill', true);
    }

    if (req.side === 'buy') {
      // The priority fee is a real cost even on a simulated fill.
      const spendable = req.amount - this.cfg.PRIORITY_FEE_SOL;
      if (spendable <= 0) return fail('buy amount does not cover priority fee', true);
      const tokens = spendable / price;
      return { ok: true, received: tokens, priceSol: price, simulated: true };
    }

    const proceeds = req.amount * price - this.cfg.PRIORITY_FEE_SOL;
    return { ok: true, received: Math.max(0, proceeds), priceSol: price, simulated: true };
  }

  private async resolvePrice(req: SwapRequest): Promise<number | null> {
    if (req.side === 'buy') {
      // Quote the actual SOL size so the simulated entry includes price impact.
      const lamports = toRawAmount(req.amount, 9);
      const quote = await this.jupiter.quote({
        inputMint: WSOL_MINT,
        outputMint: req.mint,
        amount: lamports,
        slippageBps: req.slippageBps,
      });
      if (quote) {
        const tokensOut = fromRawAmount(quote.outAmount, req.decimals);
        if (tokensOut > 0) return req.amount / tokensOut;
      }
    }
    return this.priceFeed.getPriceSol({
      mint: req.mint,
      decimals: req.decimals,
      tokenAmount: req.side === 'sell' ? req.amount : 1,
      bondingCurve: req.bondingCurve,
    });
  }
}

/** Signs and sends real transactions. Only constructed when LIVE=true. */
export class LiveExecutor implements Executor {
  readonly simulated = false;

  constructor(
    private readonly cfg: Config,
    private readonly connection: Connection,
    private readonly keypair: Keypair,
    private readonly jupiter: JupiterClient,
    private readonly pumpPortal: PumpPortalTradeClient,
  ) {}

  async swap(req: SwapRequest): Promise<SwapResult> {
    const owner = this.keypair.publicKey;
    const solBefore = await this.connection.getBalance(owner, 'processed').catch(() => null);
    const tokensBefore = await this.tokenBalance(req.mint);

    const tx = req.bondingCurve ? await this.buildPumpTx(req) : await this.buildJupiterTx(req);
    if (!tx) return fail('failed to build transaction', false);

    let signature: string;
    try {
      tx.sign([this.keypair]);
      signature = await this.connection.sendTransaction(tx, {
        skipPreflight: true, // preflight costs ~200ms and new pools often fail simulation
        maxRetries: 3,
      });
    } catch (err) {
      return fail(`send failed: ${(err as Error).message}`, false);
    }

    log.info(`${req.side} sent`, { mint: req.mint, signature });

    const confirmed = await this.confirm(signature);
    if (!confirmed.ok) return { ...fail(confirmed.error ?? 'not confirmed', false), signature };

    // Measure the actual fill from balance deltas rather than trusting the quote.
    if (req.side === 'buy') {
      const tokensAfter = await this.tokenBalance(req.mint);
      const received = Math.max(0, tokensAfter - tokensBefore);
      if (received <= 0) return { ...fail('buy confirmed but no tokens received', false), signature };
      return { ok: true, signature, received, priceSol: req.amount / received, simulated: false };
    }

    const solAfter = await this.connection.getBalance(owner, 'confirmed').catch(() => null);
    const received =
      solBefore !== null && solAfter !== null ? Math.max(0, (solAfter - solBefore) / LAMPORTS_PER_SOL) : 0;
    return {
      ok: true,
      signature,
      received,
      priceSol: req.amount > 0 ? received / req.amount : 0,
      simulated: false,
    };
  }

  private async buildJupiterTx(req: SwapRequest): Promise<VersionedTransaction | null> {
    const isBuy = req.side === 'buy';
    const amount = isBuy ? toRawAmount(req.amount, 9) : toRawAmount(req.amount, req.decimals);
    const quote = await this.jupiter.quote({
      inputMint: isBuy ? WSOL_MINT : req.mint,
      outputMint: isBuy ? req.mint : WSOL_MINT,
      amount,
      slippageBps: req.slippageBps,
    });
    if (!quote) return null;

    const b64 = await this.jupiter.swapTransaction({
      quote,
      userPublicKey: this.keypair.publicKey.toBase58(),
      priorityFeeSol: this.cfg.PRIORITY_FEE_SOL,
    });
    if (!b64) return null;
    return VersionedTransaction.deserialize(Buffer.from(b64, 'base64'));
  }

  private async buildPumpTx(req: SwapRequest): Promise<VersionedTransaction | null> {
    const bytes = await this.pumpPortal.buildTrade({
      publicKey: this.keypair.publicKey.toBase58(),
      action: req.side,
      mint: req.mint,
      amount: req.amount,
      slippagePct: req.slippageBps / 100,
      priorityFeeSol: this.cfg.PRIORITY_FEE_SOL,
    });
    if (!bytes) return null;
    return VersionedTransaction.deserialize(bytes);
  }

  private async confirm(signature: string): Promise<{ ok: boolean; error?: string }> {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const status = await this.connection.getSignatureStatus(signature).catch(() => null);
      const value = status?.value;
      if (value) {
        if (value.err) return { ok: false, error: `transaction failed: ${JSON.stringify(value.err)}` };
        if (value.confirmationStatus === 'confirmed' || value.confirmationStatus === 'finalized') {
          return { ok: true };
        }
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    return { ok: false, error: 'confirmation timed out' };
  }

  private async tokenBalance(mint: string): Promise<number> {
    try {
      const ata = getAssociatedTokenAddressSync(new PublicKey(mint), this.keypair.publicKey, true);
      const balance = await this.connection.getTokenAccountBalance(ata, 'confirmed');
      return balance.value.uiAmount ?? 0;
    } catch {
      return 0; // account does not exist yet
    }
  }
}
