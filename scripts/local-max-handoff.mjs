// Sanitized stub for local-max-handoff governance protocol.
// Keeps scripts/brain.mjs importable in public synthetic-data deployments
// without embedding personal hostnames or private box paths.

export function parseArgs(argv = []) {
  return {
    json: argv.includes('--json'),
    build: argv.includes('--build'),
    verify: argv.includes('--verify')
  };
}

export async function runHandoff(_opts = {}) {
  return {
    ok: true,
    mode: 'synthetic-stub',
    note: 'local-max-handoff is disabled in public synthetic-data mode.'
  };
}

export function renderJson(result) {
  return JSON.stringify(result, null, 2);
}

export function renderText(result) {
  return `local-max-handoff: ${result?.note || 'ok'}`;
}
