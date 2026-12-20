/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * Tests for the request helper against a real local server. nock's fake socket
 * cannot model a body that keeps trickling in or a connection that drops
 * partway through, so these run over plain HTTP on 127.0.0.1.
 */

import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

import nock from 'nock'

import { sendHttpsRequest, type HttpsRequestInit } from '../../src/api/https-request'
import { NetworkError, TimeoutError } from '../../src/errors'

let server: Server
let base: URL
let handle: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => res.end()

beforeAll(async () => {
  nock.enableNetConnect('127.0.0.1')
  server = createServer((req, res) => handle(req, res))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  base = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`)
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>(resolve => server.close(() => resolve()))
  nock.disableNetConnect()
})

function send(overrides: Partial<HttpsRequestInit> = {}, url: URL = base) {
  return sendHttpsRequest(url, {
    method: 'GET',
    headers: {},
    timeoutMs: 1000,
    maxBodyBytes: 1024,
    label: 'Request',
    open: httpRequest,
    ...overrides,
  })
}

describe('sendHttpsRequest', () => {
  it('returns the status, body and headers of a complete response', async () => {
    handle = (_req, res) => {
      res.writeHead(200, { 'x-test': 'yes' })
      res.end('{"ok":true}')
    }
    const res = await send()
    expect(res.status).toBe(200)
    expect(res.body).toBe('{"ok":true}')
    expect(res.headers['x-test']).toBe('yes')
  })

  it('sends the request body', async () => {
    handle = (req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => res.end(Buffer.concat(chunks)))
    }
    const res = await send({ method: 'POST', body: 'grant_type=refresh_token' })
    expect(res.body).toBe('grant_type=refresh_token')
  })

  it('times out a response that never starts', async () => {
    handle = () => undefined
    await expect(send({ timeoutMs: 100 })).rejects.toBeInstanceOf(TimeoutError)
  })

  it('times out a body that keeps trickling in', async () => {
    handle = (_req, res) => {
      res.writeHead(200)
      const drip = setInterval(() => res.write(' '), 20)
      res.on('close', () => clearInterval(drip))
    }
    await expect(send({ timeoutMs: 200 })).rejects.toBeInstanceOf(TimeoutError)
  })

  it('fails when the connection drops partway through the body', async () => {
    handle = (_req, res) => {
      res.writeHead(200)
      res.write('{"part')
      setTimeout(() => res.socket?.destroy(), 20)
    }
    const failure = send()
    await expect(failure).rejects.toBeInstanceOf(NetworkError)
    await expect(failure).rejects.toThrow('closed before the response was complete')
  })

  it('fails a body over the size limit', async () => {
    handle = (_req, res) => res.end('x'.repeat(100))
    await expect(send({ maxBodyBytes: 10 })).rejects.toBeInstanceOf(NetworkError)
  })

  it('fails when the server cannot be reached', async () => {
    const closed = createServer()
    await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve))
    const port = (closed.address() as AddressInfo).port
    await new Promise<void>(resolve => closed.close(() => resolve()))
    await expect(send({}, new URL(`http://127.0.0.1:${port}/`))).rejects.toBeInstanceOf(NetworkError)
  })
})
