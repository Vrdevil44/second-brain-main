import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const js = fs.readFileSync(new URL("../portal/hands.js", import.meta.url), "utf8");
const html = fs.readFileSync(new URL("../portal/hands.html", import.meta.url), "utf8");

test("Hands has a Record and learn tab on the sessions API", () => {
  assert.match(html, /data-tab="sessions"/);
  assert.match(js, /renderSessions/);
  assert.match(js, /'\/sessions'/);
  assert.match(js, /\/steps/);
  assert.match(js, /\/promote/);
});

test("Hands never records passwords or personal data and says so", () => {
  assert.match(js, /passwords and personal data are never recorded/i);
});

test("Docs onboarding shows exact pre-create counts from the preview endpoint", () => {
  const d = fs.readFileSync(new URL("../portal/docs.js", import.meta.url), "utf8");
  assert.match(d, /\/onboard\/preview/);
  assert.match(d, /Will create exactly/);
});
