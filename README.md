# local-start-page

A lightweight personal start page that runs locally. Organize links into draggable, resizable groups
with a custom background and per-group colors, and jump to any link from the keyboard.

## Features

- **Search** — press `/` (or just start typing), filter links by name, URL or group; `↑`/`↓` to pick, `Enter` to open
  (`Cmd/Ctrl+Enter` — new tab); with no match `Enter` searches the web
- **Clock** — current time and date in your browser's locale above the search; in Settings the time, the date and
  the search bar can each be turned off, and the clock can be scaled from 50% to 200%
- **Link groups** — masonry layout on a 12-column grid: a group sits right under the groups above it in its columns
  and moves down automatically when they grow; draggable, resizable in width, collapsible,
  with custom background color per group
- **Links** — site icons, emoji or custom icon URL; drag links to reorder them or move between groups;
  each group can show links as a list or as tiles with large icons
- **Private favicons** — icons are fetched by the local server directly from the sites in your config and cached on disk
  (`favicons/` next to the config); nothing is sent to third-party favicon services
- **Background** — theme default (follows the system light/dark setting), solid color, any CSS value, or uploaded image;
  groups get a frosted-glass look over images
- **Undo** — deleting a group or link shows a toast with an Undo button
- **Safe with several tabs** — a tab picks up changes made elsewhere when you return to it; a save based on
  an outdated version is rejected instead of silently overwriting newer changes
- **Responsive** — on narrow screens groups stack in a simple column layout
- **Service mode** — install as a system service (launchd / systemd / Task Scheduler); re-running `--install` updates the binary and restarts the service automatically

## Quick start

```bash
go build -o start-page .
./start-page
# open http://localhost:1221
```

## Command-line flags

| Flag | Default | Description |
|------|---------|-------------|
| `--config` | `./config.toml` | Path to config file |
| `--port` | `1221` | Port (overrides config; value is saved to config) |
| `--listen` | `127.0.0.1` | Interface to listen on. Use `0.0.0.0` to expose the page to your network (no auth!) |
| `--daemon` | — | Run server in the background (PID → `/tmp/local-start-page.pid`) |
| `--stop` | — | Stop background daemon |
| `--status` | — | Show daemon status |
| `--install` | — | Install as system service (or update existing installation) |
| `--uninstall` | — | Remove system service |

## Install as a service

The `--install` command copies the binary to a user-level location and registers it with the native service manager. No root or administrator privileges required.

```bash
./start-page --install              # fresh install or update existing
./start-page --install --port 8080  # install/update with a specific port
./start-page --uninstall            # remove the service
```

**Update behaviour:** if a previous installation is detected, `--install` stops the running service, replaces the binary, and restarts the service automatically. The installed config is never overwritten during an update.

**Config import:** on the first install, if `./config.toml` exists in the current directory (and `--config` is not given), it is copied to the install location together with the `background.*` image. The port is stored in the installed config (`--port` updates it); the service reads it from there.

### macOS — launchd LaunchAgent

| Path | Value |
|------|-------|
| Binary | `~/.local/bin/local-start-page` |
| Config | `~/Library/Application Support/local-start-page/config.toml` |
| Logs | `~/Library/Logs/local-start-page/server.log` |
| Service file | `~/Library/LaunchAgents/com.local-start-page.plist` |

Starts on login, restarts automatically if it crashes (`KeepAlive`).

```bash
# View logs
tail -f ~/Library/Logs/local-start-page/server.log
```

### Linux — systemd user service

| Path | Value |
|------|-------|
| Binary | `~/.local/bin/local-start-page` |
| Config | `~/.config/local-start-page/config.toml` |
| Logs | `~/.config/local-start-page/server.log` |
| Service file | `~/.config/systemd/user/local-start-page.service` |

```bash
# View logs
tail -f ~/.config/local-start-page/server.log

# Enable autostart on headless servers (no graphical login)
loginctl enable-linger $USER
```

### Windows — Task Scheduler

| Path | Value |
|------|-------|
| Binary | `%LOCALAPPDATA%\local-start-page\local-start-page.exe` |
| Config | `%APPDATA%\local-start-page\config.toml` |
| Logs | `%APPDATA%\local-start-page\server.log` |
| Task name | `local-start-page` |

Starts on login. No administrator rights required.

```cmd
REM View logs
type %APPDATA%\local-start-page\server.log
```

## Background daemon (without install)

If you prefer not to install as a service, you can run the server detached from the terminal:

```bash
./start-page --daemon           # start in background
./start-page --status           # check if running
./start-page --stop             # stop
tail -f /tmp/local-start-page.log
```

## Configuration

`config.toml` is created automatically on first run.

```toml
version = 2                                     # config format version (managed automatically)
background = "url(/background-default.png)"     # built-in image; "#0f0f1a" or empty — theme color
search_url = "https://www.google.com/search?q=%s" # web search for queries without matches
hide_time = false                               # hide the clock
hide_date = false                               # hide the date
clock_size = 0                                  # clock scale in percent, 50..200 (0 — default 100%)
hide_search = false                             # hide the search bar (also disables "/" and type-to-search)
port = 1221

[[group]]
name = "Dev"
color = ""          # optional CSS color, e.g. "#1a2a1a"
collapsed = false   # collapse group to header-only
view = ""           # "" / "list" — list, "tiles" — icon tiles
x = 0               # first column (0..11)
w = 3               # width in columns
y = 0               # stacking order: groups are laid out by y, then x (managed automatically)

  [[group.link]]
  name = "GitHub"
  url  = "https://github.com"
  icon = ""         # emoji, https://… URL, or empty (auto favicon)
```

## Edit mode

Click **Edit** in the bottom-right toolbar to enter edit mode. Available actions:

| Action | How |
|--------|-----|
| Move group | Drag the group header to any column; drop it above, between or below other groups |
| Resize horizontally | Drag the right edge handle |
| Collapse / expand | Click the chevron or anywhere on the header |
| Edit group (name, color, list/tiles view) | Click the pencil icon in the group header |
| Delete group | Click the trash icon in the group header (Undo in the toast) |
| Add link | Click **Add link** inside a group |
| Edit link | Click the pencil icon next to a link |
| Reorder / move links | Drag a link within its group or into another group |
| Delete link | Click the trash icon next to a link (Undo in the toast) |
| Add group | Click **+ Group** in the toolbar |
| Background, web search, clock, search bar | Click **Settings** in the toolbar |
| Leave edit mode | Click **Done** or press `Esc` |

Keyboard (edit mode, `Tab` to a group header or a link):

| Keys | On a link | On a group header |
|------|-----------|-------------------|
| `Alt+↑` / `Alt+↓` | Move up/down (into the neighbouring group at the edge) | Move above/below the neighbouring group |
| `Alt+←` / `Alt+→` | Same as up/down (handy for tiles) | Move one column left/right |
| `Alt+Shift+←` / `Alt+Shift+→` | — | Make narrower/wider |
| `Enter` | Edit link | Edit group |
| `Delete` / `Backspace` | Delete link | Delete group |

Moving and resizing groups is available on wide screens only.

## Building

```bash
go build -o start-page .        # current platform
GOOS=linux  go build -o start-page-linux .
GOOS=darwin go build -o start-page-darwin .
GOOS=windows go build -o start-page.exe .
```

## Testing

```bash
go test -race ./...   # unit tests
e2e/run.sh            # end-to-end test in headless Chrome (needs Node.js), see e2e/README.md
```
