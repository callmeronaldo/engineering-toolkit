"use strict";

const { requireArg, search, request } = require("./client");

function formatWikiPage(wikiPage) {
  if (!wikiPage) return "No wiki page found.";
  const title = wikiPage.title || "-";
  const author = wikiPage.author?.name || "-";

  return [
    `# ${title}`,
    `- version: ${wikiPage.version || "-"}`,
    `- author: ${author}`,
    `- created_on: ${wikiPage.created_on || "-"}`,
    `- updated_on: ${wikiPage.updated_on || "-"}`,
    ``,
     "## Content",
    wikiPage.text || "(empty)",
  ].join("\n");
}

function formatWikiPageList(pages) {
  if (!pages?.length) return "No wiki pages.";
  return pages.map((page) => [
    `# ${page.title}`,
    ...(page.parent ? [`- parent: ${page.parent.title}`] : []),
    `- version: ${page.version || "-"}`,
    `- created_on: ${page.created_on || "-"}`,
    `- updated_on: ${page.updated_on || "-"}`,
  ].join("\n")).join("\n\n");
}

function extractWikiProjectIdentifier(url) {
  if (!url) return "-";
  const match = String(url).match(/\/projects\/([^/]+)\/wiki(?:\/|$)/i);
  return match?.[1] || "-";
}

async function handleWikiPageGet(args) {
  requireArg(args, "project_identifier");
  requireArg(args, "title");
  const data = await request(
    "GET",
    `/projects/${args.project_identifier}/wiki/${encodeURIComponent(args.title)}.json`
  );
  return formatWikiPage(data.wiki_page);
}

async function handleWikiList(args) {
  requireArg(args, "project_identifier");
  const data = await request(
    "GET",
    `/projects/${args.project_identifier}/wiki/index.json`
  );
  return formatWikiPageList(data.wiki_pages || []);
}

async function handleWikiSearch(args) {
  const results = await search(args, "wiki_pages");

  if (!results.length) {
    return "No wiki pages found.";
  }

  return results
    .map((result) => [
      `## ${result.title}`,
      `- id: ${result.id}`,
      `- project_identifier: ${extractWikiProjectIdentifier(result.url)}`,
      `- datetime: ${result.datetime}`,
    ].join("\n"))
    .join("\n\n");
}

module.exports = {
  handleWikiSearch,
  handleWikiPageGet,
  handleWikiList,
};
