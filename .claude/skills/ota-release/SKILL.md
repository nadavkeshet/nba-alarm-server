---
name: ota-release
description: Ship the Android app's JavaScript to users as an EAS over-the-air update (OTA), safely. Use when the user wants mobile changes to reach users without a store build ("send the update", "publish OTA", "eas update"), or asks whether a change can ship as an OTA. Runs a native-compatibility pre-flight, publishes to staging first, then production for Android only, with a rollback ready.
---

# Android OTA release

An OTA replaces the JavaScript inside the app users already installed. If
that JavaScript expects native code the installed binary doesn't have, the
app crashes at launch. That includes the headless handler that rings alarms
when the app is killed. So the question is never "does it build?" but "does
it match the binary in users' hands?".

## Facts about this project

- **Shared channels:** the EAS project's `production` and `staging` channels also carry **iOS** updates. Every publish and republish must pass `-p android`. In July an update went to both platforms, and `update:republish` defaults to `all`.
- **Runtime version:** `appVersion` policy. An update reaches only binaries whose `expo.version` matches (now `2.0.0`).
- **Store binary:** check its native fingerprint against the local one. The build may have been made from a dirty tree, so its `gitCommitHash` is approximate.
- **Old builds expire:** EAS deletes old build artifacts. Don't plan on downloading a months-old APK to test against.
- **No local native project during builds:** a local `mobile/android` folder changes the fingerprint, and EAS uploads it (525 MB once). Keep it outside the repo.
- **Emulator:** use `adb install -r` only. Uninstalling registers a new test push token in the production DB. The emulator's local build is signed differently from EAS builds.
- **Pushing is not shipping:** merging to `master` ships the **server** (Railway). Mobile code reaches users only through this skill.

## Steps

### 1. Pre-flight (read-only)
```bash
node .claude/skills/ota-release/scripts/ota-check.mjs
```
Exit 1 means a blocker. Resolve it, don't argue with it.

| Check | FAIL / WARN means |
|---|---|
| uncommitted changes in `mobile/` | The update would ship code no one reviewed. |
| HEAD is not `origin/master` | Publish from merged master. |
| local `mobile/android` exists | Move it out. |
| runtime version mismatch | The update reaches nobody (or the wrong binary). Needs a store build. |
| fingerprint differs | Run `npx eas-cli fingerprint:compare --build-id <store id>` and explain **every** source. Known harmless here: line endings or local state of plugin files, `node_modules/*/android/{.cxx,build}` artifacts, `package.json` scripts. |
| native package changed | Not OTA-able. Plan a store build. |
| native config changed | Read the diff. Version bumps are fine; a plugin, permission or manifest change is not OTA-able. |
| alarm path changed | Allowed, but a real-phone test is required first: an alarm with the phone locked **and** with the app swiped away. |

Also check **new native imports**: a package that was installed but never
imported before (e.g. `expo-system-ui`). It is OK only if it was already in
the store build's `package.json`, because autolinking compiled it in.

```bash
git grep -h -o -E "from ['\"](expo-[a-z-]+|react-native-[a-z-]+|@[a-z-]+/[a-z-]+)['\"]" <store-commit> -- mobile | sort -u   # vs HEAD
```

### 2. Staging (needs the user's OK)
```bash
cd mobile && npx eas-cli update --channel staging --platform android --message "<what changed> (master <sha>)" --non-interactive
```
It reaches only internal preview builds. Verify on a preview phone:
1. Open the app and wait a few seconds; it downloads in the background.
2. Swipe the app away and open it again; it now runs the update.
3. Check that it opens, the tabs work, and an alarm rings with the phone locked.

### 3. Production (needs a separate, explicit OK)
```bash
cd mobile && npx eas-cli update --channel production --platform android --message "<same message>" --non-interactive
```
Then tell the user:
- users get the update on their next cold start, and it is applied on the start after that
- the update group id
- the rollback command

### 4. Rollback, if needed
Republish the previous production group, **Android only**:
```bash
npx eas-cli update:republish --group <previous production group id> -p android
```
The pre-flight prints the exact command. If an update crashes at launch,
expo-updates also falls back to the previous update on its own. Don't rely
on that alone.

## Rules
- Never publish to `production` without an explicit OK for that step. Approval for staging is not approval for production.
- Never publish without `--platform android` / `-p android`.
- Never call `Updates.reloadAsync()` to force an update.
- Report what was verified and what wasn't. "Tested on staging on one phone" is not "tested on the store binary".
