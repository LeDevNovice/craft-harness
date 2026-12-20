// How the unattended runner (run.mjs, ADR-0020) starts each harness headless, and what it reads back
// from the harness's JSON stream: usage, session id, and whether the session ended on a usage limit.
// Never the text of messages: the journal keeps counts, not content.

/** A usage-limit or quota error, in any harness's words. */
const LIMIT = /usage limit|rate.?limit|quota|\b429\b|resource_exhausted|limit reached|too many requests/i;

/** A reading of the plan's usage gauge older than this is ignored (the run falls back on the line cap). */
export const GAUGE_MAX_AGE_MS = 30 * 60 * 1000;

export const ADAPTERS = {
  // Prompts are off inside the sandbox only, where the vendor says to use bypass mode. The project's
  // PreToolUse hook still blocks (exit 2 stops a call before permission rules). Not --bare: it skips
  // the project's hooks and the plan sign-in.
  "claude-code": {
    command: (prompt, { maxTurns }) => [
      "claude",
      "-p",
      prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      "bypassPermissions",
      "--permission-prompts",
      "none",
      ...(maxTurns ? ["--max-turns", String(maxTurns)] : []),
    ],
    parse: parseClaude,
  },
  // The container is the sandbox, as Codex documents for danger-full-access. The project hooks are
  // human-owned and mounted read-only there, so they run without per-machine trust.
  codex: {
    command: (prompt) => [
      "codex",
      "exec",
      "--json",
      "--sandbox",
      "danger-full-access",
      "--skip-git-repo-check",
      "--dangerously-bypass-hook-trust",
      prompt,
    ],
    parse: parseCodex,
  },
  // --skip-trust: without it Gemini falls back to the default approval mode in an untrusted folder,
  // and nobody is there to approve.
  "gemini-cli": {
    command: (prompt) => [
      "gemini",
      "-p",
      prompt,
      "--approval-mode",
      "yolo",
      "--output-format",
      "stream-json",
      "--skip-trust",
    ],
    parse: parseGemini,
  },
};

function empty() {
  return {
    sessionId: null,
    model: null,
    turns: null,
    durationMs: null,
    tokens: null,
    costUsdEstimate: null,
    gauge: null,
    limited: false,
    turnLimit: false,
    error: null,
    result: false,
  };
}

function* events(text) {
  for (const line of text.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    try {
      yield JSON.parse(line);
    } catch {
      // A partial or foreign line: skip it.
    }
  }
}

/** Claude Code `--output-format stream-json --verbose`. */
export function parseClaude(text, now = Date.now()) {
  const out = empty();
  let assistantError = null;
  for (const e of events(text)) {
    if (e.type === "system" && e.subtype === "init") {
      out.sessionId = e.session_id ?? out.sessionId;
      out.model = e.model ?? out.model;
    } else if (e.type === "assistant" && e.error) {
      assistantError = String(e.error);
    } else if (e.type === "rate_limit_event") {
      out.gauge = gaugeFrom(e.rate_limit_info, now) ?? out.gauge;
      if (e.rate_limit_info?.status === "rejected") out.limited = true;
    } else if (e.type === "result") {
      out.result = true;
      out.sessionId = e.session_id ?? out.sessionId;
      out.turns = e.num_turns ?? null;
      out.durationMs = e.duration_ms ?? null;
      out.costUsdEstimate = typeof e.total_cost_usd === "number" ? e.total_cost_usd : null;
      const u = e.usage ?? {};
      out.tokens = {
        input: u.input_tokens ?? 0,
        output: u.output_tokens ?? 0,
        cacheRead: u.cache_read_input_tokens ?? 0,
        cacheWrite: u.cache_creation_input_tokens ?? 0,
      };
      if (e.subtype === "error_max_turns") out.turnLimit = true;
      if (e.is_error || (e.subtype && e.subtype !== "success")) {
        // A rate-limit error keeps subtype "success": is_error and the error text say what happened.
        out.error = e.subtype && e.subtype !== "success" ? e.subtype : (assistantError ?? "error");
        const said = `${assistantError ?? ""} ${e.api_error_status ?? ""} ${typeof e.result === "string" ? e.result : ""}`;
        if (assistantError === "rate_limit" || e.api_error_status === 429 || LIMIT.test(said))
          out.limited = true;
      }
    }
  }
  return out;
}

