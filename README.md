# rephrase

English | [简体中文](./README.zh-CN.md)

Rex and Herdr plugin + Bun TypeScript CLI that detects terminal coding agent input and rewrites it into a structured prompt.

Powered by **`@anvia/core`**, **`@anvia/anthropic`**, and **`@anvia/openai`**.

## Features

- **Terminal hosts:** supports **Rex** and **Herdr** (auto-detected, or override with `--host rex|herdr`)
- **Customizable modes:** override built-in modes or add new ones in `~/.config/rephrase/modes/<mode>.md`
- **Agent adapters:** `claude`, `codex`, `agy`, `omp`, `pi`, `opencode`, plus `generic` fallback
- **Token & collapsed paste preservation:** keeps `@mentions` and leading `/commands` verbatim; caches pasted long texts/images via `rephrase paste-record` and losslessly hydrates collapsed chips (`[Pasted text #1 +20 lines]`, `[Image #1]`) during rewrite (or refuses destructive replacement when uncached)
- **Project context:** automatically loads `AGENTS.md` and `README.md` from the nearest repo root
- **Inline loading indicator:** shows `⏳ Improving...` in the composer while running (restores original draft on error)
- **Configurable LLM backend:** defaults to **Anthropic `claude-haiku-4-5`**, effort **`low`**, mode **`balanced`**

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/indrazm/rephrase/main/scripts/install.sh | sh
rephrase
```

`rephrase` opens the interactive setup wizard (provider, API key, model, mode, and optional Rex plugin registration).

To upgrade to the latest release later:

```bash
rephrase upgrade
rephrase upgrade --check
```

### Build from source

```bash
bun install
bun run build
./dist/rephrase setup
```

Then activate in Rex:

```bash
rex config check && rex config reload
```

Default keybind in Rex: **`Option + Space`** (`alt+space`).
For **Herdr.app** (`herdr-app` + `hc`), see [`herdr-app/README.md`](./herdr-app/README.md) for the native keybind + paste-caching mod integration (supporting `Cmd + Shift + I` rewrite and lossless collapsed paste/image hydration). A manifest is also provided in [`herdr-plugin.toml`](./herdr-plugin.toml).
For double-tap Option (`⌥⌥`) on macOS via Karabiner-Elements or Hammerspoon, trigger:

```bash
rephrase run
```

Logs are written to `/tmp/rephrase.log`.

## CLI Commands

```bash
rephrase                     # runs interactive setup wizard in a TTY
rephrase setup               # runs interactive setup wizard
rephrase install             # registers plugin in ~/.config/rex/init.lua
rephrase upgrade [--check]   # checks for and installs the latest release
rephrase version             # prints current version (--version / -v)
rephrase run                 # detect, improve, and replace draft in place (Rex or Herdr)
rephrase run --host herdr    # force Herdr host (also supports --host rex)
rephrase tap --window-ms 400 # double-tap gate that triggers 'run'
rephrase inspect             # inspects focused Rex pane & extracts draft
rephrase improve --mode plan # extracts and rewrites draft prompt
rephrase rewrite             # rewrites draft or JSON from stdin
rephrase inject --text "..." # safely replaces prompt in focused Rex pane
rephrase paste-record        # records current clipboard text/image for a terminal pane
rephrase adapters            # lists supported adapters
rephrase modes [init]        # lists modes or seeds ~/.config/rephrase/modes/*.md
rephrase config [init]       # shows resolved config or writes defaults
```

## Custom Modes

Mode system prompts live in `~/.config/rephrase/modes/<mode>.md` (next to `config.json`). Run `rephrase setup` or `rephrase modes init` to seed the built-in files (`balanced.md`, `concise.md`, `thorough.md`, `debug.md`, `plan.md`), then edit them or add your own (e.g. `review.md` and run `rephrase run --mode review`). You can use `{{agent}}` inside a mode file to reference the detected coding agent.

## Releases

Push a version tag matching `package.json` (e.g. `v0.1.0`) to trigger `.github/workflows/release.yml`, which builds `darwin-arm64`, `darwin-x64`, `linux-arm64`, and `linux-x64` binaries with `checksums.txt` and publishes a GitHub Release.

## Build & Test

```bash
bun test
bun run typecheck
bun run build
```
