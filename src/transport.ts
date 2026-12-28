import http from 'node:http'
import https from 'node:https'
import { Readable } from 'node:stream'

/**
 * One request handed to the transport.
 *
 * `body` stays a string so the test seam (`fetchImpl`) can keep inspecting the
 * serialized JSON exactly as before; the node transport encodes it once.
 */
export interface TransportRequest {
  url: string
  method: string
  headers: Record<string, string>
  body: string
  signal: AbortSignal
}

/**
 * One in-flight attempt.
 *
 * `sent` resolves when the request body has been fully handed to the OS — the
 * signal the upload timer needs. `response` resolves with the response headers.
 */
export interface TransportAttempt {
  readonly sent: Promise<void>
  readonly response: Promise<Response>
}

export type Transport = (request: TransportRequest) => TransportAttempt

const PROXY_ENV_NAMES = [
  'http_proxy', 'HTTP_PROXY',
  'https_proxy', 'HTTPS_PROXY',
  'no_proxy', 'NO_PROXY',
  'all_proxy', 'ALL_PROXY',
] as const

function proxyEnvSnapshot(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {}
  for (const name of PROXY_ENV_NAMES) env[name] = process.env[name]
  return env
}

type ProxyEnvOptions = { proxyEnv?: Record<string, string | undefined> }

let cachedEnvKey = ''
let cachedHttpAgent: http.Agent | undefined
let cachedHttpsAgent: https.Agent | undefined

function agentsFor(env: Record<string, string | undefined>): { http: http.Agent; https: https.Agent } {
  const key = JSON.stringify(env)
  if (key !== cachedEnvKey || cachedHttpAgent === undefined || cachedHttpsAgent === undefined) {
    cachedHttpAgent = new http.Agent({ keepAlive: true, proxyEnv: env } as http.AgentOptions & ProxyEnvOptions)
    cachedHttpsAgent = new https.Agent({ keepAlive: true, proxyEnv: env } as https.AgentOptions & ProxyEnvOptions)
    cachedEnvKey = key
  }
  return { http: cachedHttpAgent, https: cachedHttpsAgent }
}

/**
 * The production transport: `node:http`/`node:https` with the proxy policy
 * DSH publishes into the environment.
 *
 * `fetch` cannot report when the request body actually left the process — it
 * resolves the body stream once undici has buffered it, which for a small body
 * happens before the connection is even opened. `http.ClientRequest`'s
 * `'finish'` event is the real signal: the last byte has been handed to the OS.
 */
export const nodeTransport: Transport = (request) => {
  const url = new URL(request.url)
  const isHttps = url.protocol === 'https:'
  const mod = isHttps ? https : http
  const agent = isHttps ? agentsFor(proxyEnvSnapshot()).https : agentsFor(proxyEnvSnapshot()).http

  let resolveSent!: () => void
  const sent = new Promise<void>((resolve) => { resolveSent = resolve })

  const response = new Promise<Response>((resolve, reject) => {
    const req = mod.request(url, {
      method: request.method,
      headers: request.headers,
      agent,
      signal: request.signal,
    }, (res) => {
      try {
        const headers = new Headers()
        for (const [key, value] of Object.entries(res.headers)) {
          if (value === undefined) continue
          if (Array.isArray(value)) for (const v of value) headers.append(key, v)
          else headers.set(key, value)
        }
        const status = res.statusCode ?? 0
        const init = res.statusMessage === undefined
          ? { status, headers }
          : { status, statusText: res.statusMessage, headers }
        if (status === 204 || status === 205 || status === 304) {
          res.resume()
          resolve(new Response(null, init))
          return
        }
        const body = Readable.toWeb(res) as ReadableStream<Uint8Array>
        resolve(new Response(body, init))
      } catch (error) {
        reject(error)
      }
    })
    req.on('finish', () => resolveSent())
    req.on('error', (error) => { resolveSent(); reject(error) })
    req.end(request.body)
  })

  return { sent, response }
}

/**
 * Wrap an injected `fetch` as a transport, so tests that mock `fetchImpl` keep
 * working. `fetch` has no "body sent" signal, so `sent` resolves immediately —
 * the upload timer is not exercised on this path.
 */
export function fetchTransport(fetchImpl: typeof fetch): Transport {
  return (request) => ({
    sent: Promise.resolve(),
    response: fetchImpl(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      duplex: 'half',
      signal: request.signal,
    } as RequestInit),
  })
}

/** The native fetch, captured before any host plugin can replace it. */
const nativeFetch = globalThis.fetch

/**
 * The default chat transport: the node transport, unless something replaced
 * `globalThis.fetch` (a host plugin's interceptor), in which case that
 * interceptor must see the request.
 */
export const defaultTransport: Transport = (request) => {
  if (globalThis.fetch !== nativeFetch) return fetchTransport(globalThis.fetch)(request)
  return nodeTransport(request)
}
