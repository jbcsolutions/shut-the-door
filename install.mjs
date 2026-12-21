#!/usr/bin/env node
// Install Shut the Door for Claude Code: copy the skill into ~/.claude/skills/shut-the-door
// and add its hooks to ~/.claude/settings.json (a backup of the settings file is kept).
//
//   node install.mjs              install or update
//   node install.mjs --uninstall  remove the hooks (the skill folder and your ledger stay)
//   node install.mjs --home DIR   use DIR instead of your home folder (for testing)

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const HOME = arg('--home') || os.homedir();
const SRC = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.join(HOME, '.claude', 'skills', 'shut-the-door');
const SETTINGS = path.join(HOME, '.claude', 'settings.json');
const DOOR = path.join(SKILL, 'door.mjs').replace(/\\/g, '/');
const TAG = 'shut-the-door/door.mjs';

const hook = sub => ({ type: 'command', command: 'node', args: [DOOR, 'hook', sub], timeout: 10 });
const WANT = {
  SessionStart: [{ hooks: [hook('start')] }],
  PostToolUse: [{
    matcher: 'mcp__claude-in-chrome__.*|mcp__Claude_Browser__.*|mcp__terminal__.*|mcp__computer-use__open_application|mcp__cua-driver__.*|Bash|PowerShell|Monitor|TaskStop|KillShell',
    hooks: [hook('post')]
  }],
  Stop: [{ hooks: [hook('stop')] }],
  SubagentStop: [{ hooks: [hook('substop')] }],
  SessionEnd: [{ hooks: [hook('end')] }]
};

const isOurs = h => JSON.stringify(h).replace(/\\\\/g, '/').includes(TAG);

function readSettings() {
  if (!fs.existsSync(SETTINGS)) return {};
  const raw = fs.readFileSync(SETTINGS, 'utf8');
  try { return JSON.parse(raw); }
  catch { console.error(`Can't read ${SETTINGS} (not valid JSON). Fix it first; nothing was changed.`); process.exit(1); }
}

function stripOurs(settings) {
  const hooks = settings.hooks || {};
  for (const ev of Object.keys(hooks)) {
    hooks[ev] = (hooks[ev] || [])
      .map(group => ({ ...group, hooks: (group.hooks || []).filter(h => !isOurs(h)) }))
      .filter(group => group.hooks.length);
    if (!hooks[ev].length) delete hooks[ev];
  }
  if (!Object.keys(hooks).length) delete settings.hooks; else settings.hooks = hooks;
  return settings;
}

function backup() {
  if (!fs.existsSync(SETTINGS)) return null;
  const b = `${SETTINGS}.before-shut-the-door-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`;
  fs.copyFileSync(SETTINGS, b);
  return b;
}

const uninstall = process.argv.includes('--uninstall');
const settings = stripOurs(readSettings());

if (!uninstall) {
  // 1. copy the skill (skip if we are already running from the installed folder)
  fs.mkdirSync(SKILL, { recursive: true });
  if (path.resolve(SRC) !== path.resolve(SKILL))
    for (const f of ['SKILL.md', 'door.mjs', 'install.mjs', 'README.md']) if (fs.existsSync(path.join(SRC, f))) fs.copyFileSync(path.join(SRC, f), path.join(SKILL, f));
  // 2. add the hooks next to any hooks you already have
  settings.hooks = settings.hooks || {};
  for (const [ev, groups] of Object.entries(WANT)) settings.hooks[ev] = [...(settings.hooks[ev] || []), ...groups];
}

const b = backup();
fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });
fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2) + '\n');

console.log(uninstall ? 'Shut the Door hooks removed.' : `Shut the Door installed: skill in ${SKILL}, hooks in ${SETTINGS}.`);
if (b) console.log(`Your previous settings are saved as ${b}`);
if (!uninstall) console.log(`Check it: node "${DOOR}" test   then   node "${DOOR}" audit`);
