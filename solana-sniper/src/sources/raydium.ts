import { Connection, PublicKey, type Logs } from '@solana/web3.js';
import { log } from '../logger.js';
import { WSOL_MINT } from '../constants.js';
import type { TokenCandidate } from '../types.js';

export const RAYDIUM_AMM_V4 = new PublicKey('675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8');
/** Vault authority PDA that owns both sides of every Raydium AMM v4 pool. */
export const RAYDIUM_AUTHORITY = '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1';

/** Minimal shape of the token balances we read out of a confirmed transaction. */
export interface TokenBalanceLike {
  mint: string;
  owner?: string;
  uiTokenAmount: { uiAmount: number | null };
}

export interface PoolInit {
  mint: string;
  poolSol: number;
  poolTokens: number;
}

/**
 * Extracts the new token and its SOL-side depth from a pool-init transaction by
 * looking at the vaults owned by the Raydium authority, rather than trusting
 * positional account indexes which differ between instruction variants.
 */
export function extractPoolInit(balances: TokenBalanceLike[] | null | undefined): PoolInit | null {
  if (!balances?.length) return null;
  const vaults = balances.filter((b) => b.owner === RAYDIUM_AUTHORITY);
  if (vaults.length < 2) return null;

  const solVault = vaults.find((b) => b.mint === WSOL_MINT);
  const tokenVault = vaults.find((b) => b.mint !== WSOL_MINT);
  if (!solVault || !tokenVault) return null; // not a SOL-quoted pool

  const poolSol = solVault.uiTokenAmount.uiAmount ?? 0;
  const poolTokens = tokenVault.uiTokenAmount.uiAmount ?? 0;
  if (poolSol <= 0 || poolTokens <= 0) return null;

  return { mint: tokenVault.mint, poolSol, poolTokens };
}

export function isPoolInitLog(logs: string[]): boolean {
  return logs.some((l) => l.includes('initialize2') || l.includes('InitializeInstruction2'));
}

export interface RaydiumWatcherHandlers {
  onCandidate: (c: TokenCandidate) => void;
}

/** Watches Raydium AMM v4 for newly initialised SOL pools. */
export class RaydiumWatcher {
  private subId: number | null = null;
  private seen = new Set<string>();

  constructor(
    private readonly connection: Connection,
    private readonly handlers: RaydiumWatcherHandlers,
  ) {}

  async start(): Promise<void> {
    this.subId = this.connection.onLogs(RAYDIUM_AMM_V4, (logs) => void this.handle(logs), 'confirmed');
    log.info('[raydium] watching for new AMM v4 pools');
  }

  async stop(): Promise<void> {
    if (this.subId !== null) {
      await this.connection.removeOnLogsListener(this.subId).catch(() => undefined);
      this.subId = null;
    }
  }

  private async handle(logs: Logs): Promise<void> {
    if (logs.err || !isPoolInitLog(logs.logs)) return;
    if (this.seen.has(logs.signature)) return;
    this.seen.add(logs.signature);

    try {
      const tx = await this.connection.getParsedTransaction(logs.signature, {
        maxSupportedTransactionVersion: 0,
        commitment: 'confirmed',
      });
      const init = extractPoolInit(tx?.meta?.postTokenBalances as TokenBalanceLike[] | undefined);
      if (!init) return;

      const candidate: TokenCandidate = {
        mint: init.mint,
        source: 'raydium',
        detectedAt: Date.now(),
        poolSol: init.poolSol,
        poolTokens: init.poolTokens,
        bondingCurve: false,
        poolAddress: logs.signature,
        creator: tx?.transaction.message.accountKeys[0]?.pubkey.toBase58(),
      };
      log.debug('raydium pool init', { mint: init.mint, poolSol: init.poolSol });
      this.handlers.onCandidate(candidate);
    } catch (err) {
      log.debug('[raydium] failed to parse pool init', { error: (err as Error).message });
    }
  }
}
