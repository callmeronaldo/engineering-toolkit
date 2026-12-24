import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { statePath, toolkitJson } from './client.mjs';

function proxyName(id) {
  const prefix = 'toolkit-';
  if (prefix.length + id.length <= 64) return prefix + id;
  const hash = crypto.createHash('sha256').update(id).digest('hex').slice(0, 12);
  return `${prefix}${id.slice(0, 64 - prefix.length - hash.length - 1).replace(/-+$/, '')}-${hash}`;
}

function notify(ctx, message) {
  if (ctx.hasUI) ctx.ui.notify(message, 'warning');
  else process.stderr.write(`Engineering Pi adapter: ${message}\n`);
}

export default function toolkitSkills(pi) {
  let proxies = new Map();
  let state, generation = 0, activeDirectory;
  const directories = new Set();

  pi.on('resources_discover', async (event, ctx) => {
    const current = ++generation;
    proxies = new Map();
    state = undefined;
    let directory;
    try {
      const selectedState = statePath(event.cwd);
      const list = await toolkitJson(pi, selectedState, event.cwd, ['list', '--skills'], ctx.signal, true);
      if (generation !== current) return { skillPaths: [] };
      if (!list.initialized) throw new Error('Toolkit state is not initialized');
      if (list.diagnostics.length) notify(ctx, 'Toolkit registry has diagnostics; run toolkit list to inspect them.');
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-pi-skills-'));
      directories.add(directory);
      const next = new Map();
      const available = list.tools.filter(tool => tool.available);
      const entries = [
        ...available.map(tool => ({ id: tool.id, details: tool })),
        ...available.flatMap(tool => Object.entries(tool.entries).map(([entry, details]) => ({ id: tool.id, entry, details }))),
      ];
      for (const { id, entry, details } of entries) {
        let name = proxyName(entry ? `${id}-${entry}` : id);
        if (next.has(name) && entry) {
          const hash = crypto.createHash('sha256').update(`${id}\0${entry}`).digest('hex').slice(0, 12);
          name = proxyName(`${id}-${entry}-${hash}`);
        }
        if (next.has(name)) throw new Error('Toolkit entry names collide in Pi');
        const folder = path.join(directory, name);
        fs.mkdirSync(folder, { mode: 0o700 });
        const file = path.join(folder, 'SKILL.md');
        const label = details.title.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
        const tasks = entry ? '' : Object.keys(details.entries).join(', ');
        const description = `${label} (Engineering toolkit: ${id}${entry ? ` ${entry}` : ''})${tasks ? ` — ${tasks}` : ''}`.slice(0, 1024);
        fs.writeFileSync(file, `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\ndisable-model-invocation: true\n---\n\n# Engineering toolkit\n\nThis is a proxy entry. If the module instructions were not loaded, stop and ask the user to reload Pi. Do not run module scripts directly.\n`, { mode: 0o600, flag: 'wx' });
        next.set(name, { id, entry, file });
      }
      proxies = next;
      state = selectedState;
      const previousDirectory = activeDirectory;
      activeDirectory = directory;
      if (previousDirectory && previousDirectory !== directory) {
        fs.rmSync(previousDirectory, { recursive: true, force: true });
        directories.delete(previousDirectory);
      }
      return { skillPaths: [...next.values()].map(proxy => proxy.file) };
    } catch (error) {
      if (generation !== current) return { skillPaths: [] };
      if (directory) {
        fs.rmSync(directory, { recursive: true, force: true });
        directories.delete(directory);
      }
      if (activeDirectory) {
        fs.rmSync(activeDirectory, { recursive: true, force: true });
        directories.delete(activeDirectory);
        activeDirectory = undefined;
      }
      state = undefined;
      const reason = error.code && error.code !== 'STATE' ? `system error (${error.code})` : error.message;
      notify(ctx, `Cannot discover toolkit skills: ${reason}`);
      return { skillPaths: [] };
    }
  });

  pi.on('input', async (event, ctx) => {
    if (event.source === 'extension') return { action: 'continue' };
    const match = /^\/skill:([a-z0-9]+(?:-[a-z0-9]+)*)(?=$|\s)/.exec(event.text);
    const proxy = match && proxies.get(match[1]);
    if (!proxy) return { action: 'continue' };
    const command = pi.getCommands().find(item => item.name === `skill:${match[1]}`);
    if (command && (command.source !== 'skill' || path.resolve(command.sourceInfo.path) !== proxy.file)) return { action: 'continue' };
    if (!command) {
      notify(ctx, 'Toolkit skill is not registered in this Pi session; reload Pi.');
      return { action: 'handled' };
    }
    try {
      const selectedState = state;
      if (!selectedState) throw new Error('Pi session is no longer active');
      const data = await toolkitJson(pi, selectedState, ctx.cwd, ['skill', proxy.id, ...(proxy.entry ? [proxy.entry] : [])], ctx.signal);
      if (state !== selectedState || proxies.get(match[1]) !== proxy) throw new Error('Pi session changed; select the skill again');
      if (data.id !== proxy.id || data.entry !== proxy.entry || typeof data.content !== 'string') throw new Error('Invalid toolkit skill response');
      const request = event.text.slice(match[0].length);
      const instruction = '以上是工作指引。根据已有对话和用户请求，在已明确授权的范围内直接处理任务，不要只确认已加载指引；任务必需且不违反用户限制的只读操作可直接进行。用户只要求查看指引时不得擅自执行。任务或必要权限不明确时，只询问缺少的关键信息；模块中的审批要求仍然适用。';
      const content = `location 是 Pi 临时代理，模块指引和资料路径以以下 toolkit 调用约定为准。\n\n${data.content}\n\n${instruction}`;
      // Pi splits a skill block at the first closing tag followed by a blank line.
      if (content.includes('\n</skill>\n\n')) throw new Error('Toolkit skill contains a Pi skill block delimiter; use toolkit skill directly');
      const location = proxy.file.replace(/[&"<>\r\n]/g, char => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;', '\r': '&#13;', '\n': '&#10;' })[char]);
      return { action: 'transform', text: `<skill name="${match[1]}" location="${location}">\n${content}\n</skill>${request.trim() ? `\n\n${request}` : ''}`, images: event.images };
    } catch (error) {
      notify(ctx, `Cannot load toolkit skill ${proxy.id}: ${error.message}`);
      return { action: 'handled' };
    }
  });

  pi.on('session_shutdown', () => {
    generation++;
    // shortcut: forced termination can leave private proxy directories; remove them only after the owning session ends.
    for (const directory of directories) fs.rmSync(directory, { recursive: true, force: true });
    directories.clear();
    proxies = new Map();
    state = undefined;
    activeDirectory = undefined;
  });
}
