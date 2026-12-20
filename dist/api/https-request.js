"use strict";
/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview One HTTPS request with a total deadline.
 *
 * Node's `timeout` option only notices a socket that goes quiet. A response
 * that keeps sending a byte now and then never trips it, and a connection that
 * drops partway through the body ends the request without an `end` or an
 * `error` on the request. Either case left a poll waiting forever, so polling
 * stopped and nothing was logged. This sends the request with one deadline
 * that covers connecting, the headers and the whole body, and it settles on a
 * response that closes before it is complete.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.sendHttpsRequest = sendHttpsRequest;
const node_buffer_1 = require("node:buffer");
const node_https_1 = require("node:https");
const errors_1 = require("../errors");
/**
 * Send one request and read the whole response.
 *
 * Rejects with {@link TimeoutError} when the deadline passes, and with
 * {@link NetworkError} when the connection fails, closes before the response
 * is complete, or sends more than `maxBodyBytes`. It settles exactly once.
 */
function sendHttpsRequest(url, init) {
    const open = init.open ?? node_https_1.request;
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (outcome) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(deadline);
            outcome();
        };
        const fail = (error) => {
            finish(() => {
                req.destroy();
                reject(error);
            });
        };
        const req = open(url, { method: init.method, headers: init.headers }, (res) => {
            const chunks = [];
            let total = 0;
            res.on('data', (chunk) => {
                const buf = node_buffer_1.Buffer.isBuffer(chunk) ? chunk : node_buffer_1.Buffer.from(chunk);
                total += buf.length;
                if (total > init.maxBodyBytes) {
                    res.destroy();
                    fail(new errors_1.NetworkError(`${init.label} failed: the response body exceeded the ${init.maxBodyBytes}-byte limit`));
                    return;
                }
                chunks.push(buf);
            });
            res.on('end', () => {
                finish(() => resolve({
                    status: res.statusCode ?? 0,
                    body: node_buffer_1.Buffer.concat(chunks).toString('utf8'),
                    headers: res.headers,
                }));
            });
            // A connection that drops mid-body surfaces as an `aborted` error here,
            // or only as `close`. Both get the same plain message.
            const dropped = `${init.label} failed: the connection closed before the response was complete`;
            res.on('error', (err) => {
                fail(new errors_1.NetworkError(res.complete ? `${init.label} failed: ${err.message}` : dropped, { cause: err }));
            });
            res.on('close', () => {
                if (!res.complete) {
                    fail(new errors_1.NetworkError(dropped));
                }
            });
        });
        const deadline = setTimeout(() => {
            fail(new errors_1.TimeoutError(`${init.label} timed out after ${init.timeoutMs}ms`));
        }, init.timeoutMs);
        req.on('error', (err) => {
            fail(new errors_1.NetworkError(`${init.label} failed: ${err.message}`, { cause: err }));
        });
        if (init.body !== undefined) {
            req.write(init.body);
        }
        req.end();
    });
}
//# sourceMappingURL=https-request.js.map