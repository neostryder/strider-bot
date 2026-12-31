import { spawn } from "node:child_process";

export class HookError extends Error {}

function hookEnv() {
  const env = { ...process.env };
  delete env.DISCORD_TOKEN;
  return env;
}

/**
 * Run a hook: one JSON object on stdin, one JSON object on stdout.
 * Any failure (spawn error, timeout, nonzero exit, bad JSON) throws HookError so callers can fail closed.
 */
export function runHook(hook, payload, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    const [cmd, ...args] = hook.command;
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: hookEnv(), windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (error) {
      reject(new HookError(`could not start hook: ${error.message}`));
      return;
    }
    let out = "";
    let err = "";
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(reject, new HookError(`hook timed out after ${hook.timeoutSeconds}s`));
    }, hook.timeoutSeconds * 1000);
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.on("error", (error) => finish(reject, new HookError(`could not start hook: ${error.message}`)));
    child.on("close", (code) => {
      if (code !== 0) {
        finish(reject, new HookError(`hook exited ${code}: ${err.trim().slice(-300)}`));
        return;
      }
      try {
        const parsed = JSON.parse(out);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
        finish(resolve, parsed);
      } catch (error) {
        finish(reject, new HookError(`hook printed something other than a JSON object: ${error.message}`));
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}
