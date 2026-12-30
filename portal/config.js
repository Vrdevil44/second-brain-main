// Second Brain portal config — static, public synthetic demo mode.
// LIVE_API_BASE is empty by default so the portal loads the baked synthetic
// MSP payloads cleanly offline/locally and on static hosting (Vercel).
// Set LIVE_API_BASE to your own backend URL when attaching a live engine.
window.BRAIN_CONFIG = {
  LIVE_API_BASE: "",
  LIVE_TIMEOUT_MS: 2500,
  // Public synthetic MSP demo mode: unencrypted payloads, no unlock gate.
  GATE_OFF: true
};
