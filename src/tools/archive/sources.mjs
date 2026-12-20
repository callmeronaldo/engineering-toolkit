import fs from 'node:fs';
import path from 'node:path';
import { destination, requireIdentity } from '../../core/activity-archive.mjs';
import { filePath } from '../../core/archive-index.mjs';
import { keys, object } from '../../core/files.mjs';

const registry = {
  redmine: { module: 'redmine', action: 'create.activity-archive', load: () => import('../redmine/source.mjs') },
  gitlab: { module: 'gitlab', action: 'history-export', load: () => import('../gitlab/source.mjs') },
  pi: { module: 'personal-work', action: 'pi-history-export', load: () => import('../personal-work/source.mjs') }
};

function within(root, file) {
  const relative = path.relative(root, file);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

export async function plan(config, output, authorize = () => {}) {
  keys(config, ['instance', 'sources'], 'archive config');
  const instance = requireIdentity(config.instance), target = destination(output);
  if (fs.lstatSync(target, { throwIfNoEntry: false })) throw new Error('Output directory already exists');
  if (!Array.isArray(config.sources) || !config.sources.length) throw new Error('Expected at least one source');
  const ids = new Set(), paths = new Set(), sources = [];
  for (const item of config.sources) {
    if (!object(item) || typeof item.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(item.id) ||
        item.id === 'index' || ids.has(item.id)) throw new Error('Invalid, reserved or duplicate source id');
    ids.add(item.id);
    if (item.type === 'file') {
      keys(item, ['id', 'type', 'path'], 'file source');
      const file = filePath(item.path);
      if (paths.has(file)) throw new Error('Duplicate input archive');
      paths.add(file);
      sources.push({ id: item.id, file });
      continue;
    }
    keys(item, ['id', 'type', 'config'], 'source');
    if (!Object.hasOwn(registry, item.type) || !object(item.config)) throw new Error('Unknown source type or invalid source config');
    const adapter = registry[item.type];
    authorize(adapter.module, adapter.action);
    const { source } = await adapter.load();
    const selected = source(item.config);
    if (selected.source === 'pi' && selected.scope.roots.some(root => within(root, target))) {
      throw new Error('Output cannot be inside session root');
    }
    sources.push({ id: item.id, source: selected });
  }
  return { instance, output: target, sources };
}
