import { runBot } from './bot.js';
import { log } from './logger.js';

runBot().catch((err: Error) => {
  log.error('fatal', { error: err.message });
  process.exit(1);
});
