import client from './client.js';
import { requireIds, requireIdentity, record, textField, timeField, idField, booleanOption, SourceFailure } from '../../core/activity-archive.mjs';
import { keys } from '../../core/files.mjs';

async function request(endpoint, options) {
  let last;
  for (let attempt = 0; ; attempt++) {
    try { return await client.request('GET', endpoint, options); }
    catch (error) {
      last = error;
      const status = error?.status;
      if (status && status >= 400 && status < 500 && status !== 429) break;
      if (attempt >= 2) break;
      await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  throw new SourceFailure(last?.message ?? 'redmine request failed');
}
async function* pages(resource, query) {
  let offset = 0, total, seen = new Set();
  do {
    const page = await request('/' + resource + '.json', { query: { ...query, limit: 100, offset } });
    if (!page || typeof page !== 'object' || Array.isArray(page)) throw new SourceFailure('invalid pagination response');
    const rows = page[resource], pageTotal = page.total_count;
    if (!Array.isArray(rows) || !Number.isSafeInteger(pageTotal) || pageTotal < 0 || page.offset !== offset ||
        rows.length > 100 || offset + rows.length > pageTotal || (!rows.length && offset < pageTotal)) throw new SourceFailure('inconsistent pagination');
    total = pageTotal;
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || !Number.isSafeInteger(row.id) || seen.has(row.id)) throw new SourceFailure('duplicate or missing id');
      seen.add(row.id); yield row;
    }
    offset += rows.length;
  } while (offset < total);
}
const assigneeId = value => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[1-9]\d*$/.test(value))) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};
const assigned = (detail, users) => detail?.name === 'assigned_to_id' &&
  [detail.old_value, detail.new_value].some(v => users.has(assigneeId(v)));

