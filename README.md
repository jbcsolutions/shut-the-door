<p align="center">
  <img src="assets/shut-the-door.jpg" alt="Shut the door." width="320">
</p>

<h1 align="center">Shut the Door</h1>

<p align="center"><b>A skill that makes AI agents close the tabs, windows and programs they open.</b><br>
For Claude Code, with plain rules any other agent can follow.</p>

---

## The problem

AI agents now browse the web, open apps and run servers on your computer. They are good at opening things and bad at closing them. Each task leaves a tab here, a dev server there, a window nobody looks at again. A week later you have a hundred Chrome tabs, a fan running for no reason, and a computer that feels slow.

None of that is your work. It's leftovers.

## What it costs (measured, not guessed)

We opened 10 ordinary websites (YouTube, GitHub, Wikipedia, CNN, Reddit, Amazon, X, ESPN, Hacker News, the New York Times) in a fresh Chrome with no extensions, left them alone, and measured. Then we closed them and measured again. The test ran twice; both runs agreed.

| | Chrome processes | Memory (RAM) | Processor use, idle |
|---|---|---|---|
| Empty browser | 9 | 409 MB | 18% of one core |
| **10 tabs open, nobody using them** | **23** | **1,818 MB** | **128% of one core** |
| Same 10 tabs closed | 8 | 502 MB | 31% of one core, still settling |

In plain words:

- **Each idle tab cost about 140 MB of memory.** On a laptop with 16 GB, 100 leftover tabs is about 14 GB: basically all of it.
- **Ten idle tabs kept more than one processor core busy.** Pages keep running ads, videos, trackers and timers while you're not looking. That's battery, heat and fan noise.
- **Closing them gave the memory straight back.** Nothing else needed.

On the laptop this was built on (Intel i7-8550U, 4 cores, 16 GB), everyday Chrome sat at **31 processes and 3.1 GB, with 1.8 GB of the laptop's memory left free**. Chrome's GPU process alone had used **about 5.6 hours of processor time** since Chrome started, because graphics work keeps going for pages nobody is looking at.

What we did **not** measure: GPU load and battery drain in watts. The test browser ran headless (no screen), so it does no screen drawing. A visible browser does more GPU work per tab, not less. Treat the numbers above as a floor.

## What Shut the Door does

It gives your agent one habit: **close what you open, ask when unsure, and do it the way you like it.**

- **Closes its own stuff.** Browser tabs, browser windows, desktop apps, terminal tabs, dev servers and background jobs: closed right after the step that needed them, not "at the end".
- **Reuses instead of opening.** One tab navigated ten times, not ten tabs. Reading a page without any window when it can.
- **Asks when it isn't sure.** *"Want me to close the dashboard tab now, or keep it open?"* One question per thing, no nagging.
- **Never touches your stuff.** It only closes what the agent opened. It never kills the whole browser, never closes anything with unsaved work, never closes a sign-in or payment page you're in the middle of.
- **Remembers how you like it.** Your preferences live in the agent's own memory, in plain sentences.
- **Watches for idle doors.** Anything the agent opened and left for 30 minutes gets flagged "idle?" so the agent checks whether it's still needed.
- **Follows up on unanswered questions.** Ask, no answer, still open 24 hours later: it gets closed (or whatever you prefer).

## You're in charge

This is not a lockdown. It ships with sensible defaults and stays out of your way.

**First time you use it, your agent offers a quick setup.** Every question is skippable, and so is the whole thing:

