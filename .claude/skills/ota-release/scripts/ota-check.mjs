#!/usr/bin/env node
// Pre-flight for an Android OTA update (EAS Update) of the Clutch Alarm app.
// Read-only: lists builds/updates and diffs git; never publishes anything.
//
// Usage (from the repo root or mobile/):  node .claude/skills/ota-release/scripts/ota-check.mjs
// Exit code: 0 = no blocker found, 1 = at least one FAIL.
//
// Why each check exists is in ../SKILL.md. Needs: git, an EAS login (npx eas-cli).

import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = execSync('git rev-parse --show-toplevel').toString().trim();
const MOBILE = join(ROOT, 'mobile');
const ALARM_PATH = ['mobile/firebaseMessaging.js', 'mobile/alarmSoundHandler.ts', 'mobile/hooks/use-alarm-startup.ts'];
const NATIVE_CONFIG = ['mobile/app.json', 'mobile/eas.json', 'mobile/plugins', 'mobile/google-services.json'];

let failed = 0;
const say = (status, title, detail = '') => {
  if (status === 'FAIL') failed++;
  console.log(`${status.padEnd(4)}  ${title}${detail ? `\n      ${detail.replace(/\n/g, '\n      ')}` : ''}`);
};
const sh = (cmd, cwd = ROOT) => execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }).toString();
const eas = (args) => JSON.parse(sh(`npx --yes eas-cli ${args} --json --non-interactive`, MOBILE));
const gitShowJson = (ref, path) => JSON.parse(sh(`git show ${ref}:${path}`));

// 1. Working tree: what gets published is the files on disk, not a commit.
const dirty = sh('git status --porcelain -- mobile').trim();
say(dirty ? 'FAIL' : 'OK', 'mobile/ has no uncommitted changes', dirty);
const head = sh('git rev-parse --short HEAD').trim();
let onMaster = false;
try { onMaster = sh('git rev-parse --short origin/master').trim() === head; } catch { /* no remote */ }
say(onMaster ? 'OK' : 'WARN', `HEAD ${head} ${onMaster ? 'is' : 'is NOT'} origin/master`,
  onMaster ? '' : 'Publish from merged master so the update matches what is reviewed and deployed.');
const localAndroid = existsSync(join(MOBILE, 'android'));
say(localAndroid ? 'FAIL' : 'OK', 'no local mobile/android folder', localAndroid &&
  'A local native project changes the fingerprint and gets uploaded by EAS (it once made a 525 MB archive). Move it out of the repo.');

// 2. The store build users actually run.
const builds = eas('build:list --platform android --limit 30');
const store = builds.find((b) => b.distribution === 'STORE' && b.status === 'FINISHED');
if (!store) {
  say('FAIL', 'found the latest finished Android store build');
  process.exit(1);
}
const storeFp = store.fingerprintHash ?? store.fingerprint?.hash;
const storeCommit = store.gitCommitHash;
say('OK', `store build ${store.id.slice(0, 8)}: ${store.appVersion} (${store.appBuildVersion}), runtime ${store.runtimeVersion}, commit ${storeCommit?.slice(0, 7)}, fingerprint ${storeFp?.slice(0, 8)}`,
  'Note: the build may have been made from a dirty tree, so diffs against its commit are approximate. The fingerprint is the ground truth.');

// 3. Runtime version: an update only reaches binaries with the same runtimeVersion.
const appJson = JSON.parse(readFileSync(join(MOBILE, 'app.json'), 'utf8')).expo;
const policy = appJson.runtimeVersion?.policy ?? appJson.runtimeVersion;
const localRuntime = policy === 'appVersion' ? appJson.version : String(policy);
say(localRuntime === store.runtimeVersion ? 'OK' : 'FAIL', `runtime version ${localRuntime} matches the store build (${store.runtimeVersion})`,
  localRuntime === store.runtimeVersion ? '' : 'The update would reach nobody, or the wrong binary.');

// 4. Native fingerprint.
const localFp = eas('fingerprint:generate -p android').hash;
if (localFp === storeFp) {
  say('OK', `native fingerprint identical (${localFp.slice(0, 8)})`);
} else {
  say('WARN', `native fingerprint differs: store ${storeFp?.slice(0, 8)} vs local ${localFp?.slice(0, 8)}`,
    `Explain every source before publishing:\n  npx eas-cli fingerprint:compare --build-id ${store.id}\n` +
    'Harmless in this repo so far: line endings / local state of plugin files, node_modules build\n' +
    'artifacts (.cxx, build/), package.json scripts. Anything else is a blocker until understood.');
}

// 5. Native dependencies: a changed or added package with native code needs a store build.
if (storeCommit) {
  const before = gitShowJson(storeCommit, 'mobile/package-lock.json').packages ?? {};
  const now = JSON.parse(readFileSync(join(MOBILE, 'package-lock.json'), 'utf8')).packages ?? {};
  const isNative = (key) => {
    const dir = resolve(MOBILE, key);
    return ['android', 'expo-module.config.json', 'react-native.config.js'].some((f) => existsSync(join(dir, f)));
  };
  const changed = Object.keys(now)
    .filter((k) => k.startsWith('node_modules/') && !k.slice(13).includes('node_modules/'))
    .filter((k) => before[k]?.version !== now[k]?.version)
    .filter(isNative)
    .map((k) => `${k.slice(13)}: ${before[k]?.version ?? '(new)'} -> ${now[k].version}`);
  say(changed.length ? 'FAIL' : 'OK', 'no native package added or changed since the store build',
    changed.length ? `${changed.join('\n')}\nThese need a new store build, not an OTA.` : '');

  // 6. Native config: plugins, app.json, eas.json, google-services.json.
  const cfg = sh(`git diff --stat ${storeCommit} HEAD -- ${NATIVE_CONFIG.join(' ')}`).trim();
  say(cfg ? 'WARN' : 'OK', cfg ? 'native config changed since the store build' : 'native config unchanged since the store build',
    cfg ? `${cfg}\nRead the diff. Version bumps are fine; plugin or permission changes need a store build.` : '');

  // 7. Alarm path: allowed in an OTA, but it must be tested on a real phone first.
  const alarm = sh(`git diff --stat ${storeCommit} HEAD -- ${ALARM_PATH.join(' ')}`).trim();
  say(alarm ? 'WARN' : 'OK', alarm ? 'alarm path changed since the store build' : 'alarm path unchanged since the store build',
    alarm ? `${alarm}\nIf more than comments changed: real-phone test (locked, and app swiped away) before production.` : '');
}

// 8. Rollback target: the update users run now.
const prod = eas('update:list --branch production --limit 1').currentPage?.[0];
if (prod) {
  say('OK', `current production update: group ${prod.group} (${prod.platforms}) ${prod.message}`,
    `Rollback (Android only!): npx eas-cli update:republish --group ${prod.group} -p android`);
} else {
  say('WARN', 'no production update yet: rollback means publishing a fix forward');
}

console.log(`\n${failed ? `${failed} blocker(s). Do not publish.` : 'No blockers. Next: staging, then production (see SKILL.md).'}`);
process.exit(failed ? 1 : 0);