export function source(cfg) {
  keys(cfg, ['instance', 'projectIds', 'userIds', 'includeText'], 'redmine config');
  const projects = requireIds(cfg.projectIds, 'projectIds'), users = requireIds(cfg.userIds, 'userIds');
  const instance = requireIdentity(cfg.instance), includeText = booleanOption(cfg.includeText, 'includeText');
  return {
    source: 'redmine', instance, scope: { projectIds: [...projects], userIds: [...users], includeText },
    limitations: ['visible-authorized-projects-only', 'non-atomic-pagination', 'deleted-or-inaccessible-issues-and-journals-unrecoverable', 'attachments-not-downloaded', 'private-journals-excluded', 'time-entry-issues-outside-project-not-collected'],
    async collect(archive) {
      for (const projectId of projects) {
        const relevantByTime = new Set();
        for (const userId of users) {
          try {
            for await (const row of pages('time_entries', { project_id: projectId, user_id: userId, subproject_id: '!*' })) {
              if (row.project?.id !== projectId || row.user?.id !== userId) { archive.fail('time-entry-scope-mismatch', row.id); continue; }
              if (row.issue?.id) relevantByTime.add(row.issue.id);
              const omissions = [];
              const occurred = timeField(row.spent_on, omissions);
              if (occurred === undefined) archive.fail('invalid-activity-field', { entity: 'time-entry', id: row.id, field: 'occurred_at' });
              archive.add(record('redmine', instance, 'time-entry', row.id, { project_ref: projectId, actor_id: userId,
                occurred_at: occurred ?? null, refs: row.issue?.id ? ['redmine:issue:' + row.issue.id] : [],
                payload: { hours: row.hours, activity: row.activity?.name ?? null, comments: textField(row.comments, includeText, omissions, 'comments') }, omissions }));
            }
          } catch (error) {
            if (!(error instanceof SourceFailure)) throw error;
            archive.fail('time-entry-pagination-failed', { projectId, userId });
          }
        }
        const seenIssues = new Set();
        async function inspect(id, referenced = false) {
          if (seenIssues.has(id)) return;
          seenIssues.add(id);
          try {
            const response = await request('/issues/' + id + '.json', { query: { include: 'journals,relations,children,changesets' } });
            const issue = response?.issue;
            // A time entry can reference an issue moved to another project later; that issue is outside the authorized scope, not a failure.
            if (referenced && issue?.id === id && issue.project?.id !== projectId) return;
            if (!issue || typeof issue !== 'object' || Array.isArray(issue) || issue.id !== id || issue.project?.id !== projectId ||
                !Array.isArray(issue.journals) || issue.journals.some(j => !j || typeof j !== 'object' || Array.isArray(j)) ||
                (issue.relations !== undefined && (!Array.isArray(issue.relations) ||
                  issue.relations.some(r => !r || typeof r !== 'object' || Array.isArray(r))))) throw new SourceFailure('invalid issue');
            const detailsOf = j => Array.isArray(j.details) ? j.details : [];
            const journals = issue.journals.filter(j => j.private_notes !== true && (users.has(j.user?.id) || detailsOf(j).some(d => assigned(d, users))));
            if (!users.has(issue.author?.id) && !users.has(issue.assigned_to?.id) && !journals.length && !relevantByTime.has(id)) return;
            const omissions = [];
            const occurred = timeField(issue.created_on, omissions);
            if (occurred === undefined) archive.fail('invalid-activity-field', { entity: 'issue', id, field: 'occurred_at' });
            const actor = idField(issue.author?.id, omissions);
            if (actor === undefined) archive.fail('invalid-activity-field', { entity: 'issue', id, field: 'actor_id' });
            const refs = (issue.relations ?? []).flatMap(r => [r.issue_id, r.issue_to_id]).filter(v => Number.isSafeInteger(v) && v !== id).map(v => 'redmine:issue:' + v);
            archive.add(record('redmine', instance, 'issue', id, { project_ref: projectId, actor_id: actor ?? null,
              occurred_at: occurred ?? null, refs, payload: { tracker: issue.tracker?.name, category: issue.category?.name,
                status: issue.status?.name, assignee_id: issue.assigned_to?.id ?? null, parent_id: issue.parent?.id ?? null,
                subject: textField(issue.subject, includeText, omissions, 'subject'), description: textField(issue.description, includeText, omissions, 'description'),
                updated_on: issue.updated_on ?? null }, omissions }));
            for (const journal of journals) {
              if (!Number.isSafeInteger(journal.id)) { archive.fail('journal-missing-id', id); continue; }
              if (journal.details !== undefined && !Array.isArray(journal.details)) { archive.fail('invalid-journal', journal.id); continue; }
              const rawDetails = journal.details ?? [];
              if (rawDetails.some(d => !d || typeof d !== 'object' || Array.isArray(d))) { archive.fail('invalid-journal', journal.id); continue; }
              const own = users.has(journal.user?.id), omitted = [];
              const details = rawDetails.filter(d => own || assigned(d, users)).map(d => ({
                name: d.name, property: d.property,
                ...(d.name === 'assigned_to_id' ? {
                  old_assignee_id: assigneeId(d.old_value), new_assignee_id: assigneeId(d.new_value),
                } : {}),
                old_value: textField(String(d.old_value ?? ''), includeText, omitted, 'old_value'),
                new_value: textField(String(d.new_value ?? ''), includeText, omitted, 'new_value') }));
              const journalTime = timeField(journal.created_on, omitted);
              if (journalTime === undefined) archive.fail('invalid-activity-field', { entity: 'journal', id: journal.id, field: 'occurred_at' });
              const journalActor = idField(journal.user?.id, omitted);
              if (journalActor === undefined) archive.fail('invalid-activity-field', { entity: 'journal', id: journal.id, field: 'actor_id' });
              archive.add(record('redmine', instance, 'journal', journal.id, { project_ref: projectId, actor_id: journalActor ?? null,
                occurred_at: journalTime ?? null, refs: ['redmine:issue:' + id], payload: { issue_id: id, own,
                  notes: textField(journal.notes, own && includeText, omitted, 'notes'), details }, omissions: omitted }));
            }
          } catch (error) {
            if (!(error instanceof SourceFailure)) throw error;
            archive.fail('issue-detail-failed', { projectId, id });
          }
        }
        try {
          for await (const issue of pages('issues', { project_id: projectId, status_id: '*', sort: 'id:asc', subproject_id: '!*' })) {
            if (issue.project?.id !== projectId) { archive.fail('issue-scope-mismatch', issue.id); continue; }
            await inspect(issue.id);
          }
        } catch (error) {
          if (!(error instanceof SourceFailure)) throw error;
          archive.fail('issue-pagination-failed', projectId);
        }
        for (const id of relevantByTime) await inspect(id, true);
      }
    }
  };
}
