/**
 * infvr-auth.ts — auth for the InfVR provider extension (extensions/infvr.ts).
 *
 * Pure module (pi-ai imports are type-only, erased at runtime). Unit-tested by
 * projects/infvr/infvr-auth.test.mjs:
 *   node --test /home/julian/.pi/agent/projects/infvr/infvr-auth.test.mjs
 *
 * Why this exists (bug, 2026-12-18 — same class of bug as the LM Studio fix):
 * pi's default API-key login stores whatever the user types, including an empty
 * string, into ~/.pi/agent/auth.json without validation. A stored credential OWNS
 * the provider and shadows the extension's dummy literal key, so an empty stored
 * key made auth resolution fail silently: every InfVR model vanished from /model.
 * Reproduced: injecting {"infvr":{"type":"api_key","key":""}} took `pi --list-models`
 * from 5 infvr rows to 0. The loopback gateway ignores the Authorization header, so
 * InfVR needs no login at all — it must simply never become "unconfigured".
 *
 * InfVR differs from LM Studio in one respect: the optional access key is stored in
 * pi's settings.json under `infvr.apiKey` (set by hand or by a future /infvr flow),
 * not only in auth.json. Precedence, highest first:
 *   1. stored auth.json key, non-blank  -> wins verbatim (explicit login)
 *   2. settings.json `infvr.apiKey`     -> wins over the dummy
 *   3. blank/absent everywhere          -> INFVR_API_KEY dummy (self-heal)
 *
 * login() never prompts: storing the effective key is always safe, so /login infvr
 * cannot break the provider even if the user submits empty input.
 */
import type { ApiKeyAuth, ApiKeyCredential, AuthCheck, AuthResult } from "@earendil-works/pi-ai";

/** Dummy key pi sends as `Authorization: Bearer <key>`; the loopback gateway ignores it. */
export const INFVR_API_KEY = "infvr";

export interface InfvrAuthConfig {
  /** The optional access key from settings.json (`infvr.apiKey`); blank means "unset". */
  apiKey?: string;
}

interface EffectiveKey {
  key: string;
  source: "stored credential" | "configured API key";
}

/** Stored non-blank key wins; otherwise the settings key; otherwise the dummy. */
function effectiveKey(credential: ApiKeyCredential | undefined, configuredKey: string | undefined): EffectiveKey {
  const stored = credential?.key?.trim();
  if (stored) return { key: credential!.key as string, source: "stored credential" };

  const configured = configuredKey?.trim();
  if (configured) return { key: configuredKey as string, source: "configured API key" };

  return { key: INFVR_API_KEY, source: "configured API key" };
}

export function createInfvrApiKeyAuth(config: InfvrAuthConfig = {}): ApiKeyAuth {
  const configuredKey = config.apiKey;

  return {
    name: "InfVR (local gateway, no API key needed)",
    // No prompt: the effective key is always safe to store, so /login cannot fail.
    login: async (): Promise<ApiKeyCredential> => ({
      type: "api_key",
      key: effectiveKey(undefined, configuredKey).key,
    }),
    check: async ({ credential }): Promise<AuthCheck> => {
      const effective = effectiveKey(credential, configuredKey);
      return { type: "api_key", source: effective.source };
    },
    resolve: async ({ credential }): Promise<AuthResult> => {
      const effective = effectiveKey(credential, configuredKey);
      return { auth: { apiKey: effective.key }, source: effective.source };
    },
  };
}
