// Env-only Tailnet Box Data Server Bridge (ZERO secrets or personal hostnames in repo).
// Connects laptop/phone -> Tailnet HTTPS API/SSE on the home box with auth gating and honest local fallback.
// Raw database files are NEVER exposed; only authenticated API/SSE endpoints are queried.

export function readBoxConfig(env = process.env) {
  const rawUrl = String(env.BRAIN_BOX_URL || "").trim().replace(/\/+$/, "");
  const token = String(env.BRAIN_BOX_TOKEN || "").trim();
  const timeoutMs = Math.min(15000, Math.max(500, Number(env.BRAIN_BOX_TIMEOUT_MS) || 3000));

  let validUrl = null;
  let urlError = null;
  if (rawUrl) {
    try {
      const u = new URL(rawUrl);
      const isHttps = u.protocol === "https:";
      const isLoopbackHttp = u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
      if (!isHttps && !isLoopbackHttp) {
        urlError = "BRAIN_BOX_URL must use https:// (Tailnet) or http://127.0.0.1 for local tests";
      } else {
        validUrl = u.origin;
      }
    } catch {
      urlError = "BRAIN_BOX_URL is not a valid URL";
    }
  }

  return {
    configured: Boolean(validUrl),
    url: validUrl,
    urlError,
    authConfigured: Boolean(token),
    token,
    timeoutMs
  };
}

function buildAuthHeaders(token) {
  const h = { Accept: "application/json" };
  if (token) {
    h["x-msp-write-token"] = token;
    h.Authorization = `Bearer ${token}`;
  }
  return h;
}

export async function probeBoxHealth({ env = process.env, fetchImpl = fetch, localHealth = null } = {}) {
  const cfg = readBoxConfig(env);
  const baseMeta = {
    ok: true,
    status: 200,
    configured: cfg.configured,
    authConfigured: cfg.authConfigured,
    rawDbExposed: false,
    apiAuthRequired: true
  };

  if (!cfg.configured) {
    return {
      ...baseMeta,
      mode: "local-fallback",
      boxReachable: false,
      latencyMs: null,
      fallbackReason: cfg.urlError || "BRAIN_BOX_URL not set; running honestly on local synthetic copy",
      ...(localHealth ? { localHealth } : {})
    };
  }

  const started = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), cfg.timeoutMs);
  try {
    const res = await fetchImpl(`${cfg.url}/api/msp/health`, {
      method: "GET",
      headers: buildAuthHeaders(cfg.token),
      signal: ctl.signal
    });
    const latencyMs = Date.now() - started;
    if (res.status === 401 || res.status === 403) {
      return {
        ...baseMeta,
        mode: "local-fallback",
        boxReachable: false,
        boxHttpStatus: res.status,
        latencyMs,
        fallbackReason: "box_auth_rejected",
        ...(localHealth ? { localHealth } : {})
      };
    }
    if (!res.ok) {
      return {
        ...baseMeta,
        mode: "local-fallback",
        boxReachable: false,
        boxHttpStatus: res.status,
        latencyMs,
        fallbackReason: `box_http_${res.status}`,
        ...(localHealth ? { localHealth } : {})
      };
    }
    const body = await res.json();
    return {
      ...baseMeta,
      mode: "tailnet-box",
      boxReachable: true,
      boxHttpStatus: 200,
      latencyMs,
      fallbackReason: null,
      boxHealth: {
        ok: Boolean(body && body.ok),
        source: body?.source || "unknown",
        commit: body?.commit || null,
        writeAuth: body?.writeAuth || null,
        uptimeSeconds: typeof body?.uptimeSeconds === "number" ? body.uptimeSeconds : null
      }
    };
  } catch (err) {
    return {
      ...baseMeta,
      mode: "local-fallback",
      boxReachable: false,
      latencyMs: Date.now() - started,
      fallbackReason: err?.name === "AbortError" ? "box_timeout" : "box_unreachable",
      ...(localHealth ? { localHealth } : {})
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runBoxSyntheticRoundTrip({ env = process.env, fetchImpl = fetch, localSummary = null } = {}) {
  const health = await probeBoxHealth({ env, fetchImpl });
  if (health.mode !== "tailnet-box") {
    return {
      ok: true,
      status: 200,
      mode: "local-fallback",
      roundTripVerified: false,
      fallbackReason: health.fallbackReason,
      rawDbExposed: false,
      summary: localSummary || null
    };
  }

  const cfg = readBoxConfig(env);
  const started = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), cfg.timeoutMs);
  try {
    const res = await fetchImpl(`${cfg.url}/api/msp/summary`, {
      method: "GET",
      headers: buildAuthHeaders(cfg.token),
      signal: ctl.signal
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      return {
        ok: true,
        status: 200,
        mode: "local-fallback",
        roundTripVerified: false,
        fallbackReason: `box_summary_http_${res.status}`,
        latencyMs,
        rawDbExposed: false,
        summary: localSummary || null
      };
    }
    const summary = await res.json();
    return {
      ok: true,
      status: 200,
      mode: "tailnet-box",
      roundTripVerified: true,
      latencyMs,
      rawDbExposed: false,
      boxHealth: health.boxHealth,
      summary
    };
  } catch (err) {
    return {
      ok: true,
      status: 200,
      mode: "local-fallback",
      roundTripVerified: false,
      fallbackReason: err?.name === "AbortError" ? "box_summary_timeout" : "box_summary_unreachable",
      rawDbExposed: false,
      summary: localSummary || null
    };
  } finally {
    clearTimeout(timer);
  }
}
