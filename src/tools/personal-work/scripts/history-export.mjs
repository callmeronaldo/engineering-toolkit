import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { requireStrings, requireIdentity, digest, record, textField, outputArchive, finish, main } from '../../../core/activity-archive.mjs';

const mode = process.argv.splice(2, 1)[0];
const inside = (root, file) => { const r = path.relative(root, file); return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r)); };
function filePath(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('absolute path required');
  const resolved = fs.realpathSync(value);
  if (resolved !== path.resolve(value) || !fs.statSync(resolved).isFile()) throw new Error('linked or nonregular source');
  return resolved;
}
async function* lines(file) {
  const stream = fs.createReadStream(file, { encoding: 'utf8' });
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  try { for await (const line of reader) yield line; }
  finally { reader.close(); stream.destroy(); }
}
function* walk(dir, archive) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name)); }
  catch { archive.fail('directory-unreadable'); return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isSymbolicLink()) { archive.fail('linked-source-skipped'); continue; }
    if (e.isDirectory()) yield* walk(full, archive);
    else if (e.isFile() && e.name.endsWith('.jsonl')) yield full;
  }
}
function contentText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.filter(v => v?.type === 'text' && typeof v.text === 'string').map(v => v.text).join('\n');
  return null;
}
async function pi(cfg, output) {
  const instance = requireIdentity(cfg.instance), roots = [...requireStrings(cfg.roots, 'roots')].map(p => {
    if (!path.isAbsolute(p) || fs.realpathSync(p) !== path.resolve(p) || !fs.statSync(p).isDirectory()) throw new Error('invalid root');
    return p;
  });
  const projects = [...requireStrings(cfg.projectRoots, 'projectRoots')].map(p => {
    if (!path.isAbsolute(p)) throw new Error('invalid project root'); return path.resolve(p);
  });
  if (roots.some(r => inside(r, path.resolve(output)))) throw new Error('output cannot be inside session root');
  const includeText = cfg.includeText === true, includeToolText = cfg.includeToolText === true;
  const archive = outputArchive(output, 'pi', instance, { roots: roots.length, projectRoots: projects.length, includeText, includeToolText },
    ['explicit-project-path-allowlist', 'all-parseable-entries-including-branches', 'no-deleted-history-recovery', 'non-text-payloads-not-copied', 'legacy-ids-derived']);
  for (const root of roots) for (const file of walk(root, archive)) {
    let header = null, lineNo = 0, allowed = false;
    try {
      for await (const line of lines(file)) {
        lineNo++;
        if (!line.trim()) continue;
        let entry;
        try { entry = JSON.parse(line); }
        catch { archive.fail('invalid-jsonl', { file: digest(file), line: lineNo }); continue; }
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { archive.fail('invalid-session-entry', lineNo); continue; }
        if (!header) {
          if (entry.type !== 'session' || typeof entry.id !== 'string' || typeof entry.cwd !== 'string' || !path.isAbsolute(entry.cwd)) {
            archive.fail('missing-session-header', digest(file)); break;
          }
          header = entry; allowed = projects.some(p => inside(p, path.resolve(header.cwd)));
          if (!allowed) break;
          archive.add(record('pi', instance, 'session', header.id, { project_ref: header.cwd, actor_id: null, occurred_at: header.timestamp ?? null,
            refs: [], payload: { version: header.version, parent_session: typeof header.parentSession === 'string' ? digest(header.parentSession) : null }, omissions: [] }));
          continue;
        }
        const id = typeof entry.id === 'string' ? entry.id : 'legacy-' + digest([lineNo, entry.type, entry.timestamp ?? null]);
        const message = entry.message ?? {}, role = message.role ?? null, omissions = [];
        const type = typeof entry.type === 'string' ? entry.type : 'unknown';
        const tool = role === 'toolResult' || type === 'toolResult';
        const body = contentText(message.content) ?? (typeof entry.summary === 'string' ? entry.summary : null);
        const toolCalls = Array.isArray(message.content) ? message.content.filter(v => v?.type === 'toolCall').map(v => ({ id: v.id, name: v.name })) : [];
        if (toolCalls.length) omissions.push('tool-arguments:not-copied');
        if (Array.isArray(message.content) && message.content.some(v => v?.type !== 'text' && v?.type !== 'toolCall')) omissions.push('non-text-content:not-copied');
        archive.add(record('pi', instance, 'entry', header.id + ':' + id, { project_ref: header.cwd,
          actor_id: role === 'user' ? 'self-candidate' : role, occurred_at: entry.timestamp ?? message.timestamp ?? null,
          refs: ['pi:session:' + header.id, ...(typeof entry.parentId === 'string' ? ['pi:entry:' + header.id + ':' + entry.parentId] : [])],
          payload: { session_id: header.id, entry_id: id, parent_id: entry.parentId ?? null, entry_type: type, role,
            text: textField(body, includeText && (!tool || includeToolText), omissions, 'text'),
            tool_calls: toolCalls, tool_name: message.toolName ?? null, tool_call_id: message.toolCallId ?? null,
            is_error: message.isError ?? null }, omissions }));
      }
      if (!header && lineNo === 0) archive.fail('empty-session-file', digest(file));
    } catch { archive.fail('session-read-failed', digest(file)); }
  }
  finish(archive);
}
async function dingtalk(cfg, output) {
  const instance = requireIdentity(cfg.instance), conversations = requireStrings(cfg.conversationIds, 'conversationIds');
  if (!Array.isArray(cfg.files) || !cfg.files.length) throw new Error('explicit files required');
  const includeText = cfg.includeText === true;
  const entries = cfg.files.map(f => {
    if (!f || !['json','jsonl'].includes(f.format) || !f.fields || typeof f.fields !== 'object') throw new Error('invalid export mapping');
    for (const k of ['conversation','sender','text']) if (typeof f.fields[k] !== 'string') throw new Error('missing export field mapping');
    return { ...f, file: filePath(f.path) };
  });
  const archive = outputArchive(output, 'dingtalk', instance, { conversations: [...conversations], files: entries.length, includeText },
    ['authorized-existing-json-or-jsonl-exports-only', 'no-native-cache-or-encryption-bypass', 'attachments-not-downloaded', 'export-completeness-not-verifiable']);
  for (const f of entries) {
    let lineNo = 0;
    function add(row) {
      lineNo++;
      if (!row || typeof row !== 'object' || Array.isArray(row)) { archive.fail('invalid-message', lineNo); return; }
      const get = key => typeof f.fields[key] === 'string' ? row[f.fields[key]] : undefined;
      const conversation = get('conversation');
      if (conversation === undefined || conversation === null) { archive.fail('missing-conversation', lineNo); return; }
      if (!conversations.has(String(conversation))) return;
      const sender = get('sender'), timestamp = get('timestamp'), supplied = get('id'), omissions = [];
      if (supplied === undefined || supplied === null || supplied === '') omissions.push('message-id:derived');
      const id = supplied === undefined || supplied === null || supplied === '' ? 'derived-' + digest([conversation,sender,timestamp,get('text'),get('replyTo')]) : String(supplied);
      archive.add(record('dingtalk', instance, 'message', String(conversation) + ':' + id, { project_ref: String(conversation),
        actor_id: sender == null ? null : String(sender), occurred_at: timestamp ?? null,
        refs: get('replyTo') == null ? [] : ['dingtalk:message:' + conversation + ':' + get('replyTo')],
        payload: { text: textField(get('text'), includeText, omissions, 'text'), message_type: get('type') ?? null }, omissions }));
    }
    try {
      if (f.format === 'jsonl') {
        for await (const line of lines(f.file)) {
          if (!line.trim()) continue;
          let row; try { row = JSON.parse(line); } catch { lineNo++; archive.fail('invalid-jsonl-message', lineNo); continue; }
          add(row);
        }
      } else {
        const doc = JSON.parse(fs.readFileSync(f.file, 'utf8')), rows = f.recordsKey ? doc[f.recordsKey] : doc;
        if (!Array.isArray(rows)) throw new Error('invalid export array');
        for (const row of rows) add(row);
      }
    } catch { archive.fail('export-read-failed', digest(f.file)); }
  }
  finish(archive);
}
async function index(cfg, output) {
  const instance = requireIdentity(cfg.instance);
  const inputs = [...requireStrings(cfg.archives, 'archives')].map(filePath);
  const archive = outputArchive(output, 'index', instance, { archives: inputs.length },
    ['exact-id-and-revision-deduplication-only', 'different-revisions-retained', 'semantic-classification-not-performed']);
  for (const file of inputs) {
    let manifest, count = 0, lastWasManifest = false;
    try {
      for await (const line of lines(file)) {
        if (!line.trim()) continue;
        const row = JSON.parse(line);
        if (manifest) throw new Error('record after manifest');
        if (row.kind === 'manifest') { manifest = row; lastWasManifest = true; continue; }
        if (row.kind !== 'activity' || row.schema_version !== 1 || typeof row.activity_id !== 'string' || typeof row.revision !== 'string') throw new Error('invalid activity');
        const { revision, ...body } = row;
        if (digest(body) !== revision || digest([row.source,row.source_instance_id,row.entity_type,String(row.entity_id)]) !== row.activity_id) throw new Error('invalid record checksum');
        count++; archive.add(row);
      }
      if (!lastWasManifest || manifest.records !== count || manifest.complete !== true) archive.fail('incomplete-source-archive', digest(file));
    } catch { archive.fail('source-archive-invalid', digest(file)); }
  }
  finish(archive);
}
await main(async (cfg, output) => {
  if (mode === 'pi') return pi(cfg, output);
  if (mode === 'dingtalk') return dingtalk(cfg, output);
  if (mode === 'index') return index(cfg, output);
  throw new Error('invalid mode');
});
