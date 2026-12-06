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
