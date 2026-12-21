#!/usr/bin/env node
// Shut the Door: every tab, window, app or background process an agent opens
// goes on a ledger, and the agent can't call the task done while any of them
// is still open and unaccounted for.
//
// Hook mode (Claude Code runs these automatically, wired in ~/.claude/settings.json):
//   node door.mjs hook post      PostToolUse: record opens and closes
//   node door.mjs hook stop      Stop / SubagentStop: block "done" while doors are open
//   node door.mjs hook start     SessionStart: the rule + leftovers from earlier sessions
//   node door.mjs hook end       SessionEnd: write anything left open to leftovers.md
//
// Hand mode (any agent, any AI, the user):
//   node door.mjs list [--all] [--session ID]
//   node door.mjs open <surface> "<what>" [--key K] [--session ID]
//   node door.mjs close <n|key> [--session ID]
//   node door.mjs resolve <n|all> <closed|kept|asked|gone> ["note"] [--session ID]
//   node door.mjs mode [remind|quiet|off] [--ask-hours N]
//   node door.mjs audit          Chrome load, open doors everywhere, hook heartbeat
//   node door.mjs test           self-test in a throwaway folder
//
// Rule for this file itself: a hook must never break the agent. Any internal
// error exits 0 (fail open) and is written to errors.log.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SELF = fileURLToPath(import.meta.url).replace(/\\/g, '/');
const HOME = process.env.SHUT_THE_DOOR_HOME || path.join(os.homedir(), '.shut-the-door');
const LEDGER = path.join(HOME, 'ledger');
const BUDGET = 3;           // more than this many open doors at once draws a warning
const LEFTOVER_DAYS = 3;    // SessionStart mentions unresolved doors this recent
const KEEP_DAYS = 30;       // ledgers older than this are deleted (the ledger shuts its own door)
const CONFIG = path.join(HOME, 'config.json');
// The one dial: remind (default: one reminder per turn), quiet (log only, a note to the user), off (do nothing).
// askHours: an "asked" door with no answer comes back as "close it now" after this many hours.
// Everything else (which windows to close, ask about, or keep) lives in the agent's memory, in plain words.
function config() {
  let c = {}; try { c = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch {}
  return { mode: ['remind', 'quiet', 'off'].includes(c.mode) ? c.mode : 'remind', askHours: Number(c.askHours) > 0 ? Number(c.askHours) : 24 };
}
const ageMin = it => Math.max(0, Math.round((Date.now() - Date.parse(it.t)) / 60000));
const age = it => { const m = ageMin(it); return m < 60 ? m + ' min' : m < 2880 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' days'; };
const PREFS = 'Follow the user\'s door preferences (in your memory or instructions: close / ask first / keep, per kind of window). If you have none and they have not skipped it, offer the short setup from the shut-the-door skill once.';

// ---------- small helpers ----------
const now = () => new Date().toISOString();
const ensure = () => fs.mkdirSync(LEDGER, { recursive: true });
const safeId = s => String(s || 'manual').replace(/[^\w.-]/g, '_').slice(0, 120);
const ledgerFile = sid => path.join(LEDGER, safeId(sid) + '.jsonl');
const str = v => { try { return typeof v === 'string' ? v : JSON.stringify(v ?? ''); } catch { return String(v); } };
const clip = (s, n = 90) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

function logError(where, e) {
  try { ensure(); fs.appendFileSync(path.join(HOME, 'errors.log'), `${now()} ${where}: ${e && e.stack || e}\n`); } catch {}
}
function heartbeat(ev) {
  try {
    ensure();
    const f = path.join(HOME, 'heartbeat.json');
    let hb = {}; try { hb = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
    hb[ev] = now(); fs.writeFileSync(f, JSON.stringify(hb, null, 1));
  } catch {}
}
function append(sid, rec) { ensure(); fs.appendFileSync(ledgerFile(sid), JSON.stringify({ t: now(), ...rec }) + '\n'); }
function readLines(sid) {
  try { return fs.readFileSync(ledgerFile(sid), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); }
  catch { return []; }
}

// Fold the event log into the current state of each door.
function state(sid) {
  const items = [];
  for (const r of readLines(sid)) {
    if (r.ev === 'open') items.push({ ...r, state: 'open' });
    else if (r.ev === 'close') {
      const it = match(items, r);
      if (it) { it.state = 'closed'; it.closedBy = r.by; }
    } else if (r.ev === 'resolve') {
      for (const it of items) if (r.n === 'all' ? isOpen(it) : it.n === r.n) { it.state = r.status; it.note = r.note; it.resolvedAt = r.t; }
    }
  }
  return items;
}
const isOpen = it => it.state === 'open';
function match(items, r) {
  const open = items.filter(isOpen);
  const keyed = open.find(it => (r.keys || []).some(k => k && (it.keys || []).includes(String(k).toLowerCase())) && (!r.surface || r.anySurface || it.surface === r.surface || (r.surfaces || []).includes(it.surface)));
  if (keyed) return keyed;
  if (r.fallback) return open.find(it => !(it.keys || []).length && (it.surface === r.surface || (r.surfaces || []).includes(it.surface)));
  return null;
}

// How to close each kind of door. Shown to the agent in every reminder.
function closeHint(it) {
  const k = (it.keys || [])[0];
  switch (it.surface) {
    case 'chrome-tab': return k ? `mcp__claude-in-chrome__tabs_close_mcp {tabId: ${k}}` : 'tabs_context_mcp, then tabs_close_mcp on the tab you opened';
    case 'pane-tab': return k ? `mcp__Claude_Browser__tabs_close {tabId: "${k}"}` : 'mcp__Claude_Browser__tabs_context, then tabs_close on the tab you opened';
    case 'pane-server': return k ? `mcp__Claude_Browser__preview_stop {serverId: "${k}"} (and tabs_close its tab)` : 'mcp__Claude_Browser__preview_list, then preview_stop';
    case 'terminal-tab': return k ? `mcp__terminal__stop_terminal_tab {tab_id: "${k}"}` : 'mcp__terminal__list_terminal_tabs, then stop_terminal_tab';
    case 'background': return k ? `TaskStop {task_id: "${k}"} (if it already finished: resolve gone)` : 'TaskStop on the task (if it already finished: resolve gone)';
    case 'app': return `close its window (computer use: click its close button or alt+F4 with the app in front), or Stop-Process -Name ${k || '<name>'} only if you started it and nothing is unsaved`;
    case 'process': return `Stop-Process -Name ${k || '<name>'} (only the process you started; check for unsaved work first), or close its window`;
    case 'user-chrome': return 'it is in the user\'s own Chrome, so no tool can close only that tab: ask the user to close it, or resolve asked';
    default: return 'close it with the same tool family that opened it';
  }
}

// ---------- classify one tool call ----------
// Returns a list of events: {ev:'open'|'close', surface, keys[], what, fallback?}
const TAB_RE = [/"?tab_?id"?\s*[:=]\s*"?([\w-]+)/i, /\btab\s+(?:id\s+)?#?(\d{3,})/i];
const SERVER_RE = /"?server_?id"?\s*[:=]\s*"?([\w-]+)/i;
const BG_RE = [/\bwith ID:?\s*([\w-]+)/i, /moved to the background \(ID:?\s*([\w-]+)/i, /\btask_?id"?\s*[:=]\s*"?([\w-]+)/i, /\bshell_?id"?\s*[:=]\s*"?([\w-]+)/i];
const first = (res, list) => { for (const re of [].concat(list)) { const m = re.exec(res); if (m) return m[1]; } return null; };
// A call that opened nothing must not be logged as an open.
const NOTHING_OPENED = /^\s*(error|tool error|failed)\b|\bno (tab|window|server|terminal|app\w*) was (created|opened|started)|\b(could ?n[o']t|cannot|can't|unable to) (open|create|start|launch)\b|\b(refused|denied|not allowed)\b/i;
const failed = resp => !!resp && ((typeof resp === 'object' && (resp.isError || resp.is_error)) || NOTHING_OPENED.test(str(resp).replace(/\\+"/g, '"').slice(0, 400)));

function classify(tool, input = {}, resp) {
  const res = str(resp).replace(/\\+"/g, '"');   // MCP results are JSON inside JSON: unescape the quotes
  const out = [];
  const short = tool.replace(/^mcp__/, '');

  // browser_batch: classify each step (no per-step response, so opens stay unkeyed)
  if (/__browser_batch$/.test(tool) && Array.isArray(input.actions)) {
    const prefix = tool.replace(/browser_batch$/, '');
    for (const a of input.actions) if (a && a.name) out.push(...classify(prefix + a.name, a.input || {}, null));
    return out;
  }

  // Claude in Chrome (the user's real Chrome, MCP tab group)
  if (short.startsWith('claude-in-chrome__')) {
    const t = short.slice('claude-in-chrome__'.length);
    if (t === 'tabs_create_mcp' && !failed(resp)) out.push({ ev: 'open', surface: 'chrome-tab', keys: [first(res, TAB_RE)], what: input.url || 'new Chrome tab' });
    if (t === 'tabs_context_mcp' && input.createIfEmpty && /creat|new tab|new group/i.test(res) && !failed(resp)) out.push({ ev: 'open', surface: 'chrome-tab', keys: [first(res, TAB_RE)], what: 'Chrome tab group (created)' });
    if (t === 'navigate' && input.tabId != null && !failed(resp)) out.push({ ev: 'open', surface: 'chrome-tab', keys: [String(input.tabId)], what: input.url, ifNew: true });
    // navigate with newTab, or with no tabId (opens the group's first tab): the new tab id is in the result
    if (t === 'navigate' && (input.newTab || input.tabId == null) && !/^(back|forward)$/.test(input.url || '') && !failed(resp)) out.push({ ev: 'open', surface: 'chrome-tab', keys: [first(res, [/Executed on tabId:?\s*(\d+)/i, ...TAB_RE])], what: input.url, ifNew: true });
    if (t === 'tabs_close_mcp') out.push({ ev: 'close', surface: 'chrome-tab', keys: [String(input.tabId ?? '')], fallback: input.tabId == null });
    return out;
  }

  // Claude's built-in browser pane
  if (short.startsWith('Claude_Browser__')) {
    const t = short.slice('Claude_Browser__'.length);
    if (t === 'tabs_create' && !failed(resp)) out.push({ ev: 'open', surface: 'pane-tab', keys: [first(res, TAB_RE)], what: 'new browser pane tab' });
    if (t === 'preview_start' && !failed(resp)) {
      const sid = first(res, SERVER_RE), tid = first(res, TAB_RE);
      out.push({ ev: 'open', surface: sid ? 'pane-server' : 'pane-tab', keys: [sid, tid], what: input.url || ('dev server ' + (input.name || '')) });
    }
    if (t === 'navigate' && input.tabId == null && !failed(resp)) out.push({ ev: 'open', surface: 'pane-tab', keys: [first(res, TAB_RE)], what: input.url, ifPaneEmpty: true });
    if (t === 'tabs_close') out.push({ ev: 'close', surface: 'pane-tab', surfaces: ['pane-tab', 'pane-server'], keys: [String(input.tabId ?? '')], fallback: true });
    if (t === 'preview_stop') out.push({ ev: 'close', surface: 'pane-server', keys: [String(input.serverId ?? '')], fallback: true });
    return out;
  }

  // Terminal panel tabs
  if (short.startsWith('terminal__')) {
    const t = short.slice('terminal__'.length);
    if ((t === 'open_terminal_tab' || (t === 'run_in_terminal' && input.tab_id == null)) && !failed(resp))
      out.push({ ev: 'open', surface: 'terminal-tab', keys: [first(res, [/"?tab_?id"?\s*[:=]\s*"?([\w-]+)/i, /#terminal\/([\w-]+)/])], what: clip(input.command || input.title || 'terminal tab') });
    if (t === 'stop_terminal_tab') out.push({ ev: 'close', surface: 'terminal-tab', keys: [String(input.tab_id ?? '')], fallback: true });
    return out;
  }

  // Computer use (desktop apps)
  if (short === 'computer-use__open_application' && !failed(resp)) {
    const app = input.application || input.app || input.name || input.bundle_id || 'app';
    out.push({ ev: 'open', surface: 'app', keys: [String(app).replace(/\.exe$/i, '').toLowerCase()], what: String(app) });
    return out;
  }
  if (short.startsWith('cua-driver__')) {
    const j = str(input);
    if (/"(action|op|verb|type)"\s*:\s*"(open|launch|start|new_?tab|new_?window)"/i.test(j) && !failed(resp))
      out.push({ ev: 'open', surface: /browser/.test(short) ? 'chrome-tab' : 'app', keys: [first(res, TAB_RE)], what: clip(j, 80) });
    if (/"(action|op|verb|type)"\s*:\s*"(close|quit|close_?tab|kill)"/i.test(j))
      out.push({ ev: 'close', surface: /browser/.test(short) ? 'chrome-tab' : 'app', keys: [first(j, TAB_RE)], fallback: true });
    return out;
  }

  // Background tasks
  if (tool === 'Monitor' && !failed(resp)) { out.push({ ev: 'open', surface: 'background', keys: [first(res, BG_RE)], what: clip(input.description || input.command || 'monitor') }); return out; }
  if (tool === 'TaskStop' || tool === 'KillShell') { out.push({ ev: 'close', surface: 'background', keys: [String(input.task_id ?? input.shell_id ?? input.id ?? '')] }); return out; }

  // Shell commands
  if (tool === 'Bash' || tool === 'PowerShell') {
    const cmd = String(input.command || '');
    if (/door\.mjs/.test(cmd)) return out; // our own ledger commands
    // run_in_background, or a foreground command that timed out and was moved to the background
    if ((input.run_in_background || /moved to the background/i.test(res)) && !failed(resp)) out.push({ ev: 'open', surface: 'background', keys: [first(res, BG_RE)], what: clip(input.description || cmd) });
    out.push(...shellEvents(cmd));
    return out;
  }
  return out;
}

const BROWSERS = /^(chrome|msedge|firefox|brave|opera|iexplore)$/i;
function shellEvents(cmd) {
  const out = [];
  const seen = new Set();
  const push = e => { const k = e.ev + e.surface + e.keys.join() + (e.what || ''); if (!seen.has(k)) { seen.add(k); out.push(e); } };
  // Opens. Skip Start-Process -Wait (it ends by itself).
  for (const m of cmd.matchAll(/Start-Process\s+(?:-FilePath\s+)?(?:"([^"]+)"|'([^']+)'|([^\s;|)]+))([^\r\n;|]*)/gi)) {
    const target = m[1] || m[2] || m[3] || '', rest = m[4] || '';
    if (/-Wait\b/i.test(rest)) continue;
    const base = path.basename(target).replace(/\.exe$/i, '').toLowerCase();
    if (/^https?:/i.test(target)) push({ ev: 'open', surface: 'user-chrome', keys: [], what: target });
    else if (BROWSERS.test(base)) push({ ev: 'open', surface: 'user-chrome', keys: [], what: clip((rest.match(/https?:\/\/[^\s"']+/) || [base + ' window'])[0]) });
    else if (base) push({ ev: 'open', surface: 'process', keys: [base], what: clip(target + rest, 80) });
  }
  for (const m of cmd.matchAll(/(?:^|[\s;&|(])(?:cmd(?:\.exe)?\s+\/c\s+)?start\s+(?:""\s+)?["']?((?:https?:\/\/|chrome|msedge)[^\s"']*)/gi))
    push({ ev: 'open', surface: 'user-chrome', keys: [], what: m[1] });
  for (const m of cmd.matchAll(/chrome(?:\.exe)?["']?\s+(?:--[\w-]+(?:=\S+)?\s+)*["']?(https?:\/\/[^\s"']+)/gi)) {
    if (/--headless/i.test(cmd)) continue;
    push({ ev: 'open', surface: 'user-chrome', keys: [], what: m[1] });
  }
  for (const m of cmd.matchAll(/(?:^|[\s;&|(])(?:Invoke-Item|ii|explorer(?:\.exe)?)\s+(?:"([^"]+)"|'([^']+)'|([^\s;|)]+))/gi))
    push({ ev: 'open', surface: 'process', keys: [/explorer/i.test(m[0]) ? 'explorer' : ''].filter(Boolean), what: m[1] || m[2] || m[3] });
  // Closes
  for (const m of cmd.matchAll(/Stop-Process[^\r\n;|]*?-Name\s+["']?([\w.,\s-]+?)["']?(?=\s+-|\s*$|[;|])/gim))
    for (const n of m[1].split(',')) push({ ev: 'close', surface: 'process', surfaces: ['process', 'app'], keys: [n.trim().replace(/\.exe$/i, '').toLowerCase()] });
  for (const m of cmd.matchAll(/taskkill[^\r\n;|]*?\/IM\s+["']?([\w.-]+)/gi))
    push({ ev: 'close', surface: 'process', surfaces: ['process', 'app'], keys: [m[1].replace(/\.exe$/i, '').toLowerCase()] });
  for (const m of cmd.matchAll(/(?:Stop-Process[^\r\n;|]*?-Id\s+|taskkill[^\r\n;|]*?\/PID\s+|(?:^|[\s;])kill\s+(?:-\d+\s+)?)(\d+)/gi))
    push({ ev: 'close', surface: 'process', surfaces: ['process', 'app', 'background'], keys: [m[1]] });
  return out;
}

// ---------- hooks ----------
function hookPost(inp) {
  const sid = inp.session_id || 'unknown';
  const { mode } = config();
  if (mode === 'off') return null;
  const evs = classify(inp.tool_name || '', inp.tool_input || {}, inp.tool_response);
  if (!evs.length) return null;
  let items = state(sid);
  let opened = 0;
  for (const e of evs) {
    const keys = (e.keys || []).filter(Boolean).map(k => String(k).toLowerCase());
    if (e.ev === 'open') {
      if (e.ifNew && items.some(it => (it.keys || []).some(k => keys.includes(k)))) continue;
      if (e.ifPaneEmpty && items.some(it => /^pane-/.test(it.surface) && isOpen(it))) continue;
      const n = items.reduce((m, it) => Math.max(m, it.n || 0), 0) + 1;
      append(sid, { ev: 'open', n, surface: e.surface, keys, what: clip(e.what, 140), by: inp.tool_name, agent: inp.agent_id || null });
      opened++;
    } else {
      append(sid, { ev: 'close', surface: e.surface, surfaces: e.surfaces, keys, fallback: !!e.fallback, by: inp.tool_name });
    }
    items = state(sid);
  }
  if (!opened || mode === 'quiet') return null;
  const open = items.filter(isOpen);
  const latest = open[open.length - 1];
  let msg = `Shut the door: logged door #${latest.n} (${latest.surface}: ${clip(latest.what, 60)}). Unless the user's preferences say keep it, close it when the step that needed it is done: ${closeHint(latest)}.`;
  if (open.length > BUDGET) msg += ` Heads up: ${open.length} doors are open (suggested budget ${BUDGET}). Reuse a tab you already have and close the ones you are finished with before opening more: ${open.map(it => '#' + it.n).join(', ')}.`;
  if (latest.surface === 'user-chrome') msg += ' This one is in the user\'s own Chrome. When the user is done with it, ask them to close it (or ask now if it is unclear).';
  return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: msg } };
}

function describe(list, sid) {
  return list.map(it => `  #${it.n} [${it.surface}] ${clip(it.what, 70)} (open ${age(it)}${ageMin(it) >= 30 ? ', idle? check whether it is still needed' : ''})\n      close: ${closeHint(it)}`).join('\n') +
    `\n\nRecord each one after you handle it (closing with the tools above records itself):\n` +
    `  node "${SELF}" resolve <n> closed --session ${sid}      (you closed it another way)\n` +
    `  node "${SELF}" resolve <n> asked --session ${sid}       (you asked the user "Want me to close this when you're done?" in your reply)\n` +
    `  node "${SELF}" resolve <n> kept "why" --session ${sid}  (the user said keep it, or the task needs it next turn)\n` +
    `  node "${SELF}" resolve <n> gone --session ${sid}        (it already ended: a finished background job, a tab the user closed)`;
}

function hookStop(inp, sub) {
  const sid = inp.session_id || 'unknown';
  const { mode } = config();
  if (mode === 'off') return null;
  let open = state(sid).filter(isOpen);
  if (sub) {
    if (!inp.agent_id) return null;              // can't tell which doors are this subagent's: leave it to the main Stop check
    open = open.filter(it => it.agent === inp.agent_id);
  }
  if (!open.length) return null;
  if (inp.stop_hook_active || mode === 'quiet') {
    // Already reminded once this turn: let it stop, but tell the user what is still open.
    return { systemMessage: `Shut the door: ${open.length} still open from this session: ${open.map(it => `#${it.n} ${it.surface} ${clip(it.what, 40)}`).join('; ')}.` };
  }
  return {
    decision: 'block',
    reason: `Shut the door (one reminder per turn): before you finish, handle what you opened. ${open.length} still open:\n` + describe(open, sid) +
      `\n\n${PREFS} With no preference: close what you are done with; if unsure the user still wants one, ask in your reply ("Want me to close <it> now, or keep it open?") and record it as asked. Never close a tab or window you did not open.`
  };
}

function allLedgers() {
  ensure();
  return fs.readdirSync(LEDGER).filter(f => f.endsWith('.jsonl')).map(f => ({ f, sid: f.slice(0, -6), mtime: fs.statSync(path.join(LEDGER, f)).mtimeMs }));
}

function hookStart(inp) {
  const sid = inp.session_id || 'unknown';
  const { mode, askHours } = config();
  if (mode === 'off') return null;
  const stale = [];
  const cutoffOld = Date.now() - KEEP_DAYS * 864e5, cutoffRecent = Date.now() - LEFTOVER_DAYS * 864e5;
  const lines = [];
  for (const l of allLedgers()) {
    if (l.mtime < cutoffOld) { try { fs.unlinkSync(path.join(LEDGER, l.f)); } catch {} continue; }
    if (l.sid === safeId(sid) || l.mtime < cutoffRecent) continue;
    const st = state(l.sid);
    for (const it of st) if (it.state === 'asked' && it.resolvedAt && Date.now() - Date.parse(it.resolvedAt) > askHours * 36e5) stale.push(`  session ${l.sid}: #${it.n} ${it.surface} ${clip(it.what, 50)}`);
    const open = st.filter(isOpen);
    if (open.length) lines.push(`  session ${l.sid}: ` + open.map(it => `#${it.n} ${it.surface} ${clip(it.what, 50)}`).join('; '));
  }
  let msg = 'Shut the door is on (skill shut-the-door, mode ' + mode + '): close the tabs, windows, apps and background processes you open once you are done with them; reuse tabs instead of opening new ones; if unsure, ask. Never close what you did not open. ' + PREFS;
  if (stale.length) msg += `\nAsked about more than ${askHours} h ago with no answer (the default is to close these now if they are still open, unless the user's preferences say otherwise):\n${stale.slice(0, 10).join('\n')}`;
  if (lines.length) msg += `\nLeft open by earlier sessions (most are probably gone already; anything that is still yours and still open, close it):\n${lines.slice(0, 10).join('\n')}\nClear them after checking: node "${SELF}" resolve all gone --session <that session>`;
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: msg } };
}

function hookEnd(inp) {
  const sid = inp.session_id || 'unknown';
  const open = state(sid).filter(it => it.state === 'open' || it.state === 'kept' || it.state === 'asked');
  if (!open.length) return null;
  ensure();
  fs.appendFileSync(path.join(HOME, 'leftovers.md'),
    `\n## ${now()} session ${sid} ended with ${open.length} door(s) not closed\n` + open.map(it => `- #${it.n} [${it.surface}] ${it.what} (${it.state}${it.note ? ': ' + it.note : ''})`).join('\n') + '\n');
  return null;
}

// ---------- hand mode ----------
function argv(name) { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; }
function pickSession() {
  const s = argv('--session'); if (s) return s;
  const l = allLedgers().sort((a, b) => b.mtime - a.mtime)[0];
  return l ? l.sid : 'manual-' + new Date().toISOString().slice(0, 10);
}
function printList(all) {
  const ledgers = all ? allLedgers().sort((a, b) => b.mtime - a.mtime) : [{ sid: pickSession() }];
  let any = false;
  for (const { sid } of ledgers) {
    const items = state(sid).filter(it => all ? isOpen(it) : true);
    if (!items.length) continue;
    any = true;
    console.log(`session ${sid}`);
    for (const it of items) console.log(`  #${it.n} ${it.state.padEnd(6)} [${it.surface}] ${clip(it.what, 70)} (${age(it)})${it.note ? '  (' + it.note + ')' : ''}`);
  }
  if (!any) console.log(all ? 'No open doors in any session.' : 'Nothing logged in this session.');
}

function audit() {
  console.log('== Shut the Door audit ==');
  let wired = false;
  try { wired = /door\.mjs/.test(fs.readFileSync(path.join(os.homedir(), '.claude', 'settings.json'), 'utf8')); } catch {}
  console.log(`Claude Code hooks wired: ${wired ? 'yes' : 'no (run install.mjs to add them)'}; mode: ${config().mode}`);
  let hb = {}; try { hb = JSON.parse(fs.readFileSync(path.join(HOME, 'heartbeat.json'), 'utf8')); } catch {}
  console.log('Last hook runs: ' + (Object.keys(hb).length ? Object.entries(hb).map(([k, v]) => `${k} ${v.slice(0, 16).replace('T', ' ')}`).join(', ') : 'none yet'));
  if (process.platform === 'win32') {
    const ps = spawnSync('powershell', ['-NoProfile', '-Command',
      "$p=Get-Process chrome -EA 0; $w=($p|?{$_.MainWindowTitle}).Count; $mb=[math]::Round((($p|Measure-Object WorkingSet64 -Sum).Sum)/1MB); \"Chrome: $($p.Count) processes, $w windows, $mb MB of memory\""], { encoding: 'utf8' });
    console.log((ps.stdout || '').trim() || 'Chrome: not running');
  }
  console.log('Open doors in all sessions:');
  printList(true);
  try { const e = fs.readFileSync(path.join(HOME, 'errors.log'), 'utf8').trim().split('\n'); if (e[0]) console.log(`Hook errors logged: ${e.length} (last: ${clip(e[e.length - 1], 120)})`); } catch {}
}

function selfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'door-test-'));
  const run = (ev, obj) => {
    const r = spawnSync(process.execPath, [SELF, 'hook', ev], { input: JSON.stringify(obj), env: { ...process.env, SHUT_THE_DOOR_HOME: tmp }, encoding: 'utf8' });
    return { code: r.status, out: r.stdout ? (() => { try { return JSON.parse(r.stdout); } catch { return r.stdout; } })() : null };
  };
  const cli = (...a) => spawnSync(process.execPath, [SELF, ...a], { env: { ...process.env, SHUT_THE_DOOR_HOME: tmp }, encoding: 'utf8' });
  const S = 'test-session';
  const checks = [];
  const ok = (name, cond) => checks.push([name, !!cond]);
  const post = (tool_name, tool_input, tool_response) => run('post', { session_id: S, tool_name, tool_input, tool_response });
  const stop = (extra = {}) => run('stop', { session_id: S, stop_hook_active: false, ...extra });

  ok('nothing open: stop allowed', stop().out == null);
  post('mcp__Claude_Browser__tabs_create', {}, "No tab was created. The Browser pane isn't open yet, so there are no tabs.");
  ok('a call that opened nothing is not logged', stop().out == null);
  post('mcp__claude-in-chrome__navigate', { url: 'https://github.com/new', newTab: true }, 'Navigated to https://github.com/new\n- Executed on tabId: 1065263719');
  ok('Chrome navigate with newTab is logged', stop().out?.decision === 'block');
  post('mcp__claude-in-chrome__tabs_close_mcp', { tabId: 1065263719 }, 'closed');
  ok('and closing it by id clears it', stop().out == null);
  const p1 = post('mcp__claude-in-chrome__tabs_create_mcp', { url: 'https://example.com' }, [{ type: 'text', text: '{"tabId": 4471, "url":"https://example.com"}' }]);
  ok('chrome tab logged with reminder', /door #\d+/.test(str(p1.out)));
  ok('open tab: stop blocked', stop().out?.decision === 'block');
  ok('stop_hook_active: lets it stop, tells the user', stop({ stop_hook_active: true }).out?.systemMessage);
  post('mcp__claude-in-chrome__tabs_close_mcp', { tabId: 4471 }, 'closed');
  ok('closed by tool: stop allowed', stop().out == null);
  post('mcp__Claude_Browser__preview_start', { name: 'app' }, 'serverId: srv_9 tabId: t_3');
  post('mcp__Claude_Browser__preview_stop', { serverId: 'srv_9' }, 'stopped');
  ok('pane server opened and stopped', stop().out == null);
  post('PowerShell', { command: 'Start-Process chrome "https://dash.cloudflare.com/x"' }, '');
  const b = stop();
  ok('user Chrome link: blocked with ask hint', b.out?.decision === 'block' && /ask the user/.test(b.out.reason));
  cli('resolve', 'all', 'asked', '--session', S);
  ok('resolved as asked: stop allowed', stop().out == null);
  post('Bash', { command: 'npm run dev', run_in_background: true, description: 'dev server' }, 'Command running in background with ID: bg77');
  ok('background task blocks', stop().out?.decision === 'block');
  post('TaskStop', { task_id: 'bg77' }, 'stopped');
  ok('TaskStop clears it', stop().out == null);
  post('PowerShell', { command: 'Get-ChildItem C:\\ -Recurse' }, 'Command did not complete within its 120s timeout and was moved to the background (ID: bfm0vj3ij). Output is being written to: x');
  ok('timed-out command moved to background is logged', stop().out?.decision === 'block');
  post('TaskStop', { task_id: 'bfm0vj3ij' }, 'stopped');
  ok('and TaskStop clears it', stop().out == null);
  post('PowerShell', { command: 'Start-Process notepad' }, '');
  post('PowerShell', { command: 'Stop-Process -Name notepad' }, '');
  ok('process started and stopped', stop().out == null);
  post('PowerShell', { command: 'Start-Process powershell -Wait -ArgumentList "x"' }, '');
  ok('Start-Process -Wait not logged', stop().out == null);
  post('mcp__computer-use__open_application', { application: 'Notepad' }, 'opened');
  post('PowerShell', { command: 'Stop-Process -Name notepad -Force' }, '');
  ok('computer-use app closed by name', stop().out == null);
  for (let i = 0; i < 4; i++) post('mcp__Claude_Browser__tabs_create', {}, `tabId: p${i}`);
  ok('tab budget heads-up after 3', /Heads up/.test(str(post('mcp__Claude_Browser__tabs_create', {}, 'tabId: p9').out)));
  cli('resolve', 'all', 'gone', '--session', S);
  ok('resolve all clears', stop().out == null);
  post('mcp__Claude_Browser__browser_batch', { actions: [{ name: 'navigate', input: { url: 'https://a.b' } }, { name: 'tabs_create', input: {} }] }, 'ok');
  ok('batch opens logged', stop().out?.decision === 'block');
  cli('resolve', 'all', 'gone', '--session', S);
  post('mcp__claude-in-chrome__navigate', { url: 'https://a.b', newTab: true }, 'Executed on tabId: 777');
  for (let i = 0; i < 3; i++) post('mcp__claude-in-chrome__browser_batch', { actions: [{ name: 'navigate', input: { tabId: 777, url: 'https://a.b/' + i } }] }, 'ok');
  post('mcp__claude-in-chrome__tabs_close_mcp', { tabId: 777 }, 'closed');
  ok('page loads in a batch reuse the same tab (no duplicates)', stop().out == null);
  cli('resolve', 'all', 'gone', '--session', S);
  ok('subagent without id never blocked', run('substop', { session_id: S, stop_hook_active: false }).out == null);
  post('PowerShell', { command: 'node "C:/x/door.mjs" list' }, '');
  ok('own commands ignored', stop().out == null);
  const bad = spawnSync(process.execPath, [SELF, 'hook', 'post'], { input: '{not json', env: { ...process.env, SHUT_THE_DOOR_HOME: tmp }, encoding: 'utf8' });
  ok('broken input fails open (exit 0)', bad.status === 0);
  ok('session start states the rule', /Shut the door is on/.test(str(run('start', { session_id: 'other' }).out)));
  ok('session start lists leftovers', (() => { post('mcp__Claude_Browser__tabs_create', {}, 'tabId: left1'); return /left open by earlier sessions/i.test(str(run('start', { session_id: 'other2' }).out)); })());
  run('end', { session_id: S });
  ok('session end writes leftovers.md', fs.existsSync(path.join(tmp, 'leftovers.md')));
  cli('resolve', 'all', 'gone', '--session', S);
  post('mcp__Claude_Browser__tabs_create', {}, 'tabId: q1');
  cli('mode', 'quiet');
  const q = stop();
  ok('quiet mode: never blocks, only tells the user', q.out?.systemMessage && !q.out.decision);
  ok('quiet mode: no reminder after an open', post('mcp__Claude_Browser__tabs_create', {}, 'tabId: q2').out == null);
  cli('mode', 'off');
  ok('off: stop does nothing', stop().out == null);
  ok('off: session start says nothing', run('start', { session_id: 'z' }).out == null);
  cli('mode', 'remind');
  ok('remind: one reminder again', stop().out?.decision === 'block');
  cli('resolve', 'all', 'asked', '--session', S);
  const lf = path.join(tmp, 'ledger', S + '.jsonl');
  fs.writeFileSync(lf, fs.readFileSync(lf, 'utf8').replace(/"t":"[^"]+","ev":"resolve"/g, '"t":"2000-01-01T00:00:00.000Z","ev":"resolve"'));
  ok('unanswered ask older than 24 h comes back at session start', /no answer/.test(str(run('start', { session_id: 'y' }).out)));

  let fails = 0;
  for (const [n, pass] of checks) { console.log(`${pass ? 'ok  ' : 'FAIL'} ${n}`); if (!pass) fails++; }
  fs.rmSync(tmp, { recursive: true, force: true });  // the test shuts its own door
  console.log(fails ? `${fails} failed` : `all ${checks.length} passed`);
  process.exit(fails ? 1 : 0);
}

// ---------- main ----------
async function readStdin() {
  if (process.stdin.isTTY) return '';
  let d = ''; for await (const c of process.stdin) d += c; return d;
}

async function main() {
  const [cmd, sub] = process.argv.slice(2);
  if (cmd === 'hook') {
    heartbeat(sub);
    let inp = {};
    try { inp = JSON.parse((await readStdin()) || '{}'); } catch (e) { logError('stdin', e); return; }
    const out = sub === 'post' ? hookPost(inp)
      : sub === 'stop' ? hookStop(inp, false)
      : sub === 'substop' ? hookStop(inp, true)
      : sub === 'start' ? hookStart(inp)
      : sub === 'end' ? hookEnd(inp) : null;
    if (out) process.stdout.write(JSON.stringify(out));
    return;
  }
  if (cmd === 'list') return printList(process.argv.includes('--all'));
  if (cmd === 'audit') return audit();
  if (cmd === 'mode') {
    const c = config(), m = process.argv[3], h = argv('--ask-hours');
    if (m && !['remind', 'quiet', 'off'].includes(m)) { console.log('usage: mode <remind|quiet|off> [--ask-hours N]'); process.exitCode = 1; return; }
    if (m) c.mode = m; if (h) c.askHours = Number(h);
    if (m || h) { ensure(); fs.writeFileSync(CONFIG, JSON.stringify(c, null, 1)); }
    return console.log(`mode: ${c.mode} (remind = one reminder per turn, quiet = log only, off = nothing); unanswered asks come back after ${c.askHours} h`);
  }
  if (cmd === 'test') return selfTest();
  if (cmd === 'open') {
    const sid = pickSession(), surface = process.argv[3] || 'other', what = process.argv[4] || '';
    const n = state(sid).reduce((m, it) => Math.max(m, it.n || 0), 0) + 1;
    append(sid, { ev: 'open', n, surface, keys: [argv('--key')].filter(Boolean).map(k => k.toLowerCase()), what, by: 'hand' });
    return console.log(`logged door #${n} in ${sid}. Close it when done: node door.mjs close ${n} --session ${sid}`);
  }
  if (cmd === 'close' || cmd === 'resolve') {
    const sid = pickSession();
    const target = process.argv[3];
    const status = cmd === 'close' ? 'closed' : process.argv[4];
    if (!target || !['closed', 'kept', 'asked', 'gone'].includes(status)) {
      console.log('usage: resolve <n|all> <closed|kept|asked|gone> ["note"] [--session ID]'); process.exitCode = 1; return;
    }
    const noteArg = process.argv[5] && !process.argv[5].startsWith('--') ? process.argv[5] : null;
    const items = state(sid);
    const n = target === 'all' ? 'all' : (items.find(it => String(it.n) === target || (it.keys || []).includes(target.toLowerCase())) || {}).n;
    if (n == null) { console.log(`no door ${target} in session ${sid}`); process.exitCode = 1; return; }
    append(sid, { ev: 'resolve', n, status, note: noteArg, by: 'hand' });
    return console.log(`door ${n === 'all' ? 'all' : '#' + n} marked ${status} in ${sid}`);
  }
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 20).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
}

main().catch(e => { logError(process.argv.slice(2).join(' '), e); process.exit(0); });
