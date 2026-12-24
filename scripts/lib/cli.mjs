/**
 * Small cross-platform command runner for the V-Base launch scripts.
 * Works on Linux, macOS and Windows (Git Bash, PowerShell, cmd).
 */

import { spawnSync } from "node:child_process";

function quoteArg(arg) {
  const s = String(arg);
  if (s === "") return '""';
  if (/^[A-Za-z0-9_./:=@+-]+$/.test(s)) return s;
  return `"${s.replace(/"/g, '\\"')}"`;
}

export function runCommand(cmd, args = [], options = {}) {
  const { cwd = process.cwd(), env = process.env, input, maxBuffer = 32 * 1024 * 1024 } = options;
  if (process.platform === "win32") {
    const line = [cmd, ...args].map(quoteArg).join(" ");
    return spawnSync(line, {
      shell: true,
      cwd,
      env,
      input,
      encoding: "utf8",
      windowsHide: true,
      maxBuffer,
    });
  }
  return spawnSync(cmd, args, {
    cwd,
    env,
    input,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer,
  });
}

export function commandOutput(result) {
  return `${result.stdout || ""}${result.stderr || ""}`.trim();
}

/** Parse JSON from CLI output that may have warning lines before the JSON. */
export function parseJsonOutput(text) {
  const start = String(text || "").indexOf("{");
  const end = String(text || "").lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Locate the Firebase CLI. Tries FIREBASE_CLI, then `firebase` on PATH, then
 * `npx --no-install firebase`. Returns { cmd, prefix } or null.
 */
export function findFirebaseCli(env = process.env) {
  const candidates = [];
  if (env.FIREBASE_CLI) candidates.push({ cmd: env.FIREBASE_CLI, prefix: [] });
  candidates.push({ cmd: "firebase", prefix: [] });
  candidates.push({ cmd: "npx", prefix: ["--no-install", "firebase"] });
  for (const candidate of candidates) {
    const result = runCommand(candidate.cmd, [...candidate.prefix, "--version"], { env });
    if (result.status === 0 && /\d+\.\d+/.test(result.stdout || "")) {
      return { ...candidate, version: (result.stdout || "").trim().split(/\r?\n/).pop() };
    }
  }
  return null;
}

export function runFirebase(firebase, args, options = {}) {
  return runCommand(firebase.cmd, [...firebase.prefix, ...args], options);
}
