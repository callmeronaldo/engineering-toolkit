import { execFileSync } from 'node:child_process';
import { requireIds, requireIdentity, requireStrings, record, textField } from '../../core/activity-archive.mjs';

export function source(cfg) {
  const projects = requireIds(cfg.projectIds, 'projectIds'), users = requireIds(cfg.userIds, 'userIds');
  const emails = new Set([...requireStrings(cfg.authorEmails, 'authorEmails')].map(e => e.toLowerCase()));
  const instance = requireIdentity(cfg.instance), includeText = cfg.includeText === true;
  if (typeof cfg.host !== 'string' || !/^[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/.test(cfg.host)) throw new Error('invalid host');
  return {
    source: 'gitlab', instance, scope: { projectIds: [...projects], userIds: [...users], includeText },
    limitations: ['authorized-projects-visible-history-only', 'non-atomic-pagination', 'no-recovery-of-deleted-refs-or-objects', 'commit-author-email-is-candidate-attribution', 'commit-diffs-not-collected', 'events-api-not-used'],
    async collect(archive) {
      function get(endpoint) {
        // GET explicitly; never login, change configuration, or use shell interpolation.
        return JSON.parse(execFileSync('glab', ['api', '--method', 'GET', '--hostname', cfg.host, endpoint],
          { encoding: 'utf8', timeout: 60000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
      }
      function* pages(endpoint, query = '') {
        const seen = new Set();
        for (let page = 1; ; page++) {
          const rows = get(endpoint + '?per_page=100&page=' + page + (query ? '&' + query : ''));
          if (!Array.isArray(rows)) throw new Error('expected array');
          if (!rows.length) break;
          for (const row of rows) {
            const id = row.id;
            if (id === undefined || id === null || seen.has(String(id))) throw new Error('missing or repeated id across pages');
            seen.add(String(id)); yield row;
          }
        }
      }
      const own = x => users.has(x?.id);
      for (const projectId of projects) {
        const root = 'projects/' + projectId;
        try { if (get(root).id !== projectId) throw new Error('project mismatch'); }
        catch { archive.fail('project-unavailable', projectId); continue; }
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
                  if (!Array.isArray(discussion.notes)) throw new Error('invalid discussion');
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
              } catch { archive.fail('discussion-pagination-failed', { projectId, type, iid }); }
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
          } catch { archive.fail('item-pagination-failed', { projectId, type }); }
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
        } catch { archive.fail('commit-pagination-failed', projectId); }
      }
    }
  };
}
