// Real-time typed SSE Change Event Bus + Replay Ring Buffer.
// Powers live portal mesh updates and core pulse without page refresh.
// Never emits tokens, credentials, filesystem paths, or raw personal values.

export class MspEventBus {
  constructor({ maxBuffer = 200, onEmit = null } = {}) {
    this.maxBuffer = Math.max(10, Number(maxBuffer) || 200);
    this.onEmit = typeof onEmit === "function" ? onEmit : null;
    this.seq = 0;
    this.buffer = [];
    this.subscribers = new Set();
  }

  emit(type, payload = {}) {
    this.seq += 1;
    const evt = {
      id: this.seq,
      type: String(type || "msp.change"),
      at: new Date().toISOString(),
      source: payload.source || "synthetic-msp-copy",
      ...(payload.entityId ? { entityId: String(payload.entityId) } : {}),
      ...(payload.action ? { action: String(payload.action) } : {}),
      ...(payload.counts ? { counts: payload.counts } : {}),
      ...(payload.summary ? { summary: payload.summary } : {}),
      ...(payload.meta ? { meta: payload.meta } : {})
    };

    this.buffer.push(evt);
    if (this.buffer.length > this.maxBuffer) {
      this.buffer.splice(0, this.buffer.length - this.maxBuffer);
    }

    const frame = formatSseFrame(evt);
    for (const sub of [...this.subscribers]) {
      try {
        sub.write(frame);
      } catch {
        this.subscribers.delete(sub);
      }
    }
    if (this.onEmit) {
      try { this.onEmit(evt); } catch {}
    }
    return evt;
  }

  replaySince(lastEventId = 0, limit = 100) {
    const since = Number(lastEventId) || 0;
    const cap = Math.min(this.maxBuffer, Math.max(1, Number(limit) || 100));
    const missed = this.buffer.filter((e) => e.id > since);
    return missed.slice(-cap);
  }

  subscribe(res, { lastEventId = 0, pulsePayload = null } = {}) {
    this.subscribers.add(res);
    const missed = this.replaySince(lastEventId);
    for (const evt of missed) {
      try { res.write(formatSseFrame(evt)); } catch {}
    }
    const pulse = {
      id: this.seq,
      type: "core.pulse",
      at: new Date().toISOString(),
      source: "synthetic-msp-copy",
      replayed: missed.length,
      ...(pulsePayload || {})
    };
    try { res.write(formatSseFrame(pulse)); } catch {}
    return () => {
      this.subscribers.delete(res);
    };
  }

  snapshot({ since = 0, limit = 50 } = {}) {
    const events = this.replaySince(since, limit);
    return {
      ok: true,
      status: 200,
      source: "synthetic-msp-copy",
      latestId: this.seq,
      bufferSize: this.buffer.length,
      count: events.length,
      events
    };
  }
}

export function formatSseFrame(evt) {
  return `id: ${evt.id}\nevent: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`;
}
