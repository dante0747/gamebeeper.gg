/**
 * check-source-health.mjs — surface broken sources in the GitHub Actions UI
 *
 * Reads public/feed-health.json and public/video-health.json written by
 * build-feed.mjs / build-videos.mjs and emits one warning annotation per feed
 * or video channel that failed or returned no items, with how many consecutive
 * runs it has been failing (taken from the health files' git history). Also
 * warns when a health file is stale, i.e. its build step failed this run.
 *
 * Never fails the job: it only reports.
 *
 * Usage:
 *   node scripts/check-source-health.mjs
 */

import { readFileSync, appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KINDS, sourceProblems, failureStreak, isStale, describeStreak, annotation,
} from './lib/source-health.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HISTORY_DEPTH = 48; // runs of history to look back through (hourly → 2 days)

const FILES = [
  { kind: 'feed',  path: 'public/feed-health.json',  build: 'Build feed data' },
  { kind: 'video', path: 'public/video-health.json', build: 'Build video feed' },
];

const inActions = process.env.GITHUB_ACTIONS === 'true';

function emit(level, title, message) {
  console.log(inActions ? annotation(level, title, message) : `${level.toUpperCase()}: ${title}: ${message}`);
}

function readJson(path) {
  try { return JSON.parse(readFileSync(resolve(ROOT, path), 'utf8')); } catch { return null; }
}

/** Earlier committed versions of a health file, newest first. */
function history(path, current) {
  try {
    const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const shas = git(['log', `-n${HISTORY_DEPTH}`, '--format=%H', '--', path]).split('\n').filter(Boolean);
    const currentAt = Date.parse(current?.generatedAt);
    return shas
      .map(sha => { try { return JSON.parse(git(['show', `${sha}:${path}`])); } catch { return null; } })
      .filter(Boolean)
      // If this run did not regenerate the file, HEAD's copy *is* the current
      // data — drop it (and anything newer) so it is not counted twice.
      .filter(h => !(Date.parse(h.generatedAt) >= currentAt));
  } catch {
    return [];
  }
}

const rows = [];
let checked = 0;

for (const { kind, path, build } of FILES) {
  const label = KINDS[kind].label;
  const health = readJson(path);

  if (!health) {
    emit('warning', `${label} health missing`, `${path} could not be read — check the "${build}" step.`);
    continue;
  }
  if (isStale(health)) {
    emit('warning', `${label} health is stale`,
      `${path} was last generated at ${health.generatedAt}, not by this run — the "${build}" step probably failed.`);
  }

  checked += KINDS[kind].list(health).length;
  const problems = sourceProblems(health, kind);
  if (!problems.size) continue;

  const previous = history(path, health);
  for (const p of problems.values()) {
    const streak = previous.length ? describeStreak(failureStreak(p.id, previous, kind)) : 'streak unknown';
    emit('warning', `${label} failing: ${p.name}`, `${p.name} (${p.id}): ${p.reason} — ${streak}`);
    rows.push(`| ${p.name} | ${label} | ${p.reason} | ${streak} |`);
  }
}

const summary = rows.length
  ? ['### Source health', '', `${rows.length} of ${checked} sources need attention.`, '',
     '| Source | Type | Problem | Failing for |', '|---|---|---|---|', ...rows, ''].join('\n')
  : `### Source health\n\nAll ${checked} sources returned items.\n`;

if (process.env.GITHUB_STEP_SUMMARY) {
  try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n'); } catch { /* reporting only */ }
}
if (!inActions) console.log('\n' + summary);
