import test from "node:test";
import assert from "node:assert/strict";
import { readBoxConfig, probeBoxHealth, runBoxSyntheticRoundTrip } from "../backend/box-bridge.mjs";

test("box-bridge rejects insecure non-loopback HTTP URLs and falls back honestly when unconfigured", async () => {
  const bad = readBoxConfig({ BRAIN_BOX_URL: "http://example.com:3000" });
  assert.equal(bad.configured, false);
  assert.match(bad.urlError, /https:\/\//);

  const unconf = await probeBoxHealth({ env: {}, localHealth: { ok: true, source: "synthetic-msp-copy" } });
  assert.equal(unconf.mode, "local-fallback");
  assert.equal(unconf.boxReachable, false);
  assert.equal(unconf.rawDbExposed, false);
  assert.equal(unconf.apiAuthRequired, true);
  assert.equal(unconf.localHealth.ok, true);
});

test("box-bridge authenticates over HTTPS, never leaks URL or token, and completes synthetic round-trip", async () => {
  const seenHeaders = [];
  const fakeFetch = async (url, opts) => {
    seenHeaders.push({ url, headers: opts.headers });
    if (url.endsWith("/api/msp/health")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, source: "synthetic-msp-copy", commit: "abc1234", writeAuth: "enabled", uptimeSeconds: 99 })
      };
    }
    if (url.endsWith("/api/msp/summary")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ totalRecords: 10, fresh: 4, stale: 6, missingInfo: 3 })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const env = { BRAIN_BOX_URL: "https://box.tailnet.example", BRAIN_BOX_TOKEN: "throwaway-box-secret" };
  const rt = await runBoxSyntheticRoundTrip({ env, fetchImpl: fakeFetch });
  assert.equal(rt.mode, "tailnet-box");
  assert.equal(rt.roundTripVerified, true);
  assert.equal(rt.rawDbExposed, false);
  assert.equal(rt.summary.totalRecords, 10);
  assert.equal(seenHeaders[0].headers["x-msp-write-token"], "throwaway-box-secret");
  // Ensure token and URL never leak in returned payload
  const serialized = JSON.stringify(rt);
  assert.ok(!serialized.includes("throwaway-box-secret"));
  assert.ok(!serialized.includes("box.tailnet.example"));

  // Auth rejection falls back honestly
  const denied = await probeBoxHealth({
    env,
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) })
  });
  assert.equal(denied.mode, "local-fallback");
  assert.equal(denied.fallbackReason, "box_auth_rejected");
});
