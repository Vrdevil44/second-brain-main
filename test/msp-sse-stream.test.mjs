import test from "node:test";
import assert from "node:assert/strict";
import { MspEventBus } from "../backend/msp-sse-bus.mjs";

test("MspEventBus emits typed SSE events, enforces ring-buffer cap, and replays missed events on Last-Event-ID", () => {
  const bus = new MspEventBus({ maxBuffer: 10 });
  const frames = [];
  const fakeSub = { write: (chunk) => frames.push(chunk) };

  const e1 = bus.emit("msp.answer", { entityId: "client-cl-001", action: "answer", counts: { fresh: 1, stale: 9 } });
  const e2 = bus.emit("doc.onboard", { entityId: "org-northstar", action: "onboard" });
  assert.equal(e1.id, 1);
  assert.equal(e2.id, 2);

  // Subscribe with lastEventId=1 -> should replay event 2 + send core.pulse
  const unsub = bus.subscribe(fakeSub, { lastEventId: 1 });
  assert.equal(frames.length, 2);
  assert.match(frames[0], /id: 2\nevent: doc\.onboard/);
  assert.match(frames[1], /event: core\.pulse/);

  // Live emit reaches active subscriber
  bus.emit("msp.sync", { action: "sync" });
  assert.equal(frames.length, 3);
  assert.match(frames[2], /id: 3\nevent: msp\.sync/);

  unsub();
  bus.emit("msp.dump", { action: "dump" });
  assert.equal(frames.length, 3, "unsubscribed client must not receive further events");

  // Ring buffer cap respected
  for (let i = 0; i < 15; i++) bus.emit("msp.patch", { entityId: `client-${i}` });
  const snap = bus.snapshot({ since: 0, limit: 50 });
  assert.equal(snap.bufferSize, 10);
  assert.equal(snap.latestId, 19);
});
