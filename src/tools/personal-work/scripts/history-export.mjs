import path from 'node:path';
import { collect, report, destination, main } from '../../../core/activity-archive.mjs';
import { index } from '../../../core/archive-index.mjs';
import { source } from '../source.mjs';

const mode = process.argv.splice(2, 1)[0];
const inside = (root, file) => { const r = path.relative(root, file); return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r)); };
await main(async (cfg, output) => {
  if (mode === 'pi') {
    const selected = source(cfg);
    if (selected.scope.roots.some(root => inside(root, destination(output)))) throw new Error('output cannot be inside session root');
    return report(await collect(selected, output));
  }
  if (mode === 'index') return report(await index(cfg, output));
  throw new Error('invalid mode');
});
