import { execFileSync } from 'node:child_process';
import { requireIds, requireIdentity, requireStrings, record, textField, timeField, idField, booleanOption, SourceFailure } from '../../core/activity-archive.mjs';
import { keys } from '../../core/files.mjs';

function validHost(value) {
  if (typeof value !== 'string' || !value || value.length > 255) return false;
  const match = value.match(/^([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::([0-9]{1,5}))?$/);
  if (!match || match[1].includes('..')) return false;
  return match[2] === undefined || Number(match[2]) >= 1 && Number(match[2]) <= 65535;
}
export function source(cfg) {
  keys(cfg, ['instance', 'host', 'projectIds', 'userIds', 'authorEmails', 'includeText'], 'gitlab config');
  const projects = requireIds(cfg.projectIds, 'projectIds'), users = requireIds(cfg.userIds, 'userIds');
  const rawEmails = [...requireStrings(cfg.authorEmails, 'authorEmails')];
  const emails = new Set(rawEmails.map(e => e.toLowerCase()));
  if (emails.size !== rawEmails.length) throw new Error('Duplicate authorEmails');
  const instance = requireIdentity(cfg.instance), includeText = booleanOption(cfg.includeText, 'includeText');
  if (!validHost(cfg.host)) throw new Error('invalid host');
  return {
    source: 'gitlab', instance,
    scope: { host: cfg.host, projectIds: [...projects], userIds: [...users], authorEmails: [...emails], includeText },
    limitations: ['authorized-projects-visible-history-only', 'non-atomic-pagination', 'no-recovery-of-deleted-refs-or-objects', 'commit-author-email-is-candidate-attribution', 'commit-diffs-not-collected', 'events-api-not-used'],
    async collect(archive) {
      const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      // Self-hosted GitLab limits authenticated API to ~120 req/min (7200 per hourly window).
      // Pace below the limit and wait through 429 instead of failing the item.
      const MIN_GAP_MS = Number(process.env.TOOLKIT_GITLAB_MIN_GAP_MS ?? 600);
      const rateLimitWaitMs = Number(process.env.TOOLKIT_GITLAB_RATE_LIMIT_WAIT_MS ?? 15000);
      let lastRequestAt = 0;
      function get(endpoint) {
        // GET explicitly; never login, change configuration, or use shell interpolation.
        let rateLimited = 0, transient = 0;
        for (;;) {
          const wait = lastRequestAt + MIN_GAP_MS - Date.now();
          if (wait > 0) pause(wait);
          lastRequestAt = Date.now();
          let output;
          try {
            output = execFileSync('glab', ['api', '--method', 'GET', '--hostname', cfg.host, endpoint],
              { encoding: 'utf8', timeout: 60000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
          } catch (error) {
            const stderr = String(error && error.stderr !== undefined ? error.stderr : '');
            if (/HTTP 429/.test(stderr) && rateLimited < 240) { rateLimited++; pause(rateLimitWaitMs); continue; }
            if (transient < 8) { transient++; pause(Math.min(30000, 500 * (2 ** (transient - 1)))); continue; }
            throw new SourceFailure('gitlab request failed');
          }
          try { return JSON.parse(output); }
          catch { throw new SourceFailure('invalid gitlab response'); }
        }
      }
      function* pages(endpoint, query = '') {
        const seen = new Set();
        for (let page = 1; ; page++) {
          const rows = get(endpoint + '?per_page=100&page=' + page + (query ? '&' + query : ''));
          if (!Array.isArray(rows)) throw new SourceFailure('expected array');
          if (!rows.length) break;
          let fresh = 0;
          for (const row of rows) {
            if (!row || typeof row !== 'object' || Array.isArray(row)) throw new SourceFailure('invalid record');
            const id = row.id;
            if (id === undefined || id === null) throw new SourceFailure('missing id');
            const key = String(id);
            if (seen.has(key)) continue;
            seen.add(key); fresh++; yield row;
          }
          if (fresh === 0) throw new SourceFailure('pagination did not advance');
          if (rows.length < 100) break;
        }
      }
      const own = x => users.has(x?.id);
      for (const projectId of projects) {
        const root = 'projects/' + projectId;
        try {
          const project = get(root);
          if (!project || typeof project !== 'object' || Array.isArray(project) || project.id !== projectId) throw new SourceFailure('project mismatch');
        }
        catch (error) {
          if (!(error instanceof SourceFailure)) throw error;
          archive.fail('project-unavailable', projectId); continue;
        }
        for (const [collection, type] of [['merge_requests', 'mr'], ['issues', 'issue']]) {
          try {
            for (const item of pages(root + '/' + collection, 'scope=all&state=all&order_by=created_at&sort=asc')) {
              const iid = item.iid;
              if (!Number.isSafeInteger(iid) || item.project_id !== undefined && item.project_id !== projectId) { archive.fail('invalid-item-scope', projectId); continue; }
              const key = projectId + ':' + iid;
              const assignees = Array.isArray(item.assignees) ? item.assignees : [];
              const reviewers = Array.isArray(item.reviewers) ? item.reviewers : [];
              let involved = own(item.author) || own(item.assignee) || assignees.some(own) || reviewers.some(own);
              const notes = [];
              try {
                for (const discussion of pages(root + '/' + collection + '/' + iid + '/discussions')) {
                  if (!discussion || typeof discussion !== 'object' || Array.isArray(discussion) || !Array.isArray(discussion.notes)) throw new SourceFailure('invalid discussion');
                  for (const note of discussion.notes) {
                    if (!note || typeof note !== 'object' || Array.isArray(note)) throw new SourceFailure('invalid note');
                    if (!own(note.author)) continue;
                    if (!Number.isSafeInteger(note.id)) { archive.fail('note-missing-id', key); continue; }
                    involved = true;
                    const omissions = [];
                    const occurred = timeField(note.created_at, omissions);
                    if (occurred === undefined) archive.fail('invalid-activity-field', { entity: type + '-note', id: note.id, field: 'occurred_at' });
                    const actor = idField(note.author.id, omissions);
                    if (actor === undefined) archive.fail('invalid-activity-field', { entity: type + '-note', id: note.id, field: 'actor_id' });
                    notes.push(record('gitlab', instance, type + '-note', projectId + ':' + note.id, {
                      project_ref: projectId, actor_id: actor ?? null, occurred_at: occurred ?? null,
                      refs: ['gitlab:' + type + ':' + key], payload: { discussion_id: discussion.id, parent_iid: iid,
                        body: textField(note.body, includeText, omissions, 'body'), system: note.system ?? false, resolved: note.resolved ?? null }, omissions }));
                  }
                }
              } catch (error) {
                if (!(error instanceof SourceFailure)) throw error;
                archive.fail('discussion-pagination-failed', { projectId, type, iid });
              }
              if (!involved) continue;
              const omissions = [];
              const occurred = timeField(item.created_at, omissions);
              if (occurred === undefined) archive.fail('invalid-activity-field', { entity: type, id: key, field: 'occurred_at' });
              const actor = idField(item.author?.id, omissions);
              if (actor === undefined) archive.fail('invalid-activity-field', { entity: type, id: key, field: 'actor_id' });
              archive.add(record('gitlab', instance, type, key, { project_ref: projectId, actor_id: actor ?? null,
                occurred_at: occurred ?? null, refs: [], payload: { iid, state: item.state, updated_at: item.updated_at,
                  merged_at: item.merged_at, merge_commit_sha: item.merge_commit_sha, squash_commit_sha: item.squash_commit_sha,
                  source_branch: item.source_branch, target_branch: item.target_branch,
                  assignee_ids: assignees.map(x => x?.id), reviewer_ids: reviewers.map(x => x?.id),
                  title: textField(item.title, includeText, omissions, 'title'), description: textField(item.description, includeText, omissions, 'description') }, omissions }));
              for (const note of notes) archive.add(note);
            }
          } catch (error) {
            if (!(error instanceof SourceFailure)) throw error;
            archive.fail('item-pagination-failed', { projectId, type });
          }
        }
        const seenCommits = new Set();
        let refs;
        const emitCommit = item => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) throw new SourceFailure('invalid commit');
          if (!emails.has(String(item.author_email ?? '').toLowerCase())) return;
          const id = typeof item.id === 'string' ? item.id : '';
          if (!/^[0-9a-f]{40,64}$/i.test(id)) { archive.fail('invalid-commit-id', projectId); return; }
          const key = id.toLowerCase();
          if (seenCommits.has(key)) return;
          seenCommits.add(key);
          if (item.parent_ids !== undefined && !Array.isArray(item.parent_ids)) { archive.fail('invalid-commit', { projectId, id }); return; }
          const omissions = [];
          const occurred = timeField(item.authored_date, omissions);
          if (occurred === undefined) archive.fail('invalid-activity-field', { entity: 'commit', id, field: 'occurred_at' });
          archive.add(record('gitlab', instance, 'commit', projectId + ':' + id, {
            project_ref: projectId, actor_id: null, occurred_at: occurred ?? null,
            refs: (item.parent_ids ?? []).filter(v => typeof v === 'string' && v.trim()).map(v => 'gitlab:commit:' + projectId + ':' + v), payload: {
              sha: id, attribution: 'author-email-match', authored_date: item.authored_date, committed_date: item.committed_date,
              title: textField(item.title, includeText, omissions, 'title'), message: textField(item.message, includeText, omissions, 'message') }, omissions }));
        };
        const refsForProject = () => {
          if (refs) return refs;
          refs = [];
          const seenRefs = new Set();
          for (const endpoint of [root + '/repository/branches', root + '/repository/tags']) {
            for (let page = 1; ; page++) {
              const rows = get(endpoint + '?per_page=100&page=' + page);
              if (!Array.isArray(rows)) throw new SourceFailure('expected array');
              if (!rows.length) break;
              let fresh = 0;
              for (const row of rows) {
                if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.name !== 'string' || !row.name.trim()) throw new SourceFailure('invalid ref');
                if (seenRefs.has(row.name)) continue;
                seenRefs.add(row.name); refs.push(row.name); fresh++;
              }
              if (fresh === 0) throw new SourceFailure('pagination did not advance');
            }
          }
          return refs;
        };
        try {
          for (const email of emails) {
            const endpoint = root + '/repository/commits';
            const rows = get(endpoint + '?per_page=100&all=true&author=' + encodeURIComponent(email));
            if (!Array.isArray(rows)) throw new SourceFailure('expected array');
            for (const item of rows) emitCommit(item);
            if (rows.length < 100) continue;
            // This GitLab server repeats page 1 for all=true; fall back to ref-scoped pages.
            for (const ref of refsForProject()) {
              try {
                for (const item of pages(endpoint, 'ref_name=' + encodeURIComponent(ref) + '&author=' + encodeURIComponent(email))) emitCommit(item);
              } catch (error) {
                if (!(error instanceof SourceFailure)) throw error;
                archive.fail('commit-pagination-failed', { projectId, ref });
              }
            }
          }
        } catch (error) {
          if (!(error instanceof SourceFailure)) throw error;
          archive.fail('commit-pagination-failed', projectId);
        }
      }
    }
  };
}
