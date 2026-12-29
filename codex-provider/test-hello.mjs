#!/usr/bin/env node
// Protocol self-test for hello-provider.mjs. Run: node codex-provider/test-hello.mjs
//
// Talks to the provider the way Codex does (initialize, tools/list,
// resources/read with a snapshot) and checks every reply against the limits
// in Codex 0.172's statusline reference: one application/json text resource,
// at most 64 KiB of JSON, 256 nodes, depth 16, 16 KiB of text, and only the
// elements and props that version accepts.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const STATE_KEY = 'com.openai/codex-statusline-state';

const SNAPSHOT = {
    account: { rate_limits: [{ limit_id: 'codex', limit_name: null, primary_limit: { used_percent: 12, window_minutes: 300, resets_at: 1798600000 }, secondary_limit: { used_percent: 41, window_minutes: 10080, resets_at: 1799000000 } }] },
    app: { cli_version: '0.172.0', display_mode: 'standard' },
    config: { statusline_items: ['model-with-reasoning', 'current-dir'] },
    thread: {
        id: '019e0000-0000-7000-8000-000000000001',
        name: null,
        agent: { state: 'working' },
        model: { display_name: 'gpt-5.5-codex', provider: 'openai', reasoning_level: 'high' },
        workspace: { cwd: 'C:\\Users\\matt\\vizient\\portal' },
        usage: { context: { context_window_size: 400000, used_tokens: 92000, used_percentage: 23 } }
    }
};

const ELEMENTS = {
    text: ['color', 'weight', 'italic', 'underline'],
    row: ['gap', 'background', 'wrap'],
    link: ['href', 'title'],
    bold: [],
    italic: [],
    underline: []
};
const NAMED = new Set([
    'primary', 'surface', 'accent', 'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
    'status-model', 'status-path', 'status-branch', 'status-state', 'status-usage', 'status-limit',
    'status-metadata', 'status-mode', 'status-thread', 'status-progress'
]);
const isColor = value => NAMED.has(value) || /^#[0-9a-fA-F]{6}$/.test(value);

function checkTree(tree) {
    let nodes = 0;
    let textBytes = 0;
    const walk = (node, depth) => {
        if (node === null)
            return;
        nodes += 1;
        assert.ok(depth <= 16, `depth ${depth} exceeds 16`);
        if (typeof node === 'string') {
            textBytes += Buffer.byteLength(node, 'utf8');
            return;
        }
        assert.ok(node.type in ELEMENTS, `element "${node.type}" is not in Codex 0.172`);
        for (const key of Object.keys(node.props ?? {}))
            assert.ok(ELEMENTS[node.type].includes(key), `prop "${key}" not allowed on ${node.type}`);
        if (node.type === 'row')
            assert.ok(Number.isInteger(node.props?.gap) && node.props.gap >= 0, 'row needs a whole-number gap');
        for (const key of ['color', 'background']) {
            const value = node.props?.[key];
            if (value !== undefined && value !== null)
                assert.ok(isColor(value), `bad colour "${value}"`);
        }
        assert.ok(Array.isArray(node.children), `${node.type} needs children`);
        node.children.forEach(child => walk(child, depth + 1));
    };
    walk(tree, 0);
    assert.ok(nodes <= 256, `${nodes} nodes exceeds 256`);
    assert.ok(textBytes <= 16 * 1024, 'leaf text exceeds 16 KiB');
    return { nodes, textBytes };
}

const flatten = node => (typeof node === 'string' ? node : node === null ? '' : node.children.map(flatten).join(''));

const child = spawn(process.execPath, [join(here, 'hello-provider.mjs')], { stdio: ['pipe', 'pipe', 'inherit'] });
const replies = createInterface({ input: child.stdout });
const pending = new Map();
replies.on('line', (line) => {
    const message = JSON.parse(line);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
});
let nextId = 1;
function call(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 2000);
        pending.set(id, (message) => { clearTimeout(timer); resolve(message); });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
}

try {
    const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(init.result.serverInfo.name, 'codex-status-line');
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`); // must get no reply

    const { tools } = (await call('tools/list', {})).result;
    assert.equal(tools.length, 4);
    for (const tool of tools) {
        const entries = tool._meta['openai/ui'].entrypoints.filter(entry => entry.type === 'statusline');
        assert.equal(entries.length, 1, `${tool.name}: exactly one statusline entrypoint`);
        assert.ok(entries[0].resourceUri.startsWith('ui://'));

        for (const [label, state] of [['full snapshot', SNAPSHOT], ['empty snapshot', {}]]) {
            const started = performance.now();
            const read = await call('resources/read', { uri: entries[0].resourceUri, _meta: { [STATE_KEY]: state } });
            const elapsed = performance.now() - started;
            assert.ok(elapsed < 1000, `${tool.name}: read took ${elapsed} ms (limit 1000)`);
            assert.equal(read.result.contents.length, 1);
            const [content] = read.result.contents;
            assert.equal(content.uri, entries[0].resourceUri);
            assert.equal(content.mimeType, 'application/json');
            assert.ok(Buffer.byteLength(content.text, 'utf8') <= 64 * 1024, 'tree JSON exceeds 64 KiB');
            const tree = JSON.parse(content.text);
            const { nodes } = checkTree(tree);
            console.log(`ok  ${tool.name.padEnd(16)} ${label.padEnd(14)} ${String(nodes).padStart(3)} nodes  ${elapsed.toFixed(1).padStart(5)} ms  ${JSON.stringify(flatten(tree))}`);
        }
    }

    assert.equal((await call('resources/read', { uri: 'ui://nope/x' })).error.code, -32602);
    assert.equal((await call('no/such/method', {})).error.code, -32601);
    assert.deepEqual((await call('ping', {})).result, {});
    console.log('all checks passed');
} catch (error) {
    console.error(`FAILED: ${error.message}`);
    process.exitCode = 1;
} finally {
    child.kill();
}
