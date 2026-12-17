import { main, report } from '../../core/activity-archive.mjs';
import { plan } from './sources.mjs';
import { collect } from './collect.mjs';

await main(async (config, output) => report(await collect(await plan(config, output))));
