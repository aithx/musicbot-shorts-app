import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ClosedPosition, Position } from '../types.js';

export type JournalEntry =
  | { type: 'open'; at: number; simulated: boolean; position: Position }
  | { type: 'close'; at: number; simulated: boolean; position: ClosedPosition }
  | { type: 'skip'; at: number; mint: string; symbol?: string; reasons: string[] };

/** Append-only JSONL trade log. One line per event so it survives crashes. */
export class Journal {
  private ready: Promise<void> | null = null;

  constructor(private readonly path: string) {}

  private async ensureDir(): Promise<void> {
    this.ready ??= mkdir(dirname(this.path), { recursive: true }).then(() => undefined);
    return this.ready;
  }

  async write(entry: JournalEntry): Promise<void> {
    await this.ensureDir();
    await appendFile(this.path, JSON.stringify(entry) + '\n', 'utf8');
  }

  async readAll(): Promise<JournalEntry[]> {
    try {
      const raw = await readFile(this.path, 'utf8');
      return raw
        .split('\n')
        .filter((l) => l.trim())
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as JournalEntry];
          } catch {
            return [];
          }
        });
    } catch {
      return [];
    }
  }
}

export interface JournalSummary {
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  totalPnlSol: number;
  bestSol: number;
  worstSol: number;
  skipped: number;
  byExitReason: Record<string, number>;
}

export function summarise(entries: JournalEntry[]): JournalSummary {
  const closes = entries.filter((e): e is Extract<JournalEntry, { type: 'close' }> => e.type === 'close');
  const pnls = closes.map((c) => c.position.pnlSol);
  const wins = pnls.filter((p) => p > 0).length;

  const byExitReason: Record<string, number> = {};
  for (const c of closes) {
    byExitReason[c.position.exitReason] = (byExitReason[c.position.exitReason] ?? 0) + 1;
  }

  return {
    trades: closes.length,
    wins,
    losses: closes.length - wins,
    winRatePct: closes.length ? (wins / closes.length) * 100 : 0,
    totalPnlSol: pnls.reduce((a, b) => a + b, 0),
    bestSol: pnls.length ? Math.max(...pnls) : 0,
    worstSol: pnls.length ? Math.min(...pnls) : 0,
    skipped: entries.filter((e) => e.type === 'skip').length,
    byExitReason,
  };
}
