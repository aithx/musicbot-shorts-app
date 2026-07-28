import { describe, expect, it } from 'vitest';
import { evaluateCandidate } from '../src/safety/filters.js';
import { candidate, facts, testConfig } from './helpers.js';

const NOW = 1_000_000;

describe('evaluateCandidate', () => {
  it('accepts a clean, fresh, well-distributed launch', () => {
    const res = evaluateCandidate({ candidate: candidate(), facts: facts(), now: NOW }, testConfig());
    expect(res.reasons).toEqual([]);
    expect(res.ok).toBe(true);
  });

  it('rejects a token that is older than the age window', () => {
    const cfg = testConfig({ MAX_TOKEN_AGE_SECONDS: '30' });
    const res = evaluateCandidate(
      { candidate: candidate({ detectedAt: NOW - 60_000 }), facts: facts(), now: NOW },
      cfg,
    );
    expect(res.ok).toBe(false);
    expect(res.reasons.join()).toContain('age');
  });

  it('rejects pools below the liquidity floor and above the ceiling', () => {
    const cfg = testConfig({ MIN_POOL_LIQUIDITY_SOL: '5', MAX_POOL_LIQUIDITY_SOL: '100' });
    const thin = evaluateCandidate({ candidate: candidate({ poolSol: 1 }), facts: facts(), now: NOW }, cfg);
    const fat = evaluateCandidate({ candidate: candidate({ poolSol: 500 }), facts: facts(), now: NOW }, cfg);
    expect(thin.ok).toBe(false);
    expect(fat.ok).toBe(false);
    expect(thin.reasons.join()).toContain('min 5');
    expect(fat.reasons.join()).toContain('max 100');
  });

  it('rejects unknown liquidity rather than assuming it is fine', () => {
    const res = evaluateCandidate(
      { candidate: candidate({ poolSol: undefined }), facts: facts(), now: NOW },
      testConfig(),
    );
    expect(res.ok).toBe(false);
    expect(res.reasons.join()).toContain('liquidity unknown');
  });

  it('rejects a live mint authority when required to be revoked', () => {
    const res = evaluateCandidate(
      { candidate: candidate(), facts: facts({ mintAuthorityRevoked: false }), now: NOW },
      testConfig(),
    );
    expect(res.ok).toBe(false);
    expect(res.reasons.join()).toContain('mint authority still active');
  });

  it('rejects a live freeze authority when required to be revoked', () => {
    const res = evaluateCandidate(
      { candidate: candidate(), facts: facts({ freezeAuthorityRevoked: false }), now: NOW },
      testConfig(),
    );
    expect(res.ok).toBe(false);
    expect(res.reasons.join()).toContain('freeze authority still active');
  });

  it('allows live authorities when the operator disables those checks', () => {
    const cfg = testConfig({
      REQUIRE_MINT_AUTHORITY_REVOKED: 'false',
      REQUIRE_FREEZE_AUTHORITY_REVOKED: 'false',
    });
    const res = evaluateCandidate(
      {
        candidate: candidate(),
        facts: facts({ mintAuthorityRevoked: false, freezeAuthorityRevoked: false }),
        now: NOW,
      },
      cfg,
    );
    expect(res.ok).toBe(true);
  });

  it('rejects concentrated supply', () => {
    const cfg = testConfig({ MAX_TOP10_HOLDER_PCT: '50' });
    const res = evaluateCandidate({ candidate: candidate(), facts: facts({ top10HoldingPct: 85 }), now: NOW }, cfg);
    expect(res.ok).toBe(false);
    expect(res.reasons.join()).toContain('top 10 holders own 85.0%');
  });

  it('does not block on unknown holder concentration', () => {
    const res = evaluateCandidate(
      { candidate: candidate(), facts: facts({ top10HoldingPct: null }), now: NOW },
      testConfig(),
    );
    expect(res.ok).toBe(true);
  });

  it('rejects an oversized dev bag', () => {
    const cfg = testConfig({ MAX_DEV_HOLDING_PCT: '10' });
    const res = evaluateCandidate({ candidate: candidate(), facts: facts({ devHoldingPct: 40 }), now: NOW }, cfg);
    expect(res.ok).toBe(false);
    expect(res.reasons.join()).toContain('creator holds 40.0%');
  });

  it('rejects blocklisted names case-insensitively', () => {
    const cfg = testConfig({ NAME_BLOCKLIST: 'rug,Scam' });
    const res = evaluateCandidate(
      { candidate: candidate({ name: 'Totally Not A SCAM' }), facts: facts(), now: NOW },
      cfg,
    );
    expect(res.ok).toBe(false);
    expect(res.reasons.join()).toContain('blocklist');
  });

  it('reports every failure at once instead of stopping at the first', () => {
    const cfg = testConfig({ MAX_TOP10_HOLDER_PCT: '50', MIN_POOL_LIQUIDITY_SOL: '20' });
    const res = evaluateCandidate(
      {
        candidate: candidate({ poolSol: 1 }),
        facts: facts({ mintAuthorityRevoked: false, top10HoldingPct: 90 }),
        now: NOW,
      },
      cfg,
    );
    expect(res.reasons.length).toBeGreaterThanOrEqual(3);
  });

  it('treats missing mint facts as a rejection when authority checks are on', () => {
    const res = evaluateCandidate({ candidate: candidate(), facts: null, now: NOW }, testConfig());
    expect(res.ok).toBe(false);
    expect(res.reasons.join()).toContain('mint facts unavailable');
  });
});
