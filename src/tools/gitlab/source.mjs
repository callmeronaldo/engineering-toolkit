import { execFileSync } from 'node:child_process';
import { requireIds, requireIdentity, requireStrings, record, textField, booleanOption, SourceFailure } from '../../core/activity-archive.mjs';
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
      function get(endpoint) {
        // GET explicitly; never login, change configuration, or use shell interpolation.
        let output;
        try {
          output = execFileSync('glab', ['api', '--method', 'GET', '--hostname', cfg.host, endpoint],
            { encoding: 'utf8', timeout: 60000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch { throw new SourceFailure('gitlab request failed'); }
        try { return JSON.parse(output); }
        catch { throw new SourceFailure('invalid gitlab response'); }
      }
      function* pages(endpoint, query = '') {
        const seen = new Set();
        for (let page = 1; ; page++) {
          const rows = get(endpoint + '?per_page=100&page=' + page + (query ? '&' + query : ''));
          if (!Array.isArray(rows)) throw new SourceFailure('expected array');
          if (!rows.length) break;
          for (const row of rows) {
            const id = row.id;
            if (id === undefined || id === null || seen.has(String(id))) throw new SourceFailure('missing or repeated id across pages');
            seen.add(String(id)); yield row;
          }
        }
      }
      const own = x => users.has(x?.id);
      for (const projectId of projects) {
        const root = 'projects/' + projectId;
        try { if (get(root).id !== projectId) throw new SourceFailure('project mismatch'); }
        catch (error) {
          if (!(error instanceof SourceFailure)) throw error;
          archive.fail('project-unavailable', projectId); continue;
        }
        for (const [collection, type] of [['merge_requests', 'mr'], ['issues', 'issue']]) {
          try {
            for (const item of pages(root + '/' + collection, 'scope=all&state=all')) {
              const iid = item.iid;
              if (!Number.isSafeInteger(iid) || item.project_id !== undefined && item.project_id !== projectId) { archive.fail('invalid-item-scope', projectId); continue; }
              const key = projectId + ':' + iid;
              let involved = own(item.author) || own(item.assignee) || (item.assignees ?? []).some(own) || (item.reviewers ?? []).some(own);
              const notes = [];
              try {
                for (const discussion of pages(root + '/' + collection + '/' + iid + '/discussions')) {
                  if (!Array.isArray(discussion.notes)) throw new SourceFailure('invalid discussion');
                  for (const note of discussion.notes) {
                    if (!own(note.author)) continue;
                    if (!Number.isSafeInteger(note.id)) { archive.fail('note-missing-id', key); continue; }
                    involved = true;
                    const omissions = [];
                    notes.push(record('gitlab', instance, type + '-note', projectId + ':' + note.id, {
                      project_ref: projectId, actor_id: note.author.id, occurred_at: note.created_at ?? null,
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
              archive.add(record('gitlab', instance, type, key, { project_ref: projectId, actor_id: item.author?.id ?? null,
                occurred_at: item.created_at ?? null, refs: [], payload: { iid, state: item.state, updated_at: item.updated_at,
                  merged_at: item.merged_at, merge_commit_sha: item.merge_commit_sha, squash_commit_sha: item.squash_commit_sha,
                  source_branch: item.source_branch, target_branch: item.target_branch,
                  assignee_ids: (item.assignees ?? []).map(x => x.id), reviewer_ids: (item.reviewers ?? []).map(x => x.id),
                  title: textField(item.title, includeText, omissions, 'title'), description: textField(item.description, includeText, omissions, 'description') }, omissions }));
              for (const note of notes) archive.add(note);
            }
          } catch (error) {
            if (!(error instanceof SourceFailure)) throw error;
            archive.fail('item-pagination-failed', { projectId, type });
          }
        }
        try {
          for (const item of pages(root + '/repository/commits', 'all=true')) {
            if (!emails.has(String(item.author_email ?? '').toLowerCase())) continue;
            if (!/^[0-9a-f]{40,64}$/i.test(item.id)) { archive.fail('invalid-commit-id', projectId); continue; }
            const omissions = [];
            archive.add(record('gitlab', instance, 'commit', projectId + ':' + item.id, {
              project_ref: projectId, actor_id: null, occurred_at: item.authored_date ?? null,
              refs: (item.parent_ids ?? []).map(v => 'gitlab:commit:' + projectId + ':' + v), payload: {
                sha: item.id, attribution: 'author-email-match', authored_date: item.authored_date, committed_date: item.committed_date,
                title: textField(item.title, includeText, omissions, 'title'), message: textField(item.message, includeText, omissions, 'message') }, omissions }));
          }
        } catch (error) {
          if (!(error instanceof SourceFailure)) throw error;
          archive.fail('commit-pagination-failed', projectId);
        }
      }
    }
  };
}
