// Copyright (c) 2023-2025, Brandon Lehmann <brandonlehmann@gmail.com>
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

import { describe, it, before, after } from 'node:test';
import assert from 'assert';
import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import fetch from '../src/node';
import { HTTP_METHODS, HTTP_METHOD_BODY_REMOVE, toURLSearchParams } from '../src/helpers';

// Methods the fetch spec forbids clients from sending (undici rejects them),
// so they cannot be exercised against any echo endpoint and are skipped.
const UNSUPPORTED_METHODS = [
    'CONNECT',
    'TRACE',
    'PROPFIND',
    'PROPPATCH',
    'MKCOL',
    'COPY',
    'MOVE',
    'LOCK',
    'UNLOCK',
    'MKCALENDAR',
    'REPORT',
    'ACL',
    'SEARCH',
    'QUERY',
    'BIND',
    'UNBIND',
    'REBIND'
];

describe('Unit Tests', async () => {
    // In-process echo server replacing the former external webhook.site
    // dependency: POST /token mints a token, {METHOD} /{token} records the
    // request, and GET /token/{token}/requests returns them newest-first.
    const recorded = new Map<string, { method: string; content: string }[]>();
    let server: Server;
    let base_url = '';
    let token = '';
    const headers = {
        accept: 'application/json',
        'content-type': 'application/json',
        'X-Test': 'true'
    };

    const fetchRequests = async (formData = false): Promise<{
        method: string,
        body: any
    } | undefined> => {
        const response = await fetch(`${base_url}/token/${token}/requests?sorting=newest`, {
            headers
        });

        if (!response.ok) {
            throw new Error(`[${response.status}] ${response.url}: ${response.statusText}`);
        }

        const json: {
            data: {
                method: string;
                content: string;
            }[]
        } = await response.json();

        const value = json.data.shift();

        if (value) {
            let body: any | undefined;

            if (value.content.length !== 0) {
                if (!formData) {
                    body = JSON.parse(value.content);
                } else {
                    body = new URLSearchParams(value.content);
                }
            }

            return {
                method: value.method,
                body
            };
        }
    };

    before(async () => {
        server = createServer((request, response) => {
            const chunks: Buffer[] = [];

            request.on('data', chunk => chunks.push(chunk));
            request.on('end', () => {
                const url = request.url ?? '/';
                const json = (status: number, payload: unknown) => {
                    response.writeHead(status, { 'content-type': 'application/json' });
                    response.end(JSON.stringify(payload));
                };

                // mint a token
                if (request.method === 'POST' && url === '/token') {
                    const uuid = randomUUID();

                    recorded.set(uuid, []);

                    return json(200, { uuid });
                }

                // retrieve recorded requests (newest first)
                const retrieve = url.match(/^\/token\/([^/]+)\/requests/);

                if (request.method === 'GET' && retrieve) {
                    const list = recorded.get(retrieve[1]) ?? [];

                    return json(200, { data: [...list].reverse() });
                }

                // record an echoed request
                const echo = url.match(/^\/([^/?]+)$/);

                if (echo && recorded.has(echo[1])) {
                    recorded.get(echo[1])?.push({
                        method: request.method ?? '',
                        content: Buffer.concat(chunks).toString('utf8')
                    });

                    return json(200, { ok: true });
                }

                response.writeHead(404);
                response.end();
            });
        });

        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

        const { port } = server.address() as AddressInfo;

        base_url = `http://127.0.0.1:${port}`;

        const response = await fetch(`${base_url}/token`, {
            method: 'POST',
            headers
        });

        if (!response.ok) {
            throw new Error(`[${response.status}] ${response.url}: ${response.statusText}`);
        }

        token = (await response.json()).uuid;
    });

    after(async () => {
        await new Promise<void>((resolve, reject) =>
            server.close(error => error ? reject(error) : resolve()));
    });

    describe('JSON Tests', async () => {
        for (const method of HTTP_METHODS) {
            it(method, { skip: false }, async (t) => {
                if (UNSUPPORTED_METHODS.includes(method)) {
                    return t.skip('Unsupported HTTP method');
                }

                const body = { test: true, test_string: 'test', test_number: 3.9 };

                const response = await fetch(`${base_url}/${token}`, {
                    json: body,
                    timeout: 5_000,
                    method
                });

                assert.ok(response.ok);

                const validation = await fetchRequests();

                assert.ok(validation);

                assert.equal(method, validation.method);

                if (!HTTP_METHOD_BODY_REMOVE.includes(method)) {
                    assert.deepEqual(body, validation.body);
                }
            });
        }
    });

    describe('Form Data Tests', async () => {
        for (const method of HTTP_METHODS) {
            it(method, { skip: false }, async (t) => {
                if (UNSUPPORTED_METHODS.includes(method)) {
                    return t.skip('Unsupported HTTP method');
                }

                const body = { test: true, test_string: 'test', test_number: 3.9 };

                const response = await fetch(`${base_url}/${token}`, {
                    formData: body,
                    timeout: 5_000,
                    method
                });

                assert.ok(response.ok);

                const validation = await fetchRequests(true);

                assert.ok(validation);

                assert.equal(method, validation.method);

                if (!HTTP_METHOD_BODY_REMOVE.includes(method)) {
                    assert.deepEqual(toURLSearchParams(body), validation.body);
                }
            });
        }
    });
});
