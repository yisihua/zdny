<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Download, View } from '@element-plus/icons-vue'
import {
  TABLE_PREVIEW_LIMIT,
  canPreviewFile,
  downloadDatasetFile,
  fileExt,
  previewDatasetFile,
} from '@/api/dataset'
import {
  downloadFolderAsZip,
  downloadFilesAsZip,
  fetchAllFolderChildren,
  fetchFileById,
} from '@/api/files'
import { toProxiedArtifactUrl } from '@/api/workflowOutputs'
import { useMapPanel } from '@/components/map/context.js'
import { t } from '@/i18n'
import { hasPermission } from '@/views/system/permissions.js'

function isGeoJsonFile(file) {
  const ext = fileExt(file)
  if (ext === 'geojson') return true
  // 名称或路径带 .geojson 时也按矢量预览（避免入库后 ext 异常）
  const name = String(file?.originalName || file?.name || file?.relativePath || '').toLowerCase()
  return name.endsWith('.geojson')
}

function isPlotPhotoFolder(file) {
  const fileType = String(file?.fileType || '').trim().toLowerCase()
  if (fileType === 'plotphotoset') return true
  if (String(file?.entryType || '').toUpperCase() === 'FOLDER') return true
  if (file?.folderId) return true
  const kind = String(file?.presentation?.kind || '').toLowerCase()
  if (kind === 'gallery') return true
  const name = String(file?.filename || file?.originalName || file?.name || '')
    .toLowerCase()
    .split(/[/\\]/)
    .pop()
  // 兼容旧会话：落库时曾丢掉 fileType，仍按 photo-index.json 识别
  return name === 'photo-index.json' || name.startsWith('photo-index.')
}

function stripFileExt(name) {
  const text = String(name || '').trim()
  if (!text) return ''
  const base = text.split(/[/\\]/).pop() || text
  return base.replace(/\.[^.]+$/, '') || base
}

function fileDisplayName(file) {
  if (isPlotPhotoFolder(file)) {
    return stripFileExt(file.filename || file.originalName || file.name)
  }
  return file.presentation?.title || file.originalName || file.name
}

function folderDownloadId(file) {
  const candidates = [file?.folderId, file?.relatedFileId, file?.id]
  for (const raw of candidates) {
    const id = String(raw || '').trim()
    if (/^\d+$/.test(id)) return id
  }
  return ''
}

function resolveNumericFileId(file) {
  const candidates = [file?.id, file?.serverFile?.id, file?.fileId]
  for (const raw of candidates) {
    const id = String(raw || '').trim()
    if (/^\d+$/.test(id)) return id
  }
  return ''
}

/**
 * 点预览前：
 * 1) GET /api/files/{id} → 读取 attribute、relatedFileId
 * 2) 有 relatedFileId 时分页拉全 GET /api/files/{folderId}/children（每页 100）
 */
async function fetchFileDetailBeforePreview(file) {
  const fileId = resolveNumericFileId(file)
  if (!fileId) {
    console.warn('[files/{id}] 预览前缺少 fileId', {
      name: file?.name,
      id: file?.id || null,
    })
    return { detail: null, childrenRecords: [] }
  }
  let detail = null
  let childrenRecords = []
  try {
    detail = await fetchFileById(fileId)
    const attribute = detail?.attribute ?? null
    const relatedFileId =
      detail?.relatedFileId != null ? String(detail.relatedFileId).trim() : ''
    console.log('[files/{id}] 预览前结果', {
      fileId,
      name: file?.name || file?.originalName || null,
      attribute,
      relatedFileId: relatedFileId || null,
      entryType: detail?.entryType ?? null,
      data: detail,
    })

    if (/^\d+$/.test(relatedFileId)) {
      try {
        childrenRecords = await fetchAllFolderChildren(relatedFileId, { pageSize: 100 })
        console.log('[files/{folderId}/children] 结果', {
          folderId: relatedFileId,
          attribute,
          count: childrenRecords.length,
          records: childrenRecords,
        })
      } catch (error) {
        console.warn('[files/{folderId}/children] 失败', { folderId: relatedFileId, error })
      }
    } else {
      console.log('[files/{folderId}/children] 跳过：relatedFileId 为空', { fileId })
    }
  } catch (error) {
    console.warn('[files/{id}] 预览前失败', { fileId, error })
  }
  return { detail, childrenRecords }
}

