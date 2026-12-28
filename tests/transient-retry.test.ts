/** Bounded transient-retry budget tests (node:test, zero extra deps). */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  THROTTLED_CODE,
  TRANSIENT_MAX_RETRIES,
  absorbTransientFailure,
  resetTransientFailures,
  transientBudgetMessage,
} from '../src/transient-retry.ts'

test('TRANSIENT_MAX_RETRIES caps ordinary transient errors at 3 attempts per step', () => {
  assert.equal(TRANSIENT_MAX_RETRIES, 3)
  assert.equal(THROTTLED_CODE, 'THROTTLED')

  for (const code of ['EMPTY_RESPONSE', 'REASONING_LIMIT', 'SERVER', 'THROTTLED']) {
    const agent = {}
    assert.equal(absorbTransientFailure(agent, code), 'retry', `${code} #1`)
    assert.equal(absorbTransientFailure(agent, code), 'retry', `${code} #2`)
    assert.equal(absorbTransientFailure(agent, code), 'retry', `${code} #3`)
    assert.equal(absorbTransientFailure(agent, code), 'exhausted', `${code} #4`)
  }
})

test('header timeouts are bounded by the header streak, not the transient budget', () => {
  // `TIMEOUT` is produced only by the header-timeout path, which already has
  // its own `headerTimeoutMaxRetries` streak. Counting it here too made the
  // smaller budget silently win: raising headerTimeoutMaxRetries above
  // transientMaxRetries had no effect and the terminal message degraded to the
  // generic transient one.
  const agent = {}
  for (let i = 0; i < 10; i += 1) {
    assert.equal(absorbTransientFailure(agent, 'TIMEOUT'), 'ignored', `TIMEOUT #${i + 1} must not consume the transient budget`)
  }
  // The transient budget is untouched: another code still gets its full three retries.
  assert.equal(absorbTransientFailure(agent, 'SERVER'), 'retry')
  assert.equal(absorbTransientFailure(agent, 'SERVER'), 'retry')
  assert.equal(absorbTransientFailure(agent, 'SERVER'), 'retry')
  assert.equal(absorbTransientFailure(agent, 'SERVER'), 'exhausted')
})

test('rate-limit windows, transport failures, and non-retryable codes bypass the transient budget', () => {
  const agent = {}
  for (const code of ['RATE_LIMIT', 'TRANSPORT', 'CONTEXT_WINDOW_EXCEEDED', 'INVALID_CREDENTIAL', 'OUTPUT_TOKEN_LIMIT']) {
    assert.equal(absorbTransientFailure(agent, code), 'ignored', `${code} must not consume transient budget`)
  }
  // None of those consumed budget slots.
  assert.equal(absorbTransientFailure(agent, 'SERVER'), 'retry')
  assert.equal(absorbTransientFailure(agent, 'SERVER'), 'retry')
  assert.equal(absorbTransientFailure(agent, 'SERVER'), 'retry')
  assert.equal(absorbTransientFailure(agent, 'SERVER'), 'exhausted')
})

test('budgets are isolated per agent and cleared by resetTransientFailures', () => {
  const first = {}
  const second = {}
  for (let i = 0; i < TRANSIENT_MAX_RETRIES; i += 1) {
    assert.equal(absorbTransientFailure(first, 'SERVER'), 'retry')
  }
  assert.equal(absorbTransientFailure(first, 'SERVER'), 'exhausted')
  assert.equal(absorbTransientFailure(second, 'SERVER'), 'retry')

  resetTransientFailures(first)
  assert.equal(absorbTransientFailure(first, 'SERVER'), 'retry')
})

test('transientBudgetMessage includes the retry cap, error code, and underlying cause', () => {
  const text = transientBudgetMessage('SERVER', 'HTTP 520 upstream failure')
  assert.match(text, /3/)
  assert.match(text, /SERVER/)
  assert.match(text, /HTTP 520 upstream failure/)
})

test('临时故障预算可配置', () => {
  const agent = {}
  assert.equal(absorbTransientFailure(agent, 'SERVER', 1), 'retry')
  assert.equal(absorbTransientFailure(agent, 'SERVER', 1), 'exhausted')
  assert.equal(absorbTransientFailure({}, 'SERVER', 0), 'exhausted')
})
