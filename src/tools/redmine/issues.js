"use strict";

const fs = require("fs");
const { hash } = require("node:crypto");
const { getCurrentUserId } = require("./users");
const { requireArg, requireQuery, ensureBaseUrl, pickDefined, search, request } = require("./client");
const { listVersions } = require("./projects");
const { formatAttachmentList } = require("./attachments");

function formatIssueBlock(issue) {
  const title = issue.subject || issue.title || (issue.id ? `Issue ${issue.id}` : "Issue");
  const status = issue.status?.name || "-";
  const project = issue.project?.name || "-";
  const version = issue.fixed_version?.name || "-";
  const assignedTo = issue.assigned_to?.name || "-";
  const priority = issue.priority?.name || "-";
  const createdAt = issue.created_on || "-";
  const updatedAt = issue.updated_on || "-";
  const issueId = issue.id !== undefined ? issue.id : "-";

  return [
    `# ${title}`,
    "",
    `- id: ${issueId}`,
    `- status: ${status}`,
    `- project: ${project}`,
    `- version: ${version}`,
    `- assigned_to: ${assignedTo}`,
    `- priority: ${priority}`,
    `- created_at: ${createdAt}`,
    `- updated_at: ${updatedAt}`,
  ].join("\n");
}

const credential = /password|passwd|secret|token|credential|cookie|authorization|bearer|(?:api|private|access)[ _-]?key|密码|密钥|令牌|凭据|口令/i;