async function fetchJsonWithAuth(url) {
  const raw = String(url || '').trim()
  if (!raw) throw new Error('缺少预览地址')
  const token = localStorage.getItem('token')
  const response = await fetch(raw, {
    headers: raw.startsWith('/api/') && token ? { Authorization: `Bearer ${token}` } : undefined,
  })
  if (!response.ok) throw new Error(`预览失败（${response.status}）`)
  return response.json()
}

const props = defineProps({
  files: { type: Array, default: () => [] },
  question: { type: String, default: '' },
})

const { openMap } = useMapPanel()
const questionText = computed(() => String(props.question || '').trim())

const previewingId = ref('')
const downloadingId = ref('')
const downloadingAll = ref(false)
const preview = ref({
  open: false,
  kind: '',
  url: '',
  name: '',
  text: '',
  rows: [],
  truncated: false,
  totalRows: 0,
  sheetName: '',
  showAll: false,
})

const previewTableRows = computed(() => {
  const rows = preview.value.rows || []
  if (preview.value.showAll || !preview.value.truncated) return rows
  return rows.slice(0, TABLE_PREVIEW_LIMIT)
})

const previewHeaderRow = computed(() => previewTableRows.value[0] || [])
const previewBodyRows = computed(() => previewTableRows.value.slice(1))
const previewHasMeta = computed(
  () =>
    Boolean(preview.value.sheetName) ||
    (Boolean(preview.value.truncated) && preview.value.totalRows > 0),
)

const downloadableIds = computed(() => {
  const ids = []
  const seen = new Set()
  for (const file of props.files || []) {
    // 文件夹不能作为 ZIP 项，下载全部时跳过
    if (isPlotPhotoFolder(file)) continue
    const candidates = [file?.id, file?.serverFile?.id, file?.fileId]
    for (const raw of candidates) {
      const id = String(raw || '').trim()
      if (!/^\d+$/.test(id) || seen.has(id)) continue
      seen.add(id)
      ids.push(id)
      break
    }
  }
  return ids
})

const allowDownload = computed(() => hasPermission('file:download'))
const canDownloadAll = computed(() => allowDownload.value && downloadableIds.value.length > 0)

function hasFileUrl(file) {
  return Boolean(file?.url || file?.sourceUrl || file?.fileUrl || file?.previewUrl)
}

function canDownloadFile(file) {
  if (isPlotPhotoFolder(file)) return Boolean(folderDownloadId(file) || hasFileUrl(file))
  return hasFileUrl(file)
}

function fileWmsUrl(file) {
  if (file?.wmsUrl) return String(file.wmsUrl)
  const server = file?.serverFile
  if (server?.wmsUrl) return String(server.wmsUrl)
  const meta = file?.metadata || server?.metadata
  if (meta && typeof meta === 'object' && meta.wmsUrl) return String(meta.wmsUrl)
  return ''
}

function canOpenOnMap(file) {
  return Boolean(fileWmsUrl(file) || file?.mapUrl || file?.serverFile?.mapUrl)
}

function publishStatusOf(file) {
  return String(file?.publishStatus || file?.serverFile?.publishStatus || '').toUpperCase()
}

/** 入库 ZIP（含 SHP）地图发布成功后，按 SHP 地图服务展示与预览 */
function isPublishedShpMap(file) {
  if (publishStatusOf(file) !== 'SUCCESS') return false
  if (!canOpenOnMap(file)) return false
  const ext = fileExt(file)
  if (ext === 'zip' || ext === 'shp') return true
  const name = String(file?.originalName || file?.name || file?.relativePath || '').toLowerCase()
  return name.endsWith('.zip') || name.endsWith('.shp')
}

function isRasterMapExt(file) {
  return ['tif', 'tiff', 'geotiff'].includes(fileExt(file))
}

function fileBadge(file) {
  if (isPlotPhotoFolder(file)) return '文件夹'
  if (isPublishedShpMap(file)) return 'SHP'
  const ext = fileExt(file)
  if (ext) return ext.toUpperCase()
  return hasFileUrl(file) ? 'FILE' : 'VAL'
}

function showPreviewButton(file) {
  return !isPlotPhotoFolder(file)
}

