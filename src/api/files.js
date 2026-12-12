import request from './request'

function uniqueIds(ids) {
  const list = Array.isArray(ids) ? ids : []
  return [...new Set(list.map((item) => String(item || '').trim()).filter((id) => /^\d+$/.test(id)))]
}

/**
 * 文档 16.7：申请批量 ZIP 下载临时链接
 * POST /api/files/batch-download-tickets  body: { ids: string[] }
 */
export function createBatchDownloadTicket(ids) {
  const next = uniqueIds(ids)
  if (!next.length) return Promise.reject(new Error('请选择要下载的文件'))
  if (next.length > 300) return Promise.reject(new Error('单次最多下载 300 个文件'))
  return request.post('/files/batch-download-tickets', { ids: next })
}

/** 相对 downloadUrl → 同源可点击地址（勿拼登录 Token，勿写入日志） */
export function resolveBatchDownloadUrl(downloadUrl) {
  const raw = String(downloadUrl || '').trim()
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw)
      return `${parsed.pathname}${parsed.search || ''}`
    } catch {
      return raw
    }
  }
  return raw.startsWith('/') ? raw : `/${raw}`
}

/**
 * 浏览器原生下载 ZIP：直接打开 ticket 链接，不用 fetch+Blob。
 */
export function openBatchDownload(downloadUrl) {
  const href = resolveBatchDownloadUrl(downloadUrl)
  if (!href) throw new Error('缺少下载地址')
  const link = document.createElement('a')
  link.href = href
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
}

/** 申请 ticket 后立即触发 ZIP 下载 */
export async function downloadFilesAsZip(ids) {
  const ticket = await createBatchDownloadTicket(ids)
  const downloadUrl = ticket?.downloadUrl
  if (!downloadUrl) throw new Error('未返回下载地址')
  openBatchDownload(downloadUrl)
  return ticket
}

/**
 * GET /api/files/{folderId}/children?page=&pageSize=
 * 分页列出文件夹内普通文件（不含 FOLDER）
 */
export function fetchFolderChildren(folderId, { page = 1, pageSize = 100 } = {}) {
  const id = String(folderId || '').trim()
  if (!/^\d+$/.test(id)) return Promise.reject(new Error('缺少 folderId'))
  const pageNo = Math.max(1, Number(page) || 1)
  const size = Math.min(100, Math.max(1, Number(pageSize) || 10))
  console.log('[files] GET /files/{folderId}/children', { folderId: id, page: pageNo, pageSize: size })
  return request.get(`/files/${encodeURIComponent(id)}/children`, {
    params: { page: pageNo, pageSize: size },
  })
}

function normalizeChildrenPage(data) {
  if (Array.isArray(data?.records)) return data.records
  if (Array.isArray(data?.list)) return data.list
  if (Array.isArray(data)) return data
  return []
}

/** 分页拉全文件夹子文件列表（默认每页 100） */
export async function fetchAllFolderChildren(folderId, { pageSize = 100 } = {}) {
  const id = String(folderId || '').trim()
  if (!/^\d+$/.test(id)) throw new Error('缺少 folderId')
  const size = Math.min(100, Math.max(1, Number(pageSize) || 100))
  const all = []
  let page = 1
  let total = Infinity
  while (page <= 50 && all.length < total) {
    const data = await fetchFolderChildren(id, { page, pageSize: size })
    const records = normalizeChildrenPage(data)
    total = Number(data?.total)
    if (!Number.isFinite(total)) total = all.length + records.length
    all.push(...records)
    if (!records.length || records.length < size) break
    page += 1
  }
  return all
}

/** 拉取文件夹下全部子文件 ID（仅 FILE），供 ZIP 下载 */
export async function collectFolderFileIds(folderId) {
  const records = await fetchAllFolderChildren(folderId, { pageSize: 100 })
  const ids = []
  records.forEach((item) => {
    const entryType = String(item?.entryType || 'FILE').toUpperCase()
    if (entryType === 'FOLDER') return
    const fileId = String(item?.id || '').trim()
    if (/^\d+$/.test(fileId)) ids.push(fileId)
  })
  return [...new Set(ids)]
}

/** 下载文件夹内文件为 ZIP（文件夹本身不可作为 ZIP 项） */
export async function downloadFolderAsZip(folderId) {
  const ids = await collectFolderFileIds(folderId)
  if (!ids.length) throw new Error('文件夹内没有可下载的文件')
  return downloadFilesAsZip(ids)
}

/**
 * 文档：文件夹上传接口说明 §7
 * GET /api/files/search?folderId=&pathKeyword=&page=&pageSize=
 */
export function searchFilesInFolder(folderId, pathKeyword = '2025', { page = 1, pageSize = 10 } = {}) {
  const id = String(folderId || '').trim()
  const keyword = String(pathKeyword || '2025').trim() || '2025'
  if (!/^\d+$/.test(id)) return Promise.reject(new Error('缺少 folderId'))
  if (!keyword) return Promise.reject(new Error('缺少 pathKeyword'))
  if (keyword.length > 1024) return Promise.reject(new Error('pathKeyword 最长 1024 字符'))
  const size = Math.min(100, Math.max(1, Number(pageSize) || 10))
  const pageNo = Math.max(1, Number(page) || 1)
  const params = {
    folderId: id,
    pathKeyword: keyword,
    page: pageNo,
    pageSize: size,
  }
  console.log('[files] GET /files/search', params)
  return request.get('/files/search', { params })
}

/**
 * 文件记录详情：GET /api/files/{id}
 * 返回 StoredFileVO（含 attribute / relatedFileId / entryType 等）；不展开文件夹内容
 */
export function fetchFileById(fileId) {
  const id = String(fileId || '').trim()
  if (!/^\d+$/.test(id)) return Promise.reject(new Error('缺少 fileId'))
  console.log('[files] GET /files/{id}', { id })
  return request.get(`/files/${encodeURIComponent(id)}`)
}

/**
 * SHP 关联文件夹查询：GET /api/files/{fileId}/related-folder
 * fileId 为普通文件（如 geojson/SHP）记录 ID，返回关联的 FOLDER 对象；未关联时 data=null
 */
export function fetchRelatedFolder(fileId) {
  const id = String(fileId || '').trim()
  if (!/^\d+$/.test(id)) return Promise.reject(new Error('缺少 fileId'))
  console.log('[files] GET /files/{fileId}/related-folder', { fileId: id })
  return request.get(`/files/${encodeURIComponent(id)}/related-folder`)
}
