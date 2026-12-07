'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const compiler = require('./compiler');

const PORT = Number(process.env.PORT || 3000);
const sessions = new Map();
const MAX_BODY = 1024 * 1024;
const MAX_SESSIONS = 100;
const SESSION_TTL_MS = 10 * 60 * 1000;
const mimeTypes = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };

function sendJson(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
}

function readJson(req) {
    return new Promise((resolve, reject) => {
        let body = '', size = 0;
        req.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_BODY) { reject(new Error('Request body exceeds 1 MiB')); req.destroy(); return; }
            body += chunk.toString('utf8');
        });
        req.on('end', () => {
            try { resolve(JSON.parse(body || '{}')); }
            catch (_) { reject(new Error('Request body must be valid JSON')); }
        });
        req.on('error', reject);
    });
}

function cleanupSessions(makeRoom = false) {
    const now = Date.now();
    for (const [id, session] of sessions) if (now - session.createdAt > SESSION_TTL_MS) sessions.delete(id);
    if (makeRoom) while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
}

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (req.method === 'POST' && url.pathname === '/compile') {
        try {
            cleanupSessions(true);
            const body = await readJson(req);
            if (typeof body.code !== 'string') return sendJson(res, 400, { backendError: 'Expected source code string in "code"' });
            const result = compiler.compile(body.code.replace(/\u00A0/g, ' '));
            if (!result.success) return sendJson(res, 200, { ...result, compilationSuccess: false, executionStatus: 'failed', runtimeOutput: '' });
            const id = randomUUID();
            const vm = result.vm;
            const { vm: _vm, execution: _initialExecution, ...compiledResult } = result;
            const execution = compiler.continueExecution(vm, String(body.input || ''));
            const response = { ...compiledResult, compilationSuccess: true,
                executionStatus: execution.runtimeError ? 'failed' : execution.waitingForInput ? 'waiting_for_input' : 'completed', ...execution };
            if (execution.waitingForInput) { sessions.set(id, { vm, createdAt: Date.now() }); response.sessionId = id; }
            return sendJson(res, 200, response);
        } catch (error) { return sendJson(res, 400, { backendError: error.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/resume') {
        try {
            const body = await readJson(req);
            cleanupSessions();
            const session = sessions.get(body.sessionId);
            if (!session) return sendJson(res, 404, { backendError: 'Execution session not found or already completed' });
            if (body.input !== undefined && typeof body.input !== 'string') return sendJson(res, 400, { backendError: 'Input must be text' });
            const chunk = body.input || '';
            const execution = compiler.continueExecution(session.vm, chunk + (chunk && !chunk.endsWith('\n') ? '\n' : ''));
            session.createdAt = Date.now();
            if (!execution.waitingForInput) sessions.delete(body.sessionId);
            return sendJson(res, 200, { compilationSuccess: true, executionStatus: execution.runtimeError ? 'failed' : execution.waitingForInput ? 'waiting_for_input' : 'completed', ...execution, sessionId: execution.waitingForInput ? body.sessionId : undefined });
        } catch (error) { return sendJson(res, 400, { backendError: error.message }); }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end('Method Not Allowed'); }

    let relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const root = path.resolve(__dirname), filePath = path.resolve(root, `.${relative}`);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
    fs.readFile(filePath, (error, content) => {
        if (error) { res.writeHead(404); return res.end('File Not Found'); }
        res.writeHead(200, { 'Content-Type': mimeTypes[path.extname(filePath)] || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        if (req.method === 'HEAD') return res.end();
        res.end(content);
    });
});

server.listen(PORT, () => console.log(`CompLite compiler running at http://localhost:${PORT}`));
server.on('error', error => {
    console.error(`CompLite server failed to listen: ${error.message}`);
    process.exitCode = 1;
});