/** 预览/下载统一走代理地址；数据集鉴权地址保持原样 */
function withProxiedFetchUrl(file) {
  const datasetUrl = file?.previewUrl || file?.fileUrl
  if (datasetUrl && String(datasetUrl).startsWith('/api/')) return file
  const raw = file?.sourceUrl || file?.url || datasetUrl || ''
  const proxied = toProxiedArtifactUrl(raw)
  if (!proxied) return file
  return {
    ...file,
    url: proxied,
    sourceUrl: proxied,
    previewUrl: file.previewUrl && String(file.previewUrl).startsWith('/api/') ? file.previewUrl : proxied,
  }
}

function closePreview() {
  if (preview.value.url) URL.revokeObjectURL(preview.value.url)
  preview.value = {
    open: false,
    kind: '',
    url: '',
    name: '',
    text: '',
    rows: [],
    truncated: false,
    totalRows: 0,
    sheetName: '',
    showAll: false,
  }
}

function togglePreviewAll() {
  preview.value.showAll = !preview.value.showAll
}

/** GeoJSON：保持原模式，拉取 JSON 后矢量绘制到地图（不走 WMS） */
async function previewGeoJsonOnMap(file, { attribute = null, childrenRecords = [] } = {}) {
  const artifactUrl = toProxiedArtifactUrl(file.sourceUrl || file.url || '')
  const datasetUrl = [file.previewUrl, file.fileUrl, file.serverFile?.previewUrl, file.serverFile?.fileUrl]
    .map((item) => String(item || '').trim())
    .find((item) => item.startsWith('/api/'))
  const candidates = [artifactUrl, datasetUrl].filter(Boolean)
  if (!candidates.length) throw new Error('缺少预览地址')

  let data = null
  let lastError = null
  for (const url of candidates) {
    try {
      data = await fetchJsonWithAuth(url)
      break
    } catch (error) {
      lastError = error
    }
  }
  if (!data) throw lastError || new Error('预览失败')

  openMap({
    fileName: file.originalName || file.name || 'geojson',
    ext: 'GeoJSON',
    geojson: data,
    mapUrl: '',
    wmsUrl: '',
    // 点击要素时：attribute + name.jpg 匹配 children.relativePath 文件名
    photoMatch: {
      attribute: attribute ?? file.attribute ?? null,
      children: Array.isArray(childrenRecords) ? childrenRecords : [],
    },
  })
}

/** TIF / 已发布 SHP ZIP：与数据管理「加载到地图」相同，走 GeoServer WMS / mapUrl */
function previewRasterOnMap(file, { ext } = {}) {
  if (!canOpenOnMap(file)) {
    ElMessage.warning(t('workflow.previewUnsupported'))
    return
  }
  const displayExt = String(
    ext || (isPublishedShpMap(file) ? 'SHP' : file.ext || file.serverFile?.ext || 'TIF'),
  ).toUpperCase()
  openMap({
    fileName: file.originalName || file.name || String(file.id),
    ext: displayExt,
    mapUrl: file.mapUrl || file.serverFile?.mapUrl || '',
    wmsUrl: fileWmsUrl(file),
    geojson: null,
  })
}

async function onPreview(file) {
  if (isPlotPhotoFolder(file)) return
  // 已发布地图服务可仅凭 mapUrl 预览，不强制要求 download URL
  if (previewingId.value || (!hasFileUrl(file) && !isPublishedShpMap(file))) return
  previewingId.value = String(file.id || file.name)
  try {
    closePreview()
    // 点预览前：files/{id} → 读 attribute/relatedFileId → 拉全 children
    const { detail, childrenRecords } = await fetchFileDetailBeforePreview(file)
    if (detail) {
      if (detail.attribute != null) file.attribute = detail.attribute
      if (detail.relatedFileId != null) file.relatedFileId = String(detail.relatedFileId)
      if (detail.mapUrl) file.mapUrl = detail.mapUrl
      if (detail.wmsUrl) file.wmsUrl = detail.wmsUrl
      if (detail.publishStatus) file.publishStatus = detail.publishStatus
    }
    const ext = fileExt(file)
    if (isGeoJsonFile(file) || String(file?.fileType || '').toLowerCase() === 'plotboundary') {
      await previewGeoJsonOnMap(file, {
        attribute: detail?.attribute ?? file.attribute ?? null,
        childrenRecords,
      })
      return
    }
    if (isPublishedShpMap(file)) {
      previewRasterOnMap(file, { ext: 'SHP' })
      return
    }
    if (isRasterMapExt(file)) {
      previewRasterOnMap(file)
      return
    }
    if (!canPreviewFile(file) && !['json'].includes(ext)) {
      ElMessage.warning(t('workflow.previewUnsupported'))
      return
    }
    const result = await previewDatasetFile(withProxiedFetchUrl(file))
    const rows = result.rows || []
    preview.value = {
      open: true,
      kind: result.kind || '',
      url: result.objectUrl || '',
      name: file.originalName || file.name || String(file.id),
      text: result.text || '',
      rows,
      truncated: Boolean(result.truncated) || rows.length > TABLE_PREVIEW_LIMIT,
      totalRows: result.totalRows || rows.length,
      sheetName: result.sheetName || '',
      showAll: false,
    }
  } catch (error) {
    if (error?.message) ElMessage.error(error.message)
  } finally {
    previewingId.value = ''
  }
}

