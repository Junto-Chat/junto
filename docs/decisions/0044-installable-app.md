# 0044 — Junto installs as an app (PWA)

**Status:** Accepted (2026-11-26, from Sam; planned with Chanice)

## Context
People want to open Junto like an app, not find a browser tab. A native wrapper (Electron) is heavier: signing,
notarising and per-OS releases. The room is already served over HTTPS on its `ts.net` name.

## Decision
1. **Manifest from the API** (`/api/manifest.webmanifest`, behind the usual tailnet identity): standalone
   display, our icons, and the room's name ("Junto · Pendoo"), so each room installs as its own app.
2. **Icons** rendered from the logo mark: 192 and 512 px, a maskable 512 px, and a 180 px Apple touch icon.
3. **A service worker that caches nothing** and handles no requests. It exists only for installability, so an
   installed app never runs stale code; the app, API and WebSocket always come from the server.
4. **"Junto was updated: Reload"** (Chanice's design): `GET /api/build` returns a hash of the served
   `index.html`. Each tab remembers the id it loaded with and checks again whenever its WebSocket (re)opens;
   a different id (a deploy restarted the server with a new UI) shows the banner. Browser tabs get it too.
5. **Unread count on the app icon** (`navigator.setAppBadge`, Chromium and Safari's Add to Dock), the same total
   as the tab title.

Install: Chrome or Edge → "Install Junto" in the address bar; Safari (macOS 14+) → File → Add to Dock.

## Consequences
No offline mode. Firefox can't install it. If we still miss things after using it (helper setup, a tray icon),
the next step is an Electron app, not Tauri (WebKitGTK on Linux is the risk).
