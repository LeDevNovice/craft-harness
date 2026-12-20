// Runs a command with a wall-clock limit, inside the sandbox, for the unattended runner (ADR-0020).
//   node scripts/harness/watchdog.mjs <seconds> -- <command> [args…]
// On the limit: SIGINT, then SIGTERM after a grace period, then SIGKILL; exits 124, as timeout(1) does.
// Otherwise it exits with the command's code. Its output passes through untouched.
import { spawn } from "node:child_process";

const GRACE_MS = 30_000;
const args = process.argv.slice(2);
const separator = args.indexOf("--");
const seconds = Number(args[0]);
if (separator !== 1 || !(seconds > 0) || args.length < 3) {
  console.error("usage: node scripts/harness/watchdog.mjs <seconds> -- <command> [args…]");
  process.exit(2);
}

const child = spawn(args[2], args.slice(3), { stdio: "inherit" });
let timedOut = false;
const timer = setTimeout(() => {
  timedOut = true;
  child.kill("SIGINT");
  setTimeout(() => child.kill("SIGTERM"), GRACE_MS).unref();
  setTimeout(() => child.kill("SIGKILL"), 2 * GRACE_MS).unref();
}, seconds * 1000);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("error", (error) => {
  console.error(`watchdog: ${error.message}`);
  process.exit(127);
});
child.on("exit", (code, signal) => {
  clearTimeout(timer);
  process.exit(timedOut ? 124 : (code ?? (signal ? 128 + 1 : 1)));
});
