/**
 * paperclip.ts — read-only poller for Paperclip's pi token usage (helper module,
 * NOT an extension: this directory has no index.ts, pi discovery skips it).
 *
 * Paperclip launches pi with `--no-extensions` and an ephemeral per-run
 * PI_CODING_AGENT_DIR, so those runs never reach the generation-time ledger.
 * Paperclip itself records every run's usage receipts in its own DB and
 * exposes them over its HTTP API (verified 2026-11-24 against the local
 * instance, `local_trusted` mode, no auth from loopback):
 *
 *   GET /api/companies                                → [{ id, name, ... }]
 *   GET /api/companies/:id/agents                     → [{ id, name, adapterType, ... }]
 *   GET /api/companies/:id/costs/by-agent?period=all  → [{ agentId, agentName,
 *                                                          inputTokens, outputTokens, ... }]
 *
 * Semantics (kept comparable to the ledger's usage.input):
 *   - `inputTokens` is exclusive input (cache reads excluded; see paperclip
 *     server/src/services/costs.ts header comment) → maps to `input`.
 *   - `period=all` is the supported all-time range; the default range is the
 *     current UTC month and would silently undercount.
 *   - Rows whose agentId is POSITIVELY a non-pi agent (string adapterType not
 *     starting with "pi") are excluded. Orphan rows (agent deleted) are
 *     COUNTED — otherwise cost events of deleted pi agents vanish.
 *   - If the agents endpoint fails (5xx) we fail OPEN for tokens: count all
 *     rows rather than undercount (documented trade-off, see .pi/PLAN.md).
 *
 * Robustness contract (the whole point of this module):
 *   - fetchPaperclipTotals never throws; every failure is classified into
 *     PaperclipResult.reason: offline (network error or timeout/abort),
 *     auth (401/403), api<status> (other HTTP status), parse (non-JSON or
 *     wrong shape).
 *   - loadPaperclipConfig re-reads the JSON config file on EVERY call, so the
 *     user can move/reconfigure Paperclip by editing the one file
 *     (paperclip.json next to this module, or PI_TOKEN_COUNTER_PAPERCLIP_CONFIG
 *     override) and the next poll self-heals — no pi restart.
 *   - All walks are bounded (≤100 companies, ≤10 000 rows) and every field
 *     read is defensive, so a paperclip API change degrades to `parse`
 *     instead of throwing into pi's event handlers.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export interface PaperclipConfig {
  baseUrl: string;
  pollMs: number;
  timeoutMs: number;
  token: string | null;
  enabled: boolean;
}

export type PaperclipResult =
  | { ok: true; input: number; output: number; companies: number }
  | { ok: false; reason: "offline" | "auth" | "api" | "parse"; status?: number };

export const DEFAULT_CONFIG: PaperclipConfig = {
  baseUrl: "http://127.0.0.1:3100",
  pollMs: 30000,
  timeoutMs: 5000,
  token: null,
  enabled: true,
};

const POLL_MS_MIN = 10_000;
const POLL_MS_MAX = 3_600_000;
const TIMEOUT_MS_MIN = 1_000;
const TIMEOUT_MS_MAX = 30_000;
const MAX_COMPANIES = 100;
const MAX_ROWS = 10_000;

/** Config file path: env override (test seam / user flexibility) or the file next to this module. */
export function configPath(): string {
  const override = process.env.PI_TOKEN_COUNTER_PAPERCLIP_CONFIG;
  if (override && override.length > 0) return override;
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "paperclip.json");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function isValidBaseUrl(v: unknown): v is string {
  if (typeof v !== "string") return false;
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Fresh read + validation. Missing file → defaults (not an error).
 * Non-JSON or non-object file → { config: null, invalid: true } (the caller
 * surfaces `paperclip:config` in the footer). A bad value for ONE field falls
 * back to that field's default, never invalidates the whole file.
 */
export function loadPaperclipConfig(): { config: PaperclipConfig | null; invalid: boolean } {
  let raw: string;
  try {
    raw = fs.readFileSync(configPath(), "utf8");
  } catch {
    return { config: { ...DEFAULT_CONFIG }, invalid: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { config: null, invalid: true };
  }
  if (!isRecord(parsed)) return { config: null, invalid: true };

  const config: PaperclipConfig = {
    baseUrl: isValidBaseUrl(parsed.baseUrl) ? parsed.baseUrl : DEFAULT_CONFIG.baseUrl,
    pollMs: typeof parsed.pollMs === "number" && Number.isFinite(parsed.pollMs)
      ? clamp(parsed.pollMs, POLL_MS_MIN, POLL_MS_MAX)
      : DEFAULT_CONFIG.pollMs,
    timeoutMs: typeof parsed.timeoutMs === "number" && Number.isFinite(parsed.timeoutMs)
      ? clamp(parsed.timeoutMs, TIMEOUT_MS_MIN, TIMEOUT_MS_MAX)
      : DEFAULT_CONFIG.timeoutMs,
    token: typeof parsed.token === "string" && parsed.token.length > 0 ? parsed.token : null,
    enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : DEFAULT_CONFIG.enabled,
  };
  return { config, invalid: false };
}

type FetchFailure = { kind: "offline" | "auth" | "api" | "parse"; status?: number };
type JsonOk = { ok: true; data: unknown };
type JsonErr = { ok: false; err: FetchFailure };

/** One GET with per-request timeout; never throws — classifies every failure. */
async function getJson(cfg: PaperclipConfig, url: string): Promise<JsonOk | JsonErr> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  try {
    const res = await fetch(url, {
      headers: cfg.token ? { authorization: `Bearer ${cfg.token}` } : undefined,
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) return { ok: false, err: { kind: "auth" } };
    if (!res.ok) return { ok: false, err: { kind: "api", status: res.status } };
    const text = await res.text();
    try {
      return { ok: true, data: JSON.parse(text) };
    } catch {
      return { ok: false, err: { kind: "parse" } };
    }
  } catch {
    // abort (timeout) or network error (connection refused, DNS, reset, body read)
    return { ok: false, err: { kind: "offline" } };
  } finally {
    clearTimeout(timer);
  }
}

/** adapterType → pi adapter iff it is a string starting with "pi" (e.g. "pi_local"). */
function isPiAdapterType(v: unknown): boolean {
  return typeof v === "string" && v.length > 0 && v.toLowerCase().startsWith("pi");
}

function resultFrom(failure: FetchFailure): PaperclipResult {
  return failure.kind === "api"
    ? { ok: false, reason: "api", status: failure.status }
    : { ok: false, reason: failure.kind };
}

/**
 * All-time pi token totals across all companies. Never throws.
 * See the module header for the semantics/robustness contract.
 */
export async function fetchPaperclipTotals(cfg: PaperclipConfig): Promise<PaperclipResult> {
  const base = cfg.baseUrl.replace(/\/+$/, "");

  const compRes = await getJson(cfg, `${base}/api/companies`);
  if (!compRes.ok) return resultFrom(compRes.err);
  if (!Array.isArray(compRes.data)) return { ok: false, reason: "parse" };
  const companies = (compRes.data as unknown[])
    .filter(isRecord)
    .filter((c) => typeof c.id === "string")
    .slice(0, MAX_COMPANIES);

  let input = 0;
  let output = 0;

  for (const company of companies) {
    // 1) agents → set of positively non-pi agentIds (fail open on endpoint error)
    const nonPi = new Set<string>();
    const agentsRes = await getJson(
      cfg,
      `${base}/api/companies/${encodeURIComponent(company.id as string)}/agents`,
    );
    if (agentsRes.ok) {
      if (!Array.isArray(agentsRes.data)) return { ok: false, reason: "parse" };
      for (const agent of agentsRes.data as unknown[]) {
        if (!isRecord(agent) || typeof agent.id !== "string") continue;
        if (!isPiAdapterType(agent.adapterType)) nonPi.add(agent.id);
      }
    }

    // 2) costs (all-time)
    const costsRes = await getJson(
      cfg,
      `${base}/api/companies/${encodeURIComponent(company.id as string)}/costs/by-agent?period=all`,
    );
    if (!costsRes.ok) return resultFrom(costsRes.err);
    if (!Array.isArray(costsRes.data)) return { ok: false, reason: "parse" };
    const rows = (costsRes.data as unknown[]).slice(0, MAX_ROWS);

    let counted = 0;
    for (const row of rows) {
      if (!isRecord(row)) continue;
      const i = row.inputTokens;
      const o = row.outputTokens;
      if (typeof i !== "number" || !Number.isFinite(i)) continue;
      if (typeof o !== "number" || !Number.isFinite(o)) continue;
      if (typeof row.agentId === "string" && nonPi.has(row.agentId)) continue;
      input += i;
      output += o;
      counted += 1;
    }
    // Rows present but none usable → the API shape changed under us.
    if (rows.length > 0 && counted === 0) return { ok: false, reason: "parse" };
  }

  return { ok: true, input, output, companies: companies.length };
}
