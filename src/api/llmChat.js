function llmBase() {
  return (import.meta.env.VITE_LLM_API_BASE || '/v1').replace(/\/$/, '')
}

export function llmSessionId(appSessionId) {
  const fixed = String(import.meta.env.VITE_LLM_SESSION_ID || 'sess_demo').trim()
  if (import.meta.env.VITE_LLM_USE_APP_SESSION === 'true' && appSessionId) {
    return String(appSessionId)
  }
  return fixed || 'sess_demo'
}

function normalizeNode(node) {
  if (!node || typeof node !== 'object') return null
  const inputs = Array.isArray(node.inputs)
    ? node.inputs.map((input) => ({
        ...input,
        files: Array.isArray(input.files) ? input.files : [],
      }))
    : []
  return {
    ...node,
    status: node.status || 'pending',
    progress: Number.isFinite(Number(node.progress)) ? Number(node.progress) : 0,
    description: node.description || '',
    inputs,
    children: Array.isArray(node.children) ? node.children.map(normalizeNode).filter(Boolean) : [],
  }
}

function algorithmFromWorkflow(workflow) {
  const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : []
  if (!nodes.length) return null
  const algoNodes = nodes
    .filter((item) => item && (item.kind === 'algorithm' || (item.kind !== 'input' && item.name)))
    .sort((a, b) => Number(a.stepIndex ?? 0) - Number(b.stepIndex ?? 0))
  const picked = algoNodes.length ? algoNodes : nodes
  if (picked.length === 1) {
    return normalizeNode({ ...picked[0], children: picked[0].children || [] })
  }
  const root = picked[picked.length - 1]
  const children = picked.slice(0, -1).map((item) => ({ ...item, children: item.children || [] }))
  return normalizeNode({ ...root, children })
}

export function normalizeAlgorithmGroup(group) {
  if (!group || typeof group !== 'object') return null
  const algorithm = normalizeNode(group.algorithm) || algorithmFromWorkflow(group.workflow)
  if (!algorithm) return null
  return {
    id: group.id || algorithm.id || `ag_${Date.now()}`,
    name: group.name || algorithm.name || '算法组',
    description: group.description || algorithm.description || '',
    projectId: group.projectId ?? group.workflowTask?.body?.projectId ?? null,
    algorithm,
    // workflowTask 放前，避免超长 workflow 落库截断后丢失
    workflowTask: group.workflowTask || null,
    workflowTaskUrl: group.workflowTaskUrl || group.workflow?.workflowTaskUrl || null,
    workflow: group.workflow || null,
    execution: group.execution || null,
    dataSelection: group.dataSelection || null,
  }
}

/** 写入会话消息 content，便于历史恢复；优先保留 workflowTask */
export function serializeAlgorithmGroupMessage(group) {
  const normalized = normalizeAlgorithmGroup(group)
  if (!normalized) return ''
  const algorithm_group = {
    id: normalized.id,
    name: normalized.name,
    description: normalized.description,
    projectId: normalized.projectId,
    workflowTask: normalized.workflowTask,
    workflowTaskUrl: normalized.workflowTaskUrl,
    algorithm: normalized.algorithm,
    execution: normalized.execution,
    dataSelection: normalized.dataSelection,
    workflow: normalized.workflow,
  }
  return JSON.stringify({
    type: 'algorithm_group',
    algorithm_group,
  })
}

