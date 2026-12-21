import fs from 'node:fs';
import path from 'node:path';
import { requireStrings, requireIdentity, digest, record, textField, timeField, idField, booleanOption, utf8Lines, InvalidUtf8 } from '../../core/activity-archive.mjs';
import { keys } from '../../core/files.mjs';

const inside = (root, file) => { const r = path.relative(root, file); return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r)); };
function* walk(dir, archive) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name)); }
  catch { archive.fail('directory-unreadable'); return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isSymbolicLink()) { archive.fail('linked-source-skipped'); continue; }
    if (e.isDirectory()) {
      // pi-subagents writes prompt transcripts beside sessions; they are artifacts, not session logs.
      if (e.name === 'subagent-artifacts') continue;
      yield* walk(full, archive);
    }
    else if (e.isFile() && e.name.endsWith('.jsonl')) yield full;
  }
}
function contentText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.filter(v => v?.type === 'text' && typeof v.text === 'string').map(v => v.text).join('\n');
  return null;
}
export function source(cfg) {
  keys(cfg, ['instance', 'roots', 'projectRoots', 'includeText', 'includeToolText'], 'pi config');
  const instance = requireIdentity(cfg.instance), roots = [];
  const seenRoots = new Set();
  for (const p of requireStrings(cfg.roots, 'roots')) {
    if (!path.isAbsolute(p)) throw new Error('invalid root');
    const resolved = path.resolve(p);
    if (fs.realpathSync(p) !== resolved || !fs.statSync(resolved).isDirectory()) throw new Error('invalid root');
    if (seenRoots.has(resolved)) throw new Error('Invalid roots');
    seenRoots.add(resolved); roots.push(resolved);
  }
  const projects = [], seenProjects = new Set();
  for (const p of requireStrings(cfg.projectRoots, 'projectRoots')) {
    if (!path.isAbsolute(p)) throw new Error('invalid project root');
    const resolved = path.resolve(p);
    if (seenProjects.has(resolved)) throw new Error('Invalid projectRoots');
    seenProjects.add(resolved); projects.push(resolved);
  }
  const includeText = booleanOption(cfg.includeText, 'includeText');
  const includeToolText = booleanOption(cfg.includeToolText, 'includeToolText');
  return {
    source: 'pi', instance, scope: { roots, projectRoots: projects, includeText, includeToolText },
    limitations: ['local-session-files-only', 'explicit-project-scope', 'tool-arguments-not-copied', 'non-text-content-not-copied', 'session-tree-not-validated'],
    async collect(archive) {
      for (const root of roots) for (const file of walk(root, archive)) {
        let header = null, lineNo = 0, headerInvalid = false;
        const fileRef = digest(file);
        const proxyCounts = new Map();
        const iterator = utf8Lines(file)[Symbol.asyncIterator]();
        try {
          while (true) {
            let step;
            try { step = await iterator.next(); }
            catch (error) {
              if (error instanceof InvalidUtf8) archive.fail('invalid-jsonl', { file: fileRef, line: lineNo + 1 });
              else archive.fail('session-read-failed', fileRef);
              break;
            }
            if (step.done) break;
            const line = step.value;
            lineNo++;
            if (!line.trim()) continue;
            let entry;
            try { entry = JSON.parse(line); }
            catch { archive.fail('invalid-jsonl', { file: fileRef, line: lineNo }); continue; }
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { archive.fail('invalid-session-entry', { file: fileRef, line: lineNo }); continue; }
            if (!header) {
              if (entry.type !== 'session' || typeof entry.id !== 'string' || !entry.id.trim() ||
                  typeof entry.cwd !== 'string' || !path.isAbsolute(entry.cwd)) {
                archive.fail('missing-session-header', fileRef); headerInvalid = true; break;
              }
              header = entry;
              if (!projects.some(p => inside(p, path.resolve(header.cwd)))) break;
              const omissions = [];
              const occurred = timeField(header.timestamp, omissions);
              if (occurred === undefined) archive.fail('invalid-session-header', { file: fileRef, field: 'occurred_at' });
              archive.add(record('pi', instance, 'session', header.id, { project_ref: header.cwd, actor_id: null,
                occurred_at: occurred ?? null,
                refs: [], payload: { version: header.version, parent_session: typeof header.parentSession === 'string' ? digest(header.parentSession) : null }, omissions }));
              continue;
            }
            const proxy = typeof entry.id !== 'string' || !entry.id.trim();
            let id = entry.id;
            if (proxy) {
              const signature = digest([entry.type ?? null, entry.timestamp ?? null, entry.parentId ?? null, entry.message ?? entry.summary ?? null]);
              const occurrence = proxyCounts.get(signature) ?? 0;
              proxyCounts.set(signature, occurrence + 1);
              id = 'legacy-' + digest([signature, occurrence]);
            }
            const message = entry.message && typeof entry.message === 'object' && !Array.isArray(entry.message) ? entry.message : {};
            const role = message.role ?? null, omissions = [];
            if (proxy) omissions.push('id:proxy');
            const occurred = timeField(entry.timestamp ?? message.timestamp, omissions);
            if (occurred === undefined) archive.fail('invalid-session-entry', { file: fileRef, line: lineNo, field: 'occurred_at' });
            const actor = role === 'user' ? 'self-candidate' : idField(role, omissions);
            if (actor === undefined) archive.fail('invalid-session-entry', { file: fileRef, line: lineNo, field: 'actor_id' });
            const type = typeof entry.type === 'string' ? entry.type : 'unknown';
            const tool = role === 'toolResult' || type === 'toolResult';
            const body = contentText(message.content) ?? (typeof entry.summary === 'string' ? entry.summary : null);
            const toolCalls = Array.isArray(message.content) ? message.content.filter(v => v?.type === 'toolCall').map(v => ({ id: v.id, name: v.name })) : [];
            if (toolCalls.length) omissions.push('tool-arguments:not-copied');
            if (Array.isArray(message.content) && message.content.some(v => v?.type !== 'text' && v?.type !== 'toolCall')) omissions.push('non-text-content:not-copied');
            archive.add(record('pi', instance, 'entry', header.id + ':' + id, { project_ref: header.cwd,
              actor_id: actor ?? null, occurred_at: occurred ?? null,
              refs: ['pi:session:' + header.id, ...(typeof entry.parentId === 'string' ? ['pi:entry:' + header.id + ':' + entry.parentId] : [])],
              payload: { session_id: header.id, entry_id: id, parent_id: entry.parentId ?? null, entry_type: type, role,
                text: textField(body, includeText && (!tool || includeToolText), omissions, 'text'),
                tool_calls: toolCalls, tool_name: message.toolName ?? null, tool_call_id: message.toolCallId ?? null,
                is_error: message.isError ?? null }, omissions }));
          }
          if (!header && !headerInvalid) archive.fail('missing-or-empty-session-header', fileRef);
        } finally {
          await iterator.return?.();
        }
      }
    }
  };
}
