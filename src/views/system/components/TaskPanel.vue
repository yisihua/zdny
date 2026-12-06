<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import DataPager from '@/views/data/components/DataPager.vue'
import { TASK_STATUSES, cancelTask, fetchAdminTasks, fetchTaskDetail } from '@/api/task'
import { t } from '@/i18n'
import '@/styles/system-dialog.css'

const ROW_HEIGHT = 49
const HEAD_HEIGHT = 45
const SAFE_GAP = 8
const MIN_PAGE_SIZE = 3
const MAX_PAGE_SIZE = 50

const panelRef = ref(null)
const headerRef = ref(null)
const filtersRef = ref(null)
const tableWrapRef = ref(null)
const pagerSlotRef = ref(null)
const loading = ref(false)
const cancellingId = ref('')
const detailLoading = ref(false)
const detailVisible = ref(false)
const tasks = ref([])
const detail = ref(null)
const page = ref(1)
const pageSize = ref(10)
const total = ref(0)
const filters = reactive({
  status: '',
})

let resizeObserver = null
let sizeTimer = 0
let loadSeq = 0

const pageTotal = computed(() => {
  const value = Number(total.value)
  return Number.isFinite(value) ? value : 0
})

const statusOptions = computed(() => [
  { value: '', label: t('system.taskStatusAll') },
  ...TASK_STATUSES.map((status) => ({
    value: status,
    label: statusLabel(status),
  })),
])

function statusLabel(status) {
  const key = `system.taskStatus.${status}`
  const text = t(key)
  return text === key ? status : text
}

function statusClass(status) {
  const value = String(status || '').toUpperCase()
  if (value === 'SUCCEEDED') return 'ok'
  if (value === 'FAILED') return 'bad'
  if (value === 'RUNNING') return 'run'
  if (value === 'CANCELLED') return 'off'
  return 'pending'
}

function canCancel(task) {
  const status = String(task?.status || '').toUpperCase()
  return status === 'QUEUED' || status === 'RUNNING'
}

function formatTime(value) {
  if (!value) return '—'
  return String(value).replace('T', ' ').replace(/\.\d+.*/, '').replace(/\+\d{2}:\d{2}$/, '')
}

function shortId(value) {
  const text = String(value || '')
  if (text.length <= 12) return text || '—'
  return `${text.slice(0, 6)}…${text.slice(-4)}`
}

function normalizePage(data) {
  if (Array.isArray(data)) return { records: data, total: data.length }
  const records = Array.isArray(data?.records)
    ? data.records
    : Array.isArray(data?.list)
      ? data.list
      : Array.isArray(data?.content)
        ? data.content
        : []
  const nextTotal = Number(data?.total ?? data?.totalElements ?? records.length)
  return {
    records,
    total: Number.isFinite(nextTotal) ? nextTotal : records.length,
  }
}

