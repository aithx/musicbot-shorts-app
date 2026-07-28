export type Source = 'pumpfun' | 'raydium';

/** A freshly detected token, normalised across sources. */
export interface TokenCandidate {
  mint: string;
  source: Source;
  /** ms epoch when we observed it. */
  detectedAt: number;
  name?: string;
  symbol?: string;
  /** Creator / deployer wallet, when the source reports one. */
  creator?: string;
  /** SOL side of the pool or bonding curve, in SOL. */
  poolSol?: number;
  /** Token side of the pool or bonding curve, in whole tokens. */
  poolTokens?: number;
  /** Set when the token still trades on a pump.fun bonding curve. */
  bondingCurve?: boolean;
  /** Raydium pool address, when applicable. */
  poolAddress?: string;
  raw?: unknown;
}

/** On-chain facts we gather before deciding to buy. */
export interface MintFacts {
  mint: string;
  decimals: number;
  supply: number;
  mintAuthorityRevoked: boolean;
  freezeAuthorityRevoked: boolean;
  /** 0-100. Share of supply held by the largest 10 accounts. */
  top10HoldingPct: number | null;
  /** 0-100. Share of supply held by the creator wallet, if known. */
  devHoldingPct: number | null;
}

export interface FilterInput {
  candidate: TokenCandidate;
  facts: MintFacts | null;
  now: number;
}

export interface FilterResult {
  ok: boolean;
  /** Reasons the candidate was rejected. Empty when ok. */
  reasons: string[];
  /** Checks that passed, useful for logs and tuning. */
  passed: string[];
}

export type ExitReason = 'take_profit' | 'stop_loss' | 'trailing_stop' | 'timeout' | 'manual' | 'shutdown';

export interface Position {
  id: string;
  mint: string;
  symbol?: string;
  source: Source;
  /** SOL actually spent (including fees we know about). */
  costSol: number;
  /** Whole tokens held. */
  tokenAmount: number;
  decimals: number;
  entryPriceSol: number;
  /** Highest price seen since entry, for the trailing stop. */
  peakPriceSol: number;
  openedAt: number;
  bondingCurve: boolean;
  buySignature?: string;
}

export interface ClosedPosition extends Position {
  closedAt: number;
  exitReason: ExitReason;
  exitPriceSol: number;
  proceedsSol: number;
  pnlSol: number;
  pnlPct: number;
  sellSignature?: string;
}

export interface ExitDecision {
  shouldExit: boolean;
  reason?: ExitReason;
}

export interface SwapRequest {
  mint: string;
  side: 'buy' | 'sell';
  /** For buys: SOL to spend. For sells: whole tokens to sell. */
  amount: number;
  decimals: number;
  slippageBps: number;
  bondingCurve: boolean;
}

export interface SwapResult {
  ok: boolean;
  signature?: string;
  /** For buys: whole tokens received. For sells: SOL received. */
  received: number;
  /** Effective price in SOL per token. */
  priceSol: number;
  error?: string;
  simulated: boolean;
}

export interface PriceQuery {
  mint: string;
  decimals: number;
  /** Size we would actually sell, so the quote includes real price impact. */
  tokenAmount: number;
  bondingCurve: boolean;
}

export interface PriceFeed {
  /** SOL per whole token, or null when no route/price is available. */
  getPriceSol(query: PriceQuery): Promise<number | null>;
}

export interface Executor {
  readonly simulated: boolean;
  swap(req: SwapRequest): Promise<SwapResult>;
}
