import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { nodeTransport } from '../src/transport.ts'

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as { port: number }).port)
    })
  })
}

test('nodeTransport posts the body and resolves sent before the response', async () => {
  let received = ''
  const server = http.createServer((req, res) => {
    req.on('data', (chunk) => { received += chunk })
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('ok')
    })
  })
  const port = await listen(server)
  try {
    const attempt = nodeTransport({
      url: `http://127.0.0.1:${port}/x`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"a":1}',
      signal: new AbortController().signal,
    })
    await attempt.sent
    const response = await attempt.response
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'ok')
    assert.equal(received, '{"a":1}')
  } finally {
    server.close()
  }
})

test('nodeTransport routes through HTTP_PROXY from the environment', async () => {
  const target = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('target-ok')
  })
  const targetPort = await listen(target)

  let proxyHits = 0
  const proxy = http.createServer((req, res) => {
    proxyHits++
    const url = new URL(req.url ?? '')
    const upstream = http.request({
      host: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: req.method,
      headers: req.headers,
    }, (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
      upstreamRes.pipe(res)
    })
    req.pipe(upstream)
  })
  const proxyPort = await listen(proxy)

  const previous = process.env.HTTP_PROXY
  process.env.HTTP_PROXY = `http://127.0.0.1:${proxyPort}`
  try {
    const attempt = nodeTransport({
      url: `http://127.0.0.1:${targetPort}/x`,
      method: 'GET',
      headers: {},
      body: '',
      signal: new AbortController().signal,
    })
    await attempt.sent
    const response = await attempt.response
    assert.equal(await response.text(), 'target-ok')
    assert.equal(proxyHits, 1)
  } finally {
    if (previous === undefined) delete process.env.HTTP_PROXY
    else process.env.HTTP_PROXY = previous
    target.close()
    proxy.close()
  }
})
