// import { importDatasetByFilePaths } from './dataset' // 暂屏蔽：改走任务产物登记 17.3
import { registerTaskOutputFolders, registerTaskOutputs } from './task'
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
    rootAbsolutePath: String(item.rootAbsolutePath || '').trim(),
    presentation: item.presentation || null,
    dataType: item.dataType || '',
    module: item.module || '',
    fileType: item.fileType || '',
    attribute: item.attribute || '',
    dates: item.dates ?? null,
    operation: item.operation || '',
    registrationKey: item.registrationKey || '',
  }
}

function isPlotPhotoSet(output) {
  return String(output?.fileType || '').trim().toLowerCase() === 'plotphotoset'
}

function isGeoJsonOutput(output) {
  const fileType = String(output?.fileType || '').toLowerCase()
  if (fileType.includes('geojson')) return true
  const ext = String(output?.ext || '').toLowerCase().replace(/^\./, '')
  if (ext === 'geojson') return true
  const kind = String(output?.presentation?.kind || '').toLowerCase()
  if (kind === 'geojson') return true
  const name = String(
    output?.filename ||
      output?.name ||
      output?.originalName ||
      output?.absolutePath ||
      output?.url ||
      output?.storageKey ||
      '',
  )
    .toLowerCase()
    .split('?')[0]
  return name.endsWith('.geojson') || name.includes('.geojson')
}

/** 同任务已有 plotPhotoSet 时，plotBoundary / geojson 需关联 folderId，并把 folder.dates 写入 attribute */
function shouldLinkToFolder(output, hasFolderForTask) {
  if (!hasFolderForTask || isPlotPhotoSet(output)) return false
  const fileType = String(output?.fileType || '').trim().toLowerCase()
  // openapi：裁图边界为 plotBoundary，与 plotPhotoSet 同批 pendingPublications
  if (fileType === 'plotboundary' || fileType === 'plotboundaryarchive') return true
  if (isGeoJsonOutput(output)) return true
  if (output?.dates != null && output.dates !== '') return true
  if (output?.date != null && output.date !== '') return true
  return false
}

/** plotPhotoSet 文件夹导入路径：优先 rootAbsolutePath */
function folderImportPath(output) {
  return String(output?.rootAbsolutePath || output?.absolutePath || output?.url || '').trim()
}

/** 从输出对象里尽量取出 dates（常见挂在 plotPhotoSet 上） */
function pickDatesValue(output) {
  if (!output || typeof output !== 'object') return null
  const candidates = [
    output.dates,
    output.date,
    output.Dates,
    output.dateList,
    output.captureDates,
    output.photoDates,
    output.attribute,
    output.metadata?.dates,
    output.metadata?.date,
    output.presentation?.dates,
    output.presentation?.date,
  ]
  for (const value of candidates) {
    if (value == null || value === '') continue
    // attribute 若已是标题文案而非日期，后面再过滤
    return value
  }
  return null
}

