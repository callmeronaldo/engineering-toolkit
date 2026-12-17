import { collect, report, main } from '../../core/activity-archive.mjs';
import { source } from './source.mjs';

await main(async (cfg, output) => report(await collect(source(cfg), output)));
