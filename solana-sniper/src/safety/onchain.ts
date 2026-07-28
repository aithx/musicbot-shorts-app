import { Connection, PublicKey } from '@solana/web3.js';
import { log } from '../logger.js';
import type { MintFacts } from '../types.js';

interface ParsedMintInfo {
  decimals: number;
  supply: string;
  mintAuthority: string | null;
  freezeAuthority: string | null;
}

function parseMintAccount(value: unknown): ParsedMintInfo | null {
  const info = (value as { data?: { parsed?: { type?: string; info?: ParsedMintInfo } } })?.data?.parsed;
  if (!info || info.type !== 'mint' || !info.info) return null;
  return info.info;
}

/** Fraction of supply, expressed 0-100. Returns null when supply is unknown. */
function pctOfSupply(amount: number, supply: number): number | null {
  if (!Number.isFinite(supply) || supply <= 0) return null;
  return (amount / supply) * 100;
}

/**
 * Reads the authority and distribution facts we gate entries on. Every lookup
 * is best-effort: a partial picture is reported as nulls so the filter layer
 * can decide what is fatal, rather than throwing away the candidate here.
 */
export async function fetchMintFacts(
  connection: Connection,
  mint: string,
  creator?: string,
): Promise<MintFacts | null> {
  let mintKey: PublicKey;
  try {
    mintKey = new PublicKey(mint);
  } catch {
    return null;
  }

  const account = await connection.getParsedAccountInfo(mintKey).catch(() => null);
  const parsed = parseMintAccount(account?.value);
  if (!parsed) {
    log.debug('mint account not parseable', { mint });
    return null;
  }

  const decimals = parsed.decimals;
  const supply = Number(parsed.supply) / 10 ** decimals;

  const facts: MintFacts = {
    mint,
    decimals,
    supply,
    mintAuthorityRevoked: parsed.mintAuthority === null,
    freezeAuthorityRevoked: parsed.freezeAuthority === null,
    top10HoldingPct: null,
    devHoldingPct: null,
  };

  const largest = await connection.getTokenLargestAccounts(mintKey).catch(() => null);
  if (largest?.value?.length) {
    const top10 = largest.value.slice(0, 10).reduce((sum, a) => sum + (a.uiAmount ?? 0), 0);
    facts.top10HoldingPct = pctOfSupply(top10, supply);
  }

  if (creator) {
    try {
      const owner = new PublicKey(creator);
      const accounts = await connection.getParsedTokenAccountsByOwner(owner, { mint: mintKey });
      const held = accounts.value.reduce((sum, a) => {
        const amt = (a.account.data.parsed as { info?: { tokenAmount?: { uiAmount?: number | null } } })?.info
          ?.tokenAmount?.uiAmount;
        return sum + (amt ?? 0);
      }, 0);
      facts.devHoldingPct = pctOfSupply(held, supply);
    } catch {
      // Creator may not be a valid pubkey, or the RPC may reject the scan.
    }
  }

  return facts;
}
