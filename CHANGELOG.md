# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). Before 1.0.0, minor versions may contain breaking changes.

## [Unreleased]

### Fixed

- `blocked-notify` now stores one `$.store` key per session (`notified:<id>`, migrating and removing any legacy `notified` map, and cleaning up vanished/active sessions via `$.store.keys` and `$.store.delete`) with a pending lease (`1.5 * POLL_MS`, 90s) confirmed after delivery, an in-flight poll overlap guard, and feature-detected store CAS (`isVersioned` / `ifVersion` on Claude Code >= 2.1.333, falling back cleanly on <= 2.1.332). Giving back a failed claim no longer overwrites other sessions, and claims left behind when `giveBack` fails or a window closes expire and retry (at-least-once delivery if a window crashes between `ui.notify` and `confirm`). Tested in `home/dot_claude/workbench-mods/blocked-notify/hooks/register.test.ts` and `tests/mods.test.sh`.
- On Arch Linux and Omarchy, `pacman -S zsh-syntax-highlighting` installs the plugin under `/usr/share/zsh/plugins/zsh-syntax-highlighting`, which `home/dot_zshrc` did not search, so highlighting never loaded. That directory is now in the search list. Tested in `tests/highlighting.test.sh`, which runs the rendered `.zshrc` against a fake `/usr/share` root.

### Changed

- On Linux (Omarchy) the repository no longer deploys a Ghostty config: the desktop owns the theme and font (`home/.chezmoiignore`). `scripts/accept-omarchy` checks that, and accepts any Nerd Font. `docs/omarchy.md` states how tmux combines `~/.tmux.conf` with `~/.config/tmux/tmux.conf`, warns about the `~/.config/nvim` overlap, and names snapper snapshots as the system rollback. Tested by `tests/omarchy-ownership.test.sh`, `tests/accept-omarchy.test.sh` and `tests/arch-packages.test.sh`.
- The agent overview (`prefix O`) and its status-line count include Claude Code background sessions from `claude agents --json`: each is a row marked `bg:`, a blocked one counts as waiting, and `Enter` opens a window running `claude attach <id>`. Tested in `tests/agents.test.sh` with a stand-in `claude`.

### Added

