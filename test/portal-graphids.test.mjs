import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { createContext, runInContext } from 'vm';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Read portal/app.js
const appPath = join(__dirname, '..', 'portal', 'app.js');
const appSource = readFileSync(appPath, 'utf8');

// Realm-safe Set check: the function runs in a vm context, so its Set
// belongs to another realm and `instanceof Set` would fail spuriously.
function assertSet(result) {
  assert(result && typeof result.has === 'function' && typeof result.add === 'function' && typeof result.size === 'number', 'result must be a Set');
}

// Extract askBar.graphIds function using regex and brace balancing
function extractFunction(source, pattern) {
  const match = source.match(pattern);
  if (!match) {
    throw new Error(`Pattern not found: ${pattern}`);
  }
  
  const startIndex = match.index + match[0].length;
  let braceCount = 0;
  let inFunction = false;
  let endIndex = startIndex;
  
  for (let i = startIndex; i < source.length; i++) {
    const char = source[i];
    if (char === '{') {
      inFunction = true;
      braceCount++;
    } else if (char === '}') {
      braceCount--;
      if (inFunction && braceCount === 0) {
        endIndex = i + 1;
        break;
      }
    }
  }
  
  return source.substring(match.index, endIndex);
}

const functionCode = extractFunction(appSource, /askBar\.graphIds\s*=\s*function/);

test('askBar.graphIds() extracts node ids and fact ids', async (t) => {
  await t.test('case 1: fixture with nodes and facts returns all ids', () => {
    const graphData = {
      nodes: [
        {
          id: 'topic-career',
          label: 'Career',
          facts: [
            { id: 'F-0001', text: '...' },
            { id: 'F-0002', text: '...' }
          ]
        },
        {
          id: 'flower-zorblax',
          label: 'Zorblax',
          facts: [
            { id: 'F-2116', text: '...' }
          ]
        },
        {
          id: 'domain-topics',
          label: 'Topics'
        }
      ],
      edges: []
    };
    
    const context = createContext({
      graphData,
      askBar: {}
    });
    
    runInContext(functionCode, context);
    const result = context.askBar.graphIds();
    
    assertSet(result);
    assert.equal(result.size, 6, `expected size 6, got ${result.size}`);
    assert(result.has('topic-career'), 'missing node id topic-career');
    assert(result.has('flower-zorblax'), 'missing node id flower-zorblax');
    assert(result.has('domain-topics'), 'missing node id domain-topics');
    assert(result.has('F-0001'), 'missing fact id F-0001');
    assert(result.has('F-0002'), 'missing fact id F-0002');
    assert(result.has('F-2116'), 'missing fact id F-2116');
  });
  
  await t.test('case 2: graphData null returns empty Set', () => {
    const context = createContext({
      graphData: null,
      askBar: {}
    });
    
    runInContext(functionCode, context);
    const result = context.askBar.graphIds();
    
    assertSet(result);
    assert.equal(result.size, 0, 'expected empty Set');
  });
  
  await t.test('case 3: node with empty facts array and non-array facts value are tolerated', () => {
    const graphData = {
      nodes: [
        {
          id: 'node-1',
          facts: []
        },
        {
          id: 'node-2',
          facts: 'not-an-array'
        },
        {
          id: 'node-3'
        }
      ]
    };
    
    const context = createContext({
      graphData,
      askBar: {}
    });
    
    runInContext(functionCode, context);
    const result = context.askBar.graphIds();
    
    assertSet(result);
    assert.equal(result.size, 3, `expected size 3, got ${result.size}`);
    assert(result.has('node-1'), 'missing node-1');
    assert(result.has('node-2'), 'missing node-2');
    assert(result.has('node-3'), 'missing node-3');
  });
  
  await t.test('case 4: duplicate fact ids across nodes appear once', () => {
    const graphData = {
      nodes: [
        {
          id: 'node-1',
          facts: [
            { id: 'F-SHARED', text: '...' },
            { id: 'F-UNIQUE-1', text: '...' }
          ]
        },
        {
          id: 'node-2',
          facts: [
            { id: 'F-SHARED', text: '...' },
            { id: 'F-UNIQUE-2', text: '...' }
          ]
        }
      ]
    };
    
    const context = createContext({
      graphData,
      askBar: {}
    });
    
    runInContext(functionCode, context);
    const result = context.askBar.graphIds();
    
    assertSet(result);
    assert.equal(result.size, 5, `expected size 5, got ${result.size}`);
    assert(result.has('F-SHARED'), 'missing F-SHARED');
    assert(result.has('F-UNIQUE-1'), 'missing F-UNIQUE-1');
    assert(result.has('F-UNIQUE-2'), 'missing F-UNIQUE-2');
    assert(result.has('node-1'), 'missing node-1');
    assert(result.has('node-2'), 'missing node-2');
  });
  
  await t.test('case 5: non-string ids are stringified', () => {
    const graphData = {
      nodes: [
        {
          id: 123,
          facts: [
            { id: 456, text: '...' }
          ]
        }
      ]
    };
    
    const context = createContext({
      graphData,
      askBar: {}
    });
    
    runInContext(functionCode, context);
    const result = context.askBar.graphIds();
    
    assertSet(result);
    assert.equal(result.size, 2, `expected size 2, got ${result.size}`);
    assert(result.has('123'), 'missing stringified node id 123');
    assert(result.has('456'), 'missing stringified fact id 456');
  });
});
