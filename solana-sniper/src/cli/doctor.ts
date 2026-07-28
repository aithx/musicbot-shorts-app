import { Connection } from '@solana/web3.js';
import { loadConfig, wsUrlFor } from '../config.js';
import { WSOL_MINT } from '../constants.js';
import { JupiterClient } from '../exec/jupiter.js';
import { keypairFromSecret, getSolBalance } from '../wallet.js';

const ok = (m: string) => console.log(`\x1b[32m  ok\x1b[0m   ${m}`);
const bad = (m: string) => console.log(`\x1b[31m  fail\x1b[0m ${m}`);
const info = (m: string) => console.log(`\x1b[36m  info\x1b[0m ${m}`);

/** Verifies config and every external dependency before you trust it with money. */
async function main(): Promise<void> {
  console.log('\nsolana-sniper doctor\n');

  let cfg;
  try {
    cfg = loadConfig();
    ok('config parsed');
  } catch (err) {
    bad(`config invalid\n${(err as Error).message}`);
    process.exit(1);
  }

  info(`mode: ${cfg.LIVE ? 'LIVE TRADING' : 'dry run'}`);
  info(`sources: ${cfg.SOURCES.join(', ')}`);

  const connection = new Connection(cfg.RPC_HTTP_URL, { commitment: 'confirmed', wsEndpoint: wsUrlFor(cfg) });
  try {
    const slot = await connection.getSlot();
    ok(`RPC reachable (slot ${slot})`);
  } catch (err) {
    bad(`RPC unreachable: ${(err as Error).message}`);
  }

  const jupiter = new JupiterClient(cfg.JUPITER_API_URL);
  const quote = await jupiter.quote({
    inputMint: WSOL_MINT,
    outputMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
    amount: 100_000_000n,
    slippageBps: 100,
  });
  if (quote) ok(`Jupiter quote API reachable (${cfg.JUPITER_API_URL})`);
  else bad(`Jupiter quote API unreachable or rate limited (${cfg.JUPITER_API_URL})`);

  if (cfg.WALLET_PRIVATE_KEY) {
    try {
      const kp = keypairFromSecret(cfg.WALLET_PRIVATE_KEY);
      const balance = await getSolBalance(connection, kp.publicKey);
      ok(`wallet loaded ${kp.publicKey.toBase58()} (${balance.toFixed(4)} SOL)`);
      const needed = cfg.BUY_AMOUNT_SOL + cfg.PRIORITY_FEE_SOL + cfg.MIN_WALLET_RESERVE_SOL;
      if (balance < needed) bad(`balance below ${needed.toFixed(4)} SOL needed for one trade + reserve`);
    } catch (err) {
      bad(`wallet key invalid: ${(err as Error).message}`);
    }
  } else {
    info('no wallet configured (fine for dry run)');
  }

  const worstCase = cfg.BUY_AMOUNT_SOL * cfg.MAX_CONCURRENT_POSITIONS;
  console.log('');
  info(`max SOL exposed at once: ${worstCase.toFixed(4)}`);
  info(`daily loss limit: ${cfg.MAX_DAILY_LOSS_SOL} SOL`);
  console.log('');
  process.exit(0);
}

void main();
