"use strict";

const { requireQuery, pickDefined, request } = require("./client");

function formatUserGet(user) {
  if (!user) return "No user found.";
  return [
    `# ${user.firstname || ""} ${user.lastname || ""} (@${user.login || "-"})`,
    `- id: ${user.id}`,
    `- login: ${user.login || "-"}`,
    `- admin: ${user.admin ? "true" : "false"}`,
    `- firstname: ${user.firstname || "-"}`,
    `- lastname: ${user.lastname || "-"}`,
    `- mail: ${user.mail || "-"}`,
    `- created_on: ${user.created_on || "-"}`,
    `- last_login_on: ${user.last_login_on || "-"}`,
  ].join("\n");
}

function formatUserList(users) {
  if (!users?.length) return "No users found.";
  return users
    .map((user) => {
      const displayName = user.name || `${user.firstname || ""} ${user.lastname || ""}`.trim() || "-";
      const login = user.login || "-";
      return [
        `# ${displayName}${user.login ? ` (@${login})` : ""}`,
        `- id: ${user.id ?? "-"}`,
        ...(user.login !== undefined ? [`- login: ${user.login || "-"}`] : []),
        ...(user.admin !== undefined ? [`- admin: ${user.admin ? "true" : "false"}`] : []),
        ...(user.mail !== undefined ? [`- mail: ${user.mail || "-"}`] : []),
        ...(user.last_login_on !== undefined ? [`- last_login_on: ${user.last_login_on || "-"}`] : []),
      ].join("\n");
    })
    .join("\n\n");
}

async function getCurrentUser() {
  const data = await request("GET", "/users/current.json");
  return data.user || null;
}

async function getCurrentUserId() {
  const user = await getCurrentUser();
  return user?.id;
}

async function handleUserGet(args) {
  const data = await request("GET", `/users/${args.user_id}.json`);
  return formatUserGet(data.user);
}

async function handleUserSearch(args) {
  const query = requireQuery(args).toLowerCase();

  try {
    const data = await request("GET", "/users.json", {
      query: pickDefined({
        name: query,
        limit: args.limit,
        offset: args.offset,
        status: args.status,
      }),
    });
    return formatUserList(data.users || []);
  } catch (error) {
    if (!String(error.message || "").includes("403")) {
      throw error;
    }
  }

  const limit = Number(args.limit || 20);
  const offset = Number(args.offset || 0);
  const pageSize = 100;
  const maxPages = 30;
  const users = new Map();

  for (let page = 0; page < maxPages; page += 1) {
    const response = await request("GET", "/time_entries.json", {
      query: {
        limit: pageSize,
        offset: page * pageSize,
      },
    });
    const entries = response.time_entries || [];

    for (const entry of entries) {
      const user = entry.user;
      if (!user?.id || !user?.name) continue;
      if (!user.name.toLowerCase().includes(query)) continue;
      if (!users.has(String(user.id))) {
        users.set(String(user.id), user);
      }
    }

    if (entries.length < pageSize) break;
  }

  const matched = Array.from(users.values()).slice(offset, offset + limit);
  if (!matched.length) {
    return "No users found. (fallback: searched visible time-entry users)";
  }
  return `${formatUserList(matched)}\n\n- note: fallback from user-search to visible time-entry users because /users.json is forbidden on this Redmine.`;
}

async function handleUserMyId() {
  const data = await request("GET", "/users/current.json");
  return formatUserGet(data.user);
}

module.exports = {
  getCurrentUserId,
  handleUserGet,
  handleUserSearch,
  handleUserMyId,
};
