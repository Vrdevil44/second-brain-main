import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { createContext, runInContext } from 'vm';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Read and extract askBar.focusFid from portal/app.js
const appSource = readFileSync(join(__dirname, '../portal/app.js'), 'utf-8');

// Extract focusFid function by finding "askBar.focusFid = function" and brace-balancing
const focusFidMatch = appSource.match(/askBar\.focusFid\s*=\s*(function\s*\([^)]*\)\s*\{|\(.*?\)\s*=>\s*\{)/);
if (!focusFidMatch) {
  throw new Error('Could not find askBar.focusFid in portal/app.js');
}

const startIdx = appSource.indexOf(focusFidMatch[0]);
const bodyStart = appSource.indexOf('{', startIdx);
let braceCount = 0;
let endIdx = bodyStart;

for (let i = bodyStart; i < appSource.length; i++) {
  if (appSource[i] === '{') braceCount++;
  if (appSource[i] === '}') {
    braceCount--;
    if (braceCount === 0) {
      endIdx = i;
      break;
    }
  }
}

const focusFidCode = appSource.substring(startIdx, endIdx + 1);

test('askBar.focusFid resolves fact IDs to host node IDs', async (t) => {
  await t.test('3D mode: fact F-2116 resolves to host node flower-zorblax', () => {
    const graphData = {
      nodes: [
        { id: 'flower-zorblax', facts: [{ id: 'F-2116' }, { id: 'F-2117' }] },
      ],
      redirects: {},
    };

    const focusNodeCalls = [];
    const context = createContext({
      askBar: {},
      viewMode: '3d',
      window: {
        BrainUniverse: {
          focusNode: (nodeId) => {
            focusNodeCalls.push(nodeId);
            return true;
          },
        },
      },
      graphData,
      graph: { byId: new Map() },
      selectNode: () => {},
    });

    runInContext(focusFidCode, context);
    const result = runInContext('askBar.focusFid("F-2116")', context);

    assert.deepEqual(focusNodeCalls, ['flower-zorblax'], 'BrainUniverse.focusNode should be called with host node ID');
    assert.equal(result, true, 'focusFid should return focusNode result');
  });

  await t.test('3D mode: redirected fact F-2000 → F-2116 resolves to host node', () => {
    const graphData = {
      nodes: [
        { id: 'flower-zorblax', facts: [{ id: 'F-2116' }] },
      ],
      redirects: { 'F-2000': 'F-2116' },
    };

    const focusNodeCalls = [];
    const context = createContext({
      askBar: {},
      viewMode: '3d',
      window: {
        BrainUniverse: {
          focusNode: (nodeId) => {
            focusNodeCalls.push(nodeId);
            return true;
          },
        },
      },
      graphData,
      graph: { byId: new Map() },
      selectNode: () => {},
    });

    runInContext(focusFidCode, context);
    const result = runInContext('askBar.focusFid("F-2000")', context);

    assert.deepEqual(focusNodeCalls, ['flower-zorblax'], 'Should follow redirect and resolve to host node');
    assert.equal(result, true, 'focusFid should return true');
  });

  await t.test('3D mode: node ID passed through unchanged to focusNode', () => {
    const graphData = {
      nodes: [],
      redirects: {},
    };

    const focusNodeCalls = [];
    const context = createContext({
      askBar: {},
      viewMode: '3d',
      window: {
        BrainUniverse: {
          focusNode: (nodeId) => {
            focusNodeCalls.push(nodeId);
            return true;
          },
        },
      },
      graphData,
      graph: { byId: new Map() },
      selectNode: () => {},
    });

    runInContext(focusFidCode, context);
    const result = runInContext('askBar.focusFid("topic-career")', context);

    assert.deepEqual(focusNodeCalls, ['topic-career'], 'Node ID should be passed unchanged');
    assert.equal(result, true, 'focusFid should return true');
  });

  await t.test('2D mode: fact F-2117 resolves to host node, selectNode called', () => {
    const mockNode = { id: 'flower-zorblax' };
    const graph = new Map([['flower-zorblax', mockNode]]);

    const selectNodeCalls = [];
    const context = createContext({
      askBar: {},
      viewMode: '2d',
      window: {},
      graphData: {
        nodes: [
          { id: 'flower-zorblax', facts: [{ id: 'F-2117' }] },
        ],
        redirects: {},
      },
      graph: { byId: graph },
      selectNode: (node) => {
        selectNodeCalls.push(node.id);
      },
    });

    runInContext(focusFidCode, context);
    const result = runInContext('askBar.focusFid("F-2117")', context);

    assert.deepEqual(selectNodeCalls, ['flower-zorblax'], 'selectNode should be called with host node');
    assert.equal(result, true, 'focusFid should return true');
  });

  await t.test('2D mode: unknown fact F-9999 returns false, selectNode not called', () => {
    const selectNodeCalls = [];
    const context = createContext({
      askBar: {},
      viewMode: '2d',
      window: {},
      graphData: {
        nodes: [],
        redirects: {},
      },
      graph: { byId: new Map() },
      selectNode: (node) => {
        selectNodeCalls.push(node.id);
      },
    });

    runInContext(focusFidCode, context);
    const result = runInContext('askBar.focusFid("F-9999")', context);

    assert.deepEqual(selectNodeCalls, [], 'selectNode should not be called');
    assert.equal(result, false, 'focusFid should return false for unknown fact');
  });

  await t.test('2D mode: fact not in graph by resolved node ID returns false', () => {
    const selectNodeCalls = [];
    const context = createContext({
      askBar: {},
      viewMode: '2d',
      window: {},
      graphData: {
        nodes: [
          { id: 'flower-zorblax', facts: [{ id: 'F-2116' }] },
        ],
        redirects: {},
      },
      graph: { byId: new Map() }, // Empty byId map
      selectNode: (node) => {
        selectNodeCalls.push(node.id);
      },
    });

    runInContext(focusFidCode, context);
    const result = runInContext('askBar.focusFid("F-2116")', context);

    assert.deepEqual(selectNodeCalls, [], 'selectNode should not be called');
    assert.equal(result, false, 'focusFid should return false when node not in graph.byId');
  });
});
