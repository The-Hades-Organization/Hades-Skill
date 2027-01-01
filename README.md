<p align="center">
  <img src="assets/banner.svg" alt="Hades: local environment and engineering loop" width="100%">
</p>

# Hades

**English** · [Português (Brasil)](README.pt-BR.md)

A Claude Code skill that takes a spec to a PR, responds to reviews and runs the local environment for your PRs. It never
merges, and it keeps the machine's memory use under a cap.

[Website](https://hades-skill.vercel.app/en/)

It lives in `~/.claude`, serves any clone and knows each project through a profile, with nothing project-specific in the
core. You use it through a command (`/hades`), a CLI (`hades`), a web panel and a guard (Cerberus) that decides what may
leave, enter and happen on the machine. It runs on Bun + TypeScript, from source, with no build. The current version is in
[`VERSION`](VERSION), the history in [`CHANGELOG.md`](CHANGELOG.md).

If this tool is useful to you, consider leaving a ⭐: it helps other people find it.

## What it does

| Feature | What it delivers | Details |
|---|---|---|
| Engineering loop | spec to PR, reviews received, review of other people's PRs, stack cascade and consolidation; it stops before the merge, which is always yours | [Usage](#usage) |
| Gate queue and memory cap | types, tests and build one at a time, with a memory budget; a hook blocks any gate that tries to skip the queue | [Architecture](#architecture) |
| Agent orchestration | agents through herdr, a brief for each one, monitoring and auditing; an agent waiting for you parks and comes back later | [`reference/loop/orchestrate.md`](reference/loop/orchestrate.md) |
| Local environment for PRs | the `hades/local` branch (base plus the PRs), infra in docker and services on demand, with database snapshots through the project's plugin | [First steps](#first-steps) |
| Web panel | live loop, queue, usage, logs and Settings, herdr, terminals, a chat with Claude Code and outside access, also as a PWA on your phone | [`reference/panel.md`](reference/panel.md) |
| Cerberus | checks what leaves (Porta, the door), what enters (Limiar, the threshold) and what happens inside (Vigília, the watch), with a verdict and evidence | [`reference/cerberus.md`](reference/cerberus.md) |
| Quality rules | packs of engineering rules that you turn on and off, injected into the briefs; the project's own rules take precedence | [`reference/quality.md`](reference/quality.md) |
| Project profiles and plugins | what belongs to each project stays in a profile; the plugin adds environment, pages and routes, with a preview of what it runs | [Projects and plugins](#projects-and-plugins) |
| Notifications and Android widget | an alert on your desktop and phone (ntfy) when something is waiting for you; the widget counts agents that are active, stopped and asking | [`reference/notify.md`](reference/notify.md) |
| Token usage | usage by role, agent and day (`hades usage`), with model, effort and context cap per role | [`reference/loop/tokens.md`](reference/loop/tokens.md) |
| Doctor and onboarding | `hades doctor` checks the installation and gives the command that fixes each item; `/hades env onboard` gives you the steps that are yours | [First steps](#first-steps) |

Guarantees that no request can override: it never merges, never pushes without checking the upstream, never skips a hook,
never weakens a test, never declares green a gate that did not run and never writes state inside the project's repository
(state lives in `~/.claude/hades/`).

## Requirements

Linux with systemd is the target; macOS is supported through launchd (see
[ADR 0001](reference/adr/0001-gerenciador-de-servico.md)). Bun (>= 1.1) is the CLI's only runtime dependency. The others
are in a single registry (`src/deps/registry.tsv`): a command that needs one fails early, with exit code `69` and the
install instructions. `hades doctor` reports an error for the required ones and a warning for those that only one feature uses.

| Dependency | Level | What for |
|---|---|---|
| `bun` | required | CLI, hook and panel |
| `git` | required | clones, worktrees and branches |
| `gh` (logged in) | required | PRs, reviews and version check |
| `jq`, `node`, `unzip` | required | registry JSON, project build and packages |
| `docker` with compose v2 | warning (required if the project declares `env.pack`) | infra for the project's environment |
| `systemctl`, `systemd-run`, `loginctl`, `journalctl` | warning | units, memory slice, timers, automatic start and tunnel |
| `herdr` | warning | agent orchestration |
| `devtunnel` | warning | public tunnel for the panel |
| `claude` | warning | PR reviews from the panel |
| `bwrap` | warning | trial run of plugin scripts in a sandbox, in Cerberus's Limiar |
| `curl`, `ss`, `notify-send`, `ufw` or `firewall-cmd` | warning | downloading devtunnel, ports in use, desktop notifications and the suggested firewall command |

Without `systemd`, `doctor` warns you and the local environment (memory slice, units) does not start. The project's clone
must have `origin` pointing to GitHub and `gh` must be logged in: Hades names the gate queue and the project after the
remote, and `hades prs` uses it to query the PRs.

```bash
hades deps                  # list, with instructions for the missing ones
hades deps --json           # version: 1 contract, the same one the panel consumes
hades deps need gh docker   # exits 69 if any is missing
```

On macOS, before installing:

```bash
brew install bash jq
```

macOS ships `/bin/bash` 3.2 and the kit needs 4+ first in `PATH`. To run the test suite, also install `coreutils` (GNU
`timeout`, `stat -c`, `sha256sum`).

Differences on macOS: the gate queue measures memory through `kern.memorystatus_level` (the same number as
`memory_pressure`) instead of `MemAvailable` and runs without a memory cap (there is no `systemd-run`). `hades logrotate`
does not check whether the log is open without `O_APPEND`, because without `/proc` there is no way to see the flags of
whoever has the file open.

## Installation

The skill lives in `~/.claude/skills/hades`. If you don't have Bun yet, run its installer (you can read the script at
<https://bun.sh/install> first) and open a new terminal:

```bash
curl -fsSL https://bun.sh/install | bash
```

Clone the repository:

```bash
mkdir -p ~/.claude/skills
git clone https://github.com/The-Hades-Organization/Hades-Skill ~/.claude/skills/hades
```

There is no build and no `bun install` needed to run it: the CLI runs from source (`bun install` is for contributors).
Create the `hades` shortcut; the skill does not write an alias to your shell. To keep it, put the line in `~/.bashrc` or
`~/.zshrc` too:

```bash
alias hades='bun ~/.claude/skills/hades/src/cli.ts'
```

Install the environment from a clone of the project with `origin` on GitHub (without it, `install.sh` stops with the error
`não tem remote.origin.url`, meaning "has no remote.origin.url") and with `gh` logged in (`gh auth login`); `install.sh`
fetches the base with the `gh` credential, without touching your git configuration. It creates `<clone>-hades` on the
`hades/local` branch, the data in `<worktree>-data` and the memory slice, turns on `rerere` and registers the skill's hook
in `~/.claude/settings.json`. In the folder of the project's clone:

```bash
~/.claude/skills/hades/kit/install.sh
hades doctor
```

`install.sh` also installs the `/hades` command (`~/.claude/commands/hades.md`), is idempotent and never touches state or
secrets that are already saved. Several instances can coexist on the same machine, one per project
(`HADES_ID=<id> HADES_WT=<worktree> kit/install.sh`), each with its own units, slice, compose and panel port.

### Uninstall

In the folder of the project's clone:

```bash
~/.claude/skills/hades/kit/uninstall.sh
```

This only shows the plan; nothing changes. With `--yes` it applies the plan, and with `--purge --yes` it also removes the
worktree, the data folder and the state.

It undoes `install.sh` for one instance; what belongs to the whole machine (hook and `/hades`) only goes away with the last one.
What stays and why, and the safety rules: [`reference/cli.md`](reference/cli.md) §uninstall.

### Update

```bash
git -C ~/.claude/skills/hades pull
~/.claude/skills/hades/kit/install.sh
```

This is the command that the new version notice in the panel and in `doctor` shows when the `VERSION` on `main` is ahead of
the installed one.

### Without git

The `hades-skill-v<version>.tar.gz` package, the same one that `hades skill-release release` generates, already has the
`hades/` folder at its root:

```bash
tar -xzf hades-skill-v<version>.tar.gz -C ~/.claude/skills
```

To update, delete the old folder before extracting the new package; otherwise, files removed in the new version are left
behind. State is kept in `~/.claude/hades/`, outside that folder, and is not lost.

### Try it with minimal effect on the machine

Install into a disposable folder:

```bash
export HADES_WT=<clone> HADES_DATA=/tmp/hades-teste
SKIP_SYSTEMD=1 SKIP_WORKTREE=1 SKIP_DOCTOR=1 ~/.claude/skills/hades/kit/install.sh
```

This mode does not create a worktree, units or a slice and does not register the hook, but it still writes the instance
configuration (`config.env`, ports, `HADES_ID`) to `HADES_DATA`. Keep `HADES_WT` and `HADES_DATA` exported for the commands
that follow: the CLI uses them to find this instance. The hook only goes into `settings.json` if you point
`HADES_CLAUDE_SETTINGS` to a file of your own.

## First steps

```bash
hades doctor                  # 1. prerequisites, machine and installation, with the command that fixes each item
hades project resolve         # 2. the active project and the profile of the current repo
```

`hades doctor` finds the instance on its own (the one for the project in the current directory, like `hades instance`), so
it runs in any shell, without loading `env.sh`. Step 2 exits with `3` when the repo has no profile yet, which is expected
the first time: step 3 creates it. In Claude Code, inside the project's clone:

```text
/hades project init           # 3. generates the repo's profile (only saves with your ok)
/hades env up                 # 4. starts the local environment
/hades                        # 5. the loop: inbox first and, if nothing is actionable, deliver
```

The project's infra, data and services (docker, seeds) come from the project's package, the plugin with `env.pack` (see
[Projects and plugins](#projects-and-plugins)). Without a plugin, `install.sh` warns that it installs only the machine
part; you still have the panel, the loop, the gate queue, Cerberus, quality and notifications, but the local environment for
PRs depends on the plugin. Write or install one before step 4.

Open the panel:

```bash
hades panel serve --port 21220      # http://127.0.0.1:21220
```

To start it with the machine: Configurações → Painel → *Iniciar o painel automaticamente* (Settings → Panel → Start the
panel automatically).

## Usage

### In Claude Code (`/hades …`)

```text
/hades deliver SPEC-123            # takes the spec to a PR (stops before the merge)
/hades inbox --pr 4937             # handles the reviews received on that PR
/hades review --author fulano --max 3   # reviews 3 PRs by the author, in parallel, as comments
/hades cascade                     # propagates the stack: merge from base (never rebase), conflicts
/hades orchestrate "migrate X"     # allocates agents, writes briefs, monitors and audits
/hades consolidate 101 102 103     # joins the PRs into one, with a single gate
/hades status                      # collector + locks + escalations, read-only
/hades usage --days 7              # token usage by role and day
/hades env up 4937 4959            # environment with only these PRs
/hades env doctor                  # diagnostics
/hades env onboard                 # what is left to configure, feature by feature
```

`--dry-run` in any mode that writes produces a local plan and report and publishes nothing.

| Mode | What it does |
|---|---|
| `deliver` | spec → code → gates → `/review-agents` → PR |
| `inbox` | triages the reviews received on your PRs and fixes the findings that still apply |
| `review` | reviews other people's PRs in parallel and publishes as a comment |
| `cascade` · `sweep` | cascades the PR stack in all four directions |
| `orchestrate` · `consolidate` | allocates agents through herdr, joins PRs into one, with a single gate |
| `status` · `locks` · `answer` · `ready` · `watch` · `resume` | loop maintenance |
| `usage` | token usage by role, agent and day |

Each PR has a state (`ci-red`, `conflict`, `needs-response`, `done-pending`…) computed by a read-only collector. The loop
knows what to do next and stops at `done-pending` (everything ready, waiting for you): the merge is yours.

### On the command line (`hades …`)

```bash
hades doctor --quick                          # quick diagnostics (exit 0 ok · 1 error · 2 warnings)
hades prs add 4937 && hades prs show          # set of PRs in the local environment
hades rebuild-branch                          # rebuilds hades/local: base + PRs
hades gate-lock run test --label my-agent -- bun test      # gate through the admission queue
hades gate-lock status                        # who is running and who is waiting, with each gate's memory
hades wait ci 4937                            # waits for CI and exits with one line (run it in the background)
hades pr-loop-state --json --author @me       # state of each PR in the loop (read-only)
hades quality list                            # quality rules turned on, injected into the briefs
hades cerberus modos                          # mode of each Cerberus head
hades cerberus historico                      # what each guard blocked
hades config show                             # Settings; `config set K=V` changes them
hades clean status                            # logs and disk; `clean run --dry-run` shows what it would free
hades notify test                             # notification on desktop and phone (ntfy)
hades usage --days 7 --json                   # token usage
hades plugins list                            # installed plugin packages
```

With no argument, `hades` prints the list of subcommands. Arguments and exit codes for each one:
[`reference/cli.md`](reference/cli.md).

### Cerberus and panel

Cerberus has three heads, each with a verdict and the evidence for it:

| Head | Watches |
|---|---|
| Porta (door) | what leaves the machine: push, PR comment, artifact, tunnel, release |
| Limiar (threshold) | what enters: plugin, `post-install.sh`, hooks, panel pages and routes |
| Vigília (watch) | what happens inside: DONE audit, consistency between plan, record and reality |

Each head has a mode (`barra`, block, or `avisa`, warn) in Settings; only you can open an exception or change a mode.

The panel listens on `http://127.0.0.1:21220` (configurable port). It has pages such as Visão geral (Overview), Branch e PRs
(Branch and PRs), Fila de gates (Gate queue), Consumo (Usage), Orquestração (Orchestration), Revisões (Reviews), Loop,
Herdr, Logs, Notificações (Notifications), Onboarding, Plugins, Qualidade (Quality), Cerberus and Configurações (Settings),
plus the Claude page: a chat with Claude Code, also from your phone (PWA) through a tunnel.

## Architecture

```mermaid
flowchart TB
  dev([Dev]) -->|/hades| skill[SKILL.md<br/>rules and modes]
  dev -->|hades ...| cli

  subgraph core [Core - Bun + TypeScript, from source]
    cli[hades CLI<br/>src/cli.ts] --> lib[shared lib<br/>config, instance, project, deps]
    cli --> hook[session hook<br/>src/hook.ts]
    cli --> panel[panel<br/>TS server + TSX interface]
    cli --> cer{{Cerberus<br/>Porta · Limiar · Vigília}}
  end

  skill --> cli
  hook -. blocks gates outside the queue and polling .-> sess[Claude Code sessions]
  cer -. verdict with evidence .-> out[push · PR · tunnel · release]
  cer -. verdict with evidence .-> inn[plugin · hook · panel route]

  subgraph loopb [Part II - Loop]
    coll[PR collector<br/>read-only] --> modes[deliver · inbox · review<br/>cascade · consolidate]
    modes --> gl[gate queue<br/>FIFO + memory cap]
  end
  subgraph envb [Part I - Local environment]
    br[hades/local<br/>base + PRs] --> infra[docker + services<br/>systemd slice]
  end
  cli --> coll
  cli --> br
  gl --- infra

  reg[(dependency registry<br/>gh · docker · herdr · systemd · devtunnel · git)] -.-> cli
  prof[project profile<br/>~/.claude/hades/packs] --> cli
  plug[project plugin<br/>env/ + panel/api.ts] --> panel
  state[(state outside the repo<br/>~/.claude/hades)] --- cli
```

Hades has two parts that share the gate queue, the Settings and the panel:

- Part I, local environment: runs the latest state of a set of PRs for manual validation. `hades/local` branch (the
  project's base plus the PRs, rebuilt in topological order), its own docker infra, services under a memory cap, the
  project's data and support processes, panel and tunnel. The environment yields: if a heavy gate is waiting for memory, it
  pauses without losing data and comes back when the queue empties.
- Part II, engineering loop: orchestrates what already exists instead of rewriting it (modes in the table under
  [Usage](#usage)).

The skill is global and the project is a profile. State, locks and reports are kept in `~/.claude/hades/`, per repository
and not per clone, and never inside the project tree. There is a single gate queue for the loop and the environment: one
heavy gate at a time, with a memory budget. Details in [`reference/architecture.md`](reference/architecture.md).

| Where | What |
|---|---|
| `src/` | the `hades` CLI, the shared lib, the hook and the panel |
| `kit/` | the machine part: installation, configuration, diagnostics, onboarding, tunnel, notifications |
| `loop/` | PR collector, schemas, Cerberus (guards) and tests |
| `reference/` | one reference per topic (panel, projects, Cerberus, quality, tunnel…) |
| `quality/` | quality rule catalog (`base.json`) and packs |
| `stacks/` | stack packs (how the hook and the queue measure and classify a gate) |

## Configuration

The parameters are in the instance's `config.env`, with defaults in `kit/config.tsv`; nobody edits the file by hand:

```bash
hades config show                          # all keys, value and description
hades config get HADES_SLICE_MAX
hades config set HADES_SLICE_MAX=4G        # saves; from the CLI, what needs a restart is applied separately (the panel applies it)
hades config export                        # takes your settings to another installation
hades config import <file> --dry-run
```

The same is available in the panel, under Settings (with search, export and import). Some keys:

| Key | Effect |
|---|---|
| `HADES_SLICE_MAX` · `HADES_SLICE_HIGH` | memory cap and memory pressure for everything Hades runs |
| `HADES_PANEL_PORT` · `HADES_PANEL_AUTOSTART` | port and automatic start (`off`, `login` or `boot`) of the panel |
| `HADES_NOTIFY` · `HADES_NOTIFY_NTFY` | notifications on desktop and phone |
| `HADES_CHAT` | turns the chat with Claude in the panel on and off |
| `HADES_CEDE` | turns on and off the rule that the environment yields to a gate waiting for memory (`0` turns it off) |
| `HADES_CERBERUS_*` | mode and limits of each head |

Useful environment variables: `HADES_WT` (worktree), `HADES_DATA` (data folder), `HADES_WORK_ROOT` (root of the loop's
state), `HADES_BUN` (another Bun executable) and, for the release, `HADES_NAME_GUARD` and `HADES_DOMAIN_GUARD` (`report` or
`strict`: project name and domain guards).

To change the memory arrangement, turn off the yield rule (`HADES_CEDE=0`), ask Cerberus for an exception or, if you know
that no other session is running, release the queue in your request.

Quality: the catalog has generic engineering rules (language, framework, practices, style, tests, database), in packs that
you turn on and off (`hades quality on|off [--pack <id>]`). The ones turned on go into the briefs and the loop phases; the
project's own come from the profile and take precedence. See [`reference/quality.md`](reference/quality.md).

Remote access: from outside, the panel goes through a devtunnel. Hades prepares the tunnel and gives you the commands;
publishing the access and logging in are your steps, and the panel still requires the key. See
[`reference/tunnel.md`](reference/tunnel.md) and `hades onboard`.

## Projects and plugins

The core knows no project: the specific text (delivery flow, gates, invariants, vocabulary, environment) lives in a project
package, and its `profile.json` says what the core must read. The active project is the one for the repo in the current
directory (`remote.origin.url` → profile in `~/.claude/hades/packs/`).

```bash
hades project resolve        # which project, which profile (exits 3 with no profile, 4 outside a repo)
hades project validate       # checks the profile
hades project core-check     # the profile's `core` range against the core version
```

A package can be a plugin: it adds to the core the project's environment (`env/`: infra, data, services), panel pages and
routes, and diagnostics. The contract:

- the profile declares the `core` range it supports; since 5.0.0 the contract requires `core >=5`, and `install.sh` refuses
  a core outside the range;
- the panel's routes and actions come from `panel/api.ts`, loaded once by a host in a separate process; the types are in
  `src/panel/plugin-api.ts`;
- pages in `panel/ui/`, diagnostics in `doctor.sh` and `checks/`.

Installing, updating and turning off go through the panel's Plugins page or `hades plugins add <url>`, `update`, `enable`,
`disable` and `remove`, always with a preview of the commit and of what it will run, and through Cerberus's Limiar. To write
the first profile, use `/hades project init`; the formats are in [`reference/projects.md`](reference/projects.md).

## Contributing

Issues and PRs are welcome. The full path, from fork to PR, is in [`CONTRIBUTING.md`](CONTRIBUTING.md). For a bug or a
request, open an issue using the templates; for a vulnerability, follow [`SECURITY.md`](SECURITY.md), never a public issue.

## Security

Hades runs with your permissions, on your machine. Cerberus blocks and warns, but it is not a sandbox: what you install and
approve (Bun's `curl … | bash`, `post-install.sh`, the plugins) runs as you. State, locks and configuration are kept in
`~/.claude/hades/`, and the hook and the command in `~/.claude/settings.json` and `~/.claude/commands/hades.md`, plus the
systemd user units, slice and timers; nothing inside the project's repository.

With the panel's tunnel up, the panel, the chat and the terminals are within reach of anyone who gets through both layers
(the account that owns the tunnel and the access key): treat the key like a shell password. The panel listens only on
`127.0.0.1`, checks `Host` and `Origin` and always runs the chat in `--permission-mode auto`. The threat model, layer by
layer, and how to report a vulnerability in private are in [`SECURITY.md`](SECURITY.md).

## Glossary

- Hades, the skill, is what you install in `~/.claude/skills/hades`; Hades, the environment, is the local environment that
  is up (branch, infra, services and panel).
- You are the person who installs and operates it; the skill maintainer reviews contributions and publishes versions.
- A gate is a heavy check before the PR (types, tests, build) that goes through a queue with a memory cap.
- A spec is the written specification of what to deliver; a PR stack is a chain of PRs in which each one starts from the
  previous one.
- herdr is the terminal agent multiplexer that Hades uses to orchestrate.
- A slice is the systemd memory group that contains everything Hades runs.

## License

Distributed under the [MIT license](LICENSE), Copyright (c) 2026 Hadson Ramalho.

The panel redistributes third-party libraries, fonts and code (React, lucide-react, marked, mermaid, htm, motion, Tailwind,
Figtree, Geist Mono, Marcellus, the tour by tonghohin, the Number Ticker from Magic UI and the component pattern from
shadcn/ui), each under its own license. The list, with version, origin and the text of each license, is in
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
