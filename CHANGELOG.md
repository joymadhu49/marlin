# Changelog

## 0.3.3

- Passkeys work. Marlin is now its own passkey device: when a site offers "create a passkey", Marlin stores it and signs in with it from then on, without a prompt, so agents can use passkey logins too. Passkeys are encrypted on disk and the key stays in the macOS Keychain. The new `passkeys` tool lists and deletes them.
- Passkeys kept elsewhere (iCloud Keychain, a phone, Google Password Manager) still cannot be used in Marlin: sign in another way once, then create a passkey for Marlin on that site. `marlin config passkeys system` brings back Chromium's own dialog for security keys and phones.
- The installer disk image has a designed window: Marlin on the left, Applications on the right, and the instruction in between.

## 0.3.2

- Google accounts stay signed in. Marlin handed Chromium a placeholder OAuth client, which switched on Chromium's own Google account sync logic; without real credentials it signed you out of Google sites at the next start, or 12 hours after signing in. Browser sign-in is now off and web sign-in is left alone.
- Agents work in the background: starting Marlin from an agent, opening a tab, switching tabs and taking a screenshot no longer bring the window in front of what you are doing. The window keeps rendering while it is covered. `marlin open`, Marlin.app and `focus: true` still bring it forward.
- New upload_file tool attaches local files to a page without the native file picker, for example a video in YouTube Studio.
- Faster on busy sites: clicks and key presses no longer wait out a fixed 2.5 seconds on pages that poll in the background (mail, dashboards, YouTube Studio), long text is entered about 100 times faster, and scrolling returns as soon as it stops.
- Marlin is macOS only from this release. The Windows packages, their updater and their build pipeline are removed; Windows copies already installed keep running but get no further updates.
- A click that opens a JavaScript alert or confirm returns at once instead of hanging for a minute, and no longer leaves the mouse button stuck for the clicks that follow.

## 0.3.1

- Security update: Marlin now bundles a patched Node.js runtime from the October 21, 2026 Node.js security release (26.12.1 on macOS, 22.23.4 on Windows). It fixes a Brotli decoder memory corruption that could allow remote code execution and TLS hostname verification bypasses.

## 0.3.1-windows.1

- Bundle Node.js 22.23.4 for the October 21, 2026 Node.js security release on x64, ARM64 and x86.

## 0.3.0

- Marlin now runs on Windows as well as macOS, with x64, ARM64 and x86 packages that update inside the browser.
- Steadier agent sessions: the daemon survives malformed requests and startup races, and a cancelled agent run stops cleanly.
- Navigation accepts a bare host and port such as localhost:3000 and keeps browser schemes and IPv6 addresses intact.
- Safer extension installs: store packages are validated before unpacking, and a local extension keeps its source folder when reinstalled.
- Keyboard shortcuts release their modifier keys after an error, and a stale element reference is rejected instead of acting on the wrong element.
- Update problems now show in the sidebar and on the About page with a way to retry.
- The updater follows a custom MARLIN_HOME profile location.

## 0.3.0-windows.3

- Add Windows ARM64 and x86 distributions alongside x64.
- Select and validate the update package for the running architecture.
- Validate the native ARM64 package and x86 runtime under WoW64 in addition to x64.

## 0.3.0-windows.2

- Windows checks for new releases inside Marlin and installs them through the About page or sidebar, with download progress and restart.
- Verify release package checksums before staging; preserve external browser data and roll back a failed installation replacement.
- Serialize updater requests and keep macOS Sparkle updates on their existing release feed.
- Document Android port requirements and distribution constraints.

## 0.3.0-windows.1

- First Windows x64 portable preview with bundled Node and Chromium, per-user installation, MCP configuration generation and manual updates.
- Windows DPAPI CurrentUser protects stored secrets; macOS continues to use Keychain.
- Native Windows package smoke checks and a Linux/macOS/Windows regression matrix.
- Windows-aware password selection shortcuts and extension source paths.
- Reject malformed HTTP and WebSocket upgrade request targets without terminating the daemon.

## 0.2.2

- Updates happen inside the browser: Marlin checks quietly after you open it, the sidebar shows when a new version is out, and the About page shows release notes, an Install and restart button and download progress. Sparkle still downloads, verifies the signature and installs.
- marlin update checks from the terminal and marlin update --install installs, with progress shown in the browser too.

## 0.2.1

- chrome://settings/help now opens Marlin's About page with the Marlin and Chromium versions and a working Check for updates button. Chromium's built in updater had no service behind it and always showed "error code 0".
- Check for updates in the sidebar Settings.

## 0.2.0

- First public release: signed and notarized DMG with automatic updates through Sparkle.
- Lower memory: leaner Chromium flags, Memory Saver for background tabs, wallet tabs are reused instead of piling up.
- New enable_extension tool turns a wallet off when unused (saves 200 to 600 MB and stops wallets competing for window.ethereum).
- Smart signing policy: agents sign logins and plain messages alone; transactions, permits and typed data wait for a human. Tested on MetaMask and Rabby.
- Rabby support: connect alerts, two step Sign then Confirm, cancel menu.
- marlin setup and marlin update commands; one line installer for agents.

## 0.1.0

- Chromium browser for AI agents with MCP, CLI and HTTP access, extension installs from the Chrome Web Store, wallet unlock from the Keychain, and a built in sidebar.