async function onDownload(file) {
  if (downloadingId.value || !canDownloadFile(file)) return
  downloadingId.value = String(file.id || file.name)
  try {
    if (isPlotPhotoFolder(file)) {
      const folderId = folderDownloadId(file)
      if (folderId) {
        await downloadFolderAsZip(folderId)
        return
      }
      // 无 folderId 时退回原路径单文件下载（旧数据）
      if (!hasFileUrl(file)) throw new Error('文件夹尚未入库，暂不可下载')
    }
    if (file.fileUrl && String(file.fileUrl).startsWith('/api/')) {
      await downloadDatasetFile(file)
      return
    }
    const proxied = withProxiedFetchUrl(file)
    const url = proxied.previewUrl || proxied.sourceUrl || proxied.url
    const response = await fetch(url)
    if (!response.ok) throw new Error(`下载失败（${response.status}）`)
    const blob = await response.blob()
    const objectUrl = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = file.originalName || file.name || 'download'
    link.click()
    URL.revokeObjectURL(objectUrl)
  } catch (error) {
    if (error?.message) ElMessage.error(error.message)
  } finally {
    downloadingId.value = ''
  }
}

async function onDownloadAll() {
  if (downloadingAll.value || !canDownloadAll.value) return
  downloadingAll.value = true
  try {
    const ticket = await downloadFilesAsZip(downloadableIds.value)
    ElMessage.success(t('workflow.downloadAllOk', { n: ticket?.fileCount || downloadableIds.value.length }))
  } catch (error) {
    if (error?.message || error?.msg) ElMessage.error(error.message || error.msg)
  } finally {
    downloadingAll.value = false
  }
}

onBeforeUnmount(closePreview)
</script>

