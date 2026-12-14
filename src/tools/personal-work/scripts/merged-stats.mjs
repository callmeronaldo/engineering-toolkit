#!/usr/bin/env node
import fs from 'node:fs';
import crypto from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { spawnSync } from 'node:child_process';

function fail(message) { throw new Error(message); }

function argumentsFrom(argv) {
  const allowed = new Set(['--events', '--start-date', '--end-date', '--timezone', '--target-branch', '--mainline-ref', '--mainline-sha']);
  const result = {};
  for (let i = 0; i < argv.length;) {
    const key = argv[i++];
    if (key === '--evidence' && !result[key]) {
      result[key] = true;
      continue;
    }
    const value = argv[i++];
    if (!allowed.has(key) || !value || value.startsWith('--') || Object.hasOwn(result, key)) fail(`Invalid or duplicate argument: ${key}`);
    result[key] = value;
  }
  for (const key of allowed) if (!result[key]) fail(`Missing required argument: ${key}`);
  return result;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function instant(value) {
  const match = typeof value === 'string' && value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/i);
  if (!match || !validDate(match[1]) || Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59 ||
      (match[5].toUpperCase() !== 'Z' && (Number(match[5].slice(1, 3)) > 23 || Number(match[5].slice(4, 6)) > 59))) {
    fail('mergedAt must be a valid ISO timestamp with an explicit offset');
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time)) fail('Invalid mergedAt timestamp');
  return time;
}

function oid(value, name) {
  if (typeof value !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)) fail(`${name} must be a full lowercase commit SHA`);
  return value;
}

const gitEnv = { ...process.env };
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE']) delete gitEnv[key];
gitEnv.GIT_TERMINAL_PROMPT = '0';
gitEnv.GIT_OPTIONAL_LOCKS = '0';
function git(...args) {
  // shortcut: Git output over 32 MiB fails; stream if real repositories exceed it.
  const result = spawnSync('git', args, { env: gitEnv, maxBuffer: 32 * 1024 * 1024 });
  if (result.error || result.status !== 0) fail(`git ${args[0]} failed: ${result.error?.message || result.stderr.toString('utf8').trim()}`);
  return result.stdout;
}

function reference(ref) {
  return git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).toString('utf8').trim();
}