function displayValue(value) {
  return JSON.stringify(value, (key, item) => {
    if (credential.test(key)) return "[redacted]";
    if (typeof item === "string" && /^https?:\/\//i.test(item)) {
      // Attachment links may carry temporary access keys.
      return item.replace(/^(https?:\/\/)[^/?#\s]*@/i, "$1").replace(/[?#].*$/, "");
    }
    return item;
  });
}

function formatIssueDetailOutput(issue, maps) {
  const { subject, description, custom_fields: fields = [], attachments, journals, ...metadata } = issue;
  const header = [formatIssueBlock(issue), "## Metadata", displayValue(metadata)];
  const fieldNames = new Map(fields.map(field => [String(field.id), field.name]));
  if (fields.length) {
    header.push("## Custom fields", fields.map(({ id, name, value, ...extra }) => {
      if (credential.test(name)) return `- ${id} ${name}: [redacted]`;
      const attributes = Object.keys(extra).length ? ` ${displayValue(extra)}` : "";
      return `- ${id} ${name}: ${displayValue(value) ?? "[missing]"}${attributes}`;
    }).join("\n"));
  }
  const activity = formatIssueJournals(journals?.filter(entry => !entry.private_notes), maps, fieldNames);
  return [...header, "## Description", description ?? "", "## Attachments",
    formatAttachmentList(attachments, displayValue), "## Activity", activity].join("\n\n");
}

function formatIssueJournals(journals, maps, fieldNames) {
  if (!journals?.length) return "No activity.";

  const blocks = [];

  for (const journal of journals) {
    const { notes, details = [], ...metadata } = journal;

    const detailLines = details.map((detail) => {
      const { name, property } = detail;
      const field = property === "cf" ? fieldNames.get(String(name)) : name;
      const change = { ...detail };
      for (const side of ["old", "new"]) {
        const key = `${side}_value`;
        if (!Object.hasOwn(detail, key)) continue;
        if (!field || credential.test(field)) {
          change[key] = "[redacted]";
        } else if (property === "attr" && Object.hasOwn(maps, name)) {
          const label = maps[name][detail[key]];
          if (label) change[`${side}_label`] = label.name ?? label;
        }
      }
      return `- ${displayValue(change)}`;
    });

    const section = [
      `### ${displayValue(metadata)}`,
      ...(notes ? ["```\n" + notes + "\n```"] : []),
      ...(detailLines.length > 0 ? detailLines : []),
    ].join("\n");
    blocks.push(section);
  }
  return blocks.join("\n\n");
}


function formatIssueListOutput(issues) {
  if (!issues?.length) return "No issues.";
  return issues.map((issue) => formatIssueBlock(issue)).join("\n\n");
}

function formatTrackerList(trackers) {
  if (!trackers?.length) return "No trackers.";
  return trackers.map((tracker) => [
    `# ${tracker.name}`,
    `- id: ${tracker.id}`,
    ...(tracker.description ? [`- description: ${tracker.description}`] : []),
    ...(tracker.default_status ? [`- default_status: ${tracker.default_status.name}`] : []),
  ].join("\n")).join("\n\n");
}

function formatIssueStatusList(statuses) {
  if (!statuses?.length) return "No issue statuses.";
  return statuses.map((status) => [
    `# ${status.name}`,
    `- id: ${status.id}`,
    `- is_closed: ${status.is_closed ? "true" : "false"}`,
    ...(status.description ? [`- description: ${status.description}`] : []),
  ].join("\n")).join("\n\n");
}

async function getEnumMap(endpoint, arrayKey) {
  const response = await request("GET", endpoint);
  const items = response[arrayKey] || [];
  return Object.fromEntries(
    items
      .filter((item) => item?.id !== undefined && item.name)
      .map((item) => [String(item.id), item.name])
  );
}

async function getIssueStatusMap() {
  return getEnumMap("/issue_statuses.json", "issue_statuses");
}

async function getIssuePriorityMap() {
  return getEnumMap("/enumerations/issue_priorities.json", "issue_priorities");
}

async function searchIssueStatuses(args) {
  const query = requireQuery(args);
  const data = await request("GET", "/issue_statuses.json");
  const needle = query.toLowerCase();
  const matches = (data.issue_statuses || [])
    .filter((status) => status?.name?.toLowerCase().includes(needle));

  return {
    query,
    total_matches: matches.length,
    matches,
  };
}

async function handleIssueSearch(args) {
  const results = await search(args, "issues");
  return results
    .map((result) => [
      `## ${result.title}`,
      `- id: ${result.id}`,
      `- datetime: ${result.datetime}`,
    ].join("\n"))
    .join("\n\n");
}

async function handleIssueGet(args) {
  requireArg(args, "issue_id");
  if (args.classification_id !== undefined) {
    const issue = await getIssueRecord(args.issue_id, false);
    const field = issue.custom_fields?.find(item => item.id === Number(args.classification_id));
    if (!field || !/(?:类型|分类|类别|\btype|\bcategory)$/iu.test(field.name) ||
        /secret|token|key|password|密钥|密码|令牌|凭据/i.test(field.name)) {
      throw new Error("Expected a visible issue classification field.");
    }
    const labels = [field.value].flat();
    if (!labels.length || labels.length > 10 || labels.some(label => typeof label !== "string" ||
        !/^[\p{L}\d][\p{L}\d ()（）/._-]{0,39}$/u.test(label) || /[a-z\d_-]{20}/i.test(label))) {
      throw new Error("Expected short classification labels, not free text.");
    }
    return { issueId: issue.id, projectId: issue.project?.id, trackerId: issue.tracker?.id,
      id: field.id, name: field.name, value: field.value };
  }
  const response = await request("GET", `/issues/${args.issue_id}.json`, {
    query: { include: "journals,attachments" },
  });
  if (response.issue?.id !== Number(args.issue_id)) {
    throw new Error("Issue response does not contain the expected issue.");
  }
  const [statusMap, priorityMap, versionData] = await Promise.all([
    getIssueStatusMap(),
    getIssuePriorityMap(),
    listVersions(),
  ]);
  return formatIssueDetailOutput(response.issue, {
    status_id: statusMap,
    priority_id: priorityMap,
    fixed_version_id: versionData.versions,
  });
}

async function handleIssueRelations(args) {
  const issueId = Number(args.issue_id);
  const { issue } = await request('GET', `/issues/${issueId}.json`, {
    query: { include: 'relations,children' },
  });
  if (issue?.id !== issueId || !Array.isArray(issue.relations) ||
      (issue.children !== undefined && !Array.isArray(issue.children))) {
    throw new Error(`Incomplete relations for issue ${issueId}`);
  }
  const validId = id => Number.isSafeInteger(id) && id > 0;
  const parentId = issue.parent == null ? null : issue.parent.id;
  const childIds = (issue.children ?? []).map(child => child?.id);
  if ((issue.parent != null && !validId(parentId)) || !childIds.every(validId)) {
    throw new Error(`Invalid hierarchy for issue ${issueId}`);
  }
  const relations = issue.relations.map(relation => {
    const { id, issue_id: from, issue_to_id: to, relation_type: type, delay } = relation ?? {};
    if (![id, from, to].every(validId) || (from !== issueId && to !== issueId) ||
        typeof type !== 'string' || !type.trim()) {
      throw new Error(`Invalid relation for issue ${issueId}`);
    }
    return { id, from, to, type, delay };
  });
  return { issueId, parentId, childIds, relations };
}

function selectField(fields, query) {
  if (query === undefined) return fields;
  const key = query.trim();
  if (!key) throw new Error("Expected a custom field name or ID.");
  const numeric = /^\d+$/.test(key);
  let matches = fields.filter(field => numeric ? String(field.id) === key : field.name.trim() === key);
  if (!numeric && !matches.length) matches = fields.filter(field => field.name.includes(key));
  if (!matches.length) throw new Error("No matching custom field for this project and tracker. Omit field to list available fields.");
  if (matches.length > 1) {
    const candidates = matches.map(field => `${field.id}: ${field.name.trim()}`);
    throw new Error(`Ambiguous custom field. Specify an ID: ${candidates.join(", ")}`);
  }
  return matches;
}

async function handleIssueCreateOptions(args) {
  for (const key of ["project_id", "tracker_id"]) {
    if (!/^[1-9]\d*$/.test(args[key]) || !Number.isSafeInteger(Number(args[key]))) {
      throw new Error(`Expected a positive integer for ${key}.`);
    }
  }
  const { project } = await request("GET", `/projects/${args.project_id}.json`, {
    query: { include: "trackers,issue_custom_fields" },
  });
  if (project?.id !== Number(args.project_id) || !Array.isArray(project.trackers) || !Array.isArray(project.issue_custom_fields)) {
    throw new Error("Project response lacks issue creation metadata.");
  }
  const tracker = project.trackers.find(item => item.id === Number(args.tracker_id));
  if (!tracker) throw new Error("Tracker is not enabled for the project.");
  const [fields, versions] = await Promise.all([
    request("GET", "/custom_fields.json").catch(error => {
      // The global schema is admin-only; project members can still submit visible fields.
      if (error.status === 403) return undefined;
      throw error;
    }),
    request("GET", `/projects/${args.project_id}/versions.json`),
  ]);
  const projectOnly = fields === undefined;
  if (!Array.isArray(versions?.versions) || (!projectOnly && !Array.isArray(fields?.custom_fields))) {
    throw new Error("Incomplete custom field or version metadata.");
  }
  const enabled = new Set(project.issue_custom_fields.map(field => field.id));
  const customFields = projectOnly
    ? project.issue_custom_fields.filter(field => !field.trackers || field.trackers.some(item => item.id === tracker.id))
    : fields.custom_fields.filter(field => enabled.has(field.id) && field.trackers?.some(item => item.id === tracker.id));
  if (customFields.some(field => !Number.isSafeInteger(field.id) || field.id <= 0 || !field.name?.trim())) {
    throw new Error("Incomplete custom field identifiers or names.");
  }
  const openVersions = versions.versions.filter(version => version.status === "open");
  openVersions.sort((a, b) => (a.due_date || "9999-99-99").localeCompare(b.due_date || "9999-99-99") || a.id - b.id);
  const recommended = tracker.name === "Bug" && openVersions.find(version => version.name.trim().startsWith("8.0:"));
  return {
    project: { id: project.id, name: project.name, identifier: project.identifier },
    tracker,
    field_scope: projectOnly ? "project" : "tracker",
    custom_fields: selectField(customFields, args.field),
    open_versions: openVersions,
    recommended_fixed_version_id: recommended?.id ?? null,
  };
}

function readIssueInput(file) {
  return new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(file));
}

function validateCustomFields(submitted, options, partial = false) {
  const fields = options.custom_fields;
  if (!Array.isArray(submitted)) throw new Error("Expected a custom fields JSON array.");
  const byId = new Map(fields.map(field => [field.id, field]));
  const values = new Map();
  for (const entry of submitted) {
    if (!entry || !Number.isSafeInteger(entry.id) || entry.id <= 0 ||
        Object.keys(entry).some(key => key !== "id" && key !== "value") ||
        !(typeof entry.value === "string" || (Array.isArray(entry.value) && entry.value.every(value => typeof value === "string")))) {
      throw new Error("Expected custom fields with positive integer id and string or string-array value.");
    }
    const { id, value } = entry;
    if (values.has(id)) throw new Error(`Duplicate custom field ID: ${id}.`);
    const field = byId.get(id);
    if (!field) throw new Error(`Custom field ${id} is not enabled for the project and tracker.`);
    const knownMultiplicity = options.field_scope === "tracker" || field.multiple !== undefined;
    if (knownMultiplicity && Boolean(field.multiple) !== Array.isArray(value)) {
      throw new Error(`Custom field ${id} (${field.name}) has incorrect value multiplicity.`);
    }
    const choices = field.possible_values?.map(item => String(item.value)) || [];
    if (choices.length && [value].flat().some(item => item !== "" && !choices.includes(item))) {
      throw new Error(`Custom field ${id} (${field.name}) has an invalid value; use read.issue-fields with field "${id}" for allowed values.`);
    }
    values.set(id, value);
  }
  for (const field of fields) {
    if (partial && !values.has(field.id)) continue;
    const value = values.has(field.id) ? values.get(field.id) : field.default_value;
    if (field.is_required && ![value].flat().some(item => item != null && String(item).trim())) {
      throw new Error(`Required custom field ${field.id} (${field.name}) is missing or empty.`);
    }
  }
}

function issueText(args, key) {
  const text = args[key], file = args[`${key}_file`];
  if (file !== undefined && text !== undefined) {
    throw new Error(`Use either --${key} or --${key}-file, not both.`);
  }
  if (text !== undefined && typeof text !== "string") throw new Error(`Expected a ${key} string.`);
  return file === undefined ? text : readIssueInput(file);
}

function issueFields(args) {
  if (args.subject !== undefined && (typeof args.subject !== "string" || !args.subject.trim())) {
    throw new Error("Expected a nonempty subject.");
  }
  const issue = pickDefined({
    subject: args.subject,
    description: issueText(args, "description"),
    tracker_id: args.tracker_id,
    assigned_to_id: args.assigned_to_id,
    status_id: args.status_id,
    priority_id: args.priority_id,
    fixed_version_id: args.fixed_version_id,
    parent_issue_id: args.parent_issue_id,
  });
  for (const [key, value] of Object.entries(issue)) {
    if (key.endsWith("_id") && (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))) {
      throw new Error(`Expected a positive integer for ${key}.`);
    }
  }
  return issue;
}

