// import { importDatasetByFilePaths } from './dataset' // 暂屏蔽：改走任务产物登记 17.3
import { registerTaskOutputs } from './task'
import request from './request'

/** 工作流运行产物默认入库的数据集 ID */
export const WORKFLOW_RESULT_DATASET_ID = '2121948883387981826'

function llmOrigin() {
  return String(import.meta.env.VITE_LLM_API_TARGET || '').replace(/\/$/, '')
}

function llmBase() {
  return String(import.meta.env.VITE_LLM_API_BASE || '/v1').replace(/\/$/, '')
}

function fileNameFromUrl(url, fallback = '') {
  try {
    const path = String(url).split('?')[0]
    const base = decodeURIComponent(path.split('/').pop() || '')
    return base || fallback
  } catch {
    return fallback
  }
}

function extFromName(name) {
  const match = String(name || '').match(/\.([a-z0-9]+)$/i)
  return match ? match[1].toLowerCase() : ''
}

/** 产物导入源站：filePaths = 该地址 + outs.url 真实路径 */
export function artifactImportOrigin() {
  return String(import.meta.env.VITE_ARTIFACT_IMPORT_ORIGIN || 'http://10.202.210.30:32862').replace(
    /\/$/,
    '',
  )
}

/**
 * 将 outs.url 规范为可提交的完整地址（给后端 filePaths 用）。
 * 例：/v1/artifacts/a.geojson → http://10.202.210.30:32862/v1/artifacts/a.geojson
 */
export function resolveArtifactUrl(url) {
  return toImportFilePath(url)
}

/**
 * 导入用完整地址：
 * - 服务器绝对路径（/mnt2、/data 等）原样提交 filePaths
 * - 其余按 http://10.202.210.30:32862 + 真实路径
 */
export function toImportFilePath(url) {
  const raw = String(url || '').trim()
  if (!raw) return ''

  // pendingPublications.outputs.absolutePath → 旧 imports 的服务器路径
  if (
    raw.startsWith('/mnt') ||
    raw.startsWith('/data/') ||
    raw.startsWith('/shared/') ||
    /^[A-Za-z]:[\\/]/.test(raw)
  ) {
    return raw
  }

  const origin = artifactImportOrigin()

  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw)
      return `${origin}${parsed.pathname || ''}${parsed.search || ''}`
    } catch {
      return raw
    }
  }

  let path = raw.startsWith('/') ? raw : `/${raw}`
  if (path.startsWith('/artifacts/')) path = `/v1${path}`
  else if (!path.startsWith('/v1/') && !path.startsWith('/data/') && !path.startsWith('/api/')) {
    path = path.startsWith('/v1/') ? path : `/v1${path}`
  }
  return `${origin}${path}`
}

/**
 * 浏览器预览/下载地址。
 * VITE_LLM_API_BASE 为绝对地址时直连；否则走同源 `/v1` 代理。
 */
