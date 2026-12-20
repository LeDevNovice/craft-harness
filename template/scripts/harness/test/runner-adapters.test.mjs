// The runner reads each harness's JSON stream for usage, the session id and a usage limit; never the
// message text (ADR-0020). Fixtures: test/fixtures/README.md.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  ADAPTERS,
  GAUGE_MAX_AGE_MS,
  exitMeaning,
  gaugeFrom,
  gaugeUsable,
  parseClaude,
  parseCodex,
  parseGemini,
} from "../runner-adapters.mjs";

const fixture = (name) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const NOW = Date.parse("2026-12-20T22:00:00Z");

describe("runner adapters", () => {
  it("Claude Code: result, usage, session id and the weekly gauge", () => {
    const s = parseClaude(fixture("claude-done.jsonl"), NOW);
    assert.equal(s.result, true);
    assert.equal(s.sessionId, "5f0c-claude");
    assert.equal(s.model, "claude-opus-5-5");
    assert.equal(s.turns, 143);
    assert.equal(s.durationMs, 812345);
    assert.equal(s.costUsdEstimate, 4.12);
    assert.deepEqual(s.tokens, { input: 1200, output: 3400, cacheRead: 250000, cacheWrite: 9000 });
    assert.deepEqual(s.gauge, { fiveHour: 0.41, sevenDay: 0.58, sevenDayResetsAt: 4102444800000, at: NOW });
    assert.equal(s.limited, false);
    assert.equal(s.error, null);
  });

  it("Claude Code: no unifiedWindows, no gauge, and the run goes on", () => {
    const s = parseClaude(fixture("claude-no-windows.jsonl"), NOW);
    assert.equal(s.gauge, null);
    assert.equal(s.result, true);
    assert.equal(gaugeUsable(s.gauge, NOW), false);
  });

  it("Claude Code: a rate-limit error result is a usage limit, though its subtype says success", () => {
    const s = parseClaude(fixture("claude-rate-limited.jsonl"), NOW);
    assert.equal(s.limited, true);
    assert.equal(s.error, "rate_limit");
  });

  it("Claude Code: the recorded output of a signed-out CLI is an error, not a limit", () => {
    const s = parseClaude(fixture("claude-not-logged-in.recorded.jsonl"), NOW);
    assert.equal(s.result, true);
    assert.equal(s.error, "authentication_failed");
    assert.equal(s.limited, false);
    assert.match(s.sessionId, /^[0-9a-f-]{36}$/);
  });

  it("Claude Code: the turn limit is its own reason", () => {
    const s = parseClaude(fixture("claude-max-turns.jsonl"), NOW);
    assert.equal(s.turnLimit, true);
    assert.equal(s.error, "error_max_turns");
  });

  it("ignores a malformed or stale gauge", () => {
    assert.equal(gaugeFrom({ unifiedWindows: { seven_day: { utilization: 58 } } }, NOW), null);
    assert.equal(gaugeFrom({ unifiedWindows: "?" }, NOW), null);
    const fresh = gaugeFrom(
      { unifiedWindows: { seven_day: { utilization: 0.9, resetsAt: NOW / 1000 + 3600 } } },
      NOW,
    );
    assert.equal(gaugeUsable(fresh, NOW + 60_000), true);
    assert.equal(gaugeUsable(fresh, NOW + GAUGE_MAX_AGE_MS + 1), false, "older than 30 minutes");
    assert.equal(gaugeUsable(fresh, NOW + 3601_000), false, "its window already reset");
  });

  it("Codex: thread id and tokens, a usage limit from turn.failed, nothing from a signed-out CLI", () => {
    const done = parseCodex(fixture("codex-done.jsonl"));
    assert.equal(done.sessionId, "0199-codex");
    assert.equal(done.result, true);
    assert.deepEqual(done.tokens, { input: 24763, output: 122, cacheRead: 24448, cacheWrite: 0 });
    assert.equal(parseCodex(fixture("codex-rate-limited.jsonl")).limited, true);
    const signedOut = parseCodex(fixture("codex-not-logged-in.recorded.txt"));
    assert.equal(signedOut.result, false);
    assert.equal(signedOut.limited, false);
  });

  it("Gemini CLI: stats and session id, a quota error, exit 53 as the turn limit", () => {
    const done = parseGemini(fixture("gemini-done.jsonl"));
    assert.equal(done.sessionId, "g-123");
    assert.equal(done.durationMs, 90000);
    assert.deepEqual(done.tokens, { input: 4000, output: 1000, cacheRead: 2000, cacheWrite: 0 });
    const quota = parseGemini(fixture("gemini-quota.jsonl"));
    assert.equal(quota.limited, true);
    assert.equal(quota.error, "TerminalQuotaError");
    assert.equal(exitMeaning("gemini-cli", 53), "turn-limit");
    assert.equal(exitMeaning("codex", 124), "timeout");
  });

  it("starts each harness headless with its documented flags, the prompt as one argument", () => {
    const claude = ADAPTERS["claude-code"].command("do M1.1", { maxTurns: 300 });
    assert.deepEqual(claude.slice(0, 3), ["claude", "-p", "do M1.1"]);
    for (const flag of [
      "stream-json",
      "--verbose",
      "bypassPermissions",
      "--permission-prompts",
      "none",
      "300",
    ])
      assert.ok(claude.includes(flag), flag);
    assert.ok(!claude.includes("--bare"), "bare mode would skip the project's hooks");
    const codex = ADAPTERS.codex.command("do M1.1");
    assert.deepEqual(codex.slice(0, 3), ["codex", "exec", "--json"]);
    assert.equal(codex.at(-1), "do M1.1");
    const gemini = ADAPTERS["gemini-cli"].command("do M1.1");
    assert.ok(gemini.includes("--skip-trust") && gemini.includes("yolo"));
  });
});
