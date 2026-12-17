import fs from 'node:fs';
import path from 'node:path';
import { collect as write } from '../../core/activity-archive.mjs';
import { index } from '../../core/archive-index.mjs';

export async function collect(plan) {
  fs.mkdirSync(plan.output, { mode: 0o700 });
  const archives = [];
  for (const item of plan.sources) {
    if (item.file) {
      archives.push(item.file);
      continue;
    }
    const file = path.join(plan.output, item.id + '.jsonl');
    await write(item.source, file);
    archives.push(file);
  }
  return index({ instance: plan.instance, archives }, path.join(plan.output, 'index.jsonl'));
}
