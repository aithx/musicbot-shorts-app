import { Connection, Keypair } from '@solana/web3.js';
import { loadConfig, wsUrlFor, type Config } from './config.js';
import { log, setLogLevel } from './logger.js';
import { DryRunExecutor, LiveExecutor } from './exec/executor.js';
import { JupiterClient } from './exec/jupiter.js';
import { CompositePriceFeed, CurvePriceFeed, JupiterPriceFeed } from './exec/price.js';
import { PumpPortalTradeClient } from './exec/pumpportal.js';
import { evaluateCandidate } from './safety/filters.js';
import { fetchMintFacts } from './safety/onchain.js';
import { PumpFunWatcher } from './sources/pumpfun.js';
import { RaydiumWatcher } from './sources/raydium.js';
import { Journal } from './store/journal.js';
import { canOpenPosition, initialRiskState, recordClose, recordOpen, type RiskState } from './trade/risk.js';
import { PositionManager } from './trade/manager.js';
import { getSolBalance, keypairFromSecret } from './wallet.js';
import type { Executor, Position, TokenCandidate } from './types.js';

export class SniperBot {
  private readonly connection: Connection;
  private readonly jupiter: JupiterClient;
  private readonly curveFeed = new CurvePriceFeed();
  private readonly journal: Journal;
  private readonly executor: Executor;
  private readonly positions: PositionManager;
  private readonly keypair: Keypair | null;

  private pumpWatcher: PumpFunWatcher | null = null;
  private raydiumWatcher: RaydiumWatcher | null = null;
  private risk: RiskState;
  /** Mints already handled, so duplicate stream events do not double-buy. */
  private seen = new Set<string>();
  private evaluating = new Set<string>();
  private stopped = false;

  constructor(private readonly cfg: Config) {
    setLogLevel(cfg.LOG_LEVEL);

    this.connection = new Connection(cfg.RPC_HTTP_URL, {
      commitment: 'confirmed',
      wsEndpoint: wsUrlFor(cfg),
    });
    this.jupiter = new JupiterClient(cfg.JUPITER_API_URL);
    this.journal = new Journal(cfg.JOURNAL_PATH);

    const priceFeed = new CompositePriceFeed(this.curveFeed, new JupiterPriceFeed(this.jupiter));

    this.keypair = cfg.WALLET_PRIVATE_KEY ? keypairFromSecret(cfg.WALLET_PRIVATE_KEY) : null;

    if (cfg.LIVE) {
      if (!this.keypair) throw new Error('LIVE=true but no wallet could be loaded');
      this.executor = new LiveExecutor(
        cfg,
        this.connection,
        this.keypair,
        this.jupiter,
        new PumpPortalTradeClient(cfg.PUMPPORTAL_TRADE_URL),
      );
    } else {
      this.executor = new DryRunExecutor(cfg, this.jupiter, priceFeed);
    }

    this.positions = new PositionManager(cfg, this.executor, priceFeed, this.journal, {
      onClosed: (closed) => {
        this.risk = recordClose(this.risk, closed.proceedsSol, closed.pnlSol, Date.now());
        this.curveFeed.forget(closed.mint);
        this.pumpWatcher?.unwatchToken(closed.mint);
        log.info('account', {
          walletSol: +this.risk.walletSol.toFixed(4),
          dailyPnlSol: +this.risk.dailyPnlSol.toFixed(4),
          open: this.positions.openCount,
        });
      },
    });

    this.risk = initialRiskState(cfg.PAPER_START_BALANCE_SOL, Date.now());
  }

