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
 * 页面选择写入 plan.selectedInputs，不覆盖 steps/parameters 等原字段。
 */
export async function registerQueuedTask({
  sessionId,
  algorithm,
  confirmation,
  projectId,
  workflowTask,
  selectedInputs,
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

  if (selectedInputs && typeof selectedInputs === 'object' && !Array.isArray(selectedInputs)) {
    const prevPlan =
      payload.plan && typeof payload.plan === 'object' && !Array.isArray(payload.plan)
        ? payload.plan
        : {}
    payload.plan = {
      ...prevPlan,
      selectedInputs,
    }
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

const TASK_STATUSES = ['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED']

/** 文档 11.2：本人任务分页 GET /api/tasks */
export function fetchTasks(params = {}) {
  const query = {
    page: params.page || 1,
    pageSize: params.pageSize || 10,
  }
  const status = String(params.status || '').trim().toUpperCase()
  if (status && TASK_STATUSES.includes(status)) query.status = status
  const projectId = asId(params.projectId)
  if (projectId) query.projectId = projectId
  return request.get('/tasks', { params: query })
}

/** 文档 11.2：管理员全局任务分页 GET /api/admin/tasks（不支持 projectId） */
export function fetchAdminTasks(params = {}) {
  const query = {
    page: params.page || 1,
    pageSize: params.pageSize || 10,
  }
  const status = String(params.status || '').trim().toUpperCase()
  if (status && TASK_STATUSES.includes(status)) query.status = status
  return request.get('/admin/tasks', { params: query })
}

/** 文档 11.2：本人任务详情 GET /api/tasks/{id} */
export function fetchTaskDetail(id) {
  const taskId = asId(id)
  if (!taskId) return Promise.reject(new Error('缺少 taskId'))
  return request.get(`/tasks/${encodeURIComponent(taskId)}`)
}

/** 文档 11.2：取消本人任务 POST /api/tasks/{id}/cancel，无请求体 */
export function cancelTask(id) {
  const taskId = asId(id)
  if (!taskId) return Promise.reject(new Error('缺少 taskId'))
  return request.post(`/tasks/${encodeURIComponent(taskId)}/cancel`)
}

export { TASK_STATUSES }

function unwrapRegisteredOutputs(data) {
  if (Array.isArray(data)) return data
  if (!data || typeof data !== 'object') return data
  if (Array.isArray(data.files)) return data.files
  if (Array.isArray(data.records)) return data.records
  if (Array.isArray(data.list)) return data.list
  return data
}

function normalizeFilePathList(filePaths) {
  if (filePaths == null || filePaths === '') return []
  const list = typeof filePaths === 'string' ? [filePaths] : Array.from(filePaths)
  return list.map((item) => String(item || '').trim()).filter(Boolean)
}

/**
 * 文件夹路径导入：POST /api/tasks/{taskId}/output-folders
 * JSON：folderPath / name / dataType / module，可选 attribute / metadata / businessType
 * 成功 data：{ folderId, successCount, failureCount, failures, failureReportUrl, ... }
 */
export function registerTaskOutputFolders(
  taskId,
  { folderPath, attribute, name, dataType, module, metadata, businessType } = {},
) {
  const id = asId(taskId)
  if (!id) return Promise.reject(new Error('缺少 taskId，无法导入成果文件夹'))

  const path = String(folderPath || '').trim()
  const datasetName = String(name || '').trim()
  const type = String(dataType || '').trim()
  const mod = String(module || '').trim()
  if (!path) return Promise.reject(new Error('缺少 folderPath'))
  if (path.length > 1024) return Promise.reject(new Error('folderPath 最长 1024 字符'))
  if (!datasetName) return Promise.reject(new Error('缺少产物数据集 name'))
  if (!type) return Promise.reject(new Error('缺少 dataType'))
  if (!mod) return Promise.reject(new Error('缺少 module'))

  const body = {
    folderPath: path,
    name: datasetName.slice(0, 256),
    dataType: type,
    module: mod,
  }
  const attr = attribute == null ? '' : String(attribute)
  if (attr) body.attribute = attr.slice(0, 65536)
  if (businessType != null && String(businessType).trim()) {
    body.businessType = String(businessType).trim().slice(0, 128)
  }
  if (metadata != null && typeof metadata === 'object' && !Array.isArray(metadata)) {
    body.metadata = metadata
  }

  console.log('[tasks] POST output-folders', {
    taskId: id,
    folderPath: path,
    name: body.name,
    dataType: type,
    module: mod,
    attribute: body.attribute || null,
  })

  // 文件夹导入为同步遍历，目录规模大时需更长超时
  return request.post(`/tasks/${encodeURIComponent(id)}/output-folders`, body, { timeout: 600000 })
}

/**
 * 文档 17.3：POST /api/tasks/{id}/outputs
 * multipart：name / dataType / module / filePaths|files
 * 可选 relatedFileId / attribute（关联已导入的 FOLDER）、fileStage
 * 成功 data：ProjectFile[]
 */
export function registerTaskOutputs(
  taskId,
  { name, dataType, module, files, filePaths, relatedFileId, attribute, fileStage, onProgress, signal } = {},
) {
  const id = asId(taskId)
  if (!id) return Promise.reject(new Error('缺少 taskId，无法登记任务产物'))

  const datasetName = String(name || '').trim()
  const type = String(dataType || '').trim()
  const mod = String(module || '').trim()
  const fileList = Array.from(files || [])
  const pathList = normalizeFilePathList(filePaths)
  // folderId 可能是雪花字符串；勿用 Number，避免精度丢失后 asId 异常
  const folderId = relatedFileId == null || relatedFileId === '' ? '' : String(relatedFileId).trim()
  const attr = attribute == null ? '' : String(attribute)
  const stage = String(fileStage || '').trim()

  if (!datasetName) return Promise.reject(new Error('缺少产物数据集 name'))
  if (!type) return Promise.reject(new Error('缺少 dataType'))
  if (!mod) return Promise.reject(new Error('缺少 module'))
  if (!fileList.length && !pathList.length) {
    return Promise.reject(new Error('请提供 files 或 filePaths'))
  }

  const form = new FormData()
  form.append('name', datasetName.slice(0, 256))
  form.append('dataType', type)
  form.append('module', mod)
  if (folderId) form.append('relatedFileId', folderId)
  if (attr) form.append('attribute', attr.slice(0, 65536))
  if (stage) form.append('fileStage', stage)
  fileList.forEach((file) => {
    const relative = file.webkitRelativePath || file.name
    form.append('files', file, relative)
  })
  pathList.forEach((path) => {
    form.append('filePaths', path)
  })

  const token = localStorage.getItem('token')
  const base = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '')
  const url = `${base}/tasks/${encodeURIComponent(id)}/outputs`

  console.log('[tasks] POST outputs', {
    url,
    taskId: id,
    name: datasetName,
    dataType: type,
    module: mod,
    relatedFileId: folderId || null,
    hasRelatedFileId: Boolean(folderId),
    attribute: attr ? attr.slice(0, 120) : null,
    hasAttribute: Boolean(attr),
    fileStage: stage || null,
    formKeys: [...form.keys()],
    filePathCount: pathList.length,
    fileCount: fileList.length,
    filePaths: pathList,
  })

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url)
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)

    const abort = () => {
      xhr.abort()
      const error = new Error('上传已取消')
      error.name = 'AbortError'
      reject(error)
    }
    if (signal) {
      if (signal.aborted) {
        abort()
        return
      }
      signal.addEventListener('abort', abort, { once: true })
    }

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) {
        onProgress?.({ loaded: event.loaded, total: 0, percent: 0, phase: 'upload' })
        return
      }
      const percent = Math.max(0, Math.min(99, Math.round((event.loaded / event.total) * 100)))
      onProgress?.({ loaded: event.loaded, total: event.total, percent, phase: 'upload' })
    }

    xhr.upload.onload = () => {
      onProgress?.({ loaded: 0, total: 0, percent: 99, phase: 'processing' })
    }

    xhr.onerror = () => reject(new Error('网络异常，登记任务产物失败'))
    xhr.onabort = () => {
      const error = new Error('上传已取消')
      error.name = 'AbortError'
      reject(error)
    }

    xhr.onload = () => {
      let payload = null
      try {
        payload = JSON.parse(xhr.responseText || 'null')
      } catch {
        payload = null
      }

      if (xhr.status === 409 || payload?.code === 409) {
        const error = new Error(payload?.msg || payload?.message || '任务产物登记冲突')
        error.code = 409
        error.payload = payload
        reject(error)
        return
      }

      if (xhr.status < 200 || xhr.status >= 300 || (payload && payload.code !== 0 && payload.code !== 200)) {
        const message =
          payload?.msg ||
          payload?.message ||
          payload?.error?.message ||
          `登记任务产物失败（${xhr.status}）`
        const error = new Error(message)
        error.code = payload?.code || xhr.status
        error.payload = payload
        reject(error)
        return
      }

      onProgress?.({ loaded: 0, total: 0, percent: 100, phase: 'done' })
      resolve(unwrapRegisteredOutputs(payload?.data))
    }

    onProgress?.({ loaded: 0, total: 0, percent: 0, phase: 'upload' })
    xhr.send(form)
  })
}
