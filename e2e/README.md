# End-to-end test

Drives the real app in headless Chrome: layout, search, drag and drop, keyboard editing, dialogs,
background upload, two-tab conflicts, light theme and the compact layout.

Requirements: Go, Node.js 18+, Google Chrome (`puppeteer-core` uses the installed browser, nothing is downloaded).

```bash
e2e/run.sh                          # installs deps on first run, builds, starts a server on :1299, runs the test
E2E_PORT=1300 e2e/run.sh            # another port
CHROME_PATH=/usr/bin/chromium e2e/run.sh
```

The server uses a temporary copy of `config.template.toml`, so your own config is never touched.
Screenshots of every major state are written to `e2e/screenshots/`.
Favicon checks don't need internet access: unreachable sites fall back to letter icons.
