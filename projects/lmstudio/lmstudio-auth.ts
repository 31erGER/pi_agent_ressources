/**
 * lmstudio-auth.ts — auth for the LM Studio provider extension (extensions/lmstudio.ts).
 *
 * Pure module (pi-ai imports are type-only, erased at runtime). Unit-tested by
 * projects/lmstudio/lmstudio-auth.test.mjs:
 *   node /home/julian/.pi/agent/projects/lmstudio/lmstudio-auth.test.mjs
 *
 * Why this exists (bug, 2026-12-18): pi's legacy registerProvider() synthesizes a
 * default API-key login that stores whatever the user types — including an empty
 * string — into ~/.pi/agent/auth.json without validation. A stored credential
 * OWNS the provider and shadows the extension's dummy literal key, so an empty
 * stored key made auth resolution fail silently: models vanished from /model and
 * /login showed the red "stored key did not resolve" marker. LM Studio is a local
 * server that ignores the Authorization header; it needs no login at all.
 *
 * This custom ApiKeyAuth makes every state resolvable:
 *  - no stored credential        -> LM_STUDIO_API_KEY ("lm-studio")
 *  - stored non-empty key        -> the stored key verbatim (user choice wins)
 *  - stored empty/blank key      -> LM_STUDIO_API_KEY (self-heal; provider can
 *                                   never become "unconfigured" again)
 *  - login() never prompts; it stores the dummy key, so /login lmstudio cannot
 *    break the provider even if the user submits an empty input.
 */
import type { ApiKeyAuth, ApiKeyCredential, AuthCheck, AuthResult } from "@earendil-works/pi-ai";

/** Dummy key pi sends as `Authorization: Bearer <key>`; LM Studio ignores it. */
export const LM_STUDIO_API_KEY = "lm-studio";

/** Stored key wins when non-blank; otherwise fall back to the dummy key. */
function effectiveKey(credential?: ApiKeyCredential): { key: string; stored: boolean } {
  const key = credential?.key?.trim();
  return key && credential ? { key: credential.key, stored: true } : { key: LM_STUDIO_API_KEY, stored: false };
}

export function createLmStudioApiKeyAuth(): ApiKeyAuth {
  return {
    name: "LM Studio (local server, no API key needed)",
    // No prompt: storing the dummy key is always safe, so /login cannot fail.
    login: async (): Promise<ApiKeyCredential> => ({ type: "api_key", key: LM_STUDIO_API_KEY }),
    check: async ({ credential }): Promise<AuthCheck> => ({
      type: "api_key",
      source: effectiveKey(credential).stored ? "stored credential" : "configured API key",
    }),
    resolve: async ({ credential }): Promise<AuthResult> => {
      const { key, stored } = effectiveKey(credential);
      return { auth: { apiKey: key }, source: stored ? "stored credential" : "configured API key" };
    },
  };
}