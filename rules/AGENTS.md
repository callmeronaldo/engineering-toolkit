# Engineering toolkit (agy adapter)

When using `engineering-toolkit` in Antigravity (`agy`):

- Use the absolute path to `toolkit` in the toolkit checkout (three levels above `src/skills/engineering-toolkit`), not a PATH lookup. Use the state explicitly provided by the user or `TOOLKIT_STATE`. For an existing installation, preserve its selected state; if it cannot be determined, ask rather than silently switching. A new installation may use the CLI's documented default.
- `src/extensions/skills.mjs`, `.local/pi-adapter.json`, Pi's `/reload`, and `/skill:toolkit-*` proxies do not apply in `agy`; load module instructions via `toolkit --state <state> skill <id>` and `toolkit --state <state> resource <id> <path>` using the selected state.
- When drafting, revising, or reviewing technical documents, follow the [writing and formatting guide](../src/skills/engineering-toolkit/references/document-format.md). Preserve user-specified formats and required module fields.
- Keep all authorization, `--dry-run` / `--confirm`, and source-trust boundaries defined in `src/skills/engineering-toolkit/SKILL.md`.
