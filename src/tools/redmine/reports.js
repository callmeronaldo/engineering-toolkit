"use strict";

const { requireArg, pickDefined, request } = require("./client");
const { listVersions } = require("./projects");
const { getIssueStatusMap, notesSha256 } = require("./issues");
const { getCurrentUserId } = require("./users");

function formatTimeEntryActivityList(activities) {
  if (!activities?.length) return "No time entry activities.";
  return activities.map((activity) => [
    `# ${activity.name}`,
    `- id: ${activity.id}`,
    `- is_default: ${activity.is_default ? "true" : "false"}`,
  ].join("\n")).join("\n\n");
}

function formatTimeEntryList(entries) {
  if (!entries?.length) return "No time entries.";
  return entries.map((entry) => [
    `# Time Entry ${entry.id}`,
    `- id: ${entry.id}`,
    `- project: ${entry.project?.name || "-"}`,
    `- issue: ${entry.issue?.id || "-"}`,
    `- user: ${entry.user?.name || "-"}`,
    `- activity: ${entry.activity?.name || "-"}`,
    `- hours: ${entry.hours}`,
    `- comments: ${entry.comments || "-"}`,
    `- spent_on: ${entry.spent_on || "-"}`,
    `- created_on: ${entry.created_on || "-"}`,
  ].join("\n")).join("\n\n");
}

