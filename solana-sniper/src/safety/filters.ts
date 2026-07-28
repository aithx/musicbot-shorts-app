import type { Config } from '../config.js';
import type { FilterInput, FilterResult } from '../types.js';

interface Check {
  name: string;
  /** Return null to pass, or a string explaining the rejection. */
  run(input: FilterInput, cfg: Config): string | null;
}

const ageCheck: Check = {
  name: 'age',
  run({ candidate, now }, cfg) {
    const ageSec = (now - candidate.detectedAt) / 1000;
    if (ageSec > cfg.MAX_TOKEN_AGE_SECONDS) {
      return `token is ${ageSec.toFixed(1)}s old, max ${cfg.MAX_TOKEN_AGE_SECONDS}s`;
    }
    return null;
  },
};

const liquidityCheck: Check = {
  name: 'liquidity',
  run({ candidate }, cfg) {
    const sol = candidate.poolSol;
    if (sol === undefined) return 'pool liquidity unknown';
    if (sol < cfg.MIN_POOL_LIQUIDITY_SOL) {
      return `pool has ${sol.toFixed(2)} SOL, min ${cfg.MIN_POOL_LIQUIDITY_SOL}`;
    }
    if (sol > cfg.MAX_POOL_LIQUIDITY_SOL) {
      return `pool has ${sol.toFixed(2)} SOL, max ${cfg.MAX_POOL_LIQUIDITY_SOL}`;
    }
    return null;
  },
};

const mintAuthorityCheck: Check = {
  name: 'mint_authority',
  run({ facts }, cfg) {
    if (!cfg.REQUIRE_MINT_AUTHORITY_REVOKED) return null;
    if (!facts) return 'mint facts unavailable';
    return facts.mintAuthorityRevoked ? null : 'mint authority still active (supply can be inflated)';
  },
};

const freezeAuthorityCheck: Check = {
  name: 'freeze_authority',
  run({ facts }, cfg) {
    if (!cfg.REQUIRE_FREEZE_AUTHORITY_REVOKED) return null;
    if (!facts) return 'mint facts unavailable';
    return facts.freezeAuthorityRevoked ? null : 'freeze authority still active (your tokens can be frozen)';
  },
};

const concentrationCheck: Check = {
  name: 'holder_concentration',
  run({ facts }, cfg) {
    if (!facts) return 'mint facts unavailable';
    if (facts.top10HoldingPct === null) return null; // unknown, do not block on it
    if (facts.top10HoldingPct > cfg.MAX_TOP10_HOLDER_PCT) {
      return `top 10 holders own ${facts.top10HoldingPct.toFixed(1)}%, max ${cfg.MAX_TOP10_HOLDER_PCT}%`;
    }
    return null;
  },
};

const devHoldingCheck: Check = {
  name: 'dev_holding',
  run({ facts }, cfg) {
    if (!facts || facts.devHoldingPct === null) return null;
    if (facts.devHoldingPct > cfg.MAX_DEV_HOLDING_PCT) {
      return `creator holds ${facts.devHoldingPct.toFixed(1)}%, max ${cfg.MAX_DEV_HOLDING_PCT}%`;
    }
    return null;
  },
};

const blocklistCheck: Check = {
  name: 'name_blocklist',
  run({ candidate }, cfg) {
    if (!cfg.NAME_BLOCKLIST.length) return null;
    const haystack = `${candidate.name ?? ''} ${candidate.symbol ?? ''}`.toLowerCase();
    const hit = cfg.NAME_BLOCKLIST.find((term) => term && haystack.includes(term));
    return hit ? `name/symbol matches blocklist term "${hit}"` : null;
  },
};

export const CHECKS: Check[] = [
  ageCheck,
  liquidityCheck,
  mintAuthorityCheck,
  freezeAuthorityCheck,
  concentrationCheck,
  devHoldingCheck,
  blocklistCheck,
];

/**
 * Runs every safety check and reports all failures rather than stopping at the
 * first one, so logs show the full picture of why a token was skipped.
 */
export function evaluateCandidate(input: FilterInput, cfg: Config): FilterResult {
  const reasons: string[] = [];
  const passed: string[] = [];
  for (const check of CHECKS) {
    const failure = check.run(input, cfg);
    if (failure) reasons.push(`${check.name}: ${failure}`);
    else passed.push(check.name);
  }
  return { ok: reasons.length === 0, reasons, passed };
}
