import 'dotenv/config';
import { z } from 'zod';

/** Coerce the usual truthy spellings people put in .env files. */
const bool = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const num = (def: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : Number(v)))
    .pipe(z.number().finite());

const csv = (def: string[]) =>
  z
    .string()
    .optional()
    .transform((v) =>
      (v === undefined || v.trim() === '' ? def : v.split(',')).map((s) => s.trim().toLowerCase()).filter(Boolean),
    );

const schema = z.object({
  // --- Connectivity ---------------------------------------------------------
  RPC_HTTP_URL: z.string().url().default('https://api.mainnet-beta.solana.com'),
  RPC_WS_URL: z.string().url().optional(),
  JUPITER_API_URL: z.string().url().default('https://lite-api.jup.ag/swap/v1'),
  PUMPPORTAL_WS_URL: z.string().url().default('wss://pumpportal.fun/api/data'),
  PUMPPORTAL_TRADE_URL: z.string().url().default('https://pumpportal.fun/api/trade-local'),

  // --- Execution mode -------------------------------------------------------
  // Nothing is signed or sent unless LIVE is explicitly true.
  LIVE: bool(false),
  WALLET_PRIVATE_KEY: z.string().optional(),

  // --- Sources --------------------------------------------------------------
  SOURCES: csv(['pumpfun']),

  // --- Sizing & risk --------------------------------------------------------
  BUY_AMOUNT_SOL: num(0.05),
  MAX_CONCURRENT_POSITIONS: num(3),
  MAX_DAILY_LOSS_SOL: num(0.5),
  MAX_DAILY_TRADES: num(50),
  MIN_WALLET_RESERVE_SOL: num(0.05),

  // --- Swap params ----------------------------------------------------------
  SLIPPAGE_BPS: num(1500),
  PRIORITY_FEE_SOL: num(0.0005),

  // --- Exit rules -----------------------------------------------------------
  TAKE_PROFIT_PCT: num(60),
  STOP_LOSS_PCT: num(35),
  TRAILING_STOP_PCT: num(25),
  MAX_HOLD_SECONDS: num(300),
  PRICE_POLL_MS: num(2500),

  // --- Safety filters -------------------------------------------------------
  MAX_TOKEN_AGE_SECONDS: num(60),
  MIN_POOL_LIQUIDITY_SOL: num(3),
  MAX_POOL_LIQUIDITY_SOL: num(500),
  MAX_DEV_HOLDING_PCT: num(15),
  MAX_TOP10_HOLDER_PCT: num(60),
  REQUIRE_MINT_AUTHORITY_REVOKED: bool(true),
  REQUIRE_FREEZE_AUTHORITY_REVOKED: bool(true),
  NAME_BLOCKLIST: csv([]),

  // --- Bookkeeping ----------------------------------------------------------
  JOURNAL_PATH: z.string().default('data/trades.jsonl'),
  PAPER_START_BALANCE_SOL: num(10),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

export type Config = z.infer<typeof schema> & { walletRequired: boolean };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  const cfg = parsed.data;

  if (cfg.LIVE && !cfg.WALLET_PRIVATE_KEY) {
    throw new Error('LIVE=true requires WALLET_PRIVATE_KEY (base58 secret key) to be set.');
  }
  if (cfg.BUY_AMOUNT_SOL <= 0) {
    throw new Error('BUY_AMOUNT_SOL must be greater than 0.');
  }
  if (cfg.STOP_LOSS_PCT <= 0 || cfg.STOP_LOSS_PCT >= 100) {
    throw new Error('STOP_LOSS_PCT must be between 0 and 100 (exclusive).');
  }
  if (cfg.SLIPPAGE_BPS < 0 || cfg.SLIPPAGE_BPS > 10_000) {
    throw new Error('SLIPPAGE_BPS must be between 0 and 10000.');
  }
  const known = new Set(['pumpfun', 'raydium']);
  const unknown = cfg.SOURCES.filter((s) => !known.has(s));
  if (unknown.length) {
    throw new Error(`Unknown SOURCES entries: ${unknown.join(', ')}. Valid: pumpfun, raydium.`);
  }

  return { ...cfg, walletRequired: cfg.LIVE };
}

export function wsUrlFor(cfg: Config): string {
  if (cfg.RPC_WS_URL) return cfg.RPC_WS_URL;
  return cfg.RPC_HTTP_URL.replace(/^http/, 'ws');
}
