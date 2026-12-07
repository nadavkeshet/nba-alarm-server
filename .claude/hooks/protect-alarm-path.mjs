#!/usr/bin/env node
// PreToolUse hook: ask for explicit confirmation before Claude Code changes
// the alarm path.
//
// Why: these files decide whether an alarm rings on a locked phone or one
// where the app was killed. A bug there fails silently: nobody wakes up, and
// nothing in tsc, lint or CI notices. Some of them also change the native
// build, which an OTA update cannot ship. The rule used to live only in
// CLAUDE.md as advice; this hook makes it enforced.
//
// Contract (Claude Code hooks): reads the tool call as JSON on stdin. For a
// protected change it prints a PreToolUse decision of "ask", so the user must
// approve that one call. Otherwise it prints nothing and exits 0. If the
// input can't be parsed it also exits 0 (fail open), so a hook bug never
// blocks unrelated work.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Paths relative to the repo root. Matched case-insensitively, either slash. */
export const PROTECTED = [
  { re: /(^|\/)mobile\/firebaseMessaging\.js$/i, why: 'FCM background/killed-state handler (headless JS)' },
  { re: /(^|\/)mobile\/alarmSoundHandler\.ts$/i, why: 'native alarm audio start/stop' },
  { re: /(^|\/)mobile\/hooks\/use-alarm-startup\.ts$/i, why: 'alarm channel + push token setup at launch' },
  { re: /(^|\/)mobile\/plugins\//i, why: 'Expo config plugin: changes the native build (not OTA-able)' },
  { re: /(^|\/)mobile\/android\//i, why: 'generated native Android project' },
];

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

// Shell commands that can modify a file named in the same command.
// Best effort: it catches the usual edit routes (sed -i, redirects, mv/cp/rm,
// git checkout/restore, PowerShell content cmdlets), not every possible one.
const SHELL_WRITE = [
  /\b(sed|perl)\b[^|;&\n]*\s-i/,
  /\btee\b/,
  /\b(mv|cp|rm|truncate|patch)\b/,
  /\bgit\s+(checkout|restore|apply|rm|mv)\b/,
  /\b(Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|New-Item|Clear-Content)\b/i,
  /\.write(FileSync|File|_text)?\s*\(/,
  /\bopen\([^)]*['"][wa]['"]/,
];

const norm = (p) => String(p).replace(/\\/g, '/');

export function protectedReason(path) {
  const p = norm(path);
  const hit = PROTECTED.find(({ re }) => re.test(p));
  return hit ? hit.why : null;
}

/** Protected paths mentioned anywhere in a shell command. */
function mentionedInCommand(cmd) {
  const tokens = norm(cmd).split(/[\s"'`;|&()<>=,]+/).filter(Boolean);
  const hits = [];
  for (const t of tokens) {
    const why = protectedReason(t);
    if (why) hits.push({ path: t, why });
  }
  return hits;
}

/** Returns null (no opinion) or { path, why } for a call that needs approval. */
export function decide(input) {
  const tool = input?.tool_name;
  const ti = input?.tool_input ?? {};

  if (FILE_TOOLS.has(tool)) {
    const path = ti.file_path ?? ti.notebook_path;
    if (!path) return null;
    const why = protectedReason(path);
    return why ? { path: norm(path), why } : null;
  }

  if (SHELL_TOOLS.has(tool)) {
    const cmd = String(ti.command ?? '');
    const hits = mentionedInCommand(cmd);
    if (hits.length === 0) return null;
    const writes = SHELL_WRITE.some((re) => re.test(cmd)) || />>?\s*\S/.test(cmd.replace(/\d?>&\d|>\s*\/dev\/null|>\s*\$null/g, ''));
    return writes ? hits[0] : null;
  }

  return null;
}

export function output(hit) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason:
        `Alarm path: ${hit.path} (${hit.why}). ` +
        'A mistake here silently stops alarms on locked or killed phones. ' +
        'Approve only if the user asked for this change; afterwards test on a real ' +
        'phone (locked, and app swiped away) and check whether it needs a store build.',
    },
  };
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    process.exit(0);
  }
  const hit = decide(input);
  if (hit) process.stdout.write(JSON.stringify(output(hit)));
  process.exit(0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
