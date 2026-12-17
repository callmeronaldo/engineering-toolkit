import fs from 'node:fs';
import { collect, report } from '../../core/activity-archive.mjs';
import { source } from './source.mjs';

export async function exportHistory(config, output) {
  if (typeof config !== 'string' || typeof output !== 'string') throw new Error('Expected config and output paths');
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(config, 'utf8')); }
  catch { throw new Error('Cannot read activity archive config'); }
  report(await collect(source(cfg), output));
}
