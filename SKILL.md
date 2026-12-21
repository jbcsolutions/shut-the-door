---
name: shut-the-door
description: Keep the user's computer from filling up with tabs, windows, apps and background processes an agent opened and forgot. Close what you open once you're done with it, reuse tabs, ask when unsure, and follow the user's own door preferences (close / ask first / keep, per kind of window) remembered in your memory. On first use, offer a short skippable setup. Use BEFORE opening any tab, window, app, preview, terminal or background job, during browser or computer-use work, and at the end of a task. Also use when the user says shut the door, door settings, close your tabs, clean up, my computer is slow, or too many tabs.
---

# Shut the Door

**Close what you open. Ask when you're not sure. Do it the way this user likes it.**

Agents that browse and drive the desktop leave tabs, windows and background processes behind. Ten idle tabs of ordinary websites cost about 1.4 GB of memory and more than one processor core, all the time, doing nothing (measured; see the README). After a few days the computer is slow. This skill fixes that without getting in the user's way: it's a good habit with sensible defaults and the user's own preferences on top, not a lockdown.

## Out of the box (no preferences yet)

1. **Before opening:** reuse a tab or window you already have. Open a new one only when you need to.
2. **After the step that needed it:** close it. Don't wait until the end of the task.
3. **Unsure if the user still wants it** (they're looking at it, signed in through it, said "show me")? Ask, once, in plain words: *"Want me to close the dashboard tab now, or keep it open?"*
4. **No answer?** Leave it for now. If it's still open and unanswered 24 hours later, close it.
5. **Never close what you didn't open.** The user's own tabs, windows and apps are not yours.
6. **Keep it to about 3** open at once, unless the task really needs more side by side.

## First use: offer a quick setup (skippable)

If your memory has no door preferences for this user and they haven't skipped this before, offer it **once**, at a natural moment: the first time you're about to open a tab or window, or right after the skill is installed. Never in the middle of something urgent.

Say it like this, all in one message:

> Quick setup for closing windows I open (skip any of these, or all of them, and I'll use sensible defaults):
> 1. When I'm done with a tab or window I opened: **close it**, **ask you first**, or **leave it**?
> 2. Anything you always want left open? (for example your email, a dashboard, a dev server)
> 3. If I ask and you don't answer: close it after **24 hours**, **at the end of the task**, or **never**?
> 4. How should I be reminded: **remind me once per task** (default), **quietly** (just a note to you), or **off**?

Then:

- **Save the answers in your own memory** as plain sentences, wherever you keep lasting preferences (Claude Code: a memory file or `CLAUDE.md`; Codex: `AGENTS.md`; any other agent: its notes or instruction file). For example:
  *"Door preferences: close browser tabs right away; ask before closing apps; always leave Gmail and the Stripe dashboard open; unanswered asks close after 24 h; reminders once per task."*
- **If they skip**, save one line: *"Door setup: skipped, use defaults."* Don't ask again.
- **If they answer question 4**, set the dial (Claude Code with the hooks): `node door.mjs mode remind|quiet|off`. To change the 24 hours: `node door.mjs mode --ask-hours 12`.
- They can redo it any time by saying **"door settings"**.

## Preferences: three levels, per kind of window

| Level | What you do |
| --- | --- |
| **close** | Close it as soon as the step that needed it is done. No question. |
| **ask** | Ask once. If they say keep, keep it. If no answer, close it after their timeout (default 24 h). |
| **keep** | Leave it open. Don't ask. Mention it once in your wrap-up line. |

Preferences can be as broad or as specific as the user likes: by kind (browser tabs, apps, dev servers, terminals), by site or app ("never close Gmail"), or by situation ("leave anything I'm signed in to"). The most specific one wins. When none applies, use the defaults above.

**Learn as you go, lightly.** If the user reopens something you closed, or tells you twice to leave something open, offer once: *"Want me to always leave <it> open from now on?"* On yes, add it to your memory. Don't keep asking.

## What counts as a door

Anything you open that keeps running or stays on screen after your tool call ends.

| Door | Examples | How to close it |
| --- | --- | --- |
| Chrome tab (Claude in Chrome) | `tabs_create_mcp`, `navigate` on a new tab | `mcp__claude-in-chrome__tabs_close_mcp {tabId}` (check `tabs_context_mcp` for which tabs are yours) |
| Built-in browser pane tab | `mcp__Claude_Browser__tabs_create`, `navigate`, `preview_start {url}` | `mcp__Claude_Browser__tabs_close {tabId}` |
| Dev server preview | `preview_start {name}` | `preview_stop {serverId}`, then close its tab |
| The user's own browser, opened from a shell | `Start-Process chrome "<url>"`, `start https://…`, `open <url>` | No tool can close one tab there. When they're done, ask them to close it |
| Desktop app | computer use `open_application`, cua-driver `open` / `launch` | close its window (close button, alt+F4 / cmd+W), or stop the process if you started it and nothing is unsaved |
| Program started from a shell | `Start-Process notepad`, `explorer .`, `Invoke-Item file.pdf`, `code .` | close the window, or stop the process you started (`Stop-Process -Id`, `kill`) |
| Background task or local server | `run_in_background`, `Monitor`, `npm run dev`, `python -m http.server`, a command that timed out into the background | `TaskStop {task_id}`, or stop the process you started |
| Terminal panel tab | `open_terminal_tab`, `run_in_terminal` with no `tab_id` | `mcp__terminal__stop_terminal_tab {tab_id}` |
| Headless browser in a script | Playwright, Puppeteer, headless Chrome | `await browser.close()` in a `finally` block; afterwards check none of its processes are left |
| Dialogs | a Save dialog, a downloads bar | close it once the file is saved |

## Habits that save the most

- **Look before opening.** `tabs_context_mcp`, `mcp__Claude_Browser__tabs_context`, `preview_list`, `list_terminal_tabs`, the process list. Reuse what's there.
- **One tab per job.** Reading 10 pages is one tab navigated 10 times, not 10 tabs.
- **No window at all when you can.** To read a page, use `get_page_text` or a fetch tool. To check a file, read it instead of opening it in an app. Headless beats headed.
- **Subagents close their own doors** before reporting back; the agent that started them checks.
- **Handoffs say what's left open** ("pane tab t_3 is left open for X").
- **A failed step can still leave something open.** Check.

## Before you say done

1. What did I open this task? (With the hooks: `node door.mjs list`.)
2. Close what the user's preferences (or the defaults) say to close.
3. Ask about anything that's set to "ask" or that you're unsure of, naming it.
4. Mention anything left open on purpose, in one line ("left open: the Stripe tab, as you like it").

## Never

- Never close a tab, window or app you didn't open. Never kill the whole browser (`Stop-Process -Name chrome`, `pkill chrome`): that takes the user's own tabs and sign-ins with it.
- Never close anything with unsaved work, or a sign-in, 2FA or payment page the user is in the middle of. Ask.
- Never nag. One question per door, one setup offer per user.

## The hooks (Claude Code, optional)

Installed with `node install.mjs`. They don't decide anything; they make sure you don't forget:

- **After each tool call:** anything you open goes on a numbered ledger (`~/.shut-the-door/ledger/`), with the exact way to close it.
- **When you finish a turn:** if anything you opened is still open, you get **one** reminder, with how long each door has been open and an "idle?" flag after 30 minutes. Then you follow the user's preferences: close it, ask, or record it as kept.
- **At session start:** the habit restated, plus doors earlier sessions left open, and anything asked about more than 24 hours ago with no answer.
- **The dial:** `node door.mjs mode remind` (one reminder per turn, default), `quiet` (logs only, a note to the user, never interrupts), `off` (does nothing).

Record what you did with a door so the ledger stays true (closing with the tools records itself):

```
node door.mjs resolve <n> closed|asked|kept|gone ["note"]
node door.mjs list [--all]
node door.mjs audit       # hooks wired, mode, open doors, Chrome's load
node door.mjs test        # self-test
```

Agents without hooks can keep the same ledger by hand: `node door.mjs open <kind> "<what>"`, then `close <n>`.