  async start(): Promise<void> {
    const mode = this.cfg.LIVE ? '\x1b[31mLIVE TRADING\x1b[0m' : '\x1b[32mDRY RUN (no funds at risk)\x1b[0m';
    log.info(`starting sniper in ${mode}`);

    if (this.cfg.LIVE && this.keypair) {
      const balance = await getSolBalance(this.connection, this.keypair.publicKey);
      this.risk = initialRiskState(balance, Date.now());
      log.info('wallet loaded', {
        pubkey: this.keypair.publicKey.toBase58(),
        balanceSol: +balance.toFixed(4),
      });
    } else {
      log.info('paper wallet', { balanceSol: this.cfg.PAPER_START_BALANCE_SOL });
    }

    log.info('config', {
      sources: this.cfg.SOURCES,
      buySol: this.cfg.BUY_AMOUNT_SOL,
      tp: `${this.cfg.TAKE_PROFIT_PCT}%`,
      sl: `${this.cfg.STOP_LOSS_PCT}%`,
      trail: `${this.cfg.TRAILING_STOP_PCT}%`,
      maxHold: `${this.cfg.MAX_HOLD_SECONDS}s`,
    });

    this.positions.start();

    if (this.cfg.SOURCES.includes('pumpfun')) {
      this.pumpWatcher = new PumpFunWatcher(this.cfg, {
        onCandidate: (c) => void this.onCandidate(c),
        onTrade: (mint, price) => this.curveFeed.update(mint, price),
      });
      this.pumpWatcher.start();
    }

    if (this.cfg.SOURCES.includes('raydium')) {
      this.raydiumWatcher = new RaydiumWatcher(this.connection, {
        onCandidate: (c) => void this.onCandidate(c),
      });
      await this.raydiumWatcher.start();
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    log.info('shutting down, closing open positions');
    this.pumpWatcher?.stop();
    await this.raydiumWatcher?.stop();
    this.positions.stop();
    await this.positions.closeAll('shutdown');
  }

  private async onCandidate(candidate: TokenCandidate): Promise<void> {
    if (this.stopped) return;
    const { mint } = candidate;
    if (this.seen.has(mint) || this.evaluating.has(mint) || this.positions.has(mint)) return;

    // Cheap gates first so we do not spend RPC calls on obviously dead ends.
    const gate = canOpenPosition(this.risk, this.cfg, Date.now());
    if (!gate.allowed) {
      log.debug('entry gated', { mint, reason: gate.reason });
      return;
    }

    this.evaluating.add(mint);
    try {
      const facts = await fetchMintFacts(this.connection, mint, candidate.creator);
      const verdict = evaluateCandidate({ candidate, facts, now: Date.now() }, this.cfg);

      if (!verdict.ok) {
        this.seen.add(mint);
        log.debug('skipped', { mint, symbol: candidate.symbol, reasons: verdict.reasons });
        await this.journal.write({
          type: 'skip',
          at: Date.now(),
          mint,
          symbol: candidate.symbol,
          reasons: verdict.reasons,
        });
        return;
      }

      // Re-check risk: an async gap may have opened another position.
      const finalGate = canOpenPosition(this.risk, this.cfg, Date.now());
      if (!finalGate.allowed) {
        log.debug('entry gated after checks', { mint, reason: finalGate.reason });
        return;
      }

      log.info('candidate passed all checks', {
        mint,
        symbol: candidate.symbol,
        source: candidate.source,
        poolSol: candidate.poolSol ? +candidate.poolSol.toFixed(2) : undefined,
      });

      this.seen.add(mint);
      await this.buy(candidate, facts?.decimals ?? 6);
    } catch (err) {
      log.warn('candidate evaluation failed', { mint, error: (err as Error).message });
    } finally {
      this.evaluating.delete(mint);
    }
  }

  private async buy(candidate: TokenCandidate, decimals: number): Promise<void> {
    const bondingCurve = candidate.bondingCurve ?? false;

    // Seed the curve feed from the launch event so the first price poll has data.
    if (bondingCurve && candidate.poolSol && candidate.poolTokens) {
      this.curveFeed.update(candidate.mint, candidate.poolSol / candidate.poolTokens);
    }
    if (bondingCurve) this.pumpWatcher?.watchToken(candidate.mint);

    const result = await this.executor.swap({
      mint: candidate.mint,
      side: 'buy',
      amount: this.cfg.BUY_AMOUNT_SOL,
      decimals,
      slippageBps: this.cfg.SLIPPAGE_BPS,
      bondingCurve,
    });

    if (!result.ok || result.received <= 0) {
      log.warn('buy failed', { mint: candidate.mint, error: result.error });
      this.pumpWatcher?.unwatchToken(candidate.mint);
      return;
    }

    const now = Date.now();
    const position: Position = {
      id: `${candidate.mint}-${now}`,
      mint: candidate.mint,
      symbol: candidate.symbol,
      source: candidate.source,
      costSol: this.cfg.BUY_AMOUNT_SOL,
      tokenAmount: result.received,
      decimals,
      entryPriceSol: result.priceSol,
      peakPriceSol: result.priceSol,
      openedAt: now,
      bondingCurve,
      buySignature: result.signature,
    };

    this.risk = recordOpen(this.risk, position.costSol, now);
    await this.positions.add(position);
  }
}

export async function runBot(): Promise<void> {
  const cfg = loadConfig();
  const bot = new SniperBot(cfg);

  const shutdown = () => {
    void bot.stop().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await bot.start();
}
