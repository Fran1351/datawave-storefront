---
name: xtool
description: Build, sign, install and launch iOS apps with the xtool CLI (an Xcode replacement based on SwiftPM) on Linux, Windows/WSL or macOS. Use when the user mentions xtool or xtool.yml, wants to develop or deploy an iOS app without Xcode or without a Mac, or needs help with xtool setup, signing, devices, entitlements, icons or app extensions such as widgets.
---

# xtool

Unofficial skill, written from the docs and source of https://github.com/xtool-org/xtool
(commit 82895e2, December 2026). `references/` holds copies of the upstream docs (MIT, see `LICENSE.md`).
If a command behaves differently, trust `xtool help <subcommand>`.

## Before running anything

1. Check the tools: `xtool --help`, `swift --version`, `swift sdk list` (should list `darwin` on Linux).
2. If something is missing, read `references/installation-linux.md` (also covers WSL) or `references/installation-macos.md`.
3. These steps need the user:
   - Downloading `Xcode.xip` (Linux/WSL), which requires an Apple ID login in a browser.
   - `xtool setup` / `xtool auth login`, which ask for Apple credentials and 2FA. Have the user run them in
     their own terminal. Never ask for the password in chat or pass it with `--password`.
   - Connecting the iPhone, tapping **Trust**, and enabling Developer Mode.
4. Installing on a device needs access to that device. A cloud container has no USB connection to it, so there
   you can edit code and, if the toolchain and SDK are installed, build, but not deploy.

## Commands

| Task | Command |
|---|---|
| First-time setup (login + SDK) | `xtool setup` |
| Login state | `xtool auth status` (also `login`, `logout`) |
| SDK | `xtool sdk status`, `xtool sdk install <Xcode.xip>`, `update`, `remove` |
| New project | `xtool new <Name>` (`--skip-setup` skips login and SDK checks) |
| Build, sign, install on device | `xtool dev` (same as `xtool dev run`) |
| Build only | `xtool dev build` (`-c release`, `--sign`, `--ipa`) |
| Simulator (macOS only) | `xtool dev run --simulator` (installs to the booted simulator) |
| Generate an Xcode project | `xtool dev generate-xcode-project` |
| Devices | `xtool devices` |
| Existing app | `xtool install <path.ipa>`, `xtool launch <bundleID>`, `xtool uninstall <bundleID>` |
| Apple Developer Services | `xtool ds teams\|devices\|identifiers\|profiles\|certificates list` |

- Run `xtool dev` from the directory that contains `Package.swift`; child directories are not supported.
- Pick a device with `--udid <udid>` when several are connected.
- `xtool dev build` writes the app under `./xtool/`.
- `xtool ds certificates revoke` and `xtool uninstall` are destructive: confirm with the user first.

## Project layout

A project is a SwiftPM package with a library product for the app, plus `xtool.yml`:

```yaml
version: 1                      # required, always 1
bundleID: com.example.Hello     # or orgID: com.example
product: Hello                  # needed once there are several products
infoPath: Info.plist            # only the keys to add or override
entitlementsPath: App.entitlements
iconPath: Resources/AppIcon.png # must be .png, ideally 1024x1024
resources:                      # copied to the root of the .app
  - Resources/GoogleServices-Info.plist
extensions:
  - product: HelloWidget
    infoPath: HelloWidget-Info.plist   # required per extension
```

- Resources, Info.plist, icon, entitlements: `references/app-structure.md`
- Widgets and other extensions: `references/app-extensions.md` (ExtensionKit is not supported yet)

## Common problems

- **Error right after tapping Trust**: run `xtool dev` again.
- **Developer Mode error**: enable it on the iPhone, then run `xtool dev` again.
- **"Untrusted Developer" on launch**: Settings > General > VPN & Device Management > the account > Trust.
- **Stuck on "Waiting for device to be connected"**: check the cable and `usbmuxd`; on WSL check USB passthrough.
- **`AFCClient.Error.muxError` on WSL**: see the note in `references/installation-linux.md`.
- **Bundle ID has an `XTL-...` prefix on the device**: expected, xtool adds it when signing.
- **Entitlement not applied**: some need a paid account or Apple's permission.
- **Unclear error**: rerun with `XTL_DEBUG_ERRORS=1`. More variables in `references/debugging.md`.