/** attribute 存 dates：字符串原样，对象 JSON 序列化 */
function formatDatesAttribute(output, { allowPlainAttribute = false } = {}) {
  let dates = pickDatesValue(output)
  // plotPhotoSet 的 attribute 常被写成标题，默认不把纯中文标题当 dates
  if (
    !allowPlainAttribute &&
    dates != null &&
    dates === output?.attribute &&
    typeof dates === 'string' &&
    !/\d{4}/.test(dates) &&
    !dates.includes('{') &&
    !dates.includes('[')
  ) {
    dates =
      output?.dates ??
      output?.date ??
      output?.metadata?.dates ??
      output?.presentation?.dates ??
      null
  }
  if (dates == null || dates === '') return ''
  if (typeof dates === 'string') return dates.slice(0, 65536)
  try {
    return JSON.stringify(dates).slice(0, 65536)
  } catch {
    return String(dates).slice(0, 65536)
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
        rootAbsolutePath: String(
          output?.rootAbsolutePath || normalized.rootAbsolutePath || '',
        ),
        url: output?.absolutePath || normalized.url,
        sourceUrl: output?.absolutePath || normalized.sourceUrl,
        presentation: output?.presentation || normalized.presentation,
        fileType: output?.fileType || normalized.fileType || '',
        dates: output?.dates ?? normalized.dates ?? null,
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
  if (isPlotPhotoSet(out)) return folderImportPath(out)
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

/** 把 outputs 接口返回的 ProjectFile 合并进输出项 */
export function applyImportResult(out, matched) {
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
    filename: out.filename || matched.originalName || out.name,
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
    relatedFileId:
      matched.relatedFileId != null
        ? String(matched.relatedFileId)
        : out.relatedFileId != null
          ? String(out.relatedFileId)
          : '',
    attribute: matched.attribute ?? out.attribute ?? '',
    dates: out.dates ?? null,
    fileType: out.fileType || matched.fileType || '',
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

function buildFolderBatch({ pub, output, index, algorithm, taskId }) {
  const path = folderImportPath(output)
  if (!path) return null
  const resolvedTaskId = String(pub?.taskId || taskId || '')
  if (!resolvedTaskId) return null
  const item = normalizeOutItem(
    {
      id: pub?.nodeId || '',
      name: output?.presentation?.title || output?.name || pub?.operation || '',
    },
    {
      ...output,
      rootAbsolutePath: path,
      absolutePath: output?.absolutePath || path,
      url: path,
      filename: output?.filename || output?.name,
      fileType: 'plotPhotoSet',
      entryType: 'FOLDER',
    },
    index,
  )
  if (!item) return null
  const datesAttr = formatDatesAttribute(output)
  const filename = String(output?.filename || output?.name || item.name || '').trim()
  return {
    kind: 'folder',
    taskId: resolvedTaskId,
    folderPath: path,
    // 文件夹自身 attribute 仍可用标题；dates 单独保留给后续 geojson
    attribute: String(
      output?.attribute || output?.presentation?.title || output?.name || pub?.operation || '',
    ).slice(0, 65536),
    dates: pickDatesValue(output),
    datesAttribute: datesAttr,
    name: String(
      output?.name || output?.presentation?.title || pub?.operation || algorithm?.name || '任务产物',
    ).slice(0, 256),
    dataType: String(output?.dataType || 'PHENOTYPE').trim(),
    module: String(output?.module || 'rgb-phenotype').trim(),
    businessType: output?.businessType || 'algorithm-result',
    metadata: output?.metadata && typeof output.metadata === 'object' ? output.metadata : undefined,
    filePaths: [path],
    items: [
      {
        ...item,
        fileType: 'plotPhotoSet',
        entryType: 'FOLDER',
        filename,
        originalName: filename || item.originalName,
        name: filename || item.name,
        ext: '',
        value: '',
        display: '',
      },
    ],
  }
}

function pushFileBatch({ batches, groups, pub, output, index, algorithm, taskId, linkFolder }) {
  const path = String(output?.absolutePath || output?.storageKey || output?.url || output?.filePath || '').trim()
  if (!path) return
  const resolvedTaskId = String(pub?.taskId || taskId || '')
  if (!resolvedTaskId) return

  const item = normalizeOutItem(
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
  )
  if (!item) return

  // 关联文件夹的 geojson：单独一批；attribute 优先自身 dates，否则回退同任务 folder.dates
  if (linkFolder) {
    const attribute = formatDatesAttribute(output) || formatDatesAttribute(item)
    batches.push({
      kind: 'files',
      linkFolder: true,
      taskId: resolvedTaskId,
      name: String(
        output?.name || output?.presentation?.title || pub?.operation || algorithm?.name || '任务产物',
      ).slice(0, 256),
      dataType: String(output?.dataType || 'PHENOTYPE').trim(),
      module: String(output?.module || 'rgb-phenotype').trim(),
      attribute,
      dates: pickDatesValue(output) ?? pickDatesValue(item),
      filePaths: [path],
      items: [{ ...item, dates: pickDatesValue(output) ?? item.dates ?? null }],
    })
    return
  }

  const dataType = String(output?.dataType || 'PHENOTYPE').trim()
  const module = String(output?.module || 'rgb-phenotype').trim()
  const key = `${resolvedTaskId}::${dataType}::${module}`
  if (!groups.has(key)) {
    groups.set(key, {
      kind: 'files',
      linkFolder: false,
      taskId: resolvedTaskId,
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
  batch.items.push(item)
}

function buildTaskOutputBatches({ algorithm, pendingPublications, taskId }) {
  const pubs = normalizePendingPublications(pendingPublications)
  const batches = []

  if (pubs.length) {
    // 跨 pendingPublications：同一 taskId 只要出现过 plotPhotoSet，其它 geojson 都要挂 folderId
    const folderTaskIds = new Set()
    const folderDatesByTask = new Map()
    pubs.forEach((pub) => {
      const outputs = Array.isArray(pub?.outputs) ? pub.outputs : []
      const resolvedTaskId = String(pub?.taskId || taskId || '')
      if (!resolvedTaskId) return
      const pubDates = pickDatesValue(pub)
      if (pubDates != null && pubDates !== '' && !folderDatesByTask.has(resolvedTaskId)) {
        folderDatesByTask.set(resolvedTaskId, pubDates)
      }
      outputs.forEach((item) => {
        if (!isPlotPhotoSet(item) || !folderImportPath(item)) return
        folderTaskIds.add(resolvedTaskId)
        const dates = pickDatesValue(item) ?? pubDates
        console.log('[workflow-outputs] plotPhotoSet fields', {
          taskId: resolvedTaskId,
          keys: Object.keys(item || {}),
          pubKeys: Object.keys(pub || {}),
          dates,
          attribute: item?.attribute ?? null,
          rootAbsolutePath: item?.rootAbsolutePath || null,
        })
        if (dates != null && dates !== '' && !folderDatesByTask.has(resolvedTaskId)) {
          folderDatesByTask.set(resolvedTaskId, dates)
        }
      })
    })

    pubs.forEach((pub) => {
      const outputs = Array.isArray(pub?.outputs) ? pub.outputs : []
      const resolvedTaskId = String(pub?.taskId || taskId || '')
      const hasFolderForTask = folderTaskIds.has(resolvedTaskId)
      const groups = new Map()

      outputs.forEach((output, index) => {
        if (isPlotPhotoSet(output)) {
          const folderBatch = buildFolderBatch({ pub, output, index, algorithm, taskId })
          if (folderBatch) batches.push(folderBatch)
          return
        }
        const linkFolder = shouldLinkToFolder(output, hasFolderForTask)
        const folderDates = folderDatesByTask.get(resolvedTaskId)
        // geojson 自身无 dates 时，预先带上同任务 plotPhotoSet 的 dates
        const outputWithDates =
          linkFolder && pickDatesValue(output) == null && folderDates != null
            ? { ...output, dates: folderDates }
            : output
        console.log('[workflow-outputs] file batch decide', {
          taskId: resolvedTaskId,
          filename: output?.filename || output?.name,
          fileType: output?.fileType || '',
          hasFolderForTask,
          isGeoJson: isGeoJsonOutput(output),
          linkFolder,
          dates: pickDatesValue(outputWithDates),
          path: String(output?.absolutePath || output?.url || '').slice(0, 120),
        })
        pushFileBatch({
          batches,
          groups,
          pub,
          output: outputWithDates,
          index,
          algorithm,
          taskId,
          linkFolder,
        })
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

  const folderItems = listed.filter((item) => isPlotPhotoSet(item))
  const fileItems = listed.filter((item) => !isPlotPhotoSet(item))
  const hasFolder = folderItems.length > 0
  const result = []
  const groups = new Map()

  folderItems.forEach((item, index) => {
    const folderBatch = buildFolderBatch({
      pub: { taskId, outputs: [] },
      output: item,
      index,
      algorithm,
      taskId,
    })
    if (folderBatch) result.push(folderBatch)
  })

  fileItems.forEach((item, index) => {
    pushFileBatch({
      batches: result,
      groups,
      pub: { taskId, outputs: [] },
      output: item,
      index,
      algorithm,
      taskId,
      linkFolder: shouldLinkToFolder(item, hasFolder),
    })
  })

  groups.forEach((batch) => {
    batch.items = batch.items.filter(Boolean)
    if (batch.taskId && batch.filePaths.length) result.push(batch)
  })
  return result
}

function resolveLinkedFolder(folderRegistry, batch) {
  if (!batch?.linkFolder || !batch.taskId) return null
  const typedKey = `${batch.taskId}::${batch.dataType}::${batch.module}`
  return folderRegistry.get(typedKey) || folderRegistry.get(batch.taskId) || null
}

function applyFolderImportResult(out, result) {
  if (!result || typeof result !== 'object') {
    return {
      ...out,
      uploadOk: false,
      error: out.error || '文件夹导入未返回结果',
    }
  }
  const folderId = result.folderId != null ? String(result.folderId) : ''
  const successCount = result.successCount != null ? String(result.successCount) : ''
  const failureCount = result.failureCount != null ? String(result.failureCount) : ''
  const filename = String(out.filename || out.originalName || out.name || '').trim()
  return {
    ...out,
    id: folderId || out.id,
    entryType: 'FOLDER',
    fileType: out.fileType || 'plotPhotoSet',
    folderId,
    relatedFileId: folderId,
    filename,
    originalName: filename || out.originalName,
    name: filename || out.name,
    successCount,
    failureCount,
    failuresTruncated: Boolean(result.failuresTruncated),
    failures: Array.isArray(result.failures) ? result.failures : [],
    failureReportUrl: result.failureReportUrl || '',
    uploadOk: Boolean(folderId),
    error: folderId ? '' : '文件夹导入失败',
    // 按文件夹展示：不暴露 json 路径 / 技术字段
    fileUrl: '',
    previewUrl: '',
    url: '',
    sourceUrl: '',
    value: '',
    display: '',
    ext: '',
  }
}

/**
 * 田间编号确认前：把 boundaryPreview.absolutePath 登记为任务产物，返回 ProjectFile。
 */
export async function uploadBoundaryPreview({
  taskId,
  boundaryPreview,
  signal,
  defaultName = '待编号小区边界',
  mapRole = 'numberedBoundary',
} = {}) {
  const id = String(taskId || '').trim()
  const preview = boundaryPreview && typeof boundaryPreview === 'object' ? boundaryPreview : null
  const absolutePath = String(preview?.absolutePath || '').trim()
  if (!id) throw new Error('缺少 taskId，无法登记边界预览')
  if (!absolutePath) throw new Error('缺少 boundaryPreview.absolutePath')

  const name = String(preview?.name || defaultName).trim() || defaultName
  const uploaded = await registerTaskOutputs(id, {
    name: name.slice(0, 256),
    dataType: 'PLOT_BOUNDARY',
    module: 'plot-extraction',
    filePaths: [absolutePath],
    signal,
  })
  const files = Array.isArray(uploaded) ? uploaded : uploaded ? [uploaded] : []
  const file = files[0] || null
  if (!file) throw new Error('边界预览登记成功但未返回文件')

  return {
    ...file,
    id: file.id != null ? String(file.id) : '',
    name: file.originalName || name,
    originalName: file.originalName || name,
    fileUrl: file.fileUrl || '',
    previewUrl: file.previewUrl || '',
    mapUrl: file.mapUrl || '',
    wmsUrl: file.wmsUrl || file.metadata?.wmsUrl || '',
    publishStatus: file.publishStatus || '',
    sourceUrl: toProxiedArtifactUrl(preview?.url || '') || absolutePath,
    absolutePath,
    presentation: {
      kind: 'map',
      title: name,
      mapRole,
      labelField: 'plot_name',
    },
    uploadOk: true,
  }
}

function appendRegisteredFiles(target, projectFiles, used = new Set()) {
  ;(Array.isArray(projectFiles) ? projectFiles : []).forEach((file) => {
    if (!file || typeof file !== 'object' || used.has(file)) return
    const id = file.id != null ? String(file.id) : ''
    if (id && target.some((item) => String(item?.id || '') === id)) {
      used.add(file)
      return
    }
    used.add(file)
    target.push(
      applyImportResult(
        {
          id,
          name: file.originalName || '任务产物',
          originalName: file.originalName || '',
          filename: file.originalName || '',
          ext: file.ext || '',
          url: file.fileUrl || file.previewUrl || '',
          sourceUrl: file.fileUrl || file.previewUrl || '',
          fileUrl: file.fileUrl || '',
          previewUrl: file.previewUrl || '',
          mapUrl: file.mapUrl || '',
          wmsUrl: file.wmsUrl || '',
          publishStatus: file.publishStatus || '',
        },
        file,
      ),
    )
  })
  return target
}

/**
 * 列出各算法输出 / pendingPublications.outputs：
 * 1) fileType=plotPhotoSet → POST /api/tasks/{id}/output-folders，拿到 folderId
 * 2) 同任务其它 geojson → POST /api/tasks/{id}/outputs，带 relatedFileId=folderId，attribute=dates
 * 3) 其余文件仍走 outputs（不关联文件夹）
 */
export async function uploadAlgorithmOutsToDataset(
  algorithm,
  _datasetId = WORKFLOW_RESULT_DATASET_ID,
  { onProgress, signal, pendingPublications, taskId } = {},
) {
  const batches = buildTaskOutputBatches({ algorithm, pendingPublications, taskId })
  const listed = dedupeOutList(batches.flatMap((batch) => batch.items || []))
  const folderBatches = batches.filter((batch) => batch.kind === 'folder')
  const fileBatches = batches.filter((batch) => batch.kind !== 'folder')
  const orderedBatches = [...folderBatches, ...fileBatches]

  console.log('[workflow-outputs] collect structure', {
    taskId: taskId || null,
    batches: orderedBatches.map((batch) => ({
      kind: batch.kind || 'files',
      linkFolder: Boolean(batch.linkFolder),
      taskId: batch.taskId,
      name: batch.name,
      dataType: batch.dataType,
      module: batch.module,
      attribute: batch.attribute || null,
      folderPath: batch.folderPath || null,
      filePaths: batch.filePaths,
    })),
    listed: listed.map((item) => ({
      name: item.name,
      fileType: item.fileType || '',
      dates: item.dates ?? null,
      rootAbsolutePath: item.rootAbsolutePath || '',
      absolutePath: item.absolutePath,
      url: item.url,
    })),
  })

  if (!orderedBatches.length) return listed

  const projectFiles = []
  const matchedByPath = new Map()
  const folderByPath = new Map()
  // taskId / taskId::dataType::module → { folderId, dataType, module, result }
  const folderRegistry = new Map()

  const reportProgress = (i, event) => {
    if (!onProgress) return
    if (orderedBatches.length <= 1) {
      onProgress(event)
      return
    }
    const base = Math.round((i / orderedBatches.length) * 100)
    const span = Math.round(100 / orderedBatches.length)
    const local = Number(event?.percent) || 0
    onProgress({
      ...event,
      percent: Math.min(100, base + Math.round((local / 100) * span)),
    })
  }

  try {
    for (let i = 0; i < orderedBatches.length; i += 1) {
      const batch = orderedBatches[i]
      if (batch.kind === 'folder') {
        reportProgress(i, { loaded: 0, total: 0, percent: 10, phase: 'processing' })
        const result = await registerTaskOutputFolders(batch.taskId, {
          folderPath: batch.folderPath,
          attribute: batch.attribute,
          name: batch.name,
          dataType: batch.dataType,
          module: batch.module,
          businessType: batch.businessType,
          metadata: batch.metadata,
        })
        if (signal?.aborted) {
          const error = new Error('上传已取消')
          error.name = 'AbortError'
          throw error
        }
        const folderId = result?.folderId != null ? String(result.folderId) : ''
        folderByPath.set(batch.folderPath, result)
        if (folderId) {
          const entry = {
            folderId,
            dataType: batch.dataType,
            module: batch.module,
            dates: batch.dates,
            datesAttribute: batch.datesAttribute || formatDatesAttribute({ dates: batch.dates }),
            result,
          }
          folderRegistry.set(batch.taskId, entry)
          folderRegistry.set(`${batch.taskId}::${batch.dataType}::${batch.module}`, entry)
        }
        console.log('[workflow-outputs] folder imported', {
          taskId: batch.taskId,
          folderPath: batch.folderPath,
          folderId: folderId || null,
          dates: batch.dates ?? null,
          datesAttribute: batch.datesAttribute || null,
        })
        reportProgress(i, { loaded: 0, total: 0, percent: 100, phase: 'done' })
        continue
      }

      const linked = resolveLinkedFolder(folderRegistry, batch)
      if (batch.linkFolder && !linked?.folderId) {
        console.warn('[workflow-outputs] geojson 等待 folderId 失败，跳过关联', {
          taskId: batch.taskId,
          filePaths: batch.filePaths,
          registryKeys: [...folderRegistry.keys()],
        })
      }

      // 关联文件夹时复用 folder 的 dataType/module，才能落到同一成果数据集
      const dataType = linked?.folderId ? linked.dataType || batch.dataType : batch.dataType
      const module = linked?.folderId ? linked.module || batch.module : batch.module
      // dates 在 plotPhotoSet 上（如 ["1008","1028"]），plotBoundary/geojson 本身没有
      const attribute = batch.linkFolder
        ? formatDatesAttribute({ dates: batch.dates }) ||
          batch.attribute ||
          formatDatesAttribute(batch.items?.[0]) ||
          linked?.datesAttribute ||
          formatDatesAttribute({ dates: linked?.dates }) ||
          ''
        : ''

      console.log('[workflow-outputs] POST outputs params', {
        taskId: batch.taskId,
        linkFolder: Boolean(batch.linkFolder),
        relatedFileId: linked?.folderId || null,
        attribute: attribute || null,
        folderDates: linked?.dates ?? null,
        dataType,
        module,
        fileStage: 'RESULT',
        filePaths: batch.filePaths,
      })

      if (batch.linkFolder && linked?.folderId && !attribute) {
        console.warn('[workflow-outputs] 已关联 folderId 但缺少 dates/attribute', {
          taskId: batch.taskId,
          folderId: linked.folderId,
          batchDates: batch.dates ?? null,
          linkedDates: linked.dates ?? null,
        })
      }

      const uploaded = await registerTaskOutputs(batch.taskId, {
        name: batch.name,
        dataType,
        module,
        filePaths: batch.filePaths,
        relatedFileId: batch.linkFolder ? linked?.folderId || undefined : undefined,
        attribute: batch.linkFolder && attribute ? attribute : undefined,
        fileStage: 'RESULT',
        onProgress: (event) => reportProgress(i, event),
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
    const fallback = listed.map((out) => {
      if (!outImportPath(out)) return out
      if (isPlotPhotoSet(out) && folderByPath.has(outImportPath(out))) {
        return applyFolderImportResult(out, folderByPath.get(outImportPath(out)))
      }
      return { ...out, uploadOk: false, error: error?.message || '登记任务产物失败' }
    })
    appendRegisteredFiles(fallback, projectFiles)
    return fallback
  }

  const used = new Set()
  const files = listed.map((out) => {
    const importUrl = outImportPath(out)
    if (!importUrl) return out

    if (isPlotPhotoSet(out) || folderByPath.has(importUrl)) {
      const folderResult = folderByPath.get(importUrl)
      if (!folderResult) {
        return {
          ...out,
          sourceUrl: importUrl,
          uploadOk: false,
          error: '文件夹导入未返回结果',
        }
      }
      return applyFolderImportResult({ ...out, sourceUrl: importUrl }, folderResult)
    }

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
    const linkedFolder =
      folderRegistry.get(`${out.taskId || ''}::${out.dataType || ''}::${out.module || ''}`) ||
      (out.taskId ? folderRegistry.get(String(out.taskId)) : null) ||
      [...folderRegistry.values()][0] ||
      null
    const merged = applyImportResult(
      {
        ...out,
        sourceUrl: importUrl,
        relatedFileId: out.relatedFileId || linkedFolder?.folderId || '',
        dates: out.dates ?? linkedFolder?.dates ?? null,
        attribute:
          out.attribute ||
          linkedFolder?.datesAttribute ||
          (linkedFolder?.dates != null ? JSON.stringify(linkedFolder.dates) : ''),
      },
      matched,
    )
    return merged
  })

  appendRegisteredFiles(files, projectFiles, used)

  files.imports = projectFiles
  files.folders = [...folderByPath.values()]

  return files
}

/** 统一 pendingPublication / pendingPublications */
export function normalizePendingPublications(raw) {
  if (!raw) return []
  if (Array.isArray(raw)) return raw.filter((item) => item && typeof item === 'object')
  if (typeof raw === 'object') return [raw]
  return []
}

/**
 * 只读 pendingPublications[].outputs[]。
 * algorithm.outs 为空时成果仍在这里（如植株高程 TIFF）。
 */
export function pendingPublicationRecords(source) {
  const records = []
  const seen = new Set()

  const take = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 5) return
    const lists = [
      ...normalizePendingPublications(node.pendingPublications),
      ...normalizePendingPublications(node.pendingPublication),
    ]
    lists.forEach((pub) => {
      const outputs = (Array.isArray(pub?.outputs) ? pub.outputs : []).filter(
        (output) => output && typeof output === 'object',
      )
      if (!outputs.length) return
      const key = outputs
        .map((output) => output.registrationKey || output.absolutePath || output.filename || output.name)
        .join('|')
      if (seen.has(key)) return
      seen.add(key)
      records.push({ ...pub, outputs })
    })
    ;['data', 'result', 'progress', 'execution'].forEach((field) => {
      if (node[field] && typeof node[field] === 'object') take(node[field], depth + 1)
    })
  }

  take(source, 0)
  return records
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
