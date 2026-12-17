#!/usr/bin/env node
"use strict";

const projects = require("./projects");
const attachments = require("./attachments");
const issues = require("./issues");
const users = require("./users");
const wiki = require("./wiki");
const reports = require("./reports");

function usage() {
  const text = `
Usage:
  node scripts/redmine_mcp.js <command> [--key value] [--flag]

Environment:
  REDMINE_BASE_URL  Redmine base URL, e.g. https://redmine.example.com
  REDMINE_API_KEY   Redmine API key (optional for public endpoints)

Commands:
  project-list
  version-list
  version-search
  issue-status-list
  issue-status-search
  issue-search
  tracker-list
  issue-get
  issue-journals
  issue-relations
  issue-create-options
  issue-create
  issue-update
  issue-delete
  issue-reply
  reply-update
  issue-images
  issue-list
  activity-list
  activity-period
  activity-archive
  reply-period
  wiki-search
  wiki-get
  wiki-list
  attachment-download
  time-entry-list
  time-entry-period
  time-entry-activity-list
  time-entry-create
  project-get
  user-get
  user-search
  user-my-id

Examples:
  node scripts/redmine_mcp.js project-list --limit 10
  node scripts/redmine_mcp.js version-search --q "1.0"
  node scripts/redmine_mcp.js issue-status-search --q "open"
  node scripts/redmine_mcp.js issue-search --q "backup"
  node scripts/redmine_mcp.js issue-get --issue-id 123
  node scripts/redmine_mcp.js issue-images --issue-id 123
`;
  process.stdout.write(text);
}

function parseArgs(argv) {
  const args = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const trimmed = arg.slice(2);
      if (trimmed.includes("=")) {
        const eqIndex = trimmed.indexOf("=");
        const rawKey = trimmed.slice(0, eqIndex);
        const value = trimmed.slice(eqIndex + 1);
        const key = rawKey.replace(/-/g, "_"); // Convert hyphens to underscores
        args[key] = value;
      } else {
        const key = trimmed.replace(/-/g, "_"); // Convert hyphens to underscores
        if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
          args[key] = argv[i + 1];
          i += 1;
        } else {
          args[key] = true;
        }
      }
    } else {
      positional.push(arg); // Keep command names as-is (with hyphens)
    }
  }
  return { args, positional };
}

function formatOutput(result) {
  if (typeof result === "string") return result.trimEnd();
  return JSON.stringify(result, null, 2);
}

const COMMANDS = {
  "activity-archive": async args => {
    const { exportHistory } = await import("./history-export.mjs");
    await exportHistory(args.config, args.output);
  },
  "project-list": projects.handleProjectList,
  "project-get": projects.handleProjectGet,
  "version-list": projects.listVersions,
  "version-search": projects.searchVersions,
  "issue-status-list": issues.handleIssueStatusList,
  "issue-status-search": issues.searchIssueStatuses,
  "issue-search": issues.handleIssueSearch,
  "issue-get": issues.handleIssueGet,
  "issue-journals": reports.handleIssueJournals,
  "issue-relations": issues.handleIssueRelations,
  "issue-create-options": issues.handleIssueCreateOptions,
  "issue-create": issues.handleIssueCreate,
  "issue-update": issues.handleIssueUpdate,
  "issue-delete": issues.handleIssueDelete,
  "issue-reply": issues.handleIssueReply,
  "reply-update": issues.handleReplyUpdate,
  "issue-images": attachments.downloadIssueImages,
  "issue-list": issues.handleIssueList,
  "activity-list": reports.handleActivityList,
  "activity-period": reports.handleActivityPeriod,
  "reply-period": args => reports.handleActivityPeriod(args, { repliesOnly: true }),
  "wiki-search": wiki.handleWikiSearch,
  "wiki-get": wiki.handleWikiPageGet,
  "wiki-list": wiki.handleWikiList,
  "tracker-list": issues.handleTrackerList,
  "time-entry-list": reports.handleTimeEntryList,
  "time-entry-period": reports.handleTimeEntryPeriod,
  "time-entry-activity-list": reports.handleTimeEntryActivityList,
  "time-entry-create": reports.handleTimeEntryCreate,
  "attachment-download": attachments.downloadAttachment,
  "user-get": users.handleUserGet,
  "user-search": users.handleUserSearch,
  "user-my-id": users.handleUserMyId,
};

async function main() {
  const { args, positional } = parseArgs(process.argv.slice(2));
  const command = positional[0];

  if (!command || command === "help" || args.help) {
    usage();
    process.exit(command ? 0 : 1);
  }

  const handler = COMMANDS[command];
  if (!handler) {
    throw new Error(`Unknown command: ${command}`);
  }
  const result = await handler(args);
  if (result !== undefined) {
    process.stdout.write(`${formatOutput(result)}\n`);
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
});
