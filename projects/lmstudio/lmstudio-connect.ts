// LM Studio endpoint-setup logic — pure module, deliberately free of any `pi` imports so it
// stays unit-testable in isolation (see ./lmstudio-connect.test.mjs). The pi-specific wiring
// (command handler, settings.json I/O, provider registration) lives in
// ~/.pi/agent/extensions/lmstudio.ts and imports from here.
//
// Used by the `/lmstudio` command to set up a (prefilled) endpoint, mirroring the
// InfVR extension's setup flow: validate user input, persist to settings.json, re-register.

/** Default LM Studio root URL (chat API then lives at <root>/v1). */
export const DEFAULT_BASE_URL = "http://localhost:1234";

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

/** Hosts that are meaningless without an explicit port (an empty port would mean 80). */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0"]);

/**
 * Lenient cleanup for values read from env/settings at startup: trim, drop trailing
 * slashes, and drop a trailing `/v1` (the provider appends `/v1` to the chat baseUrl
 * itself, so a stored full chat URL must not become `/v1/v1`). Never throws.
 */
export function cleanBaseUrl(input: string): string {
  let out = (input ?? "").trim().replace(/\/+$/, "");
  out = out.replace(/\/v1$/i, "").replace(/\/+$/, "");
  return out;
}

/**
 * Strict normalization of user-entered endpoint input for the `/lmstudio` command.
 * Throws on anything unusable — importantly it REJECTS a bare `http://127.0.0.1:`,
 * because Node would otherwise silently resolve the empty port to 80.
 *
 * Returns the ROOT url (no `/v1`): the native catalog API lives at `<root>/api/v0/models`
 * and the chat base is `<root>/v1`, both derived from the root downstream.
 */
export function normalizeEndpoint(input: string): string {
  const trimmed = (input ?? "").trim();
  if (trimmed === "") throw new Error("Base URL is empty — enter something like http://localhost:1234");

  const withScheme = SCHEME_RE.test(trimmed) ? trimmed : `http://${trimmed}`;

  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`Not a valid URL: "${trimmed}" — expected http://localhost:1234`);
  }

  if (!url.hostname) throw new Error(`Not a valid URL: "${trimmed}" — no host found`);

  // Node parses both "http://127.0.0.1:" and "http://127.0.0.1" to an empty port, which
  // then silently means 80. Local inference always needs an explicit port, so refuse.
  if (url.port === "" && LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error("Missing port — complete the URL, e.g. http://localhost:1234");
  }

  // Rebuild from parts so a trailing /v1 (any case, also behind proxy prefixes)
  // and trailing slashes are stripped exactly.
  let path = url.pathname.replace(/\/+$/, "");
  path = path.replace(/\/v1$/i, "").replace(/\/+$/, "");
  return `${url.protocol}//${url.host}${path === "" ? "" : path}`;
}

/**
 * Resolve the effective LM Studio root URL with precedence:
 *   1. `$LM_STUDIO_BASE_URL` (explicit per-process override; also used by e2e tests)
 *   2. `settings.json` → `lmstudio.baseUrl` (persisted by `/lmstudio`)
 *   3. {@link DEFAULT_BASE_URL}
 * Tolerant of junk in either source; values pass through {@link cleanBaseUrl}.
 */
export function resolveBaseUrl(
  envRaw: string | undefined,
  settings: Record<string, unknown> | null | undefined,
  fallback: string = DEFAULT_BASE_URL,
): string {
  if (typeof envRaw === "string" && envRaw.trim() !== "") return cleanBaseUrl(envRaw);

  const block = isPlainObject(settings?.["lmstudio"]) ? (settings["lmstudio"] as Record<string, unknown>) : null;
  const stored = block?.["baseUrl"];
  if (typeof stored === "string" && stored.trim() !== "") return cleanBaseUrl(stored);

  return cleanBaseUrl(fallback);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Merge a patch into pi's settings without ever dropping keys the extension does not own
 * (settings.json also holds theme, modelThinkingLevels, extensions, ...). Plain objects
 * merge recursively; arrays and scalars replace. The input is not mutated.
 */
export function mergeSettings<T extends Record<string, unknown>>(
  existing: T | null | undefined,
  patch: Record<string, unknown>,
): T & Record<string, unknown> {
  const base: Record<string, unknown> = isPlainObject(existing) ? { ...existing } : {};

  const mergeInto = (target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...target };
    for (const [key, value] of Object.entries(source)) {
      const prev = out[key];
      out[key] = isPlainObject(value) && isPlainObject(prev)
        ? mergeInto(prev, value)
        : value;
    }
    return out;
  };

  return mergeInto(base, patch) as T & Record<string, unknown>;
}