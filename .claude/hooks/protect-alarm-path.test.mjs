// Run: node --test .claude/hooks/protect-alarm-path.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decide } from './protect-alarm-path.mjs';

const edit = (file_path, tool_name = 'Edit') => ({ tool_name, tool_input: { file_path } });
const sh = (command, tool_name = 'Bash') => ({ tool_name, tool_input: { command } });

test('file tools: every protected path asks', () => {
  for (const p of [
    'mobile/firebaseMessaging.js',
    'C:\\Users\\me\\repo\\mobile\\alarmSoundHandler.ts',
    '/home/me/repo/mobile/hooks/use-alarm-startup.ts',
    'mobile/plugins/withAlarmAudioAttributes.js',
    'mobile/android/app/src/main/AndroidManifest.xml',
  ]) {
    for (const tool of ['Edit', 'Write', 'MultiEdit']) {
      assert.ok(decide(edit(p, tool)), `${tool} ${p}`);
    }
  }
});

test('file tools: ordinary files pass', () => {
  for (const p of ['mobile/app/(tabs)/feed.tsx', 'mobile/hooks/use-theme.ts', 'server/main.py', 'mobile/plugins.md']) {
    assert.equal(decide(edit(p)), null, p);
  }
});

test('notebook path is checked too', () => {
  assert.ok(decide({ tool_name: 'NotebookEdit', tool_input: { notebook_path: 'mobile/android/x.ipynb' } }));
});

test('shell: reads of protected files pass', () => {
  for (const c of [
    'cat mobile/firebaseMessaging.js',
    'grep -n onMessage mobile/hooks/use-alarm-startup.ts',
    'git diff master -- mobile/plugins',
    'sed -n 1,40p mobile/alarmSoundHandler.ts',
    'git log --oneline -- mobile/firebaseMessaging.js 2>&1 | head',
    'ls mobile/plugins > /dev/null',
  ]) {
    assert.equal(decide(sh(c)), null, c);
  }
});

test('shell: writes to protected files ask', () => {
  for (const c of [
    "sed -i 's/a/b/' mobile/firebaseMessaging.js",
    'echo x > mobile/alarmSoundHandler.ts',
    'echo x >> mobile/plugins/withSoundFiles.js',
    'rm -rf mobile/android/app',
    'git checkout HEAD~1 -- mobile/hooks/use-alarm-startup.ts',
    'cat new.js | tee mobile/firebaseMessaging.js',
  ]) {
    assert.ok(decide(sh(c)), c);
  }
  assert.ok(decide(sh('Set-Content mobile\\plugins\\withTurnScreenOn.js "x"', 'PowerShell')));
});

test('shell: writes elsewhere pass', () => {
  assert.equal(decide(sh("sed -i 's/a/b/' mobile/app/(tabs)/feed.tsx")), null);
  assert.equal(decide(sh('rm -rf mobile/dist')), null);
});

test('other tools and bad input are ignored', () => {
  assert.equal(decide({ tool_name: 'Read', tool_input: { file_path: 'mobile/firebaseMessaging.js' } }), null);
  assert.equal(decide({}), null);
  assert.equal(decide(null), null);
});

test('end to end: prints an ask decision, exits 0, silent otherwise', () => {
  const script = fileURLToPath(new URL('./protect-alarm-path.mjs', import.meta.url));
  const run = (obj) => execFileSync(process.execPath, [script], { input: typeof obj === 'string' ? obj : JSON.stringify(obj) }).toString();

  const out = JSON.parse(run(edit('mobile/firebaseMessaging.js')));
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(out.hookSpecificOutput.permissionDecision, 'ask');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /firebaseMessaging\.js/);

  assert.equal(run(edit('mobile/app/(tabs)/feed.tsx')), '');
  assert.equal(run('not json'), '');
});
