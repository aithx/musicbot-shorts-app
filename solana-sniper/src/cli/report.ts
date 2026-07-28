import { loadConfig } from '../config.js';
import { Journal, summarise } from '../store/journal.js';

/** Prints PnL stats from the trade journal so you can tune filters and exits. */
async function main(): Promise<void> {
  const cfg = loadConfig();
  const journal = new Journal(cfg.JOURNAL_PATH);
  const entries = await journal.readAll();

  if (!entries.length) {
    console.log(`no journal entries at ${cfg.JOURNAL_PATH}`);
    return;
  }

  const s = summarise(entries);
  const sign = s.totalPnlSol >= 0 ? '+' : '';

  console.log(`\ntrade report  (${cfg.JOURNAL_PATH})\n`);
  console.log(`  trades closed   ${s.trades}`);
  console.log(`  wins / losses   ${s.wins} / ${s.losses}`);
  console.log(`  win rate        ${s.winRatePct.toFixed(1)}%`);
  console.log(`  total pnl       ${sign}${s.totalPnlSol.toFixed(5)} SOL`);
  console.log(`  best / worst    +${s.bestSol.toFixed(5)} / ${s.worstSol.toFixed(5)} SOL`);
  console.log(`  candidates skipped ${s.skipped}`);

  if (Object.keys(s.byExitReason).length) {
    console.log('\n  exits by reason');
    for (const [reason, count] of Object.entries(s.byExitReason).sort((a, b) => b[1] - a[1])) {
      console.log(`    ${reason.padEnd(14)} ${count}`);
    }
  }

  // The most common rejection reasons show which filter is doing the work.
  const skipCounts = new Map<string, number>();
  for (const e of entries) {
    if (e.type !== 'skip') continue;
    for (const r of e.reasons) {
      const key = r.split(':')[0] ?? r;
      skipCounts.set(key, (skipCounts.get(key) ?? 0) + 1);
    }
  }
  if (skipCounts.size) {
    console.log('\n  top skip reasons');
    for (const [reason, count] of [...skipCounts].sort((a, b) => b[1] - a[1]).slice(0, 8)) {
      console.log(`    ${reason.padEnd(22)} ${count}`);
    }
  }
  console.log('');
}

void main();
