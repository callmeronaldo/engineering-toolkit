"use strict";



function requireArg(args, name) {
  if (args[name] === undefined) {
    const cliName = name.replace(/_/g, "-"); // Convert underscores to hyphens for error message
    throw new Error(`Missing required argument --${cliName}`);
  }
}

function requireQuery(args) {
  const query = (args.q || args.query || "").trim();
  if (!query) {
    throw new Error("Missing required argument --q or --query");
  }
  return query;
}

function ensureBaseUrl() {
  let baseUrl = process.env.REDMINE_BASE_URL || process.env.REDMINE_URL;
  if (!baseUrl) {
    throw new Error("Missing REDMINE_BASE_URL environment variable.");
  }
  const parsed = new URL(baseUrl);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("REDMINE_BASE_URL must be an HTTP(S) base URL without credentials, query or fragment.");
  }
  if (!baseUrl.endsWith("/")) {
    baseUrl += "/";
  }
  return baseUrl;
}

function toBoolParam(value) {
  if (value === undefined) return undefined;
  if (value === true) return 1;
  const normalized = String(value).toLowerCase();
  if (["true", "1", "yes"].includes(normalized)) return 1;
  if (["false", "0", "no"].includes(normalized)) return 0;
  return value;
}

function pickDefined(obj) {
  const out = {};
  Object.keys(obj).forEach((key) => {
    if (obj[key] !== undefined) {
      out[key] = obj[key];
    }
  });
  return out;
}

async function search(args, type) {
  requireQuery(args);
  const query = pickDefined({
    limit: args.limit,
    offset: args.offset,
    q: args.q || args.query,
    scope: "all",
    all_words: toBoolParam(args.all_words),
    titles_only: toBoolParam(args.titles_only),
    open_issues: toBoolParam(args.open_issues),
    attachments: args.attachments,
    [type]: 1,
  });
  const response = await request("GET", "/search.json", { query });
  return response.results || [];
}

// Redmine errors may echo submitted values. Only report short field labels
// paired with known validation messages, never the raw response.
async function validationDetails(response) {
  const body = await response.json().catch(() => null);
  if (!Array.isArray(body?.errors)) return "";
  const messages = [];
  for (const error of body.errors.slice(0, 12)) {
    if (typeof error !== "string" || error.length > 160) continue;
    const match = error.trim().match(/^([\p{L}\d_ ()（）/.-]{1,48}?) *(cannot be blank|can't be blank|is required|is invalid|is not a valid value|is not included in the list|has already been taken|is too long \(maximum is \d+ characters\)|不能为空(?:字符)?|不可为空|不能为空白|为必填项|是无效的|无效|不包含于列表中)[。.]?$/iu);
    if (!match) continue;
    const label = match[1].trim();
    if (!label || /secret|token|password|bearer|api[ _-]?key|密钥|密码|令牌|[a-z\d_-]{24}/i.test(label)) continue;
    messages.push(`${label} ${match[2]}`);
  }
  return messages.length ? `: ${messages.join("; ")}` : "";
}

async function request(method, endpoint, options = {}) {
  const baseUrl = ensureBaseUrl();
  const normalizedEndpoint = endpoint.replace(/^\/+/, "");
  const url = new URL(normalizedEndpoint, baseUrl);
  if (options.query) {
    Object.entries(options.query).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    });
  }

  const headers = {
    Accept: "application/json",
  };

  if (process.env.REDMINE_API_KEY) {
    headers["X-Redmine-API-Key"] = process.env.REDMINE_API_KEY;
  }

  let body;
  if (options.body) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }

  const response = await fetch(url.toString(), {
    method,
    headers,
    body,
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });

  if (method === 'GET' && options.expectNotFound) {
    if (response.status === 404) return;
    throw new Error(`Deletion not verified: HTTP ${response.status}; check manually before retrying`);
  }
  if (!response.ok) {
    const message = `Request failed: ${response.status} ${response.statusText}`;
    const details = response.status === 422 ? await validationDetails(response) : "";
    const error = new Error(message + details);
    error.status = response.status;
    throw error;
  }

  if (options.raw) {
    const arrayBuffer = await response.arrayBuffer();
    return {
      data: Buffer.from(arrayBuffer),
      headers: response.headers,
    };
  }

  if (method === 'DELETE' && response.status !== 204) throw new Error(`Unconfirmed deletion: HTTP ${response.status}`);
  if ((method === 'PUT' || method === 'DELETE') && response.status === 204) return null;
  return response.json();
}

module.exports = {
  requireArg,
  requireQuery,
  ensureBaseUrl,
  pickDefined,
  search,
  request,
};
