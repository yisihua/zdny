function llmBase() {
  return (import.meta.env.VITE_LLM_API_BASE || '/v1').replace(/\/$/, '')
}

const DEBUG = true

function log(...args) {
  if (!DEBUG) return
  console.log('[agent-runs]', ...args)
}

function normalizePendingList(raw) {
  if (!raw) return []
  if (Array.isArray(raw)) return raw.filter((item) => item && typeof item === 'object')
  if (typeof raw === 'object') return [raw]
  return []
}

function parseSseBlock(block) {
  const lines = String(block || '')
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line && !line.startsWith(':'))

  if (!lines.length) return null

  let event = 'message'
  const dataLines = []
  for (const line of lines) {
    if (line.startsWith('event:')) {
      event = line.slice(6).trim()
      continue
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart())
      continue
    }
    // 兼容没有 data: 前缀的纯 JSON 行
    if (line.startsWith('{') || line === '[DONE]') {
      dataLines.push(line)
    }
  }

  const data = dataLines.join('\n')
  if (!data) return null
  return { event, data }
}

/** 提交执行时去掉前端选择用的 files 字段 */
export function toAgentRunAlgorithm(node) {
  if (!node || typeof node !== 'object') return null
  return {
    id: node.id,
    name: node.name,
    description: node.description || '',
    inputs: Array.isArray(node.inputs)
      ? node.inputs.map((input) => {
          const { files, ...rest } = input || {}
          return { ...rest }
        })
      : [],
    children: Array.isArray(node.children)
      ? node.children.map(toAgentRunAlgorithm).filter(Boolean)
      : [],
  }
}

