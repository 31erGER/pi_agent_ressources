// InfVR stored-credential self-heal — pure module, unit-tested by
// projects/infvr/infvr-credential.test.mjs. The pi-specific read/write of
// ~/.pi/agent/auth.json lives in extensions/infvr.ts.
//
// Why: pi marks a provider "configured" synchronously at registration only
// when a stored credential already exists (ModelRuntime.markProvisionallyConfigured).
// LM Studio has one from /login, so its models restore reliably; InfVR never
// had one, so hasConfiguredAuth("infvr") stayed false until an async
// availability refresh landed and findInitialModel rejected the saved/session
// model, falling back to the first available model. Storing the dummy key the
// /login flow would store makes every later startup synchronous, like LM Studio.
import { INFVR_API_KEY } from "./infvr-auth.ts";

export interface InfvrCredentialOptions {
  /** Optional access key from settings.json (`infvr.apiKey`); blank means "unset". */
  configuredKey?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Return an auth.json document that carries a usable InfVR API-key credential,
 * preserving every other provider's entry. A non-blank stored key is never
 * touched (explicit /login wins); an absent/blank api_key entry is filled with
 * the settings.json access key, or the dummy when there is none. Non-api_key
 * credentials (e.g. oauth) are left alone. The input is not mutated.
 */
export function ensureInfvrCredential(
  existing: unknown,
  options: InfvrCredentialOptions = {},
): { auth: Record<string, unknown>; changed: boolean } {
  const base: Record<string, unknown> = isPlainObject(existing) ? { ...existing } : {};
  const entry = base.infvr;

  if (isPlainObject(entry) && entry.type === "api_key") {
    const key = typeof entry.key === "string" ? entry.key.trim() : "";
    if (key !== "") return { auth: base, changed: false };
    // Blank/missing key: fall through and repair it below.
  } else if (entry !== undefined) {
    // A credential of another kind (oauth, malformed): never clobber it.
    return { auth: base, changed: false };
  }

  const configured = options.configuredKey?.trim();
  const key = configured ? (options.configuredKey as string) : INFVR_API_KEY;
  return { auth: { ...base, infvr: { type: "api_key", key } }, changed: true };
}