function truncateActivityNotes(notes, maxLength = 64) {
  if (!notes) return "";
  const text = String(notes);
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}...`;
}

function mapActivityValue(name, value, maps = {}) {
  if (value === undefined || value === null || value === "") return "-";
  const text = String(value);
  if (name === "status_id") {
    return maps.status?.[text] || text;
  }
  if (name === "fixed_version_id") {
    const version = maps.version?.[text];
    return version?.name || text;
  }
  return text;
}

function formatActivityList(activities, maps = {}) {
  if (!activities?.length) return "No activities found in the queried current-assignee scope.";

  const lines = [];
  for (const activity of activities) {
    const { date, time } = activity.local_time;
    const prefix = `${date}: ${time} (${activity.issue_id} ${activity.subject}) [${activity.created_on}]`;
    const details = Array.isArray(activity.details) ? activity.details : [];

    for (const detail of details) {
      const name = detail?.name || "-";
      if (name === "description") {
        lines.push(`${prefix} modified ${name}`);
        continue;
      }

      const oldValue = mapActivityValue(name, detail?.old_value, maps);
      const newValue = mapActivityValue(name, detail?.new_value, maps);
      lines.push(`${prefix} modified ${name} from ${oldValue} to ${newValue}`);
    }

    const notes = truncateActivityNotes(activity.notes || "");
    if (notes) lines.push(`${prefix} comment: ${notes}`);
  }

  return lines.join("\n");
}

function calendarDate(value, field) {
  const text = typeof value === "string" ? value.trim() : "";
  const date = new Date(`${text}T00:00:00Z`);
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    throw new Error(`Invalid ${field}, expected a valid YYYY-MM-DD`);
  }
  return text;
}

function activityTimeFormatter(timezone) {
  if (typeof timezone !== "string" || !timezone.trim()) throw new Error("Missing required argument --timezone");
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
  } catch {
    throw new Error("Invalid --timezone, expected an IANA time zone");
  }
}

function activityLocalTime(value, formatter) {
  const match = typeof value === "string" && value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/i);
  const day = match && new Date(`${match[1]}T00:00:00Z`);
  if (!match || match[1].startsWith("0000") || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== match[1] ||
      Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59 ||
      (match[5].toUpperCase() !== "Z" && (Number(match[5].slice(1, 3)) > 23 || Number(match[5].slice(4, 6)) > 59))) {
    throw new Error("Invalid journal created_on: expected a valid ISO timestamp with offset");
  }
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) throw new Error("Invalid journal created_on timestamp");
  const parts = Object.fromEntries(formatter.formatToParts(instant).map(part => [part.type, part.value]));
  return { date: `${parts.year.padStart(4, "0")}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}:${parts.second}` };
}

function dateRange(args) {
  const from = calendarDate(args.start_date, '--start-date');
  const to = calendarDate(args.end_date, '--end-date');
  if (from > to) throw new Error('Invalid --end-date: must not precede --start-date');
  return { from, to };
}

async function* periodPages(resource, query) {
  let totalCount, offset = 0;
  const limit = 100;
  do {
    const page = await request('GET', `/${resource}.json`, { query: { ...query, limit, offset } });
    const batch = page[resource];
    totalCount ??= page.total_count;
    if (!Array.isArray(batch) || !Number.isSafeInteger(totalCount) || totalCount < 0 ||
        page.total_count !== totalCount || page.offset !== offset || batch.length > limit ||
        offset + batch.length > totalCount || (!batch.length && offset < totalCount)) {
      throw new Error(`Inconsistent ${resource} pagination`);
    }
    yield { batch, totalCount };
    offset += batch.length;
  } while (offset < totalCount);
}

async function getIssueJournals(id) {
  const { issue } = await request('GET', `/issues/${id}.json`, { query: { include: 'journals' } });
  if (issue?.id !== id || !issue.subject || !Array.isArray(issue.journals)) {
    throw new Error(`Incomplete activity detail for issue ${id}`);
  }
  return issue;
}

function isReply(journal) {
  return !journal.private_notes && Boolean(journal.notes?.trim());
}

async function handleIssueJournals(args) {
  const issueId = Number(args.issue_id);
  const range = args.start_date !== undefined || args.end_date !== undefined ? dateRange(args) : null;
  const timezone = range ? args.timezone : args.timezone ?? 'UTC';
  const formatter = activityTimeFormatter(timezone);
  const issue = await getIssueJournals(issueId);
  const records = [];
  const seen = new Set();
  for (const journal of issue.journals) {
    if (!Number.isSafeInteger(journal?.id) || journal.id < 1 || seen.has(journal.id)) {
      throw new Error('Invalid or duplicate journal ID');
    }
    seen.add(journal.id);
    if (!isReply(journal) || (args.journal_id && journal.id !== Number(args.journal_id))) continue;
    const userId = journal.user?.id;
    if (!Number.isSafeInteger(userId) || userId < 1) throw new Error(`Missing author for journal ${journal.id}`);
    if (args.user_id && userId !== Number(args.user_id)) continue;
    const createdOn = journal.created_on;
    const { date, time } = activityLocalTime(createdOn, formatter);
    if (range && (date < range.from || date > range.to)) continue;
    records.push({ journalId: journal.id, userId, createdOn, date, time, notes: journal.notes,
      notesSha256: notesSha256(journal.notes) });
  }
  records.sort((a, b) => Date.parse(b.createdOn) - Date.parse(a.createdOn) || b.journalId - a.journalId);
  const totalCount = records.length;
  if (args.limit) records.splice(Number(args.limit));
  return { issueId, timezone, totalCount, hasMore: records.length < totalCount, records };
}

async function collectActivities({ userId, startDate, endDate, formatter, strict, repliesOnly }, add) {
  // Widen the date query for differences between the requested and server time zones.
  const candidateStart = new Date(`${startDate}T00:00:00Z`);
  candidateStart.setUTCDate(candidateStart.getUTCDate() - 2);
  // A later edit must not hide an issue with journals inside the requested period.
  const userFilter = repliesOnly ? { updated_by: userId } : { assigned_to_id: userId };
  const query = { ...userFilter, updated_on: `>=${candidateStart.toISOString().slice(0, 10)}`,
    status_id: '*', sort: 'updated_on:desc' };
  const ids = new Set();
  for await (const { batch } of periodPages('issues', query)) {
    for (const issue of batch) {
      if (!Number.isSafeInteger(issue?.id) || issue.id < 1 || ids.has(issue.id)) {
        throw new Error('Invalid or duplicate issue in activity pagination');
      }
      ids.add(issue.id);
    }
  }

  async function collect(id) {
    const issue = await getIssueJournals(id);
    if (repliesOnly) {
      // Some servers silently ignore unsupported issue filters. Do not continue a broad scan.
      if (!issue.journals.some(journal => journal?.user?.id === userId)) {
        throw new Error(`Cannot verify updated_by for issue ${id}: no visible journal by requested user`);
      }
    } else if (strict && issue.assigned_to?.id !== userId) {
      throw new Error(`Assignment changed for issue ${id}`);
    }
    for (const journal of issue.journals) {
      if (strict && !Number.isSafeInteger(journal?.user?.id)) throw new Error(`Missing journal author for issue ${id}`);
      if (journal?.user?.id !== userId) continue;
      const localTime = activityLocalTime(journal.created_on, formatter);
      if (localTime.date < startDate || (endDate && localTime.date > endDate)) continue;
      add(issue, journal, localTime);
    }
  }

  const issueIds = [...ids];
  const concurrency = 4;
  for (let i = 0; i < issueIds.length; i += concurrency) {
    // Settle the batch before returning partial evidence; no writes to the result after failure.
    const batch = await Promise.allSettled(issueIds.slice(i, i + concurrency).map(collect));
    const failure = batch.find(item => item.status === 'rejected');
    if (failure) throw failure.reason;
  }
}

async function handleActivityList(args) {
  const { from: startDate, to: endDate } = args.end_date === undefined
    ? { from: calendarDate(args.start_date, '--start-date') } : dateRange(args);
  const formatter = activityTimeFormatter(args.timezone);
  const userId = args.user_id ? Number(args.user_id) : await getCurrentUserId();
  if (!userId) throw new Error('Failed to determine current Redmine user id');
  const activities = [];
  await collectActivities({ userId, startDate, endDate, formatter }, (issue, journal, localTime) => {
    activities.push({ ...journal, issue_id: issue.id, subject: issue.subject, local_time: localTime });
  });
  activities.sort((a, b) => new Date(a.created_on) - new Date(b.created_on) || a.issue_id - b.issue_id);

  const [statusMap, versionData] = await Promise.all([
    getIssueStatusMap(),
    listVersions(),
  ]);

  return [
    `Activity scope: visible issues currently assigned to user ${userId}; reassigned or inaccessible issues may be missing. Full history is not guaranteed.`,
    `Timezone: ${args.timezone}; start date: ${startDate}${endDate ? `; end date: ${endDate}` : ''} (inclusive). Original timestamps are shown in brackets.`,
    formatActivityList(activities, { status: statusMap, version: versionData.versions || {} }),
  ].join("\n\n");
}

function timeEntryQuery(args) {
  const query = pickDefined({ user_id: args.user_id, project_id: args.project_id, issue_id: args.issue_id });
  if (args.start_date !== undefined || args.end_date !== undefined) {
    return { ...query, ...dateRange(args) };
  }
  return query;
}

async function handleTimeEntryList(args) {
  const response = await request('GET', '/time_entries.json', {
    query: { ...timeEntryQuery(args), limit: args.limit, offset: args.offset },
  });
  return formatTimeEntryList(response.time_entries || []);
}

async function periodEvidence(args, source, scope, period, collect) {
  for (const field of ['user_id', 'start_date', 'end_date']) requireArg(args, field);
  const { from: startDate, to: endDate } = dateRange(args);
  const userId = Number(args.user_id);
  if (!Number.isSafeInteger(userId) || userId < 1) throw new Error('Invalid --user-id');
  const result = {
    source, identity: { userId }, period: { startDate, endDate, ...period }, records: [],
    coverage: { scope, complete: false }, limitations: ['non-atomic-pagination'], errors: [],
    userId, startDate, endDate,
  };
  let bytes = 0;
  function add(record) {
    // Leave space for the enclosing JSON under the CLI's 4 MiB output limit.
    bytes += Buffer.byteLength(JSON.stringify(record, null, 2)) + 128;
    if (bytes > 3 * 1024 * 1024) throw new Error('Period output too large; narrow the period');
    result.records.push(record);
  }
  try {
    await collect(result, add);
    result.coverage.complete = true;
  } catch (error) {
    process.exitCode = 1;
    result.errors.push(error.message);
    result.error = error.message;
  }
  result.complete = result.coverage.complete;
  return result;
}

async function handleActivityPeriod(args, { repliesOnly = false } = {}) {
  const formatter = activityTimeFormatter(args.timezone);
  const period = { dateField: 'created_on', timezone: args.timezone };
  const source = repliesOnly ? 'redmine.reply' : 'redmine.activity';
  const scope = repliesOnly ? 'visible-updated-by-user' : 'visible-current-assignee';
  const result = await periodEvidence(args, source, scope, period, async (result, add) => {
    result.limitations.push(repliesOnly ? 'private-notes-excluded' : 'reassigned-issues-may-be-missing');
    const seen = new Set();
    const { userId, startDate, endDate } = result;
    await collectActivities({ userId, startDate, endDate, formatter, strict: true, repliesOnly }, (issue, journal, localTime) => {
      if (!Number.isSafeInteger(journal.id) || journal.id < 1 || seen.has(journal.id)) {
        throw new Error('Invalid or duplicate journal ID');
      }
      seen.add(journal.id);
      if (repliesOnly && !isReply(journal)) return;
      const fields = (journal.details ?? []).map(detail => {
        if (typeof detail?.name !== 'string') throw new Error(`Invalid field in journal ${journal.id}`);
        return detail.name;
      });
      const notes = repliesOnly ? journal.notes : truncateActivityNotes(journal.notes);
      add({ issueId: issue.id, subject: issue.subject, journalId: journal.id, createdOn: journal.created_on,
        date: localTime.date, time: localTime.time, fields, notes, notesTruncated: notes !== (journal.notes || '') });
    });
  });
  result.records.sort((a, b) => Date.parse(a.createdOn) - Date.parse(b.createdOn) || a.issueId - b.issueId || a.journalId - b.journalId);
  return result;
}

async function handleTimeEntryPeriod(args) {
  return periodEvidence(args, 'redmine.time-entry', 'visible-user-time-entries', { dateField: 'spent_on' }, async (result, add) => {
    const { userId, startDate, endDate } = result;
    const query = { user_id: userId, from: startDate, to: endDate };
    result.totalCount = null;
    const seen = new Set();
    for await (const { batch, totalCount } of periodPages('time_entries', query)) {
      result.totalCount = totalCount;
      for (const row of batch) {
        if (!Number.isSafeInteger(row?.id) || row.id <= 0 || seen.has(row.id) || row.user?.id !== userId ||
            !Number.isFinite(row.hours) || row.hours < 0 ||
            calendarDate(row.spent_on, 'spent_on') !== row.spent_on || row.spent_on < query.from || row.spent_on > query.to) {
          throw new Error('Duplicate, invalid or out-of-scope time entry');
        }
        const { id, project, issue, activity, spent_on, hours, comments } = row;
        seen.add(id);
        add({ id, project, issue, activity, spent_on, hours, comments });
      }
    }
  });
}

async function handleTimeEntryActivityList() {
  const data = await request(
    "GET",
    "/enumerations/time_entry_activities.json"
  );
  return formatTimeEntryActivityList(data.time_entry_activities || []);
}

async function handleTimeEntryCreate(args) {
  requireArg(args, "issue_id");
  requireArg(args, "hours");
  requireArg(args, "activity_id");
  requireArg(args, "spent_on");
  requireArg(args, "comments");
  const date = new Date(`${args.spent_on}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(args.spent_on) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== args.spent_on
      || !Number.isFinite(Number(args.hours)) || Number(args.hours) <= 0 || !String(args.comments).trim()) {
    throw new Error("Expected a real YYYY-MM-DD date, positive hours and nonempty comments.");
  }
  return request("POST", "/time_entries.json", {
    body: {
      time_entry: pickDefined({
        issue_id: args.issue_id,
        hours: Number(args.hours),
        activity_id: args.activity_id,
        spent_on: args.spent_on,
        comments: args.comments,
      }),
    },
  });
}

module.exports = {
  handleActivityList,
  handleActivityPeriod,
  handleIssueJournals,
  handleTimeEntryList,
  handleTimeEntryPeriod,
  handleTimeEntryActivityList,
  handleTimeEntryCreate,
};
