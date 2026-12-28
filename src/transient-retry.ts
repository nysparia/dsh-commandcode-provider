/** 普通临时故障与额度窗口分开计数；预算按智能体的一次模型请求重置。 */
export const TRANSIENT_MAX_RETRIES = 3
/** 重试次数配置的上界（与 transportMaxRetries 共用同一合理性边界）。 */
export const MAX_RETRY_BUDGET = 50
export const THROTTLED_CODE = 'THROTTLED'
/** 流式响应中途长时间无事件：与“等响应头超时”分开计数。 */
export const STREAM_IDLE_TIMEOUT_CODE = 'STREAM_IDLE_TIMEOUT'
/** 服务端返回 HTTP 408：与客户端等响应头超时分开计数。 */
export const HTTP_408_CODE = 'HTTP_408'
// `TIMEOUT` 故意不在这里：它只由响应头超时产生，由 HeaderTimeoutHistory 的
// 连击计数（headerTimeoutMaxRetries）单独约束。两边都计数时，较小的那个会
// 静默截断另一个——把 headerTimeoutMaxRetries 调大也无效，而且终止文案会
// 退化成通用的 transient 提示，丢掉响应头超时的专门诊断。
const boundedCodes = new Set([
  'EMPTY_RESPONSE', 'REASONING_LIMIT', 'SERVER', THROTTLED_CODE,
  STREAM_IDLE_TIMEOUT_CODE, HTTP_408_CODE,
])
/** 每个智能体、每种错误码各自计数：不同故障不再互相消耗重试额度。 */
const counts = new WeakMap<object, Map<string, number>>()

export function absorbTransientFailure(
  agent: object,
  code: string,
  maxRetries: number = TRANSIENT_MAX_RETRIES,
): 'ignored' | 'retry' | 'exhausted' {
  if (!boundedCodes.has(code)) return 'ignored'
  let byCode = counts.get(agent)
  if (byCode === undefined) {
    byCode = new Map()
    counts.set(agent, byCode)
  }
  const used = byCode.get(code) ?? 0
  if (used >= maxRetries) return 'exhausted'
  byCode.set(code, used + 1)
  return 'retry'
}

export function resetTransientFailures(agent: object): void {
  counts.delete(agent)
}

export function transientBudgetMessage(
  code: string,
  message: string,
  maxRetries: number = TRANSIENT_MAX_RETRIES,
): string {
  return `Command Code 请求在 ${maxRetries} 次自动重试后仍失败，已停止重试（${code}）。`
    + '请稍后重新发送；若反复出现，请检查服务状态或请求耗时诊断。'
    + ` 原因：${message}`
}
