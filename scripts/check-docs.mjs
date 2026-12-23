// Checks the project documents: required files, relative links, repository paths, task IDs and statuses.
// Run: node scripts/check-docs.mjs   (no dependencies; also a CI step)
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, normalize } from 'node:path';

const REQUIRED = [
  'SDLC.md', 'CLAUDE.md', 'ROADMAP.md', 'TASK.md', 'PROJECT_STATUS.md', 'docs/SESSION_HANDOFF.md',
  'ARCHITECTURE.md', 'DEPLOY.md', 'CHANGELOG.md', 'README.md',
  ...['requirements', 'design', 'testing', 'releases', 'incidents', 'decisions', 'archive'].map((d) => `docs/${d}/README.md`),
  'docs/requirements/TASK_TEMPLATE.md', '.github/pull_request_template.md',
];
const STATUSES = ['BACKLOG', 'READY', 'IN_PROGRESS', 'IN_REVIEW', 'TESTING', 'APPROVED', 'DONE', 'BLOCKED', 'DEFERRED', 'CANCELLED'];
const NEEDS_RECORD = ['READY', 'IN_PROGRESS', 'IN_REVIEW', 'TESTING', 'APPROVED'];
const FIELDS = [
  'Module', 'Priority', 'Risk', 'Owner', 'Business requirement', 'User story', 'Dependencies', 'Technical design',
  'Acceptance criteria', 'Test cases', 'Security impact', 'Database migration impact', 'Deployment impact', 'Rollback', 'Evidence',
];
// Dated records keep the paths and task IDs of their time; only their links are checked.
const isRecord = (f) => f.startsWith('docs/archive/') || f.startsWith('docs/audits/');
// Build output and local files that are named in documents but not committed; paths planned in research notes.
const NOT_COMMITTED = new Set(['apps/web/dist', 'apps/ocpp/.env', 'scripts/import-doe-stations.ts', 'docs/trigger_api.openapi.yaml']);

const errors = [];
const fail = (where, message) => errors.push(`${where}: ${message}`);

for (const f of REQUIRED) if (!existsSync(f)) fail(f, 'required file is missing');

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' })
  .split('\n').filter((f) => f.endsWith('.md') && existsSync(f));
const text = new Map(files.map((f) => [f, readFileSync(f, 'utf8')]));

// Task index: | ID | Title | Priority | Risk | Status | ... |   Legacy table: | ID | Was | Outcome |
const task = text.get('TASK.md') ?? '';
const [current, legacy = ''] = task.split('\n## Legacy IDs');
const index = new Map();
for (const line of current.split('\n').filter((l) => /^\| AX-/.test(l))) {
  const [id, , priority, , status] = line.split('|').slice(1).map((c) => c.trim());
  if (index.has(id)) fail('TASK.md', `${id} is listed twice`);
  if (!STATUSES.includes(status)) fail('TASK.md', `${id} has unknown status "${status}"`);
  if (!/^P[0-3]$/.test(priority)) fail('TASK.md', `${id} has unknown priority "${priority}"`);
  index.set(id, status);
}
if (index.size === 0) fail('TASK.md', 'no task index found');
const known = new Set(index.keys());
for (const [, id] of legacy.matchAll(/^\| (AX-[A-Z]+-\d{3})/gm)) {
  if (known.has(id)) fail('TASK.md', `${id} is both current and legacy`);
  known.add(id);
}

const records = new Map(current.split(/\n### (?=AX-)/).slice(1).map((r) => [r.match(/^AX-[A-Z]+-\d{3}/)?.[0], r]));
for (const [id, body] of records) {
  const status = body.match(/\*\*Status:\*\* (\w+)/)?.[1];
  if (status !== index.get(id)) fail('TASK.md', `${id} record says ${status}, index says ${index.get(id)}`);
}
for (const [id, status] of index) {
  if (!NEEDS_RECORD.includes(status)) continue;
  const body = records.get(id);
  if (!body) { fail('TASK.md', `${id} is ${status} but has no record`); continue; }
  for (const field of FIELDS) if (!body.includes(`**${field}:**`)) fail('TASK.md', `${id} record lacks "${field}"`);
}

for (const [f, body] of text) {
  for (const [, target] of body.matchAll(/\]\(([^)\s]+)\)/g)) {
    const path = target.split('#')[0];
    if (!path || /^[a-z]+:/i.test(path)) continue;
    if (!existsSync(normalize(join(dirname(f), path)))) fail(f, `broken link ${target}`);
  }
  if (isRecord(f)) continue;
  for (const [, raw] of body.matchAll(/`((?:docs|apps|packages|scripts|supabase|deploy|\.github|\.claude)\/[^`\s*{}<>…]+)`/g)) {
    const path = raw.replace(/:\d+$/, '').replace(/\/$/, '');
    if (!NOT_COMMITTED.has(path) && !existsSync(path)) fail(f, `path does not exist: ${raw}`);
  }
  for (const [id] of body.matchAll(/AX-[A-Z]+-\d{3}/g)) if (!known.has(id)) fail(f, `unknown task ${id}`);
}

if (errors.length) {
  console.error(errors.map((e) => `✗ ${e}`).join('\n'));
  console.error(`\n${errors.length} problem(s) in the documents.`);
  process.exit(1);
}
console.log(`Documents OK: ${files.length} files, ${index.size} current tasks, ${known.size - index.size} legacy IDs.`);
