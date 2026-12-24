/**
 * dsh-ask-user-timed —— 给 `ask_user_question` 设一个期限，到点作废。
 *
 * 要解决的问题：随附 preset 暴露的是阻塞式 `ask_user_question`。用户不在电脑旁时
 * 没人回答，工具调用就一直挂着，turn 永远停在「进行中」，只能手动停止，停止后
 * 报的还是误导性的 ASK_ABORTED。
 *
 * 语义：**超时即作废**。到期仍无人作答，就中止这次等待，问题从待答集合里撤掉，
 * 卡片不再挂着。不做「挂起等迟到回答」：用户回来时面对一个已经过期的待答问题，
 * 答下去会把答案插进一个可能已经跑偏的会话，比丢掉这个答案更糟。
 *
 * 做法：不改 preset、也不重新注册工具，只挂 `tools/execute` 这个文档化的 waterfall，
 * 把本次调用的 `exec.signal` 换成一个带期限的融合信号。期限一到信号中止，工具内部的
 * 等待随之 reject、问题被撤销；本插件再把到期的结果替换成话术正文。
 *
 * 为什么不用 `mode: timed`：那个模式只能配在 preset 内部的插件行上，profile 的 patch
 * 层够不到嵌套条目，想让就得复述整份 preset 声明，之后每次升级都要重新 diff。
 *
 * @module dsh-ask-user-timed
 */

/** Cordis 插件名，也是 profile patch 里的 row id。 */
export const name = 'ask-user-timed'

/** 只需要 tools 服务：监听它的执行 waterfall。 */
export const inject = ['tools']

/** 被接管的工具名。 */
const TOOL_NAME = 'ask_user_question'

/** 默认期限（秒）：5 分钟，用户指定。 */
const DEFAULT_TIMEOUT_SECONDS = 300

/** 期限上限（秒）。 */
const MAX_TIMEOUT_SECONDS = 2_147_483

/** 结构化结果里带上的错误码，便于重试/策略插件按 code 路由。 */
const CODE = 'ASK_TIMEOUT'

/**
 * 给上游信号套一个期限。
 *
 * 上游中止（用户手动停止、turn 被取消）时原样向上传播，`timedOut` 保持 false，
 * 调用方据此区分「期限到了」和「调用方自己取消」。
 *
 * @param {AbortSignal} upstream - 本次调用原本的信号。
 * @param {number} timeoutMs - 期限毫秒数。
 * @returns {{ signal: AbortSignal, timedOut: () => boolean, dispose: () => void }}
 */
function withDeadline(upstream, timeoutMs) {
  const controller = new AbortController()
  // 先到的原因决定结果：到期与上游取消谁先发生就认谁，后来的不覆盖。
  // 只记一个布尔量的实现会在「取消恰好落在定时器已触发」的窗口里把取消报成超时。
  /** @type {'timeout' | 'cancel' | undefined} */
  let cause
  /** @type {Error | undefined} */
  let timeoutError

  const timer = setTimeout(() => {
    if (cause !== undefined) return
    cause = 'timeout'
    timeoutError = new Error(CODE)
    controller.abort(timeoutError)
  }, timeoutMs)

  const forward = () => {
    if (cause !== undefined) return
    cause = 'cancel'
    clearTimeout(timer)
    controller.abort(upstream.reason)
  }
  if (upstream.aborted) forward()
  else upstream.addEventListener('abort', forward, { once: true })

  return {
    signal: controller.signal,
    timedOut: () => cause === 'timeout',
    timeoutError: () => timeoutError,
    dispose() {
      clearTimeout(timer)
      upstream.removeEventListener('abort', forward)
    },
  }
}

/**
 * Is this downstream failure the deadline's own abort (possibly wrapped)?
 * Only then may it become the timeout notice; any other failure after the
 * deadline is a real failure and must surface as itself.
 *
 * @param {unknown} error
 * @param {{ timeoutError: () => (Error | undefined) }} deadline
 */