function calcPageSize() {
  const wrap = tableWrapRef.value
  let available = wrap?.clientHeight || 0

  // 首屏 wrap 尚未撑开时，用面板扣掉页头/筛选/分页/内边距估算
  if (available < HEAD_HEIGHT + ROW_HEIGHT) {
    const panel = panelRef.value
    if (!panel) return pageSize.value
    const style = getComputedStyle(panel)
    const padY =
      (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
    const chrome =
      (headerRef.value?.offsetHeight || 0) +
      (filtersRef.value?.offsetHeight || 0) +
      (pagerSlotRef.value?.offsetHeight || 54)
    available = Math.max(0, panel.clientHeight - padY - chrome)
  }

  const bodyH = Math.max(0, available - HEAD_HEIGHT - SAFE_GAP)
  const next = Math.floor(bodyH / ROW_HEIGHT)
  return Math.max(MIN_PAGE_SIZE, Math.min(MAX_PAGE_SIZE, next > 0 ? next : MIN_PAGE_SIZE))
}

function applyPageSize() {
  const next = calcPageSize()
  const changed = next !== pageSize.value
  if (changed) {
    pageSize.value = next
    const maxPage = Math.max(1, Math.ceil((pageTotal.value || 0) / next) || 1)
    if (page.value > maxPage) page.value = maxPage
  }
  return changed
}

async function loadTasks() {
  const seq = ++loadSeq
  loading.value = true
  try {
    const data = await fetchAdminTasks({
      page: page.value,
      pageSize: pageSize.value,
      status: filters.status || undefined,
    })
    if (seq !== loadSeq) return
    const normalized = normalizePage(data)
    tasks.value = normalized.records
    total.value = normalized.total
    const maxPage = Math.max(1, Math.ceil((total.value || 0) / pageSize.value) || 1)
    if (page.value > maxPage) {
      page.value = maxPage
      await loadTasks()
    }
  } catch {
    if (seq !== loadSeq) return
    tasks.value = []
    total.value = 0
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

async function syncPageSize({ reload = false } = {}) {
  await nextTick()
  const changed = applyPageSize()
  if (reload || changed) await loadTasks()
}

function changePage(next) {
  page.value = next
  loadTasks()
}

function onFilter() {
  page.value = 1
  loadTasks()
}

async function openDetail(task) {
  const id = String(task?.id || '')
  if (!id) return
  detailVisible.value = true
  detailLoading.value = true
  detail.value = { ...task }
  try {
    const full = await fetchTaskDetail(id)
    detail.value = full && typeof full === 'object' ? full : { ...task }
  } catch {
    // 非本人任务可能无法读详情，保留列表摘要
  } finally {
    detailLoading.value = false
  }
}

function closeDetail() {
  detailVisible.value = false
  detail.value = null
}

async function onCancel(task) {
  const id = String(task?.id || '')
  if (!id || !canCancel(task) || cancellingId.value) return
  try {
    await ElMessageBox.confirm(t('system.taskCancelConfirm', { id: shortId(id) }), t('system.task'), {
      type: 'warning',
      customClass: 'system-message-box',
      confirmButtonText: t('system.taskCancel'),
      cancelButtonText: t('system.cancel'),
    })
  } catch {
    return
  }

  cancellingId.value = id
  try {
    await cancelTask(id)
    ElMessage.success(t('system.taskCancelled'))
    if (detail.value && String(detail.value.id) === id) {
      try {
        detail.value = await fetchTaskDetail(id)
      } catch {
        detail.value = { ...detail.value, status: 'CANCELLED' }
      }
    }
    await loadTasks()
  } catch {
    // interceptor tips
  } finally {
    cancellingId.value = ''
  }
}

function onResize() {
  window.clearTimeout(sizeTimer)
  sizeTimer = window.setTimeout(() => {
    syncPageSize({ reload: false })
  }, 120)
}

onMounted(async () => {
  await nextTick()
  applyPageSize()
  await loadTasks()
  if (typeof ResizeObserver !== 'undefined' && panelRef.value) {
    resizeObserver = new ResizeObserver(onResize)
    resizeObserver.observe(panelRef.value)
  } else {
    window.addEventListener('resize', onResize)
  }
})

onBeforeUnmount(() => {
  window.clearTimeout(sizeTimer)
  loadSeq += 1
  resizeObserver?.disconnect?.()
  resizeObserver = null
  window.removeEventListener('resize', onResize)
})
</script>

<template>
  <section ref="panelRef" class="panel">
    <header ref="headerRef">
      <div>
        <h1>{{ t('system.task') }}</h1>
      </div>
      <button type="button" class="ghost" :disabled="loading" @click="loadTasks">
        {{ t('system.taskRefresh') }}
      </button>
    </header>

    <div ref="filtersRef" class="filters">
      <label>
        <span>{{ t('system.status') }}</span>
        <el-select
          v-model="filters.status"
          class="status-select"
          :placeholder="t('system.taskStatusAll')"
          popper-class="system-select-dropdown"
          @change="onFilter"
        >
          <el-option
            v-for="item in statusOptions"
            :key="item.value || 'all'"
            :label="item.label"
            :value="item.value"
          />
        </el-select>
      </label>
    </div>

    <div ref="tableWrapRef" class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>{{ t('system.taskId') }}</th>
            <th>{{ t('system.taskProjectId') }}</th>
            <th>{{ t('system.status') }}</th>
            <th>{{ t('system.taskStage') }}</th>
            <th>{{ t('system.taskTimeout') }}</th>
            <th>{{ t('system.taskStartedAt') }}</th>
            <th>{{ t('system.createdAt') }}</th>
            <th>{{ t('system.action') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading && !tasks.length">
            <td colspan="8" class="state-cell">{{ t('system.loading') }}</td>
          </tr>
          <tr v-else-if="!tasks.length">
            <td colspan="8" class="state-cell">{{ t('system.taskEmpty') }}</td>
          </tr>
          <template v-else>
            <tr v-for="task in tasks" :key="task.id">
              <td class="mono" :title="task.id">{{ shortId(task.id) }}</td>
              <td class="mono" :title="task.projectId || ''">{{ shortId(task.projectId) }}</td>
              <td>
                <em class="status" :class="statusClass(task.status)">{{ statusLabel(task.status) }}</em>
              </td>
              <td>{{ task.stage || '—' }}</td>
              <td>
                {{
                  task.timeoutSeconds != null
                    ? t('system.resourceSeconds', { n: task.timeoutSeconds })
                    : '—'
                }}
              </td>
              <td>{{ formatTime(task.startedAt) }}</td>
              <td>{{ formatTime(task.createdAt) }}</td>
              <td class="actions">
                <button type="button" @click="openDetail(task)">{{ t('system.detail') }}</button>
                <button
                  type="button"
                  class="danger"
                  :disabled="!canCancel(task) || cancellingId === String(task.id)"
                  @click="onCancel(task)"
                >
                  {{
                    cancellingId === String(task.id) ? t('system.loading') : t('system.taskCancel')
                  }}
                </button>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>

    <div ref="pagerSlotRef" class="pager-slot">
      <DataPager
        v-if="pageTotal > 0"
        class="pager"
        :page="page"
        :page-size="pageSize"
        :total="pageTotal"
        @update:page="changePage"
      />
    </div>

    <el-dialog
      v-model="detailVisible"
      class="system-dialog"
      modal-class="system-dialog-modal"
      :title="t('system.taskDetail')"
      width="680px"
      append-to-body
      destroy-on-close
      align-center
      @closed="closeDetail"
    >
      <div v-if="detailLoading" class="state">{{ t('system.loading') }}</div>
      <div v-else-if="detail" class="detail">
        <dl>
          <div><dt>{{ t('system.taskId') }}</dt><dd class="mono">{{ detail.id || '—' }}</dd></div>
          <div>
            <dt>{{ t('system.taskProjectId') }}</dt>
            <dd class="mono">{{ detail.projectId || '—' }}</dd>
          </div>
          <div>
            <dt>{{ t('system.status') }}</dt>
            <dd>
              <em class="status" :class="statusClass(detail.status)">{{ statusLabel(detail.status) }}</em>
            </dd>
          </div>
          <div><dt>{{ t('system.taskStage') }}</dt><dd>{{ detail.stage || '—' }}</dd></div>
          <div>
            <dt>{{ t('system.taskTimeout') }}</dt>
            <dd>
              {{
                detail.timeoutSeconds != null
                  ? t('system.resourceSeconds', { n: detail.timeoutSeconds })
                  : '—'
              }}
            </dd>
          </div>
          <div><dt>{{ t('system.taskRevision') }}</dt><dd>{{ detail.revision ?? '—' }}</dd></div>
          <div><dt>{{ t('system.taskSessionId') }}</dt><dd class="mono">{{ detail.sessionId || '—' }}</dd></div>
          <div><dt>{{ t('system.taskUserId') }}</dt><dd class="mono">{{ detail.userId || '—' }}</dd></div>
          <div>
            <dt>{{ t('system.taskAlgoVersion') }}</dt>
            <dd class="mono">{{ detail.algorithmVersionId || detail.algorithmSnapshot?.id || '—' }}</dd>
          </div>
          <div>
            <dt>{{ t('system.taskAlgoKey') }}</dt>
            <dd>
              {{
                detail.algorithmSnapshot
                  ? `${detail.algorithmSnapshot.algorithmKey || '—'}@${detail.algorithmSnapshot.version || '—'}`
                  : '—'
              }}
            </dd>
          </div>
          <div><dt>{{ t('system.taskConfirmation') }}</dt><dd>{{ detail.confirmation || '—' }}</dd></div>
          <div><dt>{{ t('system.taskDirectory') }}</dt><dd class="mono wrap">{{ detail.taskDirectory || '—' }}</dd></div>
          <div><dt>{{ t('system.taskStartedAt') }}</dt><dd>{{ formatTime(detail.startedAt) }}</dd></div>
          <div><dt>{{ t('system.taskFinishedAt') }}</dt><dd>{{ formatTime(detail.finishedAt) }}</dd></div>
          <div><dt>{{ t('system.createdAt') }}</dt><dd>{{ formatTime(detail.createdAt) }}</dd></div>
          <div><dt>{{ t('system.updatedAt') }}</dt><dd>{{ formatTime(detail.updatedAt) }}</dd></div>
        </dl>
        <pre v-if="detail.plan" class="json">{{ JSON.stringify(detail.plan, null, 2) }}</pre>
      </div>
      <template #footer>
        <button type="button" class="ghost" @click="closeDetail">{{ t('system.close') }}</button>
        <button
          v-if="detail && canCancel(detail)"
          type="button"
          class="danger"
          :disabled="cancellingId === String(detail.id)"
          @click="onCancel(detail)"
        >
          {{ cancellingId === String(detail?.id) ? t('system.loading') : t('system.taskCancel') }}
        </button>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped>
.panel {
  display: flex;
  flex-direction: column;
  gap: 0;
  min-width: 0;
  min-height: 0;
  height: 100%;
  padding: 18px 20px;
  overflow: hidden;
}

header {
  display: flex;
  flex: 0 0 auto;
  justify-content: space-between;
  gap: 12px;
  align-items: center;
  margin-bottom: 12px;
}

h1 {
  margin: 0;
  font-size: 20px;
}

.filters {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
  margin-bottom: 12px;
}

.filters label {
  display: flex;
  align-items: center;
  gap: 8px;
  color: rgba(214, 245, 228, 0.72);
  font-size: 13px;
}

.status-select {
  width: 160px;
}

.status-select :deep(.el-select__wrapper) {
  min-height: 34px;
  border-radius: 8px;
  background: rgba(3, 18, 14, 0.72);
  box-shadow: 0 0 0 1px rgba(140, 220, 175, 0.32) inset;
  transition: box-shadow 0.15s ease, background 0.15s ease;
}

.status-select :deep(.el-select__wrapper:hover) {
  background: rgba(4, 26, 20, 0.88);
  box-shadow: 0 0 0 1px rgba(140, 220, 175, 0.48) inset;
}

.status-select :deep(.el-select__wrapper.is-focused) {
  background: rgba(4, 28, 22, 0.92);
  box-shadow: 0 0 0 1px #3dce7c inset, 0 0 0 3px rgba(61, 206, 124, 0.16);
}

.status-select :deep(.el-select__placeholder),
.status-select :deep(.el-select__selected-item),
.status-select :deep(.el-select__caret) {
  color: #f3fff8;
}

.table-wrap {
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.state-cell {
  height: 120px !important;
  color: rgba(214, 245, 228, 0.62);
  text-align: center;
  white-space: normal !important;
}

.state {
  display: grid;
  place-items: center;
  min-height: 120px;
  color: rgba(214, 245, 228, 0.62);
  text-align: center;
}

table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}

th,
td {
  height: 49px;
  padding: 0 10px;
  border-bottom: 1px solid rgba(140, 220, 175, 0.14);
  text-align: left;
  vertical-align: middle;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

th {
  height: 45px;
  color: rgba(214, 245, 228, 0.72);
  font-weight: 600;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: rgba(214, 245, 228, 0.82);
}

.mono.wrap {
  white-space: pre-wrap;
  word-break: break-all;
}

.status {
  display: inline-flex;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-style: normal;
}

.status.ok {
  color: #042117;
  background: linear-gradient(90deg, #8cf0ae, #2fbf6a);
}

.status.run {
  color: #d9fff0;
  background: rgba(47, 191, 106, 0.22);
}

.status.pending {
  color: #ffe7b8;
  background: rgba(180, 130, 40, 0.22);
}

.status.bad {
  color: #ffd0c8;
  background: rgba(180, 60, 40, 0.28);
}

.status.off {
  color: rgba(214, 245, 228, 0.7);
  background: rgba(120, 140, 130, 0.22);
}

.actions {
  display: flex;
  flex-wrap: nowrap;
  gap: 8px;
}

.pager-slot {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  min-height: 44px;
  margin-top: 10px;
}

.pager {
  width: 100%;
}

.ghost,
.danger,
td button {
  height: 34px;
  padding: 0 12px;
  border-radius: 8px;
  font: inherit;
  cursor: pointer;
}

.ghost,
td button {
  border: 1px solid rgba(140, 220, 175, 0.32);
  color: #f3fff8;
  background: rgba(3, 18, 14, 0.55);
}

.danger {
  border: 1px solid rgba(255, 140, 120, 0.35);
  color: #ffd0c8;
  background: rgba(90, 28, 22, 0.55);
}

button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.detail dl {
  display: grid;
  gap: 10px;
  margin: 0;
}

.detail dl > div {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr);
  gap: 10px;
  align-items: start;
}

.detail dt {
  color: rgba(214, 245, 228, 0.62);
  font-size: 13px;
}

.detail dd {
  margin: 0;
  color: #edfff6;
  font-size: 13px;
  word-break: break-word;
}

.json {
  margin: 14px 0 0;
  padding: 12px;
  border-radius: 8px;
  color: #d6f5e4;
  background: rgba(3, 18, 14, 0.55);
  font-size: 12px;
  overflow: auto;
  max-height: 220px;
}
</style>
