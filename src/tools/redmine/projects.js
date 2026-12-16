"use strict";

const fs = require("fs");
const path = require("path");
const { requireArg, requireQuery, pickDefined, request } = require("./client");

function formatProjectBlock(project) {
  const title = project.name || (project.id ? `Project ${project.id}` : "Project");
  const id = project.id !== undefined ? project.id : "-";
  const identifier = project.identifier || "-";
  const status = project.status === 1 ? "open" : project.status === 5 ? "closed" : "-";
  const isPublic = project.is_public ? "true" : "false";
  const parent = project.parent?.name || "-";
  const description = project.description ? project.description.substring(0, 100) + (project.description.length > 100 ? "..." : "") : "-";
  const createdAt = project.created_on || "-";
  const updatedAt = project.updated_on || "-";

  return [
    `# ${title}`,
    "",
    `- id: ${id}`,
    `- identifier: ${identifier}`,
    `- status: ${status}`,
    `- public: ${isPublic}`,
    `- parent: ${parent}`,
    `- description: ${description}`,
    `- created_at: ${createdAt}`,
    `- updated_at: ${updatedAt}`,
  ].join("\n");
}

function formatProjectListOutput(projects) {
  if (!projects?.length) return "No projects.";
  return projects.map((project) => formatProjectBlock(project)).join("\n\n");
}

function formatProjectDetailOutput(project) {
  const header = formatProjectBlock(project);
  const description = project.description ? String(project.description) : "";

  let sections = [header, "## Description", description];

  if (project.custom_fields?.length) {
    const customFields = project.custom_fields
      .map((field) => `- ${field.name}: ${field.value || "-"}`)
      .join("\n");
    sections.push("## Custom Fields", customFields);
  }

  return sections.join("\n\n");
}

function formatVersionBlock(version) {
  return [
    `# ${version.name || "-"}`,
    `- id: ${version.id ?? "-"}`,
    `- project: ${version.project?.name || "-"}`,
    `- status: ${version.status || "-"}`,
    `- due_date: ${version.due_date || "-"}`,
    `- updated_on: ${version.updated_on || "-"}`,
  ].join("\n");
}

function formatVersionSearchOutput({ query, matches, cache_path, cached_at }) {
  if (!matches?.length) {
    return [
      `No versions found for query: ${query}`,
      `- cache_path: ${cache_path || "-"}`,
      `- cached_at: ${cached_at || "-"}`,
    ].join("\n");
  }

  return [
    `Found ${matches.length} version(s) for query: ${query}`,
    "",
    matches.map((version) => formatVersionBlock(version)).join("\n\n"),
    "",
    `- cache_path: ${cache_path || "-"}`,
    `- cached_at: ${cached_at || "-"}`,
  ].join("\n");
}

function getVersionCachePath() {
  const cacheDir = path.resolve(process.cwd(), ".cache/skills/redmine");
  const cachePath = path.join(cacheDir, "versions.json");
  return { cacheDir, cachePath };
}

function readVersionCache(cachePath) {
  const oneWeekMs = 7 * 24 * 60 * 60 * 1000;
  if (!fs.existsSync(cachePath)) {
    return null;
  }
  try {
    const cachedRaw = fs.readFileSync(cachePath, "utf8");
    const cached = JSON.parse(cachedRaw);
    const cachedAt = cached.cached_at ? new Date(cached.cached_at) : null;
    if (cachedAt && Date.now() - cachedAt.getTime() < oneWeekMs) {
      return cached;
    }
  } catch (error) {
    // Ignore cache read errors and refresh.
  }
  return null;
}

function writeVersionCache(cacheDir, cachePath, payload) {
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(cachePath, JSON.stringify(payload, null, 2));
}

async function listProjects() {
  const projects = [];
  const limit = 100;
  let offset = 0;

  while (true) {
    const response = await request("GET", "/projects.json", {
      query: { limit, offset },
    });
    const batch = response.projects || [];
    projects.push(...batch);

    const total = response.total_count || projects.length;
    if (projects.length >= total || batch.length === 0) {
      break;
    }
    offset += batch.length;
  }

  return projects;
}

async function listVersions({ project_id: id } = {}) {
  if (id !== undefined && (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))) {
    throw new Error("Expected a positive integer for project_id.");
  }
  const useCache = id === undefined && !process.argv.includes("--no-cache");
  const { cacheDir, cachePath } = getVersionCachePath();
  const cached = useCache && readVersionCache(cachePath);
  if (cached) return cached;

  const projects = id === undefined ? await listProjects() : [{ id }];
  const versionMap = {};
  for (const project of projects) {
    const projectId = project.identifier || project.id;
    if (!projectId) continue;
    const versions = await request("GET", `/projects/${projectId}/versions.json`);
    if (!Array.isArray(versions.versions)) throw new Error("Incomplete project version metadata.");
    for (const version of versions.versions) {
      if (version?.id !== undefined) {
        versionMap[String(version.id)] = version;
      }
    }
  }

  const output = {
    total_versions: Object.keys(versionMap).length,
    versions: versionMap,
    cached_at: useCache ? new Date().toISOString() : null,
    cache_path: useCache ? cachePath : null,
  };

  if (useCache) writeVersionCache(cacheDir, cachePath, output);
  return output;
}

async function searchVersions(args) {
  const query = requireQuery(args);
  const data = await listVersions();
  const needle = query.toLowerCase();
  const matches = Object.values(data.versions || {})
    .filter((version) => version?.name?.toLowerCase().includes(needle));

  return formatVersionSearchOutput({
    query,
    matches,
    cache_path: data.cache_path,
    cached_at: data.cached_at,
  });
}

async function handleProjectList(args) {
  const response = await request("GET", "/projects.json", {
    query: pickDefined({ limit: args.limit, offset: args.offset }),
  });
  return formatProjectListOutput(response.projects || []);
}

async function handleProjectGet(args) {
  requireArg(args, "project_id");
  const response = await request("GET", `/projects/${args.project_id}.json`);
  return formatProjectDetailOutput(response.project || {});
}

module.exports = {
  handleProjectList,
  handleProjectGet,
  listVersions,
  searchVersions,
};