export function toProxiedArtifactUrl(url) {
  const raw = String(url || '').trim()
  if (!raw) return ''

  const llmBase = String(import.meta.env.VITE_LLM_API_BASE || '/v1').replace(/\/$/, '')
  const origin = llmOrigin() || (/^https?:\/\//i.test(llmBase) ? new URL(llmBase).origin : '')
  const direct = /^https?:\/\//i.test(llmBase)

  const toPath = () => {
    if (raw.startsWith('/v1/') || raw.startsWith('/api/')) return raw
    try {
      if (/^https?:\/\//i.test(raw)) {
        const parsed = new URL(raw)
        if (parsed.pathname.startsWith('/v1/') || parsed.pathname.startsWith('/api/')) {
          return `${parsed.pathname}${parsed.search || ''}`
        }
        if (origin && raw.startsWith(origin)) {
          const path = raw.slice(origin.length) || '/'
          return path.startsWith('/') ? path : `/v1/${path}`
        }
      }
    } catch {
      // fall through
    }
    if (raw.startsWith('v1/')) return `/${raw}`
    if (raw.startsWith('artifacts/')) return `/v1/${raw}`
    if (raw.startsWith('/')) return `/v1${raw}`
    return `/v1/${raw.replace(/^\.\//, '')}`
  }

  const path = toPath()
  if (direct && origin && path.startsWith('/')) return `${origin}${path}`
  return path
}

function formatOutValue(value) {
  if (value == null || value === '') return ''
  if (typeof value === 'object') {
    if (value.name != null) return String(value.name)
    if (value.id != null) return String(value.id)
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

function normalizeOutItem(node, item, index = 0) {
  if (item == null) return null

  if (typeof item === 'string') {
    const text = item.trim()
    if (!text) return null
    const looksUrl = /^(https?:\/\/|\/|v1\/|artifacts\/)/i.test(text)
    const url = looksUrl ? resolveArtifactUrl(text) : ''
    const value = looksUrl ? '' : text
    const name = fileNameFromUrl(url) || value || `${node?.id || 'node'}-${index + 1}`
    return {
      id: `out-${node?.id || 'node'}-${index}-${name}`,
      nodeId: String(node?.id || ''),
      nodeName: node?.name || '',
      name: String(name),
      originalName: String(name),
      url,
      value,
      display: url || value,
      ext: extFromName(name) || (url ? extFromName(url) : ''),
      uploadOk: true,
      error: '',
      previewUrl: '',
      fileUrl: '',
      sourceUrl: url,
    }
  }

  if (typeof item !== 'object') return null

  const absolutePath = String(item.absolutePath || item.storageKey || '').trim()
  const rawUrl = item.url || item.URL || item.fileUrl || absolutePath || ''
  const url = rawUrl ? (absolutePath && rawUrl === absolutePath ? absolutePath : resolveArtifactUrl(rawUrl)) : ''
  const value = formatOutValue(item.value)
  if (!url && !value && !item.name && !item.filename && !item.originalName && !item.label && !absolutePath) {
    return null
  }

  const name =
    item.name ||
    item.filename ||
    item.originalName ||
    item.label ||
    fileNameFromUrl(url) ||
    baseName(absolutePath) ||
    value ||
    `${node?.id || 'node'}-${index + 1}`

  return {
    id: `out-${node?.id || 'node'}-${index}-${name}`,
    nodeId: String(node?.id || ''),
    nodeName: node?.name || '',
    name: String(name),
    originalName: String(name),
    url,
    value,
    display: url || value || absolutePath,
    ext: String(item.ext || extFromName(name) || extFromName(url) || extFromName(absolutePath))
      .toLowerCase()
      .replace(/^\./, ''),
    uploadOk: true,
    error: '',
    previewUrl: '',
    fileUrl: '',
    sourceUrl: url,
    absolutePath,
    presentation: item.presentation || null,
    dataType: item.dataType || '',
    module: item.module || '',
    operation: item.operation || '',
    registrationKey: item.registrationKey || '',
  }
}

function outsToItems(raw) {
  if (raw == null) return []
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string') return [raw]
  if (typeof raw === 'object') {
    // 支持 { url } / { value } 单对象，或 { key: outItem } 字典
    if (
      'url' in raw ||
      'value' in raw ||
      'fileUrl' in raw ||
      'name' in raw ||
      'filename' in raw ||
      'absolutePath' in raw ||
      'storageKey' in raw
    ) {
      return [raw]
    }
    return Object.entries(raw).map(([key, value]) => {
      if (value && typeof value === 'object') {
        return { name: value.name || key, ...value }
      }
      return { name: key, value }
    })
  }
  return []
}

function dedupeOutList(list) {
  const seen = new Set()
  return list.filter((item) => {
    const key = `${item.nodeId}|${item.name}|${item.display}|${item.absolutePath || ''}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** 从算法树收集各节点 outs：有 url/absolutePath 用路径，否则用 value */
export function collectAlgorithmOuts(algorithm) {
  const list = []
  const walk = (node) => {
    if (!node) return
    const items = outsToItems(node.outs)
    items.forEach((item, index) => {
      const normalized = normalizeOutItem(node, item, index)
      if (normalized) list.push(normalized)
    })
    ;(node.children || []).forEach(walk)
  }
  walk(algorithm)
  return dedupeOutList(list)
}

/** 从 pendingPublications[].outputs[] 收集，供旧 filePaths 导入 */
export function collectPendingPublicationOuts(pendingList) {
  const publications = normalizePendingPublications(pendingList)
  const list = []

  publications.forEach((pub) => {
    const outputs = Array.isArray(pub?.outputs) ? pub.outputs : []
    outputs.forEach((output, index) => {
      const node = {
        id: pub?.nodeId || '',
        name: output?.presentation?.title || output?.name || pub?.operation || '',
      }
      const normalized = normalizeOutItem(
        node,
        {
          ...output,
          url: output?.url || output?.absolutePath || '',
          filename: output?.filename || output?.name,
        },
        index,
      )
      if (!normalized) return
      list.push({
        ...normalized,
        absolutePath: String(output?.absolutePath || normalized.absolutePath || ''),
        url: output?.absolutePath || normalized.url,
        sourceUrl: output?.absolutePath || normalized.sourceUrl,
        presentation: output?.presentation || normalized.presentation,
      })
    })
  })

  return dedupeOutList(list)
}

function baseName(pathOrName) {
  const text = String(pathOrName || '').split('?')[0]
  const parts = text.split(/[/\\]/)
  return parts[parts.length - 1] || text
}

function outImportPath(out) {
  if (out?.absolutePath) return String(out.absolutePath)
  if (out?.url) return toImportFilePath(out.url)
  if (out?.sourceUrl) return toImportFilePath(out.sourceUrl)
  return ''
}

function matchProjectFile(projectFiles, out) {
  const name = out.name
  const fromUrl = baseName(out.url || out.sourceUrl || out.originalName)
  return (
    projectFiles.find((item) => item?.originalName === name) ||
    projectFiles.find((item) => fromUrl && item?.originalName === fromUrl) ||
    projectFiles.find((item) => String(item?.relativePath || '').endsWith(`/${name}`)) ||
    projectFiles.find((item) => fromUrl && String(item?.relativePath || '').endsWith(`/${fromUrl}`)) ||
    projectFiles.find((item) => String(item?.relativePath || '') === name) ||
    null
  )
}

/** 把 imports 回调 ProjectFile 合并进输出项 */
export function applyImportResult(out, matched) {
  if (!out?.url) return out
  if (!matched) {
    return {
      ...out,
      uploadOk: false,
      error: out.error || '未匹配到入库文件',
    }
  }
  const wmsUrl = matched.wmsUrl || matched.metadata?.wmsUrl || ''
  return {
    ...out,
    id: matched.id != null ? String(matched.id) : out.id,
    originalName: matched.originalName || out.originalName,
    name: matched.originalName || out.name,
    ext: String(matched.ext || out.ext || '').toLowerCase().replace(/^\./, ''),
    sourceUrl: out.sourceUrl || toImportFilePath(out.url),
    previewUrl: matched.previewUrl || '',
    fileUrl: matched.fileUrl || '',
    mapUrl: matched.mapUrl || '',
    wmsUrl,
    publishStatus: matched.publishStatus || '',
    publishMessage: matched.publishMessage || '',
    fileSize: matched.fileSize ?? out.fileSize,
    relativePath: matched.relativePath || '',
    revision: matched.revision ?? null,
    datasetId: matched.datasetId != null ? String(matched.datasetId) : '',
    projectId: matched.projectId != null ? String(matched.projectId) : '',
    serverFile: matched,
    uploadOk: true,
    error: '',
  }
}

function collectConflictInfo(value, ids, revisions) {
  if (value == null) return
  if (Array.isArray(value)) {
    value.forEach((item) => collectConflictInfo(item, ids, revisions))
    return
  }
  if (typeof value !== 'object') return

  for (const key of ['id', 'fileId']) {
    const id = value[key]
    if (id != null && /^\d{16,}$/.test(String(id))) ids.add(String(id))
  }
  if (value.revision != null && Number.isFinite(Number(value.revision))) {
    revisions.add(Number(value.revision))
  }
  Object.values(value).forEach((item) => {
    if (item && typeof item === 'object') collectConflictInfo(item, ids, revisions)
  })
}

/**
 * 从 409 取出冲突文件 ID（expectedRevisions 值统一填 2），
 * 以及 revision（0 去掉第 1 个 filePath，1 去掉第 2 个，以此类推）。
 */
function conflictFromError(error) {
  const ids = new Set()
  const revisions = new Set()
  const payload = error?.payload
  collectConflictInfo(payload?.data, ids, revisions)

  const text = [
    error?.message,
    payload?.msg,
    payload?.message,
    typeof payload?.data === 'string' ? payload.data : '',
  ]
    .filter(Boolean)
    .join('\n')

  for (const match of text.matchAll(/\d{16,}/g)) ids.add(match[0])
  for (const match of text.matchAll(/(?:revision|rev|修订号?)\s*[=:：]?\s*(\d+)/gi)) {
    revisions.add(Number(match[1]))
  }

  const expectedRevisions = {}
  ids.forEach((id) => {
    expectedRevisions[id] = 2
  })
  return { expectedRevisions, revisions: [...revisions] }
}

/** revision 0 → 去掉第 1 个地址，1 → 去掉第 2 个 */
function dropFilePathsByRevision(filePaths, revisions) {
  const remove = new Set(
    (revisions || []).map((item) => Number(item)).filter((item) => Number.isInteger(item) && item >= 0),
  )
  if (!remove.size) return [...filePaths]
  return filePaths.filter((_, index) => !remove.has(index))
}

function buildTaskOutputBatches({ algorithm, pendingPublications, taskId }) {
  const pubs = normalizePendingPublications(pendingPublications)
  const batches = []

  if (pubs.length) {
    pubs.forEach((pub) => {
      const outputs = Array.isArray(pub?.outputs) ? pub.outputs : []
      const groups = new Map()
      outputs.forEach((output, index) => {
        const path = String(output?.absolutePath || output?.url || '').trim()
        if (!path) return
        const dataType = String(output?.dataType || 'PHENOTYPE').trim()
        const module = String(output?.module || 'rgb-phenotype').trim()
        const key = `${dataType}::${module}`
        if (!groups.has(key)) {
          groups.set(key, {
            taskId: String(pub?.taskId || taskId || ''),
            name: String(
              output?.name || output?.presentation?.title || pub?.operation || algorithm?.name || '任务产物',
            ).slice(0, 256),
            dataType,
            module,
            filePaths: [],
            items: [],
          })
        }
        const batch = groups.get(key)
        batch.filePaths.push(path)
        batch.items.push(
          normalizeOutItem(
            {
              id: pub?.nodeId || '',
              name: output?.presentation?.title || output?.name || pub?.operation || '',
            },
            {
              ...output,
              url: path,
              filename: output?.filename || output?.name,
            },
            index,
          ),
        )
      })
      groups.forEach((batch) => {
        batch.items = batch.items.filter(Boolean)
        if (batch.taskId && batch.filePaths.length) batches.push(batch)
      })
    })
    return batches
  }

  const listed = collectAlgorithmOuts(algorithm).filter((item) => outImportPath(item))
  if (!listed.length || !taskId) return []
  return [
    {
      taskId: String(taskId),
      name: String(algorithm?.name || listed[0]?.name || '任务产物').slice(0, 256),
      dataType: String(listed[0]?.dataType || 'PHENOTYPE'),
      module: String(listed[0]?.module || 'rgb-phenotype'),
      filePaths: listed.map((item) => outImportPath(item)).filter(Boolean),
      items: listed,
    },
  ]
}

/**
 * 列出各算法输出 / pendingPublications.outputs，走文档 17.3：
 * POST /api/tasks/{id}/outputs（filePaths 登记任务产物）。
 * 旧数据集 imports 暂屏蔽。
 */
export async function uploadAlgorithmOutsToDataset(
  algorithm,
  _datasetId = WORKFLOW_RESULT_DATASET_ID,
  { onProgress, signal, pendingPublications, taskId } = {},
) {
  const batches = buildTaskOutputBatches({ algorithm, pendingPublications, taskId })
  const listed = dedupeOutList(batches.flatMap((batch) => batch.items || []))

  console.log('[workflow-outputs] collect structure (task outputs 17.3)', {
    taskId: taskId || null,
    batches: batches.map((batch) => ({
      taskId: batch.taskId,
      name: batch.name,
      dataType: batch.dataType,
      module: batch.module,
      filePaths: batch.filePaths,
    })),
    listed: listed.map((item) => ({
      name: item.name,
      absolutePath: item.absolutePath,
      url: item.url,
    })),
  })

  if (!batches.length) return listed

  const projectFiles = []
  const matchedByPath = new Map()

  try {
    for (let i = 0; i < batches.length; i += 1) {
      const batch = batches[i]
      const uploaded = await registerTaskOutputs(batch.taskId, {
        name: batch.name,
        dataType: batch.dataType,
        module: batch.module,
        filePaths: batch.filePaths,
        onProgress: (event) => {
          if (!onProgress) return
          if (batches.length <= 1) {
            onProgress(event)
            return
          }
          const base = Math.round((i / batches.length) * 100)
          const span = Math.round(100 / batches.length)
          const local = Number(event?.percent) || 0
          onProgress({
            ...event,
            percent: Math.min(100, base + Math.round((local / 100) * span)),
          })
        },
        signal,
      })
      const files = Array.isArray(uploaded) ? uploaded : uploaded ? [uploaded] : []
      projectFiles.push(...files)
      batch.filePaths.forEach((path, index) => {
        if (files[index]) matchedByPath.set(path, files[index])
      })
    }
  } catch (error) {
    // 旧 imports 的 409 覆盖逻辑暂不用于任务产物接口
    // if (error?.code === 409) { ... importDatasetByFilePaths ... }
    console.warn('[workflow-outputs] task outputs failed', error)
    return listed.map((out) =>
      outImportPath(out)
        ? { ...out, uploadOk: false, error: error?.message || '登记任务产物失败' }
        : out,
    )
  }

  const used = new Set()
  const files = listed.map((out) => {
    const importUrl = outImportPath(out)
    if (!importUrl) return out
    let matched = matchedByPath.get(importUrl) || null
    if (matched && used.has(matched)) matched = null
    if (!matched) {
      matched = matchProjectFile(
        projectFiles.filter((item) => !used.has(item)),
        { ...out, sourceUrl: importUrl },
      )
    }
    if (matched) used.add(matched)
    if (!matched) {
      console.warn('[workflow-outputs] task outputs 未匹配', {
        name: out.name,
        importUrl,
        returned: projectFiles.map((item) => item?.originalName),
      })
      return {
        ...out,
        sourceUrl: importUrl,
        uploadOk: false,
        error: projectFiles.length ? '未匹配到入库文件' : '登记未返回文件',
      }
    }
    return applyImportResult({ ...out, sourceUrl: importUrl }, matched)
  })

  files.imports = projectFiles
  return files
}

/** 统一 pendingPublication / pendingPublications */
export function normalizePendingPublications(raw) {
  if (!raw) return []
  if (Array.isArray(raw)) return raw.filter((item) => item && typeof item === 'object')
  if (typeof raw === 'object') return [raw]
  return []
}

function toPlatformApiPath(url, taskId) {
  const raw = String(url || '').trim()
  if (raw) {
    if (/^https?:\/\//i.test(raw)) {
      try {
        return new URL(raw).pathname.replace(/^\/api/, '') || `/tasks/${taskId}/output-references`
      } catch {
        return `/tasks/${taskId}/output-references`
      }
    }
    return raw.replace(/^\/api/, '') || `/tasks/${taskId}/output-references`
  }
  if (!taskId) return ''
  return `/tasks/${taskId}/output-references`
}

function toConfirmUrl(url, eventId) {
  const raw = String(url || '').trim()
  if (raw) {
    if (/^https?:\/\//i.test(raw)) return raw
    if (raw.startsWith('/v1/') || raw.startsWith('/api/')) return raw
    if (raw.startsWith('v1/') || raw.startsWith('api/')) return `/${raw}`
    return `${llmBase()}/${raw.replace(/^\//, '')}`
  }
  if (!eventId) return ''
  return `${llmBase()}/agent-runs/${encodeURIComponent(eventId)}/confirm-publication`
}

function unwrapRegisteredFile(payload) {
  if (!payload) return null
  if (Array.isArray(payload)) return payload[0] || null
  if (typeof payload !== 'object') return null
  if (payload.data != null) return unwrapRegisteredFile(payload.data)
  if (payload.file && typeof payload.file === 'object') return payload.file
  if (payload.id != null || payload.fileUrl || payload.previewUrl || payload.originalName) return payload
  return null
}

function publicationDisplayFile(pub, output, index, registered) {
  const filename = String(output?.filename || output?.name || `output-${index + 1}`)
  const title = output?.presentation?.title || output?.name || filename
  const nodeId = String(pub?.nodeId || output?.nodeId || '')
  const registrationKey = String(output?.registrationKey || `${nodeId || 'node'}-${index}`)
  const matched = unwrapRegisteredFile(registered)
  const fileUrl = matched?.fileUrl || matched?.url || ''
  const previewUrl = matched?.previewUrl || ''
  const mapUrl = matched?.mapUrl || ''
  const wmsUrl = matched?.wmsUrl || matched?.metadata?.wmsUrl || ''

  return {
    id: matched?.id != null ? String(matched.id) : registrationKey,
    nodeId,
    nodeName: title,
    name: title,
    originalName: filename,
    filename,
    ext: extFromName(filename),
    url: fileUrl || previewUrl,
    value: fileUrl || previewUrl ? '' : output?.absolutePath || output?.storageKey || '',
    display: fileUrl || previewUrl || output?.absolutePath || filename,
    sourceUrl: fileUrl || previewUrl || '',
    previewUrl,
    fileUrl,
    mapUrl,
    wmsUrl,
    publishStatus: matched?.publishStatus || '',
    publishMessage: matched?.publishMessage || '',
    fileSize: matched?.fileSize ?? output?.sizeBytes ?? null,
    sizeBytes: output?.sizeBytes ?? null,
    sha256: output?.sha256 || '',
    absolutePath: output?.absolutePath || '',
    storageKey: output?.storageKey || '',
    dataType: output?.dataType || '',
    module: output?.module || '',
    operation: output?.operation || pub?.operation || '',
    presentation: output?.presentation || null,
    registrationKey,
    layoutVersion: output?.layoutVersion ?? null,
    datasetId: matched?.datasetId != null ? String(matched.datasetId) : '',
    projectId: matched?.projectId != null ? String(matched.projectId) : '',
    revision: matched?.revision ?? null,
    serverFile: matched || null,
    uploadOk: Boolean(matched || output?.absolutePath || output?.filename),
    error: '',
  }
}

/**
 * 文档 4.1：遍历 pendingPublications[].outputs[]，原样 POST 到 registerUrl，
 * 全部成功后再 POST confirmUrl { stepIndex }。
 */
export async function publishPendingPublications(
  pendingList,
  { eventId = '', signal, onProgress } = {},
) {
  const publications = normalizePendingPublications(pendingList)
  if (!publications.length) return []

  const files = []
  const registeredFiles = []
  let done = 0
  const total = publications.reduce(
    (sum, pub) => sum + (Array.isArray(pub?.outputs) ? pub.outputs.length : 0),
    0,
  )

  const report = (phase) => {
    onProgress?.({
      phase,
      percent: total ? Math.round((done / total) * 100) : 0,
      done,
      total,
    })
  }

  report('upload')

  for (const pub of publications) {
    const taskId = String(pub?.taskId || '')
    const outputs = Array.isArray(pub?.outputs) ? pub.outputs : []
    const registerPath = toPlatformApiPath(pub?.registerUrl, taskId)
    if (!registerPath) {
      throw new Error('缺少 taskId / registerUrl，无法登记成果')
    }

    console.log('[workflow-outputs] pending publication', {
      taskId,
      stepIndex: pub?.stepIndex,
      operation: pub?.operation,
      nodeId: pub?.nodeId,
      outputCount: outputs.length,
      registerPath,
    })

    for (let index = 0; index < outputs.length; index += 1) {
      const output = outputs[index]
      console.log('[workflow-outputs] register output', {
        registrationKey: output?.registrationKey,
        filename: output?.filename,
        absolutePath: output?.absolutePath,
      })
      try {
        const registered = await request.post(registerPath, output, { signal, timeout: 60000 })
        registeredFiles.push(registered)
        files.push(publicationDisplayFile(pub, output, index, registered))
      } catch (error) {
        if (error?.code === 409 || error?.response?.status === 409) {
          throw new Error(error?.message || error?.msg || '成果登记冲突，请核对后重试')
        }
        throw error
      }
      done += 1
      report('upload')
    }

    const planId = String(pub?.nodeId || '').startsWith('plan_') ? pub.nodeId : ''
    const confirmUrl = toConfirmUrl(pub?.confirmUrl, eventId || planId)
    if (confirmUrl) {
      const token = localStorage.getItem('token')
      const headers = { 'Content-Type': 'application/json', Accept: 'application/json' }
      if (token) headers.Authorization = `Bearer ${token}`
      const stepIndex = Number.isFinite(Number(pub?.stepIndex)) ? Number(pub.stepIndex) : 0
      console.log('[workflow-outputs] confirm publication', { confirmUrl, stepIndex })
      const response = await fetch(confirmUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ stepIndex }),
        signal,
      })
      if (!response.ok && response.status !== 202) {
        let detail = ''
        try {
          detail = await response.text()
        } catch {
          detail = ''
        }
        let message = `确认成果登记失败（${response.status}）`
        try {
          const json = JSON.parse(detail)
          message = json?.detail || json?.message || json?.msg || message
        } catch {
          if (detail && !detail.startsWith('<')) message = detail.slice(0, 200)
        }
        if (response.status === 409) {
          throw new Error(message || '确认成果登记冲突，请刷新任务快照后重试')
        }
        throw new Error(message)
      }
    } else {
      console.warn('[workflow-outputs] 缺少 confirmUrl / eventId，已跳过确认', {
        taskId,
        stepIndex: pub?.stepIndex,
      })
    }
  }

  report('done')
  files.imports = registeredFiles
  files.publications = publications
  return files
}