/** 按 workflowTaskUrl 拉取建任务信息（历史卡缺 workflowTask 时兜底） */
export async function fetchWorkflowTask(url) {
  const raw = String(url || '').trim()
  if (!raw) return null
  const path = /^https?:\/\//i.test(raw)
    ? raw
    : raw.startsWith('/v1/')
      ? raw
      : `${llmBase()}/${raw.replace(/^\//, '')}`

  const token = localStorage.getItem('token')
  const headers = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`

  const response = await fetch(path, { method: 'GET', headers })
  if (!response.ok) {
    throw new Error(`获取 workflowTask 失败（${response.status}）`)
  }
  const json = await response.json()
  return json?.workflowTask || json?.data?.workflowTask || json?.data || json
}

/** 从会话消息 content 还原算法组；不是算法组消息时返回 null */
export function parseAlgorithmGroupMessage(content) {
  const raw = String(content || '').trim()
  if (!raw.startsWith('{')) return null
  try {
    const parsed = JSON.parse(raw)
    if (parsed?.type !== 'algorithm_group') return null
    return normalizeAlgorithmGroup(parsed.algorithm_group || parsed.group || parsed)
  } catch {
    return null
  }
}

/** 写入会话：工作流开始运行 */
export function serializeWorkflowRunMessage(group) {
  const name = group?.name || group?.algorithm?.name || '工作流'
  return JSON.stringify({
    type: 'workflow_run',
    name,
    text: `开始运行：${name}`,
    at: new Date().toISOString(),
  })
}

export function parseWorkflowRunMessage(content) {
  const raw = String(content || '').trim()
  if (!raw.startsWith('{')) return null
  try {
    const parsed = JSON.parse(raw)
    if (parsed?.type !== 'workflow_run') return null
    return parsed
  } catch {
    return null
  }
}

/** 会话落库时保留的上传回调 / 展示字段 */
const WORKFLOW_OUTPUT_KEYS = [
  'id',
  'name',
  'originalName',
  'ext',
  'nodeId',
  'nodeName',
  'url',
  'sourceUrl',
  'value',
  'display',
  'fileUrl',
  'previewUrl',
  'mapUrl',
  'wmsUrl',
  'publishStatus',
  'publishMessage',
  'fileSize',
  'relativePath',
  'revision',
  'datasetId',
  'projectId',
  'uploadOk',
  'error',
  'serverFile',
]

function pickWorkflowOutputFile(file, importHit = null) {
  if (!file || typeof file !== 'object') return null
  const next = {}
  WORKFLOW_OUTPUT_KEYS.forEach((key) => {
    if (file[key] !== undefined) next[key] = file[key]
  })
  const server =
    (file.serverFile && typeof file.serverFile === 'object' ? file.serverFile : null) ||
    (importHit && typeof importHit === 'object' ? importHit : null)
  if (server) {
    if (server.id != null) next.id = String(server.id)
    if (server.fileUrl) next.fileUrl = server.fileUrl
    if (server.previewUrl) next.previewUrl = server.previewUrl
    if (server.mapUrl) next.mapUrl = server.mapUrl
    next.wmsUrl = server.wmsUrl || server.metadata?.wmsUrl || next.wmsUrl || ''
    if (server.publishStatus) next.publishStatus = server.publishStatus
    if (server.publishMessage) next.publishMessage = server.publishMessage
    if (server.originalName) next.originalName = server.originalName
    if (server.ext) next.ext = String(server.ext).toLowerCase().replace(/^\./, '')
    if (server.fileSize != null) next.fileSize = server.fileSize
    if (server.relativePath) next.relativePath = server.relativePath
    if (server.revision != null) next.revision = server.revision
    if (server.datasetId != null) next.datasetId = String(server.datasetId)
    if (server.projectId != null) next.projectId = String(server.projectId)
    next.serverFile = server
    next.uploadOk = true
    next.error = ''
  }
  if (!next.name && next.originalName) next.name = next.originalName
  return next
}

function collectImportsFromFiles(files) {
  const list = []
  const seen = new Set()
  ;(Array.isArray(files) ? files : []).forEach((file) => {
    const server = file?.serverFile
    if (!server || typeof server !== 'object') return
    const key = server.id != null ? String(server.id) : JSON.stringify(server)
    if (seen.has(key)) return
    seen.add(key)
    list.push(server)
  })
  return list
}

/**
 * 写入会话：运行输出 + imports 接口回调。
 * @param {object[]|{ files?: object[], imports?: object[] }} input
 */
export function serializeWorkflowOutputsMessage(input) {
  const files = Array.isArray(input) ? input : Array.isArray(input?.files) ? input.files : []
  const imports = Array.isArray(input?.imports)
    ? input.imports
    : Array.isArray(files?.imports)
      ? files.imports
      : collectImportsFromFiles(files)
  const list = files.map((file) => pickWorkflowOutputFile(file)).filter(Boolean)
  return JSON.stringify({
    type: 'workflow_outputs',
    files: list,
    imports,
  })
}

export function parseWorkflowOutputsMessage(content) {
  const raw = String(content || '').trim()
  if (!raw.startsWith('{')) return null
  try {
    const parsed = JSON.parse(raw)
    if (parsed?.type !== 'workflow_outputs') return null
    const files = Array.isArray(parsed.files) ? parsed.files : []
    const imports = Array.isArray(parsed.imports) ? parsed.imports : []
    let importIndex = 0
    return files
      .map((file) => {
        if (file?.serverFile) return pickWorkflowOutputFile(file)
        // 按有 url 的输出顺序回填 imports 回调
        if (file?.url || file?.sourceUrl || file?.fileUrl) {
          const hit = imports[importIndex] || null
          importIndex += 1
          return pickWorkflowOutputFile(file, hit)
        }
        return pickWorkflowOutputFile(file)
      })
      .filter(Boolean)
  } catch {
    return null
  }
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
    }
  }

  const data = dataLines.join('\n')
  if (!data) return null
  return { event, data }
}

/**
 * 流式对话：POST /v1/sessions/{id}/chat
 * body: { question, groupId? } — groupId 为平台会话分组 ID 字符串，可省略
 * onEvent({ type:'output'|'algorithm_group'|'error'|'done', delta?, group?, error? })
 */
export async function streamSessionChat({ sessionId, question, groupId, attachmentId, signal, onEvent }) {
  const url = `${llmBase()}/sessions/${encodeURIComponent(sessionId)}/chat`
  const body = { question: String(question || '').trim() }
  if (groupId != null && groupId !== '') body.groupId = String(groupId)
  if (attachmentId) body.attachment_id = String(attachmentId)

  const token = localStorage.getItem('token')
  const headers = {
    Accept: 'text/event-stream',
    'Content-Type': 'application/json',
  }
  if (token) headers.Authorization = `Bearer ${token}`

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  })

  if (!response.ok) {
    let detail = ''
    try {
      detail = await response.text()
    } catch {
      detail = ''
    }
    let message = `对话请求失败（${response.status}）`
    try {
      const json = JSON.parse(detail)
      message =
        json?.detail ||
        json?.message ||
        json?.msg ||
        json?.error?.message ||
        message
      if (Array.isArray(json?.detail)) {
        message = json.detail.map((item) => item?.msg || item?.message || String(item)).filter(Boolean).join('；') || message
      }
    } catch {
      if (detail && !detail.startsWith('<')) message = detail.slice(0, 200)
    }
    const error = new Error(message)
    error.status = response.status
    throw error
  }

  if (!response.body) {
    throw new Error('浏览器不支持流式响应')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  const emitData = (eventName, raw) => {
    if (raw === '[DONE]') {
      onEvent?.({ type: 'done' })
      return true
    }

    let payload = null
    try {
      payload = JSON.parse(raw)
    } catch {
      return false
    }

    if (payload?.error) {
      onEvent?.({
        type: 'error',
        error: payload.error?.message || payload.error?.code || '对话失败',
      })
      return true
    }

    const type = payload?.type || eventName
    if (type === 'output') {
      onEvent?.({ type: 'output', delta: payload.delta || '' })
      return false
    }
    if (type === 'algorithm_group') {
      const group = normalizeAlgorithmGroup(payload.algorithm_group || payload)
      if (group) onEvent?.({ type: 'algorithm_group', group })
      return false
    }
    return false
  }

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    const chunks = buffer.split(/\r?\n\r?\n/)
    buffer = chunks.pop() || ''
    for (const chunk of chunks) {
      const frame = parseSseBlock(chunk)
      if (!frame) continue
      if (emitData(frame.event, frame.data)) return
    }
  }

  if (buffer.trim()) {
    const frame = parseSseBlock(buffer)
    if (frame) emitData(frame.event, frame.data)
  }

  onEvent?.({ type: 'done' })
}
