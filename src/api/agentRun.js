function llmBase() {
  return (import.meta.env.VITE_LLM_API_BASE || '/v1').replace(/\/$/, '')
}

function normalizePendingList(raw) {
  if (!raw) return []
  if (Array.isArray(raw)) return raw.filter((item) => item && typeof item === 'object')
  if (typeof raw === 'object') return [raw]
  return []
}

/** 把 SSE data 文本转成对象；失败则返回 null */
function toFrameObject(raw) {
  const text = String(raw ?? '').trim()
  if (!text || text === '[DONE]') return null
  const jsonText = text.startsWith('data:') ? text.slice(5).trimStart() : text
  try {
    return JSON.parse(jsonText)
  } catch {
    return null
  }
}

function pickInputRequest(parsed) {
  if (!parsed || typeof parsed !== 'object') return null
  const candidates = [
    parsed.inputRequest,
    parsed.progress?.inputRequest,
    parsed.algorithm_group?.inputRequest,
    parsed.data?.inputRequest,
    parsed.execution?.inputRequest,
  ]
  for (const item of candidates) {
    if (item && typeof item === 'object') return item
  }
  return null
}

function logBoundaryNumberingRule(parsed) {
  const inputRequest = pickInputRequest(parsed)
  const kind = String(inputRequest?.kind || '')
  if (kind !== 'boundary_numbering_rule' && kind !== 'aligned_boundary') return
  console.log(
    `%c[start-workflow] inputRequest.kind = "${kind}"`,
    'color:#ff4d4f;font-weight:700',
    {
      inputRequest,
      boundaryPreview: pickBoundaryPreview(parsed),
      taskId: parsed?.taskId || '',
      boundaryRevision: parsed?.boundaryRevision ?? null,
    },
  )
}

function pickBoundaryPreview(parsed) {
  if (!parsed || typeof parsed !== 'object') return null
  const sources = [parsed, parsed.progress, parsed.data]
  const keys = ['boundaryPreview', 'alignedBoundary', 'alignedPreview', 'preview']
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue
    for (const key of keys) {
      const preview = source[key]
      if (preview && typeof preview === 'object') return preview
    }
  }
  return null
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

function unwrapTaskSnapshot(json) {
  if (!json || typeof json !== 'object') return null
  const looksLikeSnapshot =
    json.object === 'agent_workflow' ||
    json.taskId ||
    json.pendingPublications ||
    json.algorithm ||
    json.publicationStatus
  if (looksLikeSnapshot) return json
  if (json.data && typeof json.data === 'object') return unwrapTaskSnapshot(json.data)
  return json
}

