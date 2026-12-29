#!/usr/bin/env node
// codex-status-line: Phase 0 hello-world provider.
//
// A dependency-free MCP server (newline-delimited JSON-RPC over stdio) that
// advertises four Codex status line providers. Each one is a probe:
//
//   hello-plain      coloured text in one row       -> proves the plumbing
//   hello-powerline  background segments + glyphs   -> proves the ccstatusline look
//   hello-two-lines  a line break inside the footer -> proves multi-line layout
//   hello-stacked    three powerline rows, stacked  -> proves the full ccstatusline layout
//
// Contract (Codex CLI 0.171+, "Custom status line"): the tool advertises a
// `statusline` entrypoint in `_meta["openai/ui"]`; Codex reads that resource
// about once a second, passing the thread snapshot in
// `params._meta["com.openai/codex-statusline-state"]`, and expects one
// `application/json` text resource holding a UI tree. A read has one second.

import { createInterface } from 'node:readline';

const SERVER = { name: 'codex-status-line', version: '0.0.1' };
const STATE_KEY = 'com.openai/codex-statusline-state';
const NBSP = '\u00a0'; // ASCII spaces collapse in the UI tree; non-breaking ones stay
const SEP = '\ue0b0'; // powerline right-pointing triangle (needs a Nerd/Powerline font)

// Dracula, the theme the ccstatusline config uses.
const C = {
    bg: '#282a36',
    fg: '#f8f8f2',
    comment: '#6272a4',
    purple: '#bd93f9',
    green: '#50fa7b',
    orange: '#ffb86c',
    pink: '#ff79c6'
};

const PROVIDERS = [

    {
        name: 'hello-plain',
        title: 'codex-status-line: compact',
        description: 'Model, workspace, context used, and remaining usage allowances.',
        render: renderCompact
    },
    {
        name: 'hello-powerline',
        title: 'codex-status-line: hello (powerline)',
        description: 'Probe 2: powerline segments built from row backgrounds.',
        render: renderPowerline
    },
    {
        name: 'hello-two-lines',
        title: 'codex-status-line: hello (two lines)',
        description: 'Probe 3: a line break inside the footer.',
        render: renderTwoLines
    },
    {
        name: 'hello-stacked',
        title: 'codex-status-line: hello (stacked powerline)',
        description: 'Probe 4: three powerline rows stacked, the ccstatusline layout.',
        render: renderStacked
    }
].map(p => ({ ...p, uri: `ui://${SERVER.name}/${p.name}` }));

// ── Snapshot → the handful of fields the probes show ────────────────────────
function fields(state) {
    const thread = state?.thread ?? {};
    const cwd = String(thread.workspace?.cwd ?? '');
    const used = thread.usage?.context?.used_percentage;
    return {
        model: thread.model?.display_name || 'Codex',
        effort: thread.model?.reasoning_level || null,
        runState: thread.agent?.state || null,
        dir: cwd.split(/[\\/]/).filter(Boolean).pop() || cwd || '~',
        context: typeof used === 'number' ? `${Math.round(used)}%` : null,
        version: state?.app?.cli_version || null,
        weekly: weeklyUsage(state),
        cost: typeof thread.usage?.cost?.total_cost_usd === 'number' ? `$${thread.usage.cost.total_cost_usd.toFixed(2)}` : null,
        clock: sessionClock(thread.id)
    };
}

// The weekly allowance is whichever rate-limit window is 10,080 minutes long.
function weeklyUsage(state) {
    for (const limit of state?.account?.rate_limits ?? []) {
        for (const window of [limit?.primary_limit, limit?.secondary_limit]) {
            if (window?.window_minutes === 10080 && typeof window.used_percent === 'number')
                return `${Math.round(window.used_percent)}%`;
        }
    }
    return null;
}

// Codex sends no session duration, so the clock starts when this process
// first sees a thread id.
const firstSeen = new Map();
function sessionClock(threadId) {
    const key = threadId ?? 'unknown';
    if (!firstSeen.has(key))
        firstSeen.set(key, Date.now());
    const minutes = Math.floor((Date.now() - firstSeen.get(key)) / 60000);
    return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
}

// ── UI tree helpers (elements available in Codex 0.172: text, row, bold…) ───
const text = (value, props) => (props ? { type: 'text', props, children: [value] } : { type: 'text', children: [value] });
const row = (props, children) => ({ type: 'row', props, children });
const pad = value => `${NBSP}${value}${NBSP}`;

function renderCompact(state) {
    const f = fields(state);
    const children = [text(f.model, { color: 'status-model', weight: 'bold' })];
    if (f.effort)
        children.push(text(f.effort, { color: 'status-mode' }));
    children.push(text(f.dir, { color: 'status-path' }));
    if (f.context)
        children.push(text(`ctx ${f.context} used`, { color: 'status-usage' }));
    for (const limit of state?.account?.rate_limits ?? []) {
        for (const window of [limit.primary_limit, limit.secondary_limit]) {
            if (!window || !Number.isFinite(window.used_percent))
                continue;
            const minutes = window.window_minutes;
            const duration = minutes === 10080 ? 'week' :
                minutes > 0 && minutes % 60 === 0 ? `${minutes / 60}h` :
                minutes > 0 ? `${minutes}m` : 'limit';
            const label = limit.limit_name || limit.limit_id || '';
            const remaining = Math.max(0, Math.min(100, 100 - window.used_percent));
            children.push(text(`${label ? `${label} ` : ''}${duration} ${Math.round(remaining)}% left`,
                { color: remaining <= 10 ? 'red' : remaining <= 25 ? 'yellow' : 'status-limit' }));
        }
    }
    if (f.runState)
        children.push(text(f.runState, { color: 'status-state' }));
    return row({ gap: 2, wrap: 'wrap' }, children);
}