/** The 5-hour and 7-day utilization, from `rate_limit_info.unifiedWindows`; null when absent or malformed. */
export function gaugeFrom(info, now = Date.now()) {
  const windows = info?.unifiedWindows;
  if (!windows || typeof windows !== "object") return null;
  const fraction = (w) =>
    w && typeof w.utilization === "number" && w.utilization >= 0 && w.utilization <= 1 ? w.utilization : null;
  const sevenDay = fraction(windows.seven_day);
  const fiveHour = fraction(windows.five_hour);
  if (sevenDay === null && fiveHour === null) return null;
  const resetsAt = typeof windows.seven_day?.resetsAt === "number" ? windows.seven_day.resetsAt * 1000 : null;
  return { fiveHour, sevenDay, sevenDayResetsAt: resetsAt, at: now };
}

/** Whether a gauge reading may decide anything: recent, and its weekly window not already reset. */
export function gaugeUsable(gauge, now = Date.now()) {
  if (!gauge || gauge.sevenDay === null) return false;
  if (now - gauge.at > GAUGE_MAX_AGE_MS) return false;
  if (gauge.sevenDayResetsAt !== null && gauge.sevenDayResetsAt <= now) return false;
  return true;
}

/** Codex `exec --json` (JSONL events). */
export function parseCodex(text) {
  const out = empty();
  let turns = 0;
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const e of events(text)) {
    if (e.type === "thread.started") out.sessionId = e.thread_id ?? out.sessionId;
    else if (e.type === "turn.completed") {
      turns++;
      out.result = true;
      tokens.input += e.usage?.input_tokens ?? 0;
      tokens.output += e.usage?.output_tokens ?? 0;
      tokens.cacheRead += e.usage?.cached_input_tokens ?? 0;
    } else if (e.type === "turn.failed" || e.type === "error") {
      const message = e.error?.message ?? e.message ?? "error";
      out.error = String(message).slice(0, 200);
      if (LIMIT.test(message)) out.limited = true;
    }
  }
  out.turns = turns || null;
  out.tokens = turns ? tokens : null;
  return out;
}

/** Gemini CLI `--output-format stream-json`. Exit code 53: turn limit. */
export function parseGemini(text) {
  const out = empty();
  for (const e of events(text)) {
    if (e.type === "init") {
      out.sessionId = e.session_id ?? out.sessionId;
      out.model = e.model ?? out.model;
    } else if (e.type === "result") {
      out.result = true;
      const s = e.stats ?? {};
      out.durationMs = s.duration_ms ?? null;
      out.tokens = {
        input: s.input_tokens ?? 0,
        output: s.output_tokens ?? 0,
        cacheRead: s.cached ?? 0,
        cacheWrite: 0,
      };
      if (e.status && e.status !== "success") {
        const message = `${e.error?.type ?? ""} ${e.error?.message ?? ""}`;
        out.error = (e.error?.type ?? e.status).slice(0, 200);
        if (LIMIT.test(message)) out.limited = true;
        if (/TurnLimit/i.test(message)) out.turnLimit = true;
      }
    } else if (e.type === "error" && LIMIT.test(`${e.message ?? ""} ${e.error?.message ?? ""}`)) {
      out.limited = true;
    }
  }
  return out;
}

/** Exit codes that carry meaning on their own. */
export function exitMeaning(harness, code) {
  if (code === 124) return "timeout";
  if (harness === "gemini-cli" && code === 53) return "turn-limit";
  return null;
}
