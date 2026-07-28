import { describe, expect, it } from 'vitest';
import { priceFromCurve, toCandidate, type PumpEvent } from '../src/sources/pumpfun.js';
import { extractPoolInit, isPoolInitLog, RAYDIUM_AUTHORITY } from '../src/sources/raydium.js';
import { WSOL_MINT } from '../src/constants.js';

describe('priceFromCurve', () => {
  it('derives SOL per token from bonding curve reserves', () => {
    expect(priceFromCurve({ vSolInBondingCurve: 30, vTokensInBondingCurve: 1_000_000 })).toBeCloseTo(0.00003);
  });

  it('returns null when reserves are missing or zero', () => {
    expect(priceFromCurve({})).toBeNull();
    expect(priceFromCurve({ vSolInBondingCurve: 30 })).toBeNull();
    expect(priceFromCurve({ vSolInBondingCurve: 30, vTokensInBondingCurve: 0 })).toBeNull();
  });
});

describe('toCandidate', () => {
  const base: PumpEvent = {
    txType: 'create',
    mint: 'Mint111',
    name: 'Doge Killer',
    symbol: 'DOGEK',
    traderPublicKey: 'Dev111',
    vSolInBondingCurve: 30,
    vTokensInBondingCurve: 1_000_000,
    pool: 'pump',
  };

  it('normalises a create event and marks it as bonding curve', () => {
    const c = toCandidate(base, 5_000)!;
    expect(c.mint).toBe('Mint111');
    expect(c.symbol).toBe('DOGEK');
    expect(c.creator).toBe('Dev111');
    expect(c.poolSol).toBe(30);
    expect(c.bondingCurve).toBe(true);
    expect(c.detectedAt).toBe(5_000);
  });

  it('marks migrated tokens as no longer on the curve', () => {
    expect(toCandidate({ ...base, txType: 'migrate', pool: 'raydium' }, 0)!.bondingCurve).toBe(false);
  });

  it('rejects events without a mint', () => {
    expect(toCandidate({ txType: 'create' }, 0)).toBeNull();
  });
});

describe('isPoolInitLog', () => {
  it('detects raydium pool initialisation logs', () => {
    expect(isPoolInitLog(['Program log: initialize2: InitializeInstruction2'])).toBe(true);
    expect(isPoolInitLog(['Program log: ray_log: swap'])).toBe(false);
  });
});

describe('extractPoolInit', () => {
  const vault = (mint: string, amount: number) => ({
    mint,
    owner: RAYDIUM_AUTHORITY,
    uiTokenAmount: { uiAmount: amount },
  });

  it('picks the non-WSOL side as the new token and reads pool depth', () => {
    const init = extractPoolInit([vault(WSOL_MINT, 25), vault('NewMint111', 1_000_000)]);
    expect(init).toEqual({ mint: 'NewMint111', poolSol: 25, poolTokens: 1_000_000 });
  });

  it('ignores balances not owned by the raydium authority', () => {
    const init = extractPoolInit([
      { mint: WSOL_MINT, owner: 'SomeUser', uiTokenAmount: { uiAmount: 25 } },
      vault('NewMint111', 1_000_000),
    ]);
    expect(init).toBeNull();
  });

  it('skips pools that are not quoted in SOL', () => {
    expect(extractPoolInit([vault('UsdcMint', 100), vault('NewMint111', 1_000_000)])).toBeNull();
  });

  it('skips empty pools and missing data', () => {
    expect(extractPoolInit([vault(WSOL_MINT, 0), vault('NewMint111', 1_000)])).toBeNull();
    expect(extractPoolInit([])).toBeNull();
    expect(extractPoolInit(null)).toBeNull();
  });
});