// One powerline line: each segment is a row with a background; the separator
// glyph is drawn in the previous segment's colour on the next one's background.
function powerline(segments) {
    const children = [];
    segments.forEach((segment, index) => {
        const cell = [];
        if (index > 0)
            cell.push(text(SEP, { color: segments[index - 1].bg }));
        cell.push(text(pad(segment.label), { color: segment.fg, weight: 'bold' }));
        children.push(row({ gap: 0, background: segment.bg }, cell));
    });
    const last = segments[segments.length - 1];
    if (last)
        children.push(text(SEP, { color: last.bg })); // end cap on the terminal background
    return row({ gap: 0 }, children);
}

function segmentsFor(f) {
    const segments = [{ label: f.model, bg: C.purple, fg: C.bg }];
    if (f.effort)
        segments.push({ label: f.effort, bg: C.comment, fg: C.fg });
    if (f.runState)
        segments.push({ label: f.runState, bg: C.orange, fg: C.bg });
    segments.push({ label: f.dir, bg: C.green, fg: C.bg });
    if (f.context)
        segments.push({ label: `ctx ${f.context}`, bg: C.pink, fg: C.bg });
    return segments;
}

function renderPowerline(state) {
    return powerline(segmentsFor(fields(state)));
}

function renderTwoLines(state) {
    const f = fields(state);
    const second = ['line 2', f.dir, f.context ? `ctx ${f.context}` : null, f.version ? `codex ${f.version}` : null]
        .filter(Boolean)
        .join(' · ');
    return {
        type: 'text',
        children: [
            text(`line 1 · ${f.model}`, { color: 'status-model', weight: 'bold' }),
            '\n',
            text(second, { color: 'status-path' })
        ]
    };
}

// Three powerline rows inside one text element. A row is a block, so each one
// should start its own line: the layout the ccstatusline config uses.
function renderStacked(state) {
    const f = fields(state);
    const seg = (label, bg, fg = C.bg) => ({ label, bg, fg });
    const lines = [
        [seg(f.model, C.purple), f.effort && seg(f.effort, C.comment, C.fg), seg(`week ${f.weekly ?? '–'}`, C.fg)],
        [seg(f.clock, C.pink), seg(`ctx ${f.context ?? '–'}`, C.fg), f.runState && seg(f.runState, C.orange)],
        [seg(f.cost ?? '$–', C.pink), seg(f.dir, C.green), f.version && seg(`codex ${f.version}`, C.comment, C.fg)]
    ];
    return { type: 'text', children: lines.map(line => powerline(line.filter(Boolean))) };
}

// ── MCP plumbing ────────────────────────────────────────────────────────────
class RpcError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

function toolFor(provider) {
    return {
        name: provider.name,
        title: provider.title,
        description: provider.description,
        inputSchema: { type: 'object', properties: {} },
        _meta: { 'openai/ui': { entrypoints: [{ type: 'statusline', resourceUri: provider.uri }] } }
    };
}

function respond(method, params) {
    switch (method) {
        case 'initialize':
            return {
                protocolVersion: '2025-06-18',
                capabilities: { tools: {}, resources: {} },
                serverInfo: SERVER
            };
        case 'ping':
            return {};
        case 'tools/list':
            return { tools: PROVIDERS.map(toolFor) };
        case 'tools/call': {
            const provider = PROVIDERS.find(p => p.name === params?.name);
            if (!provider)
                throw new RpcError(-32602, 'Unknown tool name');
            return { content: [{ type: 'text', text: `The statusline resource is ${provider.uri}.` }] };
        }
        case 'resources/list':
            return { resources: PROVIDERS.map(p => ({ name: p.name, uri: p.uri, mimeType: 'application/json' })) };
        case 'resources/templates/list':
            return { resourceTemplates: [] };
        case 'resources/read': {
            const provider = PROVIDERS.find(p => p.uri === params?.uri);
            if (!provider)
                throw new RpcError(-32602, 'Unknown resource URI');
            const state = params?._meta?.[STATE_KEY] ?? {};
            return {
                contents: [{ uri: provider.uri, mimeType: 'application/json', text: JSON.stringify(provider.render(state)) }]
            };
        }
        default:
            throw new RpcError(-32601, 'Method not found');
    }
}

function handle(line) {
    if (!line.trim())
        return null;
    const reply = { jsonrpc: '2.0', id: null };
    let request;
    try {
        request = JSON.parse(line);
    } catch {
        reply.error = { code: -32700, message: 'Parse error' };
        return reply;
    }
    if (typeof request !== 'object' || request === null || typeof request.method !== 'string') {
        reply.error = { code: -32600, message: 'Invalid request' };
        return reply;
    }
    if (!('id' in request))
        return null; // a notification: nothing to answer
    reply.id = request.id;
    try {
        reply.result = respond(request.method, request.params ?? {});
    } catch (error) {
        reply.error = error instanceof RpcError
            ? { code: error.code, message: error.message }
            : { code: -32602, message: 'Invalid parameters' };
    }
    return reply;
}

// Codex closing the pipe is a normal shutdown, not a crash.
process.stdout.on('error', () => process.exit(0));

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', (line) => {
    const reply = handle(line);
    if (reply)
        process.stdout.write(`${JSON.stringify(reply)}\n`);
});