- A Claude Code mod, `blocked-notify`: one native notification (`$.ui.notify`, through the owner's own notification setting) when a background session from `claude agents --json` turns `blocked`, `needs_input` or `waiting`, naming the session and, when the end of its transcript says it hit a session or weekly limit, the reset time from that line. A session that stopped on a limit runs no hook, so the mod polls once a minute from a timer in the owner's own session (`$.clock.every`, `$.process.run`), never inside a hook chain. It notifies once per session and state, remembered in the shared `$.store` so two windows do not both notify, and forgets a session once it is active or gone; a failing `claude agents`, or no terminal to tell, changes nothing and is retried on the next poll. Tested by its own `*.test.ts` files (`claude plugin test`) and `tests/mods.test.sh`.
- `prefix M`: pick a Markdown file that the Claude Code conversation in the current pane mentioned (written, edited, read or named in messages, tool calls and tool results; newest first, each once, only files that exist) and read it rendered in Neovim, read-only, in a 90% popup. fzf with a preview, or a numbered menu without it. The conversation is found through the session id in the pane's agent-state file. Codex, Gemini and Grok panes are not covered. It replaces tmux's default `prefix M` (clear the marked pane). `home/dot_tmux/scripts/executable_md-picker.sh`, tested by `tests/md-picker.test.sh` with stand-ins for tmux, fzf and nvim.
- A Claude Code mod, `md-open`: `/md` lists, in a pane, the Markdown files the current conversation mentioned that exist (from tool calls, Bash commands, replies, prompts and tool results; absolute, `~/` and relative paths), newest first and each once, and opens the chosen one read-only in Neovim in a tmux popup (`tmux display-popup -E ... nvim -R -- <path>`, an argv, never a shell string). Outside tmux, or when tmux fails, a toast shows the path. Tested by its own `*.test.ts` files (`claude plugin test`) and `tests/mods.test.sh`.
- Agent overview: `prefix O` opens a popup that lists every agent session in tmux, waiting for you first, then working, then idle, with project, branch and how long; `Enter` jumps to the pane on the client that opened the popup (fzf picker, or a numbered menu without fzf). The status line shows `⏳N` while N agents wait. The rows come from one small JSON file per pane in `${XDG_STATE_HOME:-~/.local/state}/cli-workbench/sessions/<tmux server>/`, written by `home/dot_tmux/scripts/executable_agent-state.sh`, which a new Claude Code mod, `agent-state`, runs on the main agent's turn start and end, permission prompts and questions, and session end. The last event wins and the file is replaced atomically; there are no locks. The popup heals instead: it removes records of vanished panes (only if unchanged since read), marks records older than two hours with `?`, and removes directories of tmux servers that are certainly gone. Entering waiting rings the pane's terminal once. `home/dot_tmux/scripts/executable_agents.sh`, tested by `tests/agents.test.sh` (with a real two-client tmux) and `tests/agent-state.test.sh`; the mod has its own tests, run by `tests/mods.test.sh`.
- `docs/permission-allowlist.md`: a proposal of read-only commands to allow explicitly, ranked by how often an agent ran them, so that work does not stop when auto mode's classifier is unreachable. Nothing applies it.
- `.coderabbit.yaml`: configuration for CodeRabbit, an advisory reviewer that only comments on pull requests. Every feature that pushes commits or opens follow-up pull requests is switched off explicitly (CodeRabbit turns several of them on by default), and it cannot block a merge. See "Automated review" in `CONTRIBUTING.md`.
- Markdown files are shown rendered in place in Neovim (render-markdown.nvim); `<leader>mp` switches the rendering off and on. The text is a centred column of 80 characters (no-neck-pain.nvim), only while a Markdown file is shown.
- `docs/keybindings.md` and `docs/keybindings.zh-CN.md`: the keys used most, on one printable page. `tests/keybindings.test.sh` fails when a documented `prefix` key is not bound in the deployed tmux config, a documented `<leader>` key is not mapped in Neovim, or the two languages list different keys.

### Added

- Idea inbox: `prefix a` in tmux (or `idea TEXT` in zsh) appends one idea as one line to `~/.config/cli-workbench/inbox.md`, tagged with the date and the pane's repository, without leaving the pane. The text is stored verbatim and never evaluated; there is no heading, so concurrent appends need no lock. `home/dot_tmux/scripts/executable_idea.sh`, tested by `tests/idea.test.sh`. The README states the rules for processing the inbox.

### Changed

- The workspace switcher no longer opens an editor pane: a window is the AI agent on top with a shell under it, or just a shell when no agent is installed. `prefix e` and `prefix g` open Neovim in a popup instead. `WORKSPACE_SWITCH_EDITOR` is gone.
- The shared agent instructions have a section on working across projects: do project work in that project's window, treat pasted status as a claim to check, name any hosted service before private code goes to it, and write hand-offs as files. `tests/agent-instructions.test.sh` checks the section is deployed.

## [0.3.0] - 2026-10-06

### Added

- Code popups in tmux: `prefix e` opens Neovim over the current pane to browse the project; `prefix g` opens `:Changes` (also `<leader>gv` in Neovim), a Telescope list of the files the branch changed since it left the default branch, committed, uncommitted, deleted and untracked, with a diff preview. `Enter` opens a file beside its version at the fork point in Neovim's diff mode; a deleted file shows its old version beside an empty side. No new plugin: `home/dot_config/nvim/lua/git/changes.lua` uses Telescope and `:diffthis`. `home/dot_tmux/scripts/executable_code-popup.sh` looks the directory up from the pane id, so no directory name reaches a shell command. Tested by `tests/code-popup.test.sh`.
- `prefix` + `t` translates or looks up the text you just selected, in a popup (`home/dot_tmux/scripts/executable_lookup.sh`), so you do not leave the pane you are reading. One word gives a dictionary entry, anything longer gives its translation. It needs the optional `translate-shell`, and the selected text is sent to the translation service. `LOOKUP_LANG` sets the target language (default `zh-CN`). When the default engine answers with an error (it sometimes says "Null response"), Bing is asked once.

### Fixed

- `chezmoi-guard`: the line above the prompt said "1 deployed file differ"; it now says "differs" for one file. The wording lives in `hooks/message.ts`, with tests.

## [0.2.0] - 2026-10-06

### Added

- Engineering principles in the shared agent instructions (`home/.chezmoitemplates/agent-instructions.md`): one source of truth with layers that only add differences, least privilege, files over conversation, the simplest thing that works, and evidence before "done" with a way back.
- Test-first development is now the documented rule (CONTRIBUTING.md), enforced by `scripts/tdd-gate`: a `feat`, `fix`, `refactor` or `perf` commit that changes `home/`, `scripts/` or `.githooks/` must add or change a `tests/*.test.sh`. It runs as a `commit-msg` hook and, because `--no-verify` skips hooks, in CI over every commit of a pull request. Escape hatch: `tdd: skip - <reason>` in the message.
- Two Claude Code mods, deployed as a local marketplace to `~/.claude/workbench-mods/` (`home/dot_claude/workbench-mods/`) and installed once with `claude plugin marketplace add` and `claude plugin install ... --scope user` (see the README):
  - `chezmoi-guard` refuses `Edit`, `Write` and `NotebookEdit` on a file chezmoi deploys and names the source file to edit instead; a line above the prompt shows when deployed files differ from the source.
  - `reply-polish` lays out assistant replies: a left-aligned text column centered on the screen, bold and cyan headings, `•`/`◦` lists, tables drawn with box lines, with wide columns narrowed and their cells wrapped (a list only when even the narrowest columns do not fit), line breaks that keep a number with its unit and closing punctuation off the line start, and long code blocks shortened. The stored reply and `ctrl+o` keep the original.
  - `tests/mods.test.sh` checks the marketplace layout, and with Claude Code installed runs `claude plugin validate` and each mod's own tests.
- Portable Codex UI preferences: `home/dot_codex/modify_private_config.toml` merges the status line (model, directory, session name, five-hour and weekly limits), its colors and a terminal-bell completion notification into `~/.codex/config.toml`. Other local settings are preserved, a file that already matches stays byte-identical, and invalid TOML aborts without overwriting.

### Fixed

- `tests/harness.sh`: `t_cleanup` now also removes a throwaway directory under `/private/tmp`, which is where `cd -P` resolves `/tmp` on macOS; before, such a directory was left behind.

## [0.1.0] - 2026-10-02

### Changed

- **Breaking:** deployment moved from the home-grown symlink tooling to [chezmoi](https://www.chezmoi.io). The repository is now a chezmoi source tree under `home/` (`.chezmoiroot`); `config/` is gone. Files are copied, not symlinked, so an edit takes effect after `chezmoi apply`, and chezmoi itself keeps no backup of files it replaces, so `scripts/backup-before-apply` (a `hooks.apply.pre` hook written by `chezmoi init`) does it. To migrate from the symlink setup, remove the old links, run `chezmoi init --source <clone>`, and `chezmoi apply` (see the README).
- The portable Git settings are now deployed to `~/.config/git/config`, which Git reads by itself; the `include.path` line in `~/.gitconfig` is no longer needed.
- `zshrc` loads `path.zsh` from `~/.config/zsh/` instead of from next to itself; `~/.config/zsh` is created with mode 700.
- CI installs chezmoi (macOS: Homebrew; Ubuntu: a pinned, checksum-verified release).
- `privacy-scan` no longer mistakes `home/dot_*` for a personal `/home/<name>` path.
- The pre-commit hook and CI (Ubuntu) run `scripts/lint-shell`, which runs shellcheck at warning level over every bash/sh script; five existing warnings in `tests/` are fixed.

### Added

- A pre-push hook and a `privacy-scan --commits` mode: before every push, the author, the committer and the message of each commit the push would add are scanned for token formats, private keys and your private words from the deny list (`~/.config/cli-workbench/deny.txt`) — metadata that file scans never see. The e-mail rule does not apply there (a commit's own address is the author's choice); a missing deny list warns, since commit metadata is then only checked against the token formats.
- One instruction text for every agent CLI: `home/.chezmoitemplates/agent-instructions.md` is rendered to `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` and `~/.gemini/GEMINI.md`, with `~/.config/cli-workbench/agent-instructions.local.md` (untracked) appended when present. Existing files are backed up before they are replaced. A test keeps agent credentials, histories, sessions and settings files out of `home/`.
- Workspace switcher: an AI CLI agent pane (editor left, agent over a shell on the right). The first installed of `claude codex gemini grok` is started in the project directory; `WORKSPACE_SWITCH_AGENT` picks one (with arguments) or `none`, `WORKSPACE_SWITCH_AGENTS` sets the candidates. Without an installed agent the layout is unchanged.
- `privacy-scan` recognises xAI (Grok) keys; tests also cover Anthropic and Google (Gemini) keys.
- `scripts/backup-before-apply` and `home/.chezmoi.toml.tmpl`: before every `chezmoi apply` (including `apply <one file>`), files that would be replaced, including ones edited since chezmoi wrote them, are copied to `~/.cli-workbench-backup/<timestamp>/` (mode 700, symlinks preserved, `RESTORE` note). Nothing is created when nothing changes, `--dry-run` has no side effects, and a failed backup refuses the apply.

### Removed

- The Neovim `avante.nvim` AI plugin and its six plugin dependencies: it called a model API directly (a hard-coded outdated model id, and an API key stored in plain text), a second path next to the CLI agents. Run `:Lazy clean` to remove the leftovers.
- `scripts/link`, `scripts/check`, `scripts/doctor`, `scripts/bootstrap`, `scripts/zsh-snapshot`, `scripts/lib.sh`, `links.txt` and their tests; chezmoi's `diff`, `verify` and `doctor` replace them. The `--deep` startup check of the old `doctor` has no replacement; the test suite still starts zsh, tmux and nvim in throwaway HOMEs.

### Fixed

- `zshrc`: starship is no longer started under `TERM=dumb` or with `TERM` unset (test harnesses, some editor shells). It cannot render there and printed an error at every prompt; the built-in prompt is used instead, so a fresh interactive zsh starts silently again. The smoke test pins the choice for both TERMs.
- `privacy-scan`: a secret-looking assignment is now caught when its value contains symbols such as `&` or `!` (the scan stopped at the first one and reported nothing), and a placeholder word such as "example" in a trailing comment no longer hides it: placeholders are judged on the assignment, not on the whole line. Private keys and token formats are also checked in the scanner's own fixture files, which were skipped entirely before.
- `workspace-switch.sh`: when two directories with the same name (`~/a/foo`, `~/b/foo`) were opened at the same moment, the loser was silently switched to the winner's session, i.e. into the wrong project. It now checks which directory owns the session it lost the race for, and picks another name if it is not its own.
- `zshrc`: the completion dump was always reused (`compinit -C`), so completions of a tool installed later (`brew install ...`) never appeared until the dump was deleted by hand. It is now reused only while it is less than a day old; after that `compinit` checks fpath again and rebuilds it if something new is there. A fresh dump still starts fast.
- **Security:** `tmux.conf` pasted the pane's directory into shell commands (`prefix + N`, and the branch shown in the pane border, which refreshes by itself). tmux expands `#{pane_current_path}` before the shell runs, so a directory named like `$(...)`, for example a subdirectory of a cloned repository, ran that command as you. Both now pass only the pane id; `branch.sh` accepts a pane id and looks the directory up itself (it still accepts a directory). `tests/tmux-conf.test.sh` runs `prefix + N` in such a directory and also fails if a directory, title or name format is put into a shell command again.
- Neovim `<leader>gm` (open the GitLab merge request of the current line): a project name with a dot (`group/my.project`) was cut at the dot, so the wrong page opened; the repository (and so its remote) was taken from the directory Neovim was started in instead of the one that holds the file; and the URL went through a shell inside single quotes, so a remote containing a quote could run a command. The URL is now built in `lua/git/gitlab.lua`, which accepts only what GitLab allows in a path, drops credentials from an `https://user:token@` remote, and refuses anything else; the browser is opened with `vim.ui.open`, with no shell, and an error from it is shown. Supported remotes are as before (`git@host:` and `https://`; host names may contain `_`). `tests/nvim-gitlab.test.sh` covers the URL part (it needs `nvim`).
- `statusline.sh`: the git cache lived in a predictable directory in `/tmp` and an entry was printed as it was found. On a shared Linux machine another user could create that directory first and plant an entry containing terminal escape sequences. The cache now goes under `$XDG_RUNTIME_DIR` when it is set, is used only if its directory is ours and not a symlink (checked again after the directory is created, before anything is written), and the directory name and the branch are stripped of control characters and the two counters must be plain numbers before they are printed.
- Neovim `init.lua` loaded `lsp/` and `git/` with a bare `pcall(require, ...)`, so one error in them (for example an lspconfig API that was renamed after `:Lazy update`) silently turned off completion and every language server. The error is now shown by the new `lua/safe_require.lua`; a module that is not installed yet, which is normal on the first start, is only a warning.
- Neovim `<leader>rc` claimed to reload the config but could not: lazy.nvim refuses to be set up twice, so plugin specs were never reloaded, yet it reported success, and a prefix match on `lsp` threw away the plugins' own modules (`lspconfig` and its parts). It now reloads the LSP config only and says that other changes need a restart.
- Neovim `lsp/init.lua`: `ts_ls`, `html`, `cssls`, `yamlls` and `dockerls` were set up even when their server was not installed, which makes Neovim print an error for every file of that type. Like the other servers they are now set up only when their executable is installed. `tests/nvim-config.test.sh` covers these three Neovim changes with stubbed plugins (it needs `nvim`).

## [0.0.1] - 2026-10-01

First public release.

### Added

- `scripts/link`: symlink components listed in `links.txt`; dry run by default, `--apply` to change, `--adopt` for real directories and foreign links, backups with a `RESTORE` note in `~/.cli-workbench-backup/<timestamp>/`, all-or-nothing preflight across selected components.
- `scripts/check`, `scripts/doctor` (`--deep` starts zsh, tmux and nvim), `scripts/bootstrap`, `scripts/zsh-snapshot`.
- Default configs: zsh (shared history, optional `starship`, `zoxide`, `fzf`, `zsh-syntax-highlighting`, coloured `ls` and `grep`), tmux (prefix `Ctrl-a`, workspace switcher), Ghostty, portable Git settings, Claude Code status line, optional Neovim setup with pinned plugins.
- `scripts/privacy-scan` with a pre-commit hook and a CI gate.
- Test suite (`tests/run.sh`) including an end-to-end run of the README quick start; GitHub Actions on macOS and Ubuntu, plus the macOS system bash 3.2.
- English and Simplified Chinese READMEs, `SECURITY.md`, `CONTRIBUTING.md`, issue and pull request templates.

[Unreleased]: https://github.com/dishangyijiao/cli-workbench/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/dishangyijiao/cli-workbench/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/dishangyijiao/cli-workbench/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/dishangyijiao/cli-workbench/compare/v0.0.1...v0.1.0
[0.0.1]: https://github.com/dishangyijiao/cli-workbench/releases/tag/v0.0.1
