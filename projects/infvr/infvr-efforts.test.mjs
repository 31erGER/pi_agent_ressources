// Unit tests for the InfVR efforts adapter (pure module, no pi imports).
// The module re-exports the shared LM Studio efforts logic (single source of truth)
// and adds the InfVR-specific file-location override chain:
//   $INFVR_EFFORTS_FILE -> $LM_STUDIO_EFFORTS_FILE -> ~/.pi/agent/efforts.json
// Run: node --test /home/julian/.pi/agent/projects/infvr/infvr-efforts.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  PI_LEVELS,
  DEFAULT_ENTRY,
  loadEfforts,
  ensureModels,
  entryToThinkingLevelMap,
  infvrEffortsFileUrl,
} from "./infvr-efforts.ts";

// Shared source of truth — the infvr module must re-export these, not copy them.
import * as lm from "../lmstudio/lmstudio-efforts.ts";

const AGENT_ROOT_EFFORTS = "/home/julian/.pi/agent/efforts.json";

/** Set/unset env vars for the duration of `fn`, then restore the previous state. */
function withEnv(vars, fn) {
  const saved = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  try {
    return fn();
  } finally {
    for (const key of Object.keys(vars)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test("re-exports the shared LM Studio efforts logic (single source of truth, no drift)", () => {
  assert.equal(PI_LEVELS, lm.PI_LEVELS);
  assert.equal(DEFAULT_ENTRY, lm.DEFAULT_ENTRY);
  assert.equal(loadEfforts, lm.loadEfforts);
  assert.equal(ensureModels, lm.ensureModels);
  assert.equal(entryToThinkingLevelMap, lm.entryToThinkingLevelMap);
});

test("default path is the shared agent-root efforts.json (same file LM Studio uses)", () => {
  withEnv({ INFVR_EFFORTS_FILE: undefined, LM_STUDIO_EFFORTS_FILE: undefined }, () => {
    const fromInfvr = infvrEffortsFileUrl(undefined);
    const fromLmStudio = lm.effortsFileUrl(undefined);
    assert.equal(fromInfvr.pathname, AGENT_ROOT_EFFORTS);
    assert.equal(fromInfvr.pathname, fromLmStudio.pathname);
  });
});

test("default path via the extension URL (../efforts.json next to extensions/infvr.ts)", () => {
  withEnv({ INFVR_EFFORTS_FILE: undefined, LM_STUDIO_EFFORTS_FILE: undefined }, () => {
    const url = infvrEffortsFileUrl("file:///home/julian/.pi/agent/extensions/infvr.ts");
    assert.equal(url.pathname, AGENT_ROOT_EFFORTS);
  });
});

test("INFVR_EFFORTS_FILE override: absolute path", () => {
  withEnv({ INFVR_EFFORTS_FILE: "/tmp/infvr-efforts-test.json", LM_STUDIO_EFFORTS_FILE: undefined }, () => {
    assert.equal(infvrEffortsFileUrl().pathname, "/tmp/infvr-efforts-test.json");
  });
});

test("INFVR_EFFORTS_FILE override: file:// URL", () => {
  withEnv({ INFVR_EFFORTS_FILE: "file:///tmp/infvr/efforts.json", LM_STUDIO_EFFORTS_FILE: undefined }, () => {
    assert.equal(infvrEffortsFileUrl().pathname, "/tmp/infvr/efforts.json");
  });
});

test("falls back to LM_STUDIO_EFFORTS_FILE when INFVR_EFFORTS_FILE is unset", () => {
  withEnv({ INFVR_EFFORTS_FILE: undefined, LM_STUDIO_EFFORTS_FILE: "/tmp/lmstudio/efforts.json" }, () => {
    assert.equal(infvrEffortsFileUrl().pathname, "/tmp/lmstudio/efforts.json");
  });
});

test("INFVR_EFFORTS_FILE wins over LM_STUDIO_EFFORTS_FILE", () => {
  withEnv({ INFVR_EFFORTS_FILE: "/tmp/infvr.json", LM_STUDIO_EFFORTS_FILE: "/tmp/lmstudio.json" }, () => {
    assert.equal(infvrEffortsFileUrl().pathname, "/tmp/infvr.json");
  });
});

test("blank env values are ignored, not used", () => {
  withEnv({ INFVR_EFFORTS_FILE: "   ", LM_STUDIO_EFFORTS_FILE: undefined }, () => {
    assert.equal(infvrEffortsFileUrl().pathname, AGENT_ROOT_EFFORTS);
  });
});
