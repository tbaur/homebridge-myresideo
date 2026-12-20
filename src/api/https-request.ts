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

import { Buffer } from 'node:buffer'
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage, RequestOptions } from 'node:http'
import { request as httpsRequest } from 'node:https'

import { NetworkError, TimeoutError } from '../errors'

/** Opens a request. `https.request` in the plugin, `http.request` in tests. */
export type OpenRequest = (
  url: URL,
  options: RequestOptions,
  callback: (response: IncomingMessage) => void,
) => ClientRequest

export interface HttpsRequestInit {
  method: 'GET' | 'POST'
  headers: Record<string, string>
  /** Request body, sent as UTF-8. */
  body?: string
  /** Total time allowed for the whole exchange, body included. */
  timeoutMs: number
  /** The largest response body accepted. */
  maxBodyBytes: number
  /** How error messages name the request, such as `Request` or `Token request`. */
  label: string
  /** Opens the request. Defaults to `https.request`. */
  open?: OpenRequest
}

export interface HttpsResponse {
  status: number
  body: string
  headers: IncomingHttpHeaders
}

/**
 * Send one request and read the whole response.
 *
 * Rejects with {@link TimeoutError} when the deadline passes, and with
 * {@link NetworkError} when the connection fails, closes before the response
 * is complete, or sends more than `maxBodyBytes`. It settles exactly once.
 */
export function sendHttpsRequest(url: URL, init: HttpsRequestInit): Promise<HttpsResponse> {
  const open = init.open ?? httpsRequest
  return new Promise<HttpsResponse>((resolve, reject) => {
    let settled = false

    const finish = (outcome: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(deadline)
      outcome()
    }
    const fail = (error: Error): void => {
      finish(() => {
        req.destroy()
        reject(error)
      })
    }

    const req = open(url, { method: init.method, headers: init.headers }, (res) => {
      const chunks: Buffer[] = []
      let total = 0
      res.on('data', (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        total += buf.length
        if (total > init.maxBodyBytes) {
          res.destroy()
          fail(new NetworkError(`${init.label} failed: the response body exceeded the ${init.maxBodyBytes}-byte limit`))
          return
        }
        chunks.push(buf)
      })
      res.on('end', () => {
        finish(() => resolve({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString('utf8'),
          headers: res.headers,
        }))
      })
      // A connection that drops mid-body surfaces as an `aborted` error here,
      // or only as `close`. Both get the same plain message.
      const dropped = `${init.label} failed: the connection closed before the response was complete`
      res.on('error', (err: Error) => {
        fail(new NetworkError(res.complete ? `${init.label} failed: ${err.message}` : dropped, { cause: err }))
      })
      res.on('close', () => {
        if (!res.complete) {
          fail(new NetworkError(dropped))
        }
      })
    })

    const deadline = setTimeout(() => {
      fail(new TimeoutError(`${init.label} timed out after ${init.timeoutMs}ms`))
    }, init.timeoutMs)
    req.on('error', (err: Error) => {
      fail(new NetworkError(`${init.label} failed: ${err.message}`, { cause: err }))
    })
    if (init.body !== undefined) {
      req.write(init.body)
    }
    req.end()
  })
}
