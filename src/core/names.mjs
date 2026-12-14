// State-key migration only; old names are not accepted as CLI identifiers.
export const builtinRenames = Object.freeze({
  'dev-workflow': 'development',
  'git-commit-message': 'git-commit',
  'mr-comments-review': 'mr-comments',
  'redmine-quarterly-summary': 'work-summary',
  'skill-maintainer': 'skill-maintenance',
  'test-workflow': 'api-test',
  'timesheet-workflow': 'timesheet',
});

export const externalizedIds = Object.freeze(['codebase-knowledge', 'codebase-guide']);
export function externalGuideNotice(id) {
  return `${id} is no longer built in. Back up the state, then run toolkit remove ${id} --yes and retry migration. Review and add the external codebase-guide separately if needed.`;
}

export const cppMergedIds = Object.freeze(['clang-tidy', 'cpp-check', 'cpp-style', 'cpp-shell-tools']);
export const redmineMergedIds = Object.freeze(['redmine-reply-writer', 'redmine-reply', 'redmine-test-plan']);
export const groupedIds = Object.freeze({
  git: ['git-commit', 'git-rebase'],
  gitlab: ['gitlab-query', 'gitlab-comment'],
  code: ['cpp-coding', 'code-review', 'code-understanding'],
  mr: ['mr-review', 'mr-comments', 'mr-description'],
  development: ['log-query'],
  'personal-work': ['timesheet', 'work-summary'],
});