async function readCustomFields(file, projectId, trackerId, versionId, partial = false) {
  let submitted;
  try {
    submitted = JSON.parse(readIssueInput(file));
  } catch {
    throw new Error("Expected a UTF-8 JSON custom fields file.");
  }
  const options = await handleIssueCreateOptions({ project_id: projectId, tracker_id: trackerId });
  validateCustomFields(submitted, options, partial);
  if (versionId !== undefined && !options.open_versions.some(version => version.id === Number(versionId))) {
    throw new Error("Selected version is not open and available to the project.");
  }
  return submitted;
}

async function handleIssueCreate(args) {
  requireArg(args, "project_id");
  requireArg(args, "subject");
  if (!/^[1-9]\d*$/.test(args.project_id) || !Number.isSafeInteger(Number(args.project_id))) {
    throw new Error("Expected a positive integer for project_id.");
  }
  const issue = { project_id: args.project_id, ...issueFields(args) };
  if (args.custom_fields_file !== undefined) {
    requireArg(args, "tracker_id");
    issue.custom_fields = await readCustomFields(args.custom_fields_file, args.project_id, issue.tracker_id, issue.fixed_version_id);
  }
  const response = await request("POST", "/issues.json", { body: { issue } });
  if (!Number.isSafeInteger(response?.issue?.id) || response.issue.id <= 0) {
    throw new Error("Issue creation response has no valid issue ID; verify the remote result before retrying.");
  }
  const id = response.issue.id;
  if (issue.custom_fields?.length) {
    try {
      const saved = await getIssueRecord(id, false);
      verifyCustomFields(saved, issue.custom_fields);
    } catch (error) {
      throw new Error(`Created issue #${id}, but verification failed: ${error.message} Do not submit again.`);
    }
  }
  return { ...response, issue_url: new URL(`issues/${id}`, ensureBaseUrl()).href };
}