function numstat(before, after) {
  const parts = git('diff', '--no-relative', '--numstat', '-z', '--find-renames=50%', '-l0', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', before, after, '--').toString('utf8').split('\0');
  let added = 0, removed = 0, binaryChanges = 0;
  for (let i = 0; i < parts.length; i++) {
    const record = parts[i];
    if (!record) continue;
    const first = record.indexOf('\t'), second = record.indexOf('\t', first + 1);
    if (first < 0 || second < 0) fail('Unexpected git numstat output');
    const a = record.slice(0, first), d = record.slice(first + 1, second);
    if (!record.slice(second + 1)) {
      if (!parts[i + 1] || !parts[i + 2]) fail('Unexpected git rename output');
      i += 2;
    }
    if (a === '-' && d === '-') binaryChanges++;
    else {
      if (!/^\d+$/.test(a) || !/^\d+$/.test(d)) fail('Unexpected git numstat counts');
      added += Number(a); removed += Number(d);
      if (!Number.isSafeInteger(added) || !Number.isSafeInteger(removed)) fail('Git numstat exceeds safe integer range');
    }
  }
  return { added, removed, net: added - removed, binaryChanges };
}

function main() {
  const args = argumentsFrom(process.argv.slice(2));
  const startDate = args['--start-date'], endDate = args['--end-date'];
  if (!validDate(startDate) || !validDate(endDate) || startDate > endDate) fail('Invalid start/end date');
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone: args['--timezone'], year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch { fail('Invalid IANA time zone'); }
  const localDate = value => {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(instant(value))).map(part => [part.type, part.value]));
    return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`;
  };
  const branch = args['--target-branch'], ref = args['--mainline-ref'], mainline = oid(args['--mainline-sha'], 'mainlineSha');
  git('check-ref-format', `refs/heads/${branch}`);
  if (!(ref === `refs/heads/${branch}` || (ref.startsWith('refs/remotes/') && ref.endsWith(`/${branch}`)))) fail('Mainline ref does not match target branch');
  git('check-ref-format', ref);
  if (reference(ref) !== mainline) fail('Mainline ref changed since the approved snapshot');
  const root = git('rev-parse', '--show-toplevel').toString('utf8').trim();
  const history = git('rev-list', '--first-parent', mainline).toString('utf8').trim().split('\n');
  const positions = new Map(history.map((sha, index) => [sha, index]));
  const file = args['--events'];
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) fail('Events must be a file of at most 16 MiB');
  const contents = fs.readFileSync(file);
  if (!isUtf8(contents)) fail('Events must be UTF-8 JSON');
  const eventsSha256 = crypto.createHash('sha256').update(contents).digest('hex');
  const input = JSON.parse(contents.toString('utf8'));
  if (!input || typeof input !== 'object' || !Array.isArray(input.events)) fail('Expected an object with an events array');
  const ids = new Set(), selected = [];
  for (const event of input.events) {
    if (!event || typeof event.id !== 'string' || !event.id || ids.has(event.id)) fail('Every event needs a unique nonempty id');
    ids.add(event.id);
    if (event.targetBranch !== branch) fail(`Event ${event.id} targets a different branch`);
    const date = localDate(event.mergedAt);
    if (date < startDate || date > endDate) continue;
    const before = oid(event.before, 'before'), after = oid(event.after, 'after');
    const from = positions.get(before), to = positions.get(after);
    if (from === undefined || to === undefined || from <= to) fail(`Event ${event.id} is not a forward first-parent mainline interval`);
    selected.push({ id: event.id, mergedAt: event.mergedAt, date, before, after, from, to });
  }
  selected.sort((a, b) => b.from - a.from);
  for (let i = 1; i < selected.length; i++) {
    if (selected[i].from > selected[i - 1].to) fail(`Overlapping mainline intervals: ${selected[i - 1].id}, ${selected[i].id}`);
  }
  const total = { added: 0, removed: 0, net: 0, binaryChanges: 0 };
  const events = selected.map(({ from, to, ...event }) => {
    const counts = numstat(event.before, event.after);
    for (const key of ['added', 'removed', 'net', 'binaryChanges']) {
      total[key] += counts[key];
      if (!Number.isSafeInteger(total[key])) fail('Total exceeds safe integer range');
    }
    return { ...event, ...counts };
  });
  if (reference(ref) !== mainline) fail('Mainline ref changed during statistics');
  const identity = { repository: root, targetBranch: branch, mainlineRef: ref, mainlineSha: mainline };
  const period = { startDate, endDate, timezone: args['--timezone'] };
  const stats = {
    sourceCoverage: 'not-verified', metric: 'sum-of-selected-mainline-interval-diffs',
    renameDetection: '50%', eventsSha256, inputEvents: input.events.length, total,
  };
  if (!args['--evidence']) return { ...identity, ...period, ...stats, events };
  return {
    source: 'git.mainline', identity, period: { ...period, dateField: 'mergedAt' }, records: events,
    coverage: { scope: 'supplied-mainline-events', complete: false },
    limitations: ['event-source-not-verified', 'personal-attribution-not-verified'], errors: [], ...stats,
  };
}

if (process.argv.length === 3 && process.argv[2] === '--help') {
  process.stdout.write('Usage: merged-stats.mjs --events FILE --start-date YYYY-MM-DD --end-date YYYY-MM-DD --timezone IANA_ZONE --target-branch BRANCH --mainline-ref FULL_REF --mainline-sha FULL_SHA [--evidence]\n' +
    'Events JSON: {"events":[{"id":"project!1","targetBranch":"main","mergedAt":"2026-02-01T00:00:00Z","before":"FULL_SHA","after":"FULL_SHA"}]}. Event provenance and completeness are not verified.\n');
} else {
  try {
    process.stdout.write(`${JSON.stringify(main())}\n`);
  } catch (error) {
    process.stderr.write(`Error: ${error.message}\n`);
    process.exitCode = 1;
  }
}
