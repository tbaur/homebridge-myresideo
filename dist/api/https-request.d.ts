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
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage, RequestOptions } from 'node:http';
/** Opens a request. `https.request` in the plugin, `http.request` in tests. */
export type OpenRequest = (url: URL, options: RequestOptions, callback: (response: IncomingMessage) => void) => ClientRequest;
export interface HttpsRequestInit {
    method: 'GET' | 'POST';
    headers: Record<string, string>;
    /** Request body, sent as UTF-8. */
    body?: string;
    /** Total time allowed for the whole exchange, body included. */
    timeoutMs: number;
    /** The largest response body accepted. */
    maxBodyBytes: number;
    /** How error messages name the request, such as `Request` or `Token request`. */
    label: string;
    /** Opens the request. Defaults to `https.request`. */
    open?: OpenRequest;
}
export interface HttpsResponse {
    status: number;
    body: string;
    headers: IncomingHttpHeaders;
}
/**
 * Send one request and read the whole response.
 *
 * Rejects with {@link TimeoutError} when the deadline passes, and with
 * {@link NetworkError} when the connection fails, closes before the response
 * is complete, or sends more than `maxBodyBytes`. It settles exactly once.
 */
export declare function sendHttpsRequest(url: URL, init: HttpsRequestInit): Promise<HttpsResponse>;
//# sourceMappingURL=https-request.d.ts.map