function resolveRunUrl(startUrl) {
  const raw = String(startUrl || '').trim()
  if (!raw) return `${llmBase()}/agent-runs`
  if (/^https?:\/\//i.test(raw)) return raw
  if (raw.startsWith('/v1/') || raw.startsWith('/api/')) return raw
  if (raw.startsWith('v1/') || raw.startsWith('api/')) return `/${raw}`
  return `${llmBase()}/${raw.replace(/^\//, '')}`
}

/** GET /v1/agent-runs/{event_id} 进度快照（含 pendingPublications） */
export async function fetchAgentRunSnapshot(eventId, { signal } = {}) {
  const id = String(eventId || '').trim()
  if (!id) throw new Error('缺少 event_id')
  const url = `${llmBase()}/agent-runs/${encodeURIComponent(id)}`
  const token = localStorage.getItem('token')
  const headers = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`

  log('snapshot request', { url })
  const response = await fetch(url, { method: 'GET', headers, signal })
  const text = await response.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  if (!response.ok) {
    const message =
      json?.detail ||
      json?.error?.message ||
      json?.message ||
      json?.msg ||
      `读取任务快照失败（${response.status}）`
    throw new Error(message)
  }
  log('snapshot response', {
    keys: json && typeof json === 'object' ? Object.keys(json) : [],
    status: json?.status || json?.progress?.status || '',
  })
  return json
}

/**
 * 触发算法执行：优先 POST workflowTask.startUrl（SSE）
 * body: { taskId, inputs?, algorithm?, recalculate? }，解析逻辑不变
 */
export async function streamAgentRun({
  taskId,
  recalculate,
  inputs,
  algorithm,
  startUrl,
  signal,
  onEvent,
}) {
  if (!taskId) throw new Error('缺少 taskId')

  const url = resolveRunUrl(startUrl)
  const bodyPayload = { taskId: String(taskId) }
  if (inputs && typeof inputs === 'object' && !Array.isArray(inputs)) {
    bodyPayload.inputs = inputs
  }
  if (algorithm && typeof algorithm === 'object') {
    bodyPayload.algorithm = algorithm
  }
  if (recalculate != null && recalculate !== '') {
    bodyPayload.recalculate = String(recalculate)
  }
  const body = JSON.stringify(bodyPayload)
  const token = localStorage.getItem('token')
  const headers = {
    Accept: 'text/event-stream',
    'Content-Type': 'application/json',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  }
  if (token) headers.Authorization = `Bearer ${token}`

  log('request (SSE)', {
    url,
    startUrl: startUrl || null,
    method: 'POST',
    headers,
    body: bodyPayload,
    bodyPreview: body.slice(0, 500),
  })

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body,
    signal,
  })

  const contentType = response.headers.get('content-type') || ''
  log('response meta (SSE)', {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    contentType,
    hasBody: Boolean(response.body),
  })

  if (!response.ok) {
    let detail = ''
    try {
      detail = await response.text()
    } catch {
      detail = ''
    }
    log('response error body', detail.slice(0, 1000))
    let message = `启动执行失败（${response.status}）`
    try {
      const json = JSON.parse(detail)
      message =
        json?.detail ||
        json?.error?.message ||
        json?.message ||
        json?.msg ||
        message
    } catch {
      if (detail && !detail.startsWith('<')) message = detail.slice(0, 200)
    }
    throw new Error(message)
  }

  if (!response.body) {
    throw new Error('浏览器不支持流式响应')
  }

  // startUrl 与 agent-runs 一样按 SSE 读流；仅在明确是单包 JSON 且不是 event-stream 时兜底
  const isExplicitJson =
    contentType.includes('application/json') && !contentType.includes('text/event-stream')
  if (isExplicitJson) {
    const text = await response.text()
    log('non-SSE json body', text.slice(0, 2000))
    try {
      const json = JSON.parse(text)
      if (json?.error) {
        onEvent?.({
          type: 'error',
          error: json.error?.message || json.error?.code || '执行失败',
        })
        return
      }
      if (json?.algorithm || json?.event_id) {
        onEvent?.({
          type: 'progress',
          eventId: json.event_id || '',
          status: json.status || '',
          algorithm: json.algorithm || null,
        })
        onEvent?.({ type: 'done' })
        return
      }
    } catch {
      // fall through to stream parse attempt below is impossible after text() consumed
    }
    throw new Error('执行接口返回了非流式 JSON，未包含 progress 数据')
  }

  log('reading SSE stream from', url)
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let chunkIndex = 0
  let frameCount = 0

  const emitData = (eventName, raw) => {
    log('frame', { eventName, rawPreview: String(raw).slice(0, 800) })
    frameCount += 1

    if (raw === '[DONE]') {
      log('done frame received')
      onEvent?.({ type: 'done' })
      return true
    }

    let parsed = null
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      log('frame JSON parse failed', { eventName, error: String(error), rawPreview: String(raw).slice(0, 300) })
      return false
    }

    if (parsed?.error) {
      const message = parsed.error?.message || parsed.error?.code || '执行失败'
      log('frame error', parsed.error)
      onEvent?.({ type: 'error', error: message })
      return true
    }

    const type = parsed?.type || eventName
    if (type === 'progress' || parsed?.algorithm || parsed?.event_id || parsed?.pendingPublications || parsed?.pendingPublication) {
      let pendingPublications = normalizePendingList(
        parsed.pendingPublications ?? parsed.pendingPublication,
      )
      if (!pendingPublications.length) {
        // 兼容嵌套在 progress / data 下的清单
        pendingPublications = normalizePendingList(
          parsed.progress?.pendingPublications ??
            parsed.progress?.pendingPublication ??
            parsed.data?.pendingPublications ??
            parsed.data?.pendingPublication,
        )
      }
      log('progress', {
        type,
        eventId: parsed.event_id || '',
        status: parsed.status || '',
        keys: Object.keys(parsed || {}),
        rootStatus: parsed.algorithm?.status,
        rootProgress: parsed.algorithm?.progress,
        rootOuts: parsed.algorithm?.outs,
        pendingPublicationCount: pendingPublications.length,
        pendingSample: pendingPublications[0]?.outputs?.[0] || null,
      })
      onEvent?.({
        type: 'progress',
        eventId: parsed.event_id || '',
        status: parsed.status || '',
        algorithm: parsed.algorithm || null,
        pendingPublications,
        pendingPublication: pendingPublications[0] || null,
        raw: parsed,
      })
      return false
    }

    log('ignored frame type', { type, keys: Object.keys(parsed || {}) })
    return false
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        log('stream reader done', { chunkIndex, frameCount, bufferLeft: buffer.length })
        break
      }

      const text = decoder.decode(value, { stream: true })
      chunkIndex += 1
      log('chunk', {
        index: chunkIndex,
        bytes: value?.byteLength || 0,
        textPreview: text.slice(0, 500),
        textLen: text.length,
      })
      buffer += text

      // 优先按 SSE 空行分帧；同时兼容仅用换行分隔的 JSON
      const chunks = buffer.split(/\r?\n\r?\n/)
      buffer = chunks.pop() || ''
      for (const chunk of chunks) {
        const frame = parseSseBlock(chunk)
        if (!frame) {
          log('empty/unparsed sse block', chunk.slice(0, 200))
          continue
        }
        if (emitData(frame.event, frame.data)) return
      }

      // 缓冲里可能是一行一个 JSON（无空行分隔）
      if (buffer.includes('\n')) {
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() || ''
        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed || trimmed.startsWith(':')) continue
          if (trimmed.startsWith('data:') || trimmed.startsWith('event:') || trimmed.startsWith('{') || trimmed === '[DONE]') {
            const frame = parseSseBlock(trimmed.startsWith('{') || trimmed === '[DONE]' ? `data: ${trimmed}` : trimmed)
            if (frame && emitData(frame.event, frame.data)) return
          }
        }
      }
    }
  } catch (error) {
    log('stream read error', error)
    throw error
  }

  if (buffer.trim()) {
    log('flush remaining buffer', buffer.slice(0, 800))
    const frame = parseSseBlock(buffer)
    if (frame) emitData(frame.event, frame.data)
    else if (buffer.trim().startsWith('{')) emitData('progress', buffer.trim())
  }

  log('stream finished', { chunkIndex, frameCount })
  onEvent?.({ type: 'done' })
}