> Quick setup for closing windows I open (skip any of these, or all of them, and I'll use sensible defaults):
> 1. When I'm done with a tab or window I opened: **close it**, **ask you first**, or **leave it**?
> 2. Anything you always want left open? (for example your email, a dashboard, a dev server)
> 3. If I ask and you don't answer: close it after **24 hours**, **at the end of the task**, or **never**?
> 4. How should I be reminded: **remind me once per task**, **quietly**, or **off**?

Your answers are saved in the agent's memory, like *"close browser tabs right away; always leave Gmail open; ask before closing apps"*. Skip it and it won't ask again. Say **"door settings"** any time to change them.

**Three levels, per kind of thing:**

| Level | What the agent does |
|---|---|
| **close** | Closes it as soon as it's done with it. No question. |
| **ask** | Asks once. Keeps it if you say so. No answer: closes it after your timeout (24 h by default). |
| **keep** | Leaves it open, doesn't ask, mentions it once. |

As broad or as specific as you like: by kind ("tabs: close, apps: ask"), by site ("never close Gmail"), by situation ("leave anything I'm signed in to"). If you reopen something it closed, it offers once to leave that one open from now on.

**One dial for how much it reminds the agent** (Claude Code):

| Mode | What happens |
|---|---|
| `remind` (default) | When the agent finishes a task with things still open, it gets **one** reminder listing them. Then it follows your preferences. |
| `quiet` | It keeps the list and tells you what's still open, but never interrupts the agent. |
| `off` | Does nothing. |

```
node ~/.claude/skills/shut-the-door/door.mjs mode quiet
```

## What it covers

| Kind | Opened by | Closed by |
|---|---|---|
| Chrome tabs (Claude in Chrome) | new tab, navigating a new tab | `tabs_close_mcp` |
| Claude's built-in browser | new tab, `navigate`, `preview_start` | `tabs_close`, `preview_stop` |
| Dev servers and local sites | `preview_start`, `npm run dev`, `python -m http.server`… | `preview_stop`, `TaskStop`, stopping the process |
| Background jobs | `run_in_background`, `Monitor`, commands that time out into the background | `TaskStop` |
| Desktop apps | computer use `open_application`, cua-driver open/launch | closing the window, `Stop-Process`, `taskkill` |
| Programs from a shell | `Start-Process`, `explorer`, `Invoke-Item`, `start <url>` | `Stop-Process -Name/-Id`, `taskkill`, `kill` |
| Terminal tabs | `open_terminal_tab`, `run_in_terminal` | `stop_terminal_tab` |
| Your own browser, opened from a shell | `Start-Process chrome <url>`, `start <url>` | the agent asks you to close it; no tool can close one tab without touching your others |
| Headless browsers in scripts | Playwright, Puppeteer | the rules require `browser.close()` in a `finally` block |

## Who it works for

| Agent | What you get |
|---|---|
| **Claude Code** (desktop app, CLI, IDE) | Everything: the skill, the setup questions, memory, and the hooks that keep the list and remind the agent. |
| **Codex, Cursor, Gemini, Kimi, your own agent** | The rules and the setup questions: put `SKILL.md` where that agent reads skills or instructions. No automatic hooks; the agent can keep the same list by hand with `door.mjs`. |
| **Subagents and scheduled runs** (Claude Code) | Covered by the same hooks; a subagent gets reminded about its own doors before it reports back. |

## Install (Claude Code)

Needs [Node.js](https://nodejs.org) 18 or newer.

```
git clone https://github.com/<you>/shut-the-door
cd shut-the-door
node install.mjs
```

That's it. The installer:

1. Copies the skill to `~/.claude/skills/shut-the-door/`.
2. Adds its hooks to `~/.claude/settings.json`, **next to** any hooks you already have.
3. Saves a backup of your old settings file first.

Run it twice and nothing doubles up. New sessions pick it up; a running session may need a restart. Your agent offers the setup questions the first time it's about to open something.

Check it's working:

```
node ~/.claude/skills/shut-the-door/door.mjs test     # 33 checks of the whole loop, in a throwaway folder
node ~/.claude/skills/shut-the-door/door.mjs audit    # hooks wired, mode, open doors, Chrome's load
```

Remove it (leaves your settings exactly as they were before):

```
node install.mjs --uninstall
```

## How it works, honestly

One file, `door.mjs`, plain Node, no dependencies, no network, nothing sent anywhere. Everything stays in `~/.shut-the-door/` on your computer.

| When | What it does |
|---|---|
| A session starts | Reminds the agent of the habit and your preferences. Lists anything earlier sessions left open, and anything asked about more than 24 h ago with no answer. Deletes its own records older than 30 days. |
| After each browser, app, terminal or shell call | Writes anything opened to a numbered list, with the exact way to close it. Notes anything closed. Ignores calls that opened nothing. Gives a heads-up past 3 open at once. |
| The agent finishes a task | If anything it opened is still open: one reminder, with how long each has been open. Then it lets the agent finish either way. |
| A subagent finishes | The same check, for that subagent's own doors. |
| A session ends | Writes anything left open to `~/.shut-the-door/leftovers.md`. |

**What it costs you:** each watched tool call runs a small Node script, about half a second on a 2017 laptop (most of that is Node starting up). Other tool calls aren't touched. If that matters to you, `mode off` stops it all.

**It fails safe:** if anything inside the hooks breaks, the agent carries on as normal and the error is written to `~/.shut-the-door/errors.log`. It can never lock your agent up.

**What it can't see:** a headless browser started inside a script, a tab opened by clicking a link, a window another program opened. The rules cover those; the hooks don't.

**What it is not:** a tab manager for your own browsing, a system cleaner, or a process killer. It only deals with what the agent opened.

## Commands

```
node door.mjs mode [remind|quiet|off] [--ask-hours N]   # the dial, and the "no answer" timeout
node door.mjs list [--all]                              # what's open (this session, or every session)
node door.mjs resolve <n|all> <closed|asked|kept|gone>  # record what happened to a door
node door.mjs open <kind> "<what>"                      # log one by hand (agents without hooks)
node door.mjs audit                                     # the health check
node door.mjs test                                      # the self-test
```

## Files

| File | What |
|---|---|
| `SKILL.md` | What the agent reads: the habit, the setup questions, the levels, how to close each kind of thing |
| `door.mjs` | The list, the hooks, the dial, the audit and the self-test |
| `install.mjs` | Adds or removes the hooks |