async function getIssueRecord(id, journals) {
  const { issue } = await request("GET", `/issues/${id}.json`, journals ? { query: { include: "journals" } } : {});
  if (issue?.id !== Number(id) || (journals && !Array.isArray(issue.journals))) {
    throw new Error("Issue response does not contain the expected issue or journals.");
  }
  return issue;
}

function verifyCustomFields(issue, fields) {
  for (const { id, value } of fields) {
    const actual = issue.custom_fields?.find(field => field.id === id)?.value;
    const matched = Array.isArray(value)
      ? Array.isArray(actual) && JSON.stringify(actual.map(String).sort()) === JSON.stringify([...value].sort())
      : actual != null && !Array.isArray(actual) && String(actual) === value;
    if (!matched) throw new Error(`Saved custom field ${id} did not match; verify the remote result before retrying.`);
  }
}

async function updateIssue(args, changes) {
  const id = args.issue_id;
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) throw new Error("Expected a positive issue ID.");
  if (!Object.keys(changes).length && args.custom_fields_file === undefined) throw new Error("No issue changes specified.");
  const hasNotes = changes.notes !== undefined;
  if (hasNotes && !changes.notes.trim()) throw new Error("Expected nonempty reply notes.");
  const before = await getIssueRecord(id, hasNotes);
  if (args.custom_fields_file !== undefined) {
    const fields = await readCustomFields(args.custom_fields_file, before.project?.id,
      changes.tracker_id ?? before.tracker?.id, changes.fixed_version_id, true);
    if (fields.length) changes.custom_fields = fields;
  }
  if (!Object.keys(changes).length) throw new Error("No issue changes specified.");
  await request("PUT", `/issues/${id}.json`, { body: { issue: changes } });
  const issue = await getIssueRecord(id, hasNotes);
  for (const [key, value] of Object.entries(changes)) {
    if (key === "notes" || key === "custom_fields") continue;
    const actual = key === "parent_issue_id" ? issue.parent?.id : key.endsWith("_id") ? issue[key.slice(0, -3)]?.id : issue[key];
    if (actual == null || String(actual) !== value) throw new Error(`Updated ${key} did not match the requested value; verify the remote result before retrying.`);
  }
  verifyCustomFields(issue, changes.custom_fields || []);
  let journal;
  if (hasNotes) {
    const existing = new Set(before.journals.map(item => item.id));
    journal = issue.journals.find(item => Number.isSafeInteger(item.id) && item.id > 0 && !existing.has(item.id) && item.notes === changes.notes);
    if (!journal) throw new Error("New reply journal was not confirmed; verify the remote result before retrying.");
  }
  return { issue, issue_url: new URL(`issues/${id}`, ensureBaseUrl()).href, ...(journal ? { journal_id: journal.id } : {}) };
}

