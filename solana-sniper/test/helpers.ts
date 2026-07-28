import { loadConfig, type Config } from '../src/config.js';
import type { MintFacts, Position, TokenCandidate } from '../src/types.js';

/** Config built from an empty environment plus explicit overrides. */
export function testConfig(overrides: Partial<Record<string, string>> = {}): Config {
  return loadConfig({ ...overrides } as NodeJS.ProcessEnv);
}

export function candidate(over: Partial<TokenCandidate> = {}): TokenCandidate {
  return {
    mint: 'MintAAA111111111111111111111111111111111111',
    source: 'pumpfun',
    detectedAt: 1_000_000,
    symbol: 'TEST',
    name: 'Test Token',
    poolSol: 10,
    poolTokens: 1_000_000,
    bondingCurve: true,
    ...over,
  };
}

export function facts(over: Partial<MintFacts> = {}): MintFacts {
  return {
    mint: 'MintAAA111111111111111111111111111111111111',
    decimals: 6,
    supply: 1_000_000_000,
    mintAuthorityRevoked: true,
    freezeAuthorityRevoked: true,
    top10HoldingPct: 20,
    devHoldingPct: 5,
    ...over,
  };
}

export function position(over: Partial<Position> = {}): Position {
  return {
    id: 'pos-1',
    mint: 'MintAAA111111111111111111111111111111111111',
    symbol: 'TEST',
    source: 'pumpfun',
    costSol: 0.05,
    tokenAmount: 1000,
    decimals: 6,
    entryPriceSol: 0.00005,
    peakPriceSol: 0.00005,
    openedAt: 1_000_000,
    bondingCurve: true,
    ...over,
  };
}