<template>
  <div class="outputs">
    <header class="head">
      <h3>{{ t('workflow.outputsTitle') }}</h3>
      <button
        v-if="canDownloadAll"
        type="button"
        class="download-all"
        :disabled="downloadingAll"
        @click="onDownloadAll"
      >
        <el-icon><Download /></el-icon>
        {{ downloadingAll ? t('workflow.downloadingAll') : t('workflow.downloadAll') }}
      </button>
    </header>
    <ul v-if="files.length" class="files">
      <li v-for="file in files" :key="file.id || file.name" :class="{ folder: isPlotPhotoFolder(file) }">
        <div class="meta">
          <em :class="{ dir: isPlotPhotoFolder(file) }">{{ fileBadge(file) }}</em>
          <div class="text">
            <strong>{{ fileDisplayName(file) }}</strong>
            <small
              v-if="!isPlotPhotoFolder(file) && file.originalName && file.presentation?.title"
            >
              {{ file.originalName }}
            </small>
            <small v-else-if="!isPlotPhotoFolder(file) && file.nodeName">
              {{ t('workflow.outputFrom', { name: file.nodeName }) }}
            </small>
            <small
              v-if="!isPlotPhotoFolder(file) && !hasFileUrl(file) && (file.value || file.display)"
              class="value"
              :title="file.value || file.display"
            >
              {{ file.value || file.display }}
            </small>
          </div>
        </div>
        <div v-if="canDownloadFile(file) || isPlotPhotoFolder(file) || isPublishedShpMap(file)" class="ops">
          <button
            v-if="showPreviewButton(file)"
            type="button"
            class="preview"
            :disabled="previewingId === String(file.id || file.name)"
            @click="onPreview(file)"
          >
            <el-icon><View /></el-icon>{{ t('data.preview') }}
          </button>
          <button
            v-if="allowDownload"
            type="button"
            class="download"
            :disabled="downloadingId === String(file.id || file.name) || !canDownloadFile(file)"
            @click="onDownload(file)"
          >
            <el-icon><Download /></el-icon>{{ t('data.download') }}
          </button>
        </div>
      </li>
    </ul>
    <p v-else class="empty">{{ t('workflow.outputsEmpty') }}</p>
    <p v-if="questionText" class="question">{{ questionText }}</p>

    <Teleport to="body">
      <div v-if="preview.open" class="lightbox" @click.self="closePreview">
        <div
          class="lightbox-panel"
          :class="{
            wide: preview.kind === 'table' || preview.kind === 'pdf',
            'table-mode': preview.kind === 'table',
          }"
        >
          <header>
            <strong>{{ preview.name }}</strong>
            <button type="button" @click="closePreview">{{ t('data.closePreview') }}</button>
          </header>

          <img v-if="preview.kind === 'image'" :src="preview.url" :alt="preview.name" />

          <iframe
            v-else-if="preview.kind === 'pdf'"
            class="pdf-frame"
            :src="preview.url"
            :title="preview.name"
          />

          <div v-else-if="preview.kind === 'table'" class="table-wrap" :class="{ 'has-meta': previewHasMeta }">
            <div v-if="previewHasMeta" class="table-meta">
              <p v-if="preview.sheetName" class="tip">{{ t('data.previewSheet', { name: preview.sheetName }) }}</p>
              <p v-if="preview.truncated && !preview.showAll" class="tip">
                {{ t('data.previewTruncated', { total: preview.totalRows }) }}
                <button type="button" class="link-btn" @click="togglePreviewAll">{{ t('data.previewShowAll') }}</button>
              </p>
              <p v-else-if="preview.truncated && preview.showAll" class="tip">
                {{ t('data.previewShowingAll', { total: preview.totalRows }) }}
                <button type="button" class="link-btn" @click="togglePreviewAll">{{ t('data.previewShowLess') }}</button>
              </p>
            </div>
            <table>
              <thead v-if="previewHeaderRow.length">
                <tr>
                  <th v-for="(cell, cellIndex) in previewHeaderRow" :key="`h-${cellIndex}`">{{ cell }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(row, rowIndex) in previewBodyRows" :key="`r-${rowIndex}`">
                  <td v-for="(cell, cellIndex) in row" :key="`r-${rowIndex}-${cellIndex}`">{{ cell }}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <pre v-else-if="preview.kind === 'json' || preview.kind === 'text'" class="text-preview">{{ preview.text }}</pre>
          <p v-else class="tip">{{ t('data.previewEmpty') }}</p>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.outputs {
  display: grid;
  gap: 8px;
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

h3,
p {
  margin: 0;
}

h3 {
  color: #f3fff8;
  font-size: 15px;
}

.download-all {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  height: 30px;
  padding: 0 12px;
  border: 1px solid rgba(140, 220, 175, 0.35);
  border-radius: 8px;
  color: #8cf0ae;
  background: rgba(47, 191, 106, 0.12);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.download-all:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.question {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid rgba(140, 220, 175, 0.16);
  border-radius: 10px;
  color: #d7ffe8;
  background: rgba(8, 32, 24, 0.55);
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
}

.files {
  display: grid;
  gap: 8px;
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
}

.files li {
  display: flex;
  gap: 10px;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border: 1px solid rgba(140, 220, 175, 0.16);
  border-radius: 10px;
  background: rgba(8, 36, 28, 0.55);
}

.meta {
  display: flex;
  gap: 10px;
  align-items: center;
  min-width: 0;
}

.meta em {
  flex: 0 0 auto;
  min-width: 52px;
  padding: 2px 6px;
  border-radius: 6px;
  color: #8cf0ae;
  background: rgba(47, 191, 106, 0.14);
  font-size: 11px;
  font-style: normal;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-align: center;
}

.meta em.dir {
  min-width: 56px;
  color: #042117;
  background: linear-gradient(90deg, #8cf0ae, #2fbf6a);
}

.files li.folder {
  border-color: rgba(140, 220, 175, 0.28);
}

.text {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.text strong {
  overflow: hidden;
  color: #edfff6;
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.text small {
  overflow: hidden;
  color: rgba(214, 245, 228, 0.55);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.text .value {
  color: rgba(214, 245, 228, 0.78);
  white-space: normal;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
}

.ops {
  display: flex;
  flex: 0 0 auto;
  gap: 6px;
}

.preview,
.download {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  font: inherit;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

.preview {
  border: 1px solid transparent;
  color: #042117;
  background: linear-gradient(90deg, #8cf0ae, #2fbf6a);
}

.download {
  border: 1px solid rgba(140, 220, 175, 0.28);
  color: #d8ffe9;
  background: transparent;
}

.preview:disabled,
.download:disabled {
  opacity: 0.55;
  cursor: wait;
}

.empty {
  color: rgba(214, 245, 228, 0.55);
  font-size: 13px;
}

.lightbox {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(2, 12, 9, 0.78);
  backdrop-filter: blur(4px);
}

.lightbox-panel {
  display: grid;
  gap: 10px;
  width: min(920px, 100%);
  max-height: min(86vh, 900px);
  padding: 12px;
  overflow: auto;
  border: 1px solid rgba(140, 220, 175, 0.28);
  border-radius: 14px;
  background: linear-gradient(180deg, rgba(12, 48, 36, 0.96), rgba(5, 24, 18, 0.98));
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.42);
}

.lightbox-panel.wide {
  width: min(1100px, 100%);
}

/* 宽表只在 table-wrap 内滚动，避免外层再出横向滚动把 sticky 表头带偏 */
.lightbox-panel.table-mode {
  overflow: hidden;
  grid-template-rows: auto minmax(0, 1fr);
}

.lightbox-panel header {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
}

.lightbox-panel strong {
  min-width: 0;
  overflow: hidden;
  color: #f3fff8;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lightbox-panel header button {
  flex: 0 0 auto;
  height: 30px;
  padding: 0 12px;
  border: 1px solid rgba(140, 220, 175, 0.32);
  border-radius: 8px;
  color: #e7fff4;
  background: rgba(3, 18, 14, 0.55);
  font: inherit;
  cursor: pointer;
}

.lightbox-panel img {
  display: block;
  width: 100%;
  max-height: calc(86vh - 80px);
  object-fit: contain;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.28);
}

.pdf-frame {
  display: block;
  width: 100%;
  height: calc(86vh - 90px);
  min-height: 480px;
  border: 1px solid rgba(140, 220, 175, 0.18);
  border-radius: 8px;
  background: #111;
}

.table-wrap {
  min-width: 0;
  width: 100%;
  overflow: auto;
  max-height: calc(86vh - 90px);
  border: 1px solid rgba(140, 220, 175, 0.18);
  border-radius: 8px;
}

.table-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 14px;
  position: sticky;
  top: 0;
  z-index: 3;
  padding: 8px 10px;
  background: rgba(8, 40, 30, 0.96);
}

.link-btn {
  margin-left: 8px;
  padding: 0;
  border: 0;
  background: transparent;
  color: #7be3b0;
  font-size: 12px;
  cursor: pointer;
}

.table-wrap table {
  width: max-content;
  min-width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  color: #edfff6;
  font-size: 12px;
}

.table-wrap th,
.table-wrap td {
  box-sizing: border-box;
  max-width: 240px;
  padding: 8px 10px;
  border-bottom: 1px solid rgba(140, 220, 175, 0.12);
  border-right: 1px solid rgba(140, 220, 175, 0.08);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
  vertical-align: middle;
}

.table-wrap thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  color: #8dffc8;
  background: rgba(8, 40, 30, 0.96);
  font-weight: 700;
}

.table-wrap.has-meta thead th {
  top: 36px;
}

.table-wrap tbody tr:nth-child(even) td {
  background: rgba(3, 18, 14, 0.35);
}

.text-preview {
  margin: 0;
  max-height: calc(86vh - 90px);
  padding: 12px;
  overflow: auto;
  border: 1px solid rgba(140, 220, 175, 0.18);
  border-radius: 8px;
  color: #edfff6;
  background: rgba(3, 18, 14, 0.55);
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.tip {
  margin: 0;
  color: rgba(214, 245, 228, 0.68);
  font-size: 12px;
}
</style>