function isDeadlineAbort(error, deadline) {
  const own = deadline.timeoutError()
  return error === own || error?.name === 'AbortError' || error?.cause === own
}

/**
 * 超时后给模型的默认话术：明确标注为系统提示、说明用户未在超时时间内回答，
 * 避免模型把超时通知误当成用户的批评或回答而道歉。
 * 可用配置的 `message` 整体替换。
 */
const DEFAULT_MESSAGE = '[系统提示] ask_user_question 已超时：用户没有在超时时间内回答这个问题，'
  + '这次提问已作废，没有收到用户答复。'
  + '这条提示由系统自动生成，不是用户的发言，也不代表用户对你的批评、否定或不满；'
  + '请不要因此道歉，也不要把这条提示当成用户的回答。'
  + '请重新审视这个问题：从工程角度看，它应该如何解决？这个问题应该问吗？'
  + '在不涉及需求变更和业务取舍的情况下，它是否有唯一的最佳答案？'
  + '如果是，你应该执行最佳做法继续推进，而不是进行走过场式的提问。'

/**
 * 期限到了之后交给模型的结果。
 *
 * 走失败通道，是因为管道只对失败结果保留 wrapper 自写的正文：成功结果一律被
 * `createSuccessResult` 用工具自己的 schema 重校验、用 render 重算 content。
 * 这是最小的代价——不改工具定义、不复制 schema、不碰运行时私有字段。
 *
 * @param {string | undefined} template - 配置的自定义话术。
 * @returns {Record<string, any>} 工具执行结果。
 */
function timeoutResult(template) {
  const text = template ?? DEFAULT_MESSAGE
  return {
    isError: true,
    content: [{ type: 'text', text }],
    error: {
      message: text,
      info: { name: 'UserQuestionTimeout', code: CODE },
    },
    meta: { code: CODE },
  }
}

/**
 * 校验并归一期限秒数。
 * @param {unknown} seconds - 配置给出的秒数。
 * @returns {number} 合法的秒数。
 */
function validateTimeout(seconds) {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_TIMEOUT_SECONDS) {
    throw new Error('timeout must be a positive integer up to 2147483 seconds')
  }
  return /** @type {number} */ (seconds)
}

/**
 * 校验自定义话术。
 * @param {unknown} message - 配置给出的话术。
 * @returns {string | undefined} 合法话术，未配置时返回 undefined。
 */
function validateMessage(message) {
  if (message === undefined) return undefined
  if (typeof message !== 'string' || message.trim() === '') {
    throw new Error('message must be a non-empty string when set')
  }
  return message
}

/**
 * 安装插件：每次 `ask_user_question` 执行前套上期限。
 * @param {any} ctx - 宿主插件上下文。
 * @param {{ timeout?: number, message?: string }} [config] - 期限秒数与超时话术。
 */
export function apply(ctx, config = {}) {
  const timeoutSeconds = validateTimeout(config.timeout ?? DEFAULT_TIMEOUT_SECONDS)
  const timeoutMs = timeoutSeconds * 1000
  const template = validateMessage(config.message)

  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name !== TOOL_NAME) return next()

    const upstream = exec.signal
    let deadline
    try {
      deadline = withDeadline(upstream, timeoutMs)
      // waterfall 只允许改 `exec.signal`；registry 会在工具体执行前把它与调用方信号
      // 重新融合，所以这里替换不会切断调用方自己的取消。
      exec.signal = deadline.signal
      const result = await next()
      return deadline.timedOut() ? timeoutResult(template) : result
    } catch (error) {
      // 只有期限自己的中止才换成超时话术；期限之后冒出的其他失败（下游 wrapper
      // 在清理阶段抛错也算）是真失败，原样上抛，不许伪装成「用户没回答」。
      if (deadline?.timedOut() && isDeadlineAbort(error, deadline)) return timeoutResult(template)
      throw error
    } finally {
      if (deadline !== undefined) {
        exec.signal = upstream
        deadline.dispose()
      }
    }
  })
}
