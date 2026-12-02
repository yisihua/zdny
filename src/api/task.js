import request from './request'

/** 临时写死：卡片未带 projectId 时的兜底 */
export const HARDCODED_TASK_PROJECT_ID = '2124135911559045121'
/** 临时写死：无 workflowTask.body 时的兜底版本 */
export const HARDCODED_ALGORITHM_VERSION_ID = '1980000000000000005'

function asId(value) {
  if (value == null || value === '') return ''
  const text = String(value).trim()
  return /^\d+$/.test(text) ? text : ''
}

function uniqueIds(list) {
  return [...new Set((list || []).map(asId).filter(Boolean))]
}

function walkAlgorithm(node, visit) {
  if (!node || typeof node !== 'object') return
  visit(node)
  const children = Array.isArray(node.children) ? node.children : []
  children.forEach((child) => walkAlgorithm(child, visit))
}

function collectStepNames(root) {
  const steps = []
  walkAlgorithm(root, (node) => {
    if (node.name) steps.push(String(node.name))
  })
  return steps.length ? steps : ['确认计划']
}

function collectInputIds(root) {
  const fileIds = []
  const datasetIds = []

  function takeValue(value) {
    if (!value || typeof value !== 'object') return
    const fileId = asId(value.id ?? value.fileId)
    if (fileId) fileIds.push(fileId)
    const datasetId = asId(value.datasetId ?? value.metadata?.datasetId)
    if (datasetId) datasetIds.push(datasetId)
    if (Array.isArray(value.members)) value.members.forEach(takeValue)
  }

  walkAlgorithm(root, (node) => {
    const inputs = Array.isArray(node.inputs) ? node.inputs : []
    inputs.forEach((input) => takeValue(input?.value))
  })

  return {
    inputFileIds: uniqueIds(fileIds).slice(0, 64),
    inputDatasetIds: uniqueIds(datasetIds).slice(0, 16),
  }
}

function toApiPath(createUrl) {
  const raw = String(createUrl || '/api/tasks').trim()
  if (!raw) return '/tasks'
  if (/^https?:\/\//i.test(raw)) {
    try {
      return new URL(raw).pathname.replace(/^\/api/, '') || '/tasks'
    } catch {
      return '/tasks'
    }
  }
  return raw.replace(/^\/api/, '') || '/tasks'
}

function buildFallbackPayload({ sessionId, algorithm, confirmation, projectId }) {
  const sid = asId(sessionId)
  if (!sid) throw new Error('缺少会话 ID，无法登记任务')
  const pid = asId(projectId) || HARDCODED_TASK_PROJECT_ID
  const { inputFileIds, inputDatasetIds } = collectInputIds(algorithm)
  return {
    projectId: pid,
    sessionId: sid,
    algorithmVersionId: HARDCODED_ALGORITHM_VERSION_ID,
    plan: { steps: collectStepNames(algorithm) },
    inputFileIds,
    inputDatasetIds,
    confirmation: String(confirmation || '确认计划及输入数据').slice(0, 1000),
  }
}

/**
 * 开始运行前登记平台任务。
 * 优先原样使用 workflowTask.body（含 projectId），再 POST createUrl。
 */
export async function registerQueuedTask({
  sessionId,
  algorithm,
  confirmation,
  projectId,
  workflowTask,
} = {}) {
  const bodyFromCard = workflowTask?.body
  let payload

  if (bodyFromCard && typeof bodyFromCard === 'object') {
    const pid = asId(bodyFromCard.projectId) || asId(projectId)
    if (!pid) throw new Error('缺少 projectId，无法登记任务')
    payload = {
      ...bodyFromCard,
      projectId: pid,
      sessionId: String(bodyFromCard.sessionId || sessionId || ''),
    }
  } else {
    payload = buildFallbackPayload({ sessionId, algorithm, confirmation, projectId })
  }

  if (!payload.sessionId) throw new Error('缺少会话 ID，无法登记任务')
  if (!asId(payload.projectId)) throw new Error('缺少 projectId，无法登记任务')

  const path = toApiPath(workflowTask?.createUrl)
  console.log('[tasks] POST', path, 'projectId=', payload.projectId)
  console.log('[tasks] request body', JSON.parse(JSON.stringify(payload)))

  const task = await request.post(path, payload)
  const taskId = String(task?.id ?? '')
  console.log('[tasks] response id', taskId)
  console.log('[tasks] response', task)

  if (!taskId) throw new Error('创建任务成功但未返回 id')
  return { ...task, id: taskId }
}
