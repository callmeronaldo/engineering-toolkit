import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { requireStrings, requireIdentity, digest, record, textField, outputArchive, finish, main, validateActivity, validateManifest } from '../../../core/activity-archive.mjs';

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
      if (!header) archive.fail('missing-or-empty-session-header', digest(file));
    } catch { archive.fail('session-read-failed', digest(file)); }
  }
  finish(archive);
}
// Accept normalized source archives only. The external producer owns source-specific collection.
async function index(cfg, output) {
  const instance = requireIdentity(cfg.instance);
  const inputs = [...requireStrings(cfg.archives, 'archives')].map(filePath);
  const sourceCoverage = [];
  const archive = outputArchive(output, 'index', instance, { archives: inputs.length, sources: sourceCoverage },
    ['exact-id-and-revision-deduplication-only', 'different-revisions-retained', 'semantic-classification-not-performed',
      'source-completeness-is-reported-not-independently-proven', 'invalid-source-archives-excluded']);
  let staging;
  try {
    // Stage one archive at a time to keep memory bounded by IDs and scope, not message bodies.
    // A rejected source cannot contaminate the merged output.
    staging = fs.mkdtempSync(path.join(path.dirname(path.resolve(output)), '.history-index-'));
    for (const file of inputs) {
      const locator = digest(file), staged = path.join(staging, 'source.jsonl');
      let manifest, fd, count = 0, lineNo = 0;
      const identities = new Set(), conversations = new Set(), seen = new Set();
      const sourceHash = createHash('sha256');
      try {
        fd = fs.openSync(staged, 'wx', 0o600);
        for await (const line of lines(file)) {
          lineNo++;
          sourceHash.update(line + '\n', 'utf8');
          if (!line.trim()) continue;
          if (manifest) throw new Error('Record after manifest');
          const row = JSON.parse(line);
          if (row?.kind === 'manifest') { manifest = row; continue; }
          validateActivity(row);
          const key = row.activity_id + ':' + row.revision;
          if (seen.has(key)) throw new Error('Duplicate revision within source archive');
          seen.add(key);
          identities.add(JSON.stringify([row.source,row.source_instance_id]));
          if (row.source === 'dingtalk') conversations.add(row.payload.conversation_id);
          fs.writeFileSync(fd, JSON.stringify(row) + '\n', 'utf8');
          count++;
        }
        validateManifest(manifest, { records: count, identities, conversations });
        fs.closeSync(fd); fd = undefined;
        sourceCoverage.push({ input_ref: locator, normalized_input_sha256: sourceHash.digest('hex'),
          source: manifest.source, source_instance_id: manifest.source_instance_id,
          scope: manifest.scope, records: count, complete: manifest.complete, limitations: manifest.limitations,
          errors: manifest.errors, exact_duplicates: manifest.exact_duplicates });
        if (!manifest.complete) archive.fail('incomplete-source-archive', locator);
        for await (const line of lines(staged)) {
          if (line.trim()) archive.add(JSON.parse(line));
        }
      } catch {
        archive.fail('source-archive-invalid', { input_ref: locator, line: lineNo });
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
        fs.rmSync(staged, { force: true });
      }
    }
  } catch {
    archive.fail('index-staging-failed');
  } finally {
    if (staging) fs.rmSync(staging, { recursive: true, force: true });
  }
  finish(archive);
}
await main(async (cfg, output) => {
  if (mode === 'pi') return pi(cfg, output);
  if (mode === 'index') return index(cfg, output);
  throw new Error('invalid mode');
});
