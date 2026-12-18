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
  const taskId = String(group?.taskId || '').trim()
  const payload = {
    type: 'workflow_run',
    name,
    text: `开始运行：${name}`,
    at: new Date().toISOString(),
  }
  if (taskId) payload.taskId = taskId
  return JSON.stringify(payload)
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

/** 递归标记算法树为已完成（用于运行结束与历史恢复） */
export function markAlgorithmTreeDone(node) {
  if (!node || typeof node !== 'object') return
  node.status = 'succeeded'
  node.progress = 100
  const children = Array.isArray(node.children) ? node.children : []
  children.forEach(markAlgorithmTreeDone)
}

/** 写入会话：工作流已完成（页面切换后恢复「已完成」） */
export function serializeWorkflowDoneMessage(group) {
  const name = group?.name || group?.algorithm?.name || '工作流'
  return JSON.stringify({
    type: 'workflow_done',
    groupId: group?.id || group?.algorithm?.id || '',
    name,
    text: `已完成：${name}`,
    at: new Date().toISOString(),
  })
}

export function parseWorkflowDoneMessage(content) {
  const raw = String(content || '').trim()
  if (!raw.startsWith('{')) return null
  try {
    const parsed = JSON.parse(raw)
    if (parsed?.type !== 'workflow_done') return null
    return parsed
  } catch {
    return null
  }
}

/** 取消瞬间的节点进度，刷新后工作流卡片里还是开跑前的 0 */
export function collectNodeProgress(node, list = []) {
  if (!node || typeof node !== 'object') return list
  const id = String(node.id || '').trim()
  if (id) {
    const progress = Number(node.progress)
    list.push({
      id,
      progress: Number.isFinite(progress) ? progress : 0,
      status: node.status || '',
    })
  }
  const children = Array.isArray(node.children) ? node.children : []
  children.forEach((child) => collectNodeProgress(child, list))
  return list
}

/** 把记下的进度写回算法树。keepHigher 时不让快照里的 0 盖掉取消前的进度 */
export function applyNodeProgress(node, records, { keepHigher = false } = {}) {
  const map = new Map()
  ;(Array.isArray(records) ? records : []).forEach((item) => {
    const id = String(item?.id || '').trim()
    if (!id) return
    const progress = Number(item.progress)
    const prev = map.get(id)
    if (!prev || (Number.isFinite(progress) && progress >= Number(prev.progress))) map.set(id, item)
  })
  const walk = (current) => {
    if (!current || typeof current !== 'object') return
    const saved = map.get(String(current.id || '').trim())
    if (saved) {
      const next = Number(saved.progress)
      const currentValue = Number(current.progress)
      const higher = Number.isFinite(next) && (!Number.isFinite(currentValue) || next > currentValue)
      if (Number.isFinite(next) && (!keepHigher || higher)) current.progress = next
      if (saved.status === 'succeeded') current.status = 'succeeded'
      else if (saved.status && !keepHigher) current.status = saved.status
    }
    const children = Array.isArray(current.children) ? current.children : []
    children.forEach(walk)
  }
  walk(node)
}

/** 写入会话：工作流已取消（刷新后仍显示「已取消」，并带回取消前进度） */
export function serializeWorkflowCancelledMessage(group) {
  const name = group?.name || group?.algorithm?.name || '工作流'
  const taskId = String(group?.taskId || '').trim()
  const payload = {
    type: 'workflow_cancelled',
    groupId: group?.id || group?.algorithm?.id || '',
    name,
    text: `已取消：${name}`,
    at: new Date().toISOString(),
    nodes: collectNodeProgress(group?.algorithm),
  }
  if (taskId) payload.taskId = taskId
  return JSON.stringify(payload)
}

export function parseWorkflowCancelledMessage(content) {
  const raw = String(content || '').trim()
  if (!raw.startsWith('{')) return null
  try {
    const parsed = JSON.parse(raw)
    if (parsed?.type !== 'workflow_cancelled') return null
    return parsed
  } catch {
    return null
  }
}

export function markGroupCancelled(group) {
  if (!group || typeof group !== 'object') return
  group.cancelled = true
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    node.message = '已取消'
    if (node.status !== 'succeeded') {
      node.status = 'failed'
      node.stage = ''
    }
    const children = Array.isArray(node.children) ? node.children : []
    children.forEach(walk)
  }
  walk(group.algorithm)
}

/**
 * 仅在出现 workflow_done 时把历史工作流卡片恢复为已完成。
 * 中间产物（分割结果、待编号边界）也会写入 outputs，不能据此把未完成节点刷成 100%。
 */
export function applyWorkflowCompletionToMessages(messages) {
  const list = Array.isArray(messages) ? messages : []
  const doneGroupIds = new Set()
  const cancelledGroupIds = new Set()

  list.forEach((item) => {
    if (item?.type === 'workflow_done' && item.groupId) {
      doneGroupIds.add(String(item.groupId))
    }
    if (item?.type === 'workflow_cancelled' && item.groupId) {
      cancelledGroupIds.add(String(item.groupId))
    }
  })

  for (let i = 0; i < list.length; i += 1) {
    const item = list[i]
    if (item?.type !== 'workflow' || !item.group?.algorithm) continue

    const groupId = String(item.group.id || item.group.algorithm.id || '')
    let cancelled = Boolean(groupId && cancelledGroupIds.has(groupId))
    let done = Boolean(groupId && doneGroupIds.has(groupId))

    for (let j = i + 1; j < list.length && (!cancelled || !done); j += 1) {
      const later = list[j]
      if (later?.type === 'workflow') break
      const sameGroup = !later.groupId || String(later.groupId) === groupId
      if (!sameGroup) continue
      if (later?.type === 'workflow_cancelled') cancelled = true
      if (later?.type === 'workflow_done') done = true
    }

    if (cancelled) {
      const saved = []
      for (let j = i + 1; j < list.length; j += 1) {
        const later = list[j]
        if (later?.type === 'workflow') break
        if (later?.type !== 'workflow_cancelled' || !Array.isArray(later.nodes)) continue
        const sameGroup = !later.groupId || String(later.groupId) === groupId
        if (sameGroup) saved.push(...later.nodes)
      }
      applyNodeProgress(item.group.algorithm, saved)
      markGroupCancelled(item.group)
      continue
    }
    if (done) markAlgorithmTreeDone(item.group.algorithm)
  }

  return list
}

/** 会话落库时保留的上传回调 / 展示字段 */
const WORKFLOW_OUTPUT_KEYS = [
  'id',
  'name',
  'originalName',
  'filename',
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
  'fileType',
  'entryType',
  'folderId',
  'relatedFileId',
  'attribute',
  'dates',
  'successCount',
  'failureCount',
  'presentation',
  'absolutePath',
  'rootAbsolutePath',
  'registrationKey',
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
  const question = String((!Array.isArray(input) && input?.question) || files.question || '').trim()
  const payload = {
    type: 'workflow_outputs',
    files: list,
    imports,
  }
  if (question) payload.question = question
  return JSON.stringify(payload)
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
    const list = files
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
    const question = String(parsed.question || '').trim()
    if (question) list.question = question
    return list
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
