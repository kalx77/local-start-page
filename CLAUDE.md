# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

A local start page: a single Go binary (module `github.com/kalx77/local-start-page`, one dependency —
`github.com/BurntSushi/toml`) that serves an embedded vanilla-JS frontend and stores everything in a TOML config.

## Commands

```bash
go build -o start-page .                 # build (web/ is embedded, rebuild after frontend changes)
./start-page --port 1222                 # run with ./config.toml (created on first run)
go vet ./... && go test -race ./...      # lint + unit tests
GOOS=windows go build -o /dev/null .     # check cross-platform build (daemon has OS-specific files)
e2e/run.sh                               # browser end-to-end test (Node + Google Chrome), see e2e/README.md
```

## Architecture

- `main.go` — flags (`--config --port --listen --daemon --stop --status --install --uninstall`), `//go:embed web`.
  Port priority: `--port` > config `port` > 1221; `--port` is written to the config only when it changes.
- `daemon.go` + `daemon_unix.go` / `daemon_windows.go` — background mode, pid/log files; OS specifics behind build tags.
- `install.go` — user-level service (launchd / systemd user / Task Scheduler). Config lives in the install dir;
  the first install imports `./config.toml` and `background.*`. Services get `--config` and `--listen`, never `--port`.
- `config/` — `Config`/`Group`/`Link`, atomic `Save` (temp file + rename), `Validate` (12-column grid).
- `server/` — `NewHandler` wraps the mux in `guard` (rejects cross-origin writes and, on loopback, foreign `Host`).
  Endpoints: `/api/config` (GET/HEAD/POST, `ETag` + `If-Match` → 412 on conflict), `/api/upload/background`, `/bg`, `/api/favicon`
  (fetches icons from the sites themselves, disk cache in `<configDir>/favicons`, only hosts present in the config).
- `web/` — `index.html`, `style.css`, `app.js` (no build step). The client sends the whole config on every change
  (saves are queued). Layout is masonry on 12 columns: `x`/`w` are columns, `y` is the stacking rank
  (groups are placed in `y,x` order under the lowest group in their columns, see `computeLayout`); `h` is unused.

## Conventions

- Tabs for indentation in all files (Go, JS, CSS, HTML); lines up to 130 characters.
- Comments in Russian. Go: doc comments on declarations only, no `//` comments inside function bodies of
  application code (allowed in tests). JS: JSDoc-style `/** */` comments; section separators `// ── … ──` are fine.
- Every behaviour change in `server/` or `config/` gets a unit test; UI changes get a check in `e2e/e2e.js`.
- `--listen` defaults to `127.0.0.1`; keep the CSRF/Host guard in front of every state-changing endpoint.
