import { collect, report, readConfigFile } from '../../core/activity-archive.mjs';
import { source } from './source.mjs';

export async function exportHistory(config, output) {
  if (typeof config !== 'string' || typeof output !== 'string') throw new Error('Expected config and output paths');
  const cfg = readConfigFile(config);
  report(await collect(source(cfg), output));
}