async function handleIssueDelete(args) {
  const issueId = Number(args.issue_id);
  const path = `/issues/${issueId}.json`;
  const { issue } = await request('GET', path, { query: { include: 'children' } });
  if (issue?.id !== issueId || issue.subject !== args.expected_subject ||
      issue.updated_on !== args.expected_updated_on || !Number.isFinite(Date.parse(issue.updated_on))) {
    throw new Error('Issue does not match the approved subject and update time');
  }
  if (issue.children !== undefined && (!Array.isArray(issue.children) || issue.children.length)) {
    throw new Error('Refusing to delete an issue with children or invalid hierarchy');
  }
  await request('DELETE', path);
  await request('GET', path, { expectNotFound: true });
  return { issueId, deleted: true };
}

async function handleIssueUpdate(args) {
  return updateIssue(args, { ...issueFields(args), ...pickDefined({ notes: issueText(args, "notes") }) });
}

async function handleIssueReply(args) {
  const notes = issueText(args, "notes");
  if (notes === undefined) throw new Error("Missing reply notes.");
  return updateIssue({ issue_id: args.issue_id }, { notes });
}

function notesSha256(notes) {
  return hash("sha256", notes);
}

async function handleReplyUpdate(args) {
  requireArg(args, "expected_notes_sha256");
  const issueId = Number(args.issue_id);
  const journalId = Number(args.journal_id);
  const notes = issueText(args, "notes");
  if (![issueId, journalId].every(id => Number.isSafeInteger(id) && id > 0)) {
    throw new Error("Expected positive issue and journal IDs.");
  }
  if (!/^[0-9a-f]{64}$/.test(args.expected_notes_sha256)) {
    throw new Error("Expected expected-notes-sha256 as a 64-character lowercase hexadecimal digest.");
  }
  if (typeof notes !== "string" || !notes.trim()) throw new Error("Expected nonempty reply notes.");
  const userId = await getCurrentUserId();
  if (!Number.isSafeInteger(userId) || userId < 1) throw new Error("Cannot verify current Redmine user.");

  async function readReply() {
    const issue = await getIssueRecord(issueId, true);
    const matches = issue.journals.filter(item => item.id === journalId);
    const reply = matches[0];
    if (matches.length !== 1 || reply.user?.id !== userId || reply.private_notes || !reply.notes?.trim()) {
      throw new Error(`Expected one public reply by the current user for issue ${issueId}, journal ${journalId}.`);
    }
    return reply.notes;
  }

  const original = await readReply();
  if (notesSha256(original) !== args.expected_notes_sha256) {
    throw new Error("Reply no longer matches the reviewed text. Read it again before editing.");
  }
  if (original === notes) throw new Error("Reply already contains the requested text.");
  await request("PUT", `/journals/${journalId}.json`, { body: { journal: { notes } } });
  if (await readReply() !== notes) {
    throw new Error("Edited reply did not match; verify the remote result before retrying.");
  }
  return { issue_id: issueId, issue_url: new URL(`issues/${issueId}`, ensureBaseUrl()).href, journal_id: journalId };
}

async function handleIssueList(args) {
  const response = await request("GET", "/issues.json", {
    query: pickDefined({
      project_id: args.project_id,
      status_id: args.status_id,
      assigned_to_id: args.assigned_to_id,
      tracker_id: args.tracker_id,
      fixed_version_id: args.fixed_version_id,
      limit: args.limit,
      offset: args.offset,
    }),
  });
  return formatIssueListOutput(response.issues || []);
}

async function handleTrackerList() {
  const data = await request("GET", "/trackers.json");
  return formatTrackerList(data.trackers || []);
}

async function handleIssueStatusList() {
  const data = await request("GET", "/issue_statuses.json");
  return formatIssueStatusList(data.issue_statuses || []);
}

module.exports = {
  getIssueStatusMap,
  handleIssueStatusList,
  searchIssueStatuses,
  handleTrackerList,
  handleIssueSearch,
  handleIssueGet,
  handleIssueRelations,
  handleIssueList,
  handleIssueCreateOptions,
  handleIssueCreate,
  handleIssueUpdate,
  handleIssueDelete,
  handleIssueReply,
  handleReplyUpdate,
  notesSha256,
};