/** GET /v1/workflow-tasks/{task_id}：刷新后的进度与待登记成果 */
export async function fetchWorkflowTaskSnapshot(taskId, { signal } = {}) {
  const id = String(taskId || '').trim()
  if (!id) throw new Error('缺少 taskId')
  const url = `${llmBase()}/workflow-tasks/${encodeURIComponent(id)}`
  const token = localStorage.getItem('token')
  const headers = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`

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
      `读取任务进度失败（${response.status}）`
    throw new Error(message)
  }
  return unwrapTaskSnapshot(json)
}

function normalizeNodeStatus(status) {
  const value = String(status || '').trim().toLowerCase()
  if (!value) return ''
  if (value === 'success' || value === 'completed' || value === 'succeeded') return 'succeeded'
  if (value === 'error' || value === 'cancelled' || value === 'canceled' || value === 'failed') return 'failed'
  if (
    value === 'queued' ||
    value === 'running' ||
    value === 'awaiting_publication' ||
    value === 'preparing_publication' ||
    value === 'finalizing_publication' ||
    value === 'ready_to_continue'
  ) {
    return 'running'
  }
  return value
}

function indexAlgorithmNodes(node, map = new Map()) {
  if (!node || typeof node !== 'object') return map
  const id = String(node.id || '').trim()
  if (id) map.set(id, node)
  const children = Array.isArray(node.children) ? node.children : []
  children.forEach((child) => indexAlgorithmNodes(child, map))
  return map
}

/** 按节点 id 把快照进度写回本地算法树 */
export function mergeAlgorithmProgress(localRoot, remoteRoot) {
  if (!localRoot || !remoteRoot) return
  const localMap = indexAlgorithmNodes(localRoot)

  function walk(remote) {
    if (!remote || typeof remote !== 'object') return
    const id = String(remote.id || '').trim()
    const local = id ? localMap.get(id) : null
    if (local) {
      const status = normalizeNodeStatus(remote.status)
      if (status) local.status = status
      if (remote.progress != null && Number.isFinite(Number(remote.progress))) {
        local.progress = Math.max(0, Math.min(100, Math.round(Number(remote.progress))))
      }
      if (remote.stage != null) local.stage = remote.stage
      if (remote.message != null) local.message = remote.message
    }
    const children = Array.isArray(remote.children) ? remote.children : []
    children.forEach(walk)
  }

  walk(remoteRoot)
}

/** GET /v1/agent-runs/{event_id} 进度快照（含 pendingPublications） */
export async function fetchAgentRunSnapshot(eventId, { signal } = {}) {
  const id = String(eventId || '').trim()
  if (!id) throw new Error('缺少 event_id')
  const url = `${llmBase()}/agent-runs/${encodeURIComponent(id)}`
  const token = localStorage.getItem('token')
  const headers = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`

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

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body,
    signal,
  })

  const contentType = response.headers.get('content-type') || ''

  if (!response.ok) {
    let detail = ''
    try {
      detail = await response.text()
    } catch {
      detail = ''
    }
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
    try {
      const json = JSON.parse(text)
      console.log('[start-workflow]', json)
      logBoundaryNumberingRule(json)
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

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  const emitData = (eventName, raw) => {
    if (raw === '[DONE]') {
      onEvent?.({ type: 'done' })
      return true
    }

    const parsed = toFrameObject(raw)
    if (!parsed) return false
    console.log('[start-workflow]', parsed)
    logBoundaryNumberingRule(parsed)

    if (parsed?.error) {
      const message = parsed.error?.message || parsed.error?.code || '执行失败'
      onEvent?.({ type: 'error', error: message })
      return true
    }

    const type = parsed?.type || eventName
    if (type === 'algorithm_group' || parsed?.algorithm_group) {
      const group = parsed.algorithm_group || parsed
      onEvent?.({
        type: 'algorithm_group',
        group,
        raw: parsed,
      })
      return false
    }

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
      const inputRequest = pickInputRequest(parsed)
      const boundaryPreview = pickBoundaryPreview(parsed)
      onEvent?.({
        type: 'progress',
        eventId: parsed.event_id || '',
        status: parsed.status || '',
        algorithm: parsed.algorithm || null,
        pendingPublications,
        pendingPublication: pendingPublications[0] || null,
        inputRequest,
        boundaryPreview,
        boundaryRevision: parsed.boundaryRevision ?? parsed.progress?.boundaryRevision ?? null,
        taskId: parsed.taskId || parsed.progress?.taskId || '',
        raw: parsed,
      })
      return false
    }

    return false
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      const text = decoder.decode(value, { stream: true })
      buffer += text

      // 优先按 SSE 空行分帧；同时兼容仅用换行分隔的 JSON
      const chunks = buffer.split(/\r?\n\r?\n/)
      buffer = chunks.pop() || ''
      for (const chunk of chunks) {
        const frame = parseSseBlock(chunk)
        if (!frame) continue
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
    throw error
  }

  if (buffer.trim()) {
    const frame = parseSseBlock(buffer)
    if (frame) emitData(frame.event, frame.data)
    else if (buffer.trim().startsWith('{')) emitData('progress', buffer.trim())
  }

  onEvent?.({ type: 'done' })
}
