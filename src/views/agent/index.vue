<script setup>
import { computed, h, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox, ElOption, ElSelect } from 'element-plus'
import WorkbenchSide from './components/WorkbenchSide.vue'
import ChatStage from './components/ChatStage.vue'
import ChatComposer from './components/ChatComposer.vue'
import {
  MESSAGE_TYPE_SYSTEM,
  MESSAGE_TYPE_USER,
  createSession as createSessionApi,
  createSessionGroup as createSessionGroupApi,
  createSessionMessage,
  deleteSession as deleteSessionApi,
  updateSessionMessage,
  deleteSessionGroup as deleteSessionGroupApi,
  fetchSessionGroups,
  fetchSessionMessages,
  fetchSessions,
  renameSession,
  renameSessionGroup as renameSessionGroupApi,
} from '@/api/session'
import {
  applyWorkflowCompletionToMessages,
  fetchWorkflowTask,
  llmSessionId,
  applyNodeProgress,
  collectNodeProgress,
  markAlgorithmTreeDone,
  markGroupCancelled,
  parseAlgorithmGroupMessage,
  parseWorkflowCancelledMessage,
  parseWorkflowDoneMessage,
  parseWorkflowOutputsMessage,
  parseWorkflowRunMessage,
  serializeAlgorithmGroupMessage,
  serializeWorkflowCancelledMessage,
  serializeWorkflowDoneMessage,
  serializeWorkflowOutputsMessage,
  serializeWorkflowRunMessage,
  streamSessionChat,
} from '@/api/llmChat'
import { fetchAgentRunSnapshot, fetchWorkflowTaskSnapshot, mergeAlgorithmProgress } from '@/api/agentRun'
import { fetchTaskDetail } from '@/api/task'
import { pendingPublicationRecords, uploadAlgorithmOutsToDataset } from '@/api/workflowOutputs'
import { createPlotForm, plotChoice, plotResult } from './plot.js'
import {
  isSessionPinned,
  pinSessionId,
  readPinnedSessionIds,
  removePinnedSessionId,
  sortSessionsByPinOrder,
  unpinSessionId,
  writePinnedSessionIds,
} from './sessionPins.js'
import {
  buildSessionSections,
  pruneGroupCollapseState,
  readGroupCollapseState,
  toggleGroupCollapsed,
} from './sessionGroups.js'
import { t } from '@/i18n'
import '@/styles/system-dialog.css'

const sessions = ref([])
const groups = ref([])
const pinnedIds = ref(readPinnedSessionIds())
const collapseState = ref(readGroupCollapseState())
const messages = ref([])
const activeId = ref(null)
const collapsed = ref(false)
const draft = ref('')
const loadingSessions = ref(false)
const loadingMessages = ref(false)
const sending = ref(false)

const localExtras = ref({})

const sessionSections = computed(() =>
  buildSessionSections(sessions.value, groups.value, pinnedIds.value, collapseState.value),
)

function applySessionOrder(list) {
  return sortSessionsByPinOrder(list, pinnedIds.value)
}

function syncPinnedIds(nextIds) {
  pinnedIds.value = writePinnedSessionIds(nextIds)
}

function mapSession(item) {
  return {
    id: String(item.id),
    groupId: item.groupId == null || item.groupId === '' ? null : String(item.groupId),
    title: item.title || t('agent.newTitle'),
    createdAt: item.createdAt || null,
    updatedAt: item.updatedAt || null,
  }
}

function mapGroup(item) {
  return {
    id: String(item.id),
    name: item.name || '',
    createdAt: item.createdAt || null,
    updatedAt: item.updatedAt || null,
  }
}

function outputFileToken(file) {
  const filename = String(file?.filename || '').trim().toLowerCase()
  const original = String(file?.originalName || '').trim().toLowerCase()
  const title = String(file?.presentation?.title || file?.name || '').trim().toLowerCase()
  const named = [filename, original].find((value) => value.includes('.'))
  return named || title || filename || original
}

function outputsSignature(files) {
  return (Array.isArray(files) ? files : [])
    .map(outputFileToken)
    .filter(Boolean)
    .sort()
    .join('\n')
}

function dedupeOutputMessages(list) {
  const source = Array.isArray(list) ? list : []
  const lastIndex = new Map()
  source.forEach((item, index) => {
    if (item?.type !== 'outputs') return
    const signature = outputsSignature(item.files)
    if (signature) lastIndex.set(signature, index)
  })
  return source.filter((item, index) => {
    if (item?.type !== 'outputs') return true
    const signature = outputsSignature(item.files)
    if (!signature) return true
    return lastIndex.get(signature) === index
  })
}

const displayMessages = computed(() => {
  const extras = localExtras.value[activeId.value] || []
  const list = extras.length ? [...messages.value, ...extras] : messages.value
  return dedupeOutputMessages(list)
})

function toUiMessage(item) {
  const base = {
    id: String(item.id),
    role: Number(item.messageType) === MESSAGE_TYPE_USER ? 'user' : 'assistant',
    content: item.content || '',
    jobId: item.jobId ?? null,
    reportId: item.reportId ?? null,
    reportStatus: item.reportStatus ?? null,
    createdAt: item.createdAt || null,
  }

  if (Number(item.messageType) === MESSAGE_TYPE_SYSTEM) {
    const group = parseAlgorithmGroupMessage(item.content)
    if (group) {
      return {
        ...base,
        type: 'workflow',
        content: '',
        group,
      }
    }
    const outputFiles = parseWorkflowOutputsMessage(item.content)
    if (outputFiles) {
      return {
        ...base,
        type: 'outputs',
        content: '',
        files: outputFiles,
        question: String(outputFiles.question || ''),
      }
    }
    const doneInfo = parseWorkflowDoneMessage(item.content)
    if (doneInfo) {
      return {
        ...base,
        type: 'workflow_done',
        groupId: doneInfo.groupId || '',
        content: '',
      }
    }
    const cancelInfo = parseWorkflowCancelledMessage(item.content)
    if (cancelInfo) {
      return {
        ...base,
        type: 'workflow_cancelled',
        groupId: cancelInfo.groupId || '',
        taskId: String(cancelInfo.taskId || ''),
        nodes: Array.isArray(cancelInfo.nodes) ? cancelInfo.nodes : [],
        content: '',
      }
    }
    const runInfo = parseWorkflowRunMessage(item.content)
    if (runInfo) {
      return {
        ...base,
        type: 'workflow_run',
        taskId: String(runInfo.taskId || ''),
        content: runInfo.text || `开始运行：${runInfo.name || '工作流'}`,
      }
    }
  }

  return base
}

function markWorkflowMessageDone(workflowMessageId, group) {
  const targetId = String(workflowMessageId || '')
  const groupId = String(group?.id || group?.algorithm?.id || '')

  const markList = (list) =>
    list.map((item) => {
      if (item?.type !== 'workflow' || !item.group?.algorithm) return item
      const sameMessage = targetId && item.id === targetId
      const sameGroup = groupId && String(item.group.id || item.group.algorithm.id || '') === groupId
      if (!sameMessage && !sameGroup) return item
      markAlgorithmTreeDone(item.group.algorithm)
      return item
    })

  messages.value = markList(messages.value)

  const sessionId = activeId.value
  if (!sessionId) return
  const extras = localExtras.value[sessionId] || []
  if (!extras.length) return
  localExtras.value = {
    ...localExtras.value,
    [sessionId]: markList(extras),
  }
}

function sessionTitleFromContent(content) {
  const text = String(content || '').trim().replace(/\s+/g, ' ')
  if (!text) return t('agent.newTitle')
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
}

async function loadAllGroups() {
  try {
    const records = []
    let page = 1
    let totalPages = 1
    do {
      const data = await fetchSessionGroups({ page, pageSize: 50 })
      const pageRecords = Array.isArray(data?.records) ? data.records : []
      records.push(...pageRecords)
      const total = Number(data?.total)
      const size = Number(data?.pageSize) || 50
      totalPages = Number.isFinite(total) && total > 0 ? Math.ceil(total / size) : 1
      page += 1
    } while (page <= totalPages && page <= 20)

    groups.value = records.map(mapGroup)
    collapseState.value = pruneGroupCollapseState(
      groups.value.map((item) => item.id),
      collapseState.value,
    )
  } catch {
    groups.value = []
  }
}

async function loadAllSessions() {
  loadingSessions.value = true
  try {
    const records = []
    let page = 1
    let totalPages = 1
    do {
      const data = await fetchSessions({ page, pageSize: 50 })
      const pageRecords = Array.isArray(data?.records) ? data.records : []
      records.push(...pageRecords)
      const total = Number(data?.total)
      const size = Number(data?.pageSize) || 50
      totalPages = Number.isFinite(total) && total > 0 ? Math.ceil(total / size) : 1
      page += 1
    } while (page <= totalPages && page <= 20)

    const mapped = records.map(mapSession)
    const alive = new Set(mapped.map((item) => item.id))
    syncPinnedIds(pinnedIds.value.filter((id) => alive.has(id)))
    sessions.value = applySessionOrder(mapped)

    if (activeId.value && !sessions.value.some((item) => item.id === activeId.value)) {
      activeId.value = null
      messages.value = []
    }
  } catch {
    sessions.value = []
  } finally {
    loadingSessions.value = false
  }
}

async function refreshWorkbench() {
  await Promise.all([loadAllGroups(), loadAllSessions()])
}

async function loadMessages(sessionId) {
  if (!sessionId) {
    messages.value = []
    return
  }

  loadingMessages.value = true
  try {
    const map = new Map()
    let page = 1
    let totalPages = 1
    do {
      const data = await fetchSessionMessages(sessionId, { page, pageSize: 50 })
      const pageRecords = Array.isArray(data?.records) ? data.records : []
      pageRecords.forEach((item) => {
        const ui = toUiMessage(item)
        map.set(ui.id, ui)
      })
      // 切换会话时清掉该会话临时气泡，避免和历史工作流重复
      if (localExtras.value[sessionId]) {
        localExtras.value = { ...localExtras.value, [sessionId]: [] }
      }
      const total = Number(data?.total)
      const size = Number(data?.pageSize) || 50
      totalPages = Number.isFinite(total) && total > 0 ? Math.ceil(total / size) : 1
      page += 1
    } while (page <= totalPages && page <= 40)

    const sorted = Array.from(map.values()).sort((a, b) => {
      const ta = a.createdAt || ''
      const tb = b.createdAt || ''
      if (ta !== tb) return ta.localeCompare(tb)
      return String(a.id).localeCompare(String(b.id))
    })
    messages.value = applyWorkflowCompletionToMessages(sorted)
    void restoreOpenedWorkflows(sessionId, messages.value)
  } catch {
    messages.value = []
  } finally {
    loadingMessages.value = false
  }
}

function outputIdentityKeys(output) {
  return [
    output?.registrationKey,
    output?.absolutePath,
    output?.filename,
    output?.originalName,
    output?.name,
    output?.presentation?.title,
  ]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
}

function knownOutputKeys(list) {
  const keys = new Set()
  ;(Array.isArray(list) ? list : []).forEach((item) => {
    if (item?.type !== 'outputs') return
    ;(item.files || []).forEach((file) => {
      outputIdentityKeys(file).forEach((value) => keys.add(value))
    })
  })
  return keys
}

function pendingPublicationsToRegister(snapshot, known, taskId = '') {
  const resolvedTaskId = String(
    taskId || snapshot?.taskId || snapshot?.algorithm?.platformTaskId || '',
  ).trim()
  return pendingPublicationRecords(snapshot)
    .map((pub) => ({
      ...pub,
      taskId: String(pub?.taskId || resolvedTaskId),
      outputs: (Array.isArray(pub?.outputs) ? pub.outputs : []).filter((output) => {
        const keys = outputIdentityKeys(output)
        if (!keys.length) return false
        return !keys.some((key) => known.has(key))
      }),
    }))
    .filter((pub) => pub.outputs.length)
}

async function resolveWorkflowTaskId(group) {
  const direct = String(
    group?.taskId || group?.workflowTask?.taskId || group?.algorithm?.platformTaskId || '',
  ).trim()
  if (direct) return direct
  const url = group?.workflowTaskUrl || group?.workflow?.workflowTaskUrl || ''
  if (!url) return ''
  try {
    const task = await fetchWorkflowTask(url)
    return String(task?.taskId || task?.id || '').trim()
  } catch {
    return ''
  }
}

async function loadWorkflowSnapshot(group, taskId) {
  let snapshot = null
  const numericTaskId = /^\d+$/.test(String(taskId || '')) ? String(taskId) : ''
  if (numericTaskId) {
    try {
      snapshot = await fetchWorkflowTaskSnapshot(numericTaskId)
    } catch (error) {
      console.warn('[workflow-task] snapshot failed', numericTaskId, error)
    }
  }
  if (pendingPublicationRecords(snapshot).length) return snapshot

  const eventId = String(group?.algorithm?.id || group?.id || '').trim()
  if (!eventId.startsWith('plan_')) return snapshot
  try {
    const run = await fetchAgentRunSnapshot(eventId)
    if (pendingPublicationRecords(run).length || !snapshot) return run
  } catch (error) {
    console.warn('[workflow-task] agent-run snapshot failed', eventId, error)
  }
  return snapshot
}

async function restoreOpenedWorkflows(sessionId, list) {
  const cards = (Array.isArray(list) ? list : []).filter((item) => item?.type === 'workflow' && item.group)
  if (!cards.length) return

  let current = null
  list.forEach((item) => {
    if (item?.type === 'workflow') current = item
    const taskId = String(item?.taskId || '').trim()
    if (item?.type === 'workflow_run' && taskId && current?.group && !current.group.taskId) {
      current.group.taskId = taskId
    }
  })

  const known = knownOutputKeys(list)
  for (const card of cards) {
    if (activeId.value !== sessionId) return
    const hintedTaskId = await resolveWorkflowTaskId(card.group)
    let platformCancelled = Boolean(card.group.cancelled)
    if (!platformCancelled && hintedTaskId) {
      try {
        const task = await fetchTaskDetail(hintedTaskId)
        if (String(task?.status || '').toUpperCase() === 'CANCELLED') {
          card.group.taskId = String(task.id || hintedTaskId)
          platformCancelled = true
        }
      } catch {
        // 详情读不到时仍按工作流快照恢复
      }
    }
    if (platformCancelled) {
      try {
        const snapshot = await loadWorkflowSnapshot(card.group, hintedTaskId)
        if (activeId.value !== sessionId) return
        const remote = snapshot?.algorithm || snapshot?.progress?.algorithm
        if (remote && card.group.algorithm) {
          const saved = collectNodeProgress(card.group.algorithm)
          mergeAlgorithmProgress(card.group.algorithm, remote)
          applyNodeProgress(card.group.algorithm, saved, { keepHigher: true })
        }
      } catch (error) {
        console.warn('[workflow-task] cancelled snapshot failed', hintedTaskId, error)
      }
      markGroupCancelled(card.group)
      continue
    }
    try {
      const snapshot = await loadWorkflowSnapshot(card.group, hintedTaskId)
      if (activeId.value !== sessionId || !snapshot) continue
      const taskId = String(
        snapshot.taskId || snapshot.algorithm?.platformTaskId || hintedTaskId || '',
      ).trim()
      if (taskId) card.group.taskId = taskId
      const remote = snapshot.algorithm || snapshot.progress?.algorithm
      const savedProgress = collectNodeProgress(card.group.algorithm)
      if (remote) mergeAlgorithmProgress(card.group.algorithm, remote)
      else if (String(snapshot.status || '').toLowerCase() === 'succeeded') {
        markAlgorithmTreeDone(card.group.algorithm)
      } else if (snapshot.status) {
        card.group.algorithm.status = String(snapshot.status).toLowerCase() === 'failed' ? 'failed' : 'running'
        const next = Number(snapshot.progress)
        if (Number.isFinite(next)) {
          card.group.algorithm.progress = Math.max(Number(card.group.algorithm.progress) || 0, next)
        }
      }
      applyNodeProgress(card.group.algorithm, savedProgress, { keepHigher: true })

      const publications = pendingPublicationsToRegister(snapshot, known, taskId)
      const outputs = publications.flatMap((pub) => pub.outputs || [])
      console.log('[workflow-task] pendingPublications.outputs', {
        taskId: taskId || null,
        count: outputs.length,
        files: outputs.map((output) => ({
          filename: output.filename || output.name,
          title: output.presentation?.title || '',
          absolutePath: output.absolutePath || '',
          dataType: output.dataType || '',
          module: output.module || '',
          registrationKey: output.registrationKey || '',
        })),
      })
      if (!publications.length || !taskId || activeId.value !== sessionId) continue
      // 与工作流跑完后相同：POST /api/tasks/{taskId}/outputs，文件取 pendingPublications[].outputs
      const files = await uploadAlgorithmOutsToDataset(card.group.algorithm, undefined, {
        pendingPublications: publications,
        taskId,
      })
      if (activeId.value !== sessionId || !files?.length) continue
      files.forEach((file) => {
        ;['registrationKey', 'absolutePath'].forEach((field) => {
          const value = String(file?.[field] || '').trim()
          if (value) known.add(value)
        })
      })
      await onWorkflowOutputs(card.id, files)
    } catch (error) {
      console.warn('[workflow-task] restore failed', hintedTaskId, error)
    }
  }
}

async function selectSession(id) {
  const next = id == null ? null : String(id)
  if (activeId.value === next) return
  activeId.value = next
  draft.value = ''
  await loadMessages(next)
}

function normalizeGroupId(groupId) {
  if (groupId == null || groupId === '') return null
  if (typeof groupId === 'string' || typeof groupId === 'number') return String(groupId)
  return null
}

async function createSession(groupId = null) {
  if (sending.value) return
  sending.value = true
  try {
    const data = await createSessionApi({
      title: t('agent.newTitle'),
      groupId: normalizeGroupId(groupId),
    })
    const session = mapSession(data)
    sessions.value = applySessionOrder([session, ...sessions.value.filter((item) => item.id !== session.id)])
    activeId.value = session.id
    messages.value = []
    localExtras.value = { ...localExtras.value, [session.id]: [] }
    draft.value = ''
  } catch {
    // request interceptor already shows message
  } finally {
    sending.value = false
  }
}

/** 顶部/空态「新建会话」：已有分组时先选择归属 */
async function onCreateSessionClick() {
  if (sending.value) return
  if (!groups.value.length) {
    await createSession(null)
    return
  }

  const ungroupedValue = '__ungrouped__'
  const selected = ref(ungroupedValue)
  try {
    await ElMessageBox({
      title: t('agent.newSessionPickTitle'),
      customClass: 'system-message-box',
      modalClass: 'system-message-box-modal',
      showCancelButton: true,
      confirmButtonText: t('agent.newSessionConfirm'),
      cancelButtonText: t('system.cancel'),
      message: () =>
        h('div', { class: 'session-group-pick' }, [
          h('p', { class: 'session-group-pick__tip' }, t('agent.newSessionPickTip')),
          h(
            ElSelect,
            {
              modelValue: selected.value,
              'onUpdate:modelValue': (value) => {
                selected.value = value
              },
              filterable: true,
              clearable: false,
              placeholder: t('agent.newSessionPickPh'),
              teleported: true,
              popperClass: 'system-select-dropdown',
              style: { width: '100%' },
            },
            () => [
              h(ElOption, { value: ungroupedValue, label: t('agent.ungrouped'), key: 'ungrouped' }),
              ...groups.value.map((group) =>
                h(ElOption, { value: group.id, label: group.name, key: group.id }),
              ),
            ],
          ),
        ]),
    })
    await createSession(selected.value === ungroupedValue ? null : selected.value)
  } catch {
    // cancelled
  }
}

function onPin(session) {
  if (!session?.id) return
  if (isSessionPinned(session.id, pinnedIds.value)) {
    syncPinnedIds(unpinSessionId(session.id))
  } else {
    syncPinnedIds(pinSessionId(session.id))
  }
  sessions.value = applySessionOrder(sessions.value)
}

async function onCreateGroup() {
  try {
    const { value } = await ElMessageBox.prompt(t('agent.groupCreateTip'), t('agent.groupCreate'), {
      inputPlaceholder: t('agent.groupName'),
      confirmButtonText: t('system.save'),
      cancelButtonText: t('system.cancel'),
      customClass: 'system-message-box',
      modalClass: 'system-message-box-modal',
      inputValidator: (input) => {
        const name = String(input || '').trim()
        if (!name) return t('agent.groupNameRequired')
        if (name.length > 256) return t('agent.groupNameLong')
        return true
      },
    })
    const data = await createSessionGroupApi(value)
    const group = mapGroup(data)
    groups.value = [group, ...groups.value.filter((item) => item.id !== group.id)]
    ElMessage.success(t('agent.groupCreated'))
  } catch {
    // cancelled or failed
  }
}

async function onRenameGroup(group) {
  if (!group?.id) return
  try {
    const { value } = await ElMessageBox.prompt(t('agent.groupCreateTip'), t('agent.groupRename'), {
      inputValue: group.name,
      inputPlaceholder: t('agent.groupName'),
      confirmButtonText: t('system.save'),
      cancelButtonText: t('system.cancel'),
      customClass: 'system-message-box',
      modalClass: 'system-message-box-modal',
      inputValidator: (input) => {
        const name = String(input || '').trim()
        if (!name) return t('agent.groupNameRequired')
        if (name.length > 256) return t('agent.groupNameLong')
        return true
      },
    })
    const data = await renameSessionGroupApi(group.id, value)
    const next = mapGroup(data)
    groups.value = groups.value.map((item) => (item.id === group.id ? next : item))
    ElMessage.success(t('agent.groupRenamed'))
  } catch {
    // cancelled or failed
  }
}

async function onDeleteGroup(group) {
  if (!group?.id) return
  try {
    await ElMessageBox.confirm(t('agent.groupDeleteConfirm', { name: group.name }), t('agent.groupDelete'), {
      type: 'warning',
      customClass: 'system-message-box',
      modalClass: 'system-message-box-modal',
      confirmButtonText: t('system.remove'),
      cancelButtonText: t('system.cancel'),
    })
    await deleteSessionGroupApi(group.id)
    const removedIds = new Set(
      sessions.value.filter((item) => String(item.groupId || '') === String(group.id)).map((item) => item.id),
    )
    groups.value = groups.value.filter((item) => item.id !== String(group.id))
    sessions.value = applySessionOrder(sessions.value.filter((item) => !removedIds.has(item.id)))
    removedIds.forEach((id) => syncPinnedIds(removePinnedSessionId(id)))
    collapseState.value = pruneGroupCollapseState(
      groups.value.map((item) => item.id),
      collapseState.value,
    )
    if (activeId.value && removedIds.has(activeId.value)) {
      activeId.value = null
      messages.value = []
      draft.value = ''
    }
    ElMessage.success(t('agent.groupDeleted'))
  } catch {
    // cancelled or failed (含组内任务未结束 409)
  }
}

function onToggleGroup(groupId) {
  collapseState.value = toggleGroupCollapsed(groupId, collapseState.value)
}

async function onRename(session) {
  try {
    const { value } = await ElMessageBox.prompt(t('agent.renameTip'), t('agent.rename'), {
      inputValue: session.title,
      inputPlaceholder: t('agent.renamePh'),
      confirmButtonText: t('system.save'),
      cancelButtonText: t('system.cancel'),
      customClass: 'system-message-box',
      modalClass: 'system-message-box-modal',
      inputValidator: (input) => {
        const title = String(input || '').trim()
        if (!title) return t('agent.renameRequired')
        if (title.length > 256) return t('agent.renameLong')
        return true
      },
    })
    const title = String(value || '').trim()
    const data = await renameSession(session.id, title)
    const nextTitle = data?.title || title
    sessions.value = sessions.value.map((item) =>
      item.id === session.id ? { ...item, title: nextTitle, updatedAt: data?.updatedAt || item.updatedAt } : item,
    )
    ElMessage.success(t('agent.renamed'))
  } catch {
    // cancelled or failed
  }
}

async function onDelete(session) {
  try {
    await ElMessageBox.confirm(t('agent.deleteConfirm', { name: session.title }), t('agent.delete'), {
      type: 'warning',
      customClass: 'system-message-box',
      modalClass: 'system-message-box-modal',
      confirmButtonText: t('system.remove'),
      cancelButtonText: t('system.cancel'),
    })
    await deleteSessionApi(session.id)
    syncPinnedIds(removePinnedSessionId(session.id))
    sessions.value = applySessionOrder(sessions.value.filter((item) => item.id !== session.id))
    const nextExtras = { ...localExtras.value }
    delete nextExtras[session.id]
    localExtras.value = nextExtras
    if (activeId.value === session.id) {
      activeId.value = null
      messages.value = []
      draft.value = ''
    }
    ElMessage.success(t('agent.deleted'))
  } catch {
    // cancelled or failed
  }
}

function pushLocalExtra(sessionId, item) {
  const list = [...(localExtras.value[sessionId] || []), item]
  localExtras.value = { ...localExtras.value, [sessionId]: list }
  return item
}

function patchLocalExtra(sessionId, id, patch) {
  const list = [...(localExtras.value[sessionId] || [])]
  const index = list.findIndex((item) => item.id === id)
  if (index < 0) return
  list[index] = { ...list[index], ...patch }
  localExtras.value = { ...localExtras.value, [sessionId]: list }
}

function removeLocalExtra(sessionId, id) {
  const list = (localExtras.value[sessionId] || []).filter((item) => item.id !== id)
  localExtras.value = { ...localExtras.value, [sessionId]: list }
}

async function ensureSession(content) {
  let sessionId = activeId.value
  if (!sessionId) {
    const created = await createSessionApi({ title: sessionTitleFromContent(content) })
    const session = mapSession({
      ...created,
      title: created.title || sessionTitleFromContent(content),
    })
    sessionId = session.id
    sessions.value = applySessionOrder([session, ...sessions.value])
    activeId.value = sessionId
    messages.value = []
    return sessionId
  }

  const current = sessions.value.find((item) => item.id === sessionId)
  if (current && (!current.title || current.title === t('agent.newTitle'))) {
    try {
      const renamed = await renameSession(sessionId, sessionTitleFromContent(content))
      sessions.value = sessions.value.map((item) =>
        item.id === sessionId
          ? { ...item, title: renamed?.title || sessionTitleFromContent(content), updatedAt: renamed?.updatedAt || item.updatedAt }
          : item,
      )
    } catch {
      // ignore rename failure on first message
    }
  }
  return sessionId
}

async function send(text) {
  const content = String(text || '').trim()
  if (!content) {
    ElMessage.warning(t('chat.needQuestion'))
    return
  }
  if (sending.value) return

  sending.value = true
  draft.value = ''
  let streamTextId = ''
  let sessionId = ''

  try {
    sessionId = await ensureSession(content)

    const userMsg = await createSessionMessage(sessionId, {
      content,
      messageType: MESSAGE_TYPE_USER,
      jobId: null,
    })
    messages.value = [...messages.value, toUiMessage(userMsg)]

    streamTextId = `local-stream-${Date.now()}`
    pushLocalExtra(sessionId, {
      id: streamTextId,
      role: 'assistant',
      content: '',
      streaming: true,
      thinking: true,
    })

    let outputText = ''
    const groups = []
    const localWorkflowIds = []
    let streamError = ''

    const currentSession = sessions.value.find((item) => item.id === sessionId)
    await streamSessionChat({
      sessionId: llmSessionId(sessionId),
      question: content,
      groupId: currentSession?.groupId || null,
      onEvent: (event) => {
        if (event.type === 'output') {
          outputText += event.delta || ''
          patchLocalExtra(sessionId, streamTextId, {
            content: outputText,
            thinking: !outputText,
            streaming: true,
          })
          return
        }
        if (event.type === 'algorithm_group' && event.group) {
          groups.push(event.group)
          // 文案只保留上方一条；工作流卡片不再重复 description
          if (!outputText) {
            outputText = event.group.description || event.group.name || t('chat.workflowReady')
            patchLocalExtra(sessionId, streamTextId, {
              content: outputText,
              thinking: false,
              streaming: true,
            })
          }
          const localId = `local-workflow-${event.group.id || Date.now()}-${groups.length}`
          localWorkflowIds.push(localId)
          pushLocalExtra(sessionId, {
            id: localId,
            role: 'assistant',
            type: 'workflow',
            group: event.group,
          })
          return
        }
        if (event.type === 'error') {
          streamError = event.error || t('chat.llmFailed')
        }
      },
    })

    if (streamError) throw new Error(streamError)

    if (!outputText && groups.length) {
      outputText = groups.map((item) => item.description || item.name).filter(Boolean).join('\n') || t('chat.workflowReady')
    }
    if (!outputText && !groups.length) {
      outputText = t('chat.emptyReply')
    }

    patchLocalExtra(sessionId, streamTextId, {
      content: outputText,
      thinking: false,
      streaming: false,
    })

    try {
      const saved = []
      const systemMsg = await createSessionMessage(sessionId, {
        content: outputText,
        messageType: MESSAGE_TYPE_SYSTEM,
        jobId: null,
      })
      saved.push(toUiMessage(systemMsg))

      for (const group of groups) {
        const payload = serializeAlgorithmGroupMessage(group)
        if (!payload) continue
        const groupMsg = await createSessionMessage(sessionId, {
          content: payload,
          messageType: MESSAGE_TYPE_SYSTEM,
          jobId: null,
        })
        saved.push(toUiMessage(groupMsg))
      }

      removeLocalExtra(sessionId, streamTextId)
      localWorkflowIds.forEach((id) => removeLocalExtra(sessionId, id))
      streamTextId = ''
      messages.value = [...messages.value, ...saved]
    } catch {
      patchLocalExtra(sessionId, streamTextId, { streaming: false, thinking: false })
    }
  } catch (error) {
    if (error?.status === 409) {
      // 分组与会话不一致：刷新列表后按当前 groupId 再发
      loadAllSessions().catch(() => {})
    }
    if (sessionId && streamTextId) {
      patchLocalExtra(sessionId, streamTextId, {
        content: error?.message || t('chat.llmFailed'),
        streaming: false,
        thinking: false,
        failed: true,
      })
    }
    ElMessage.error(error?.message || t('chat.llmFailed'))
  } finally {
    sending.value = false
  }
}

function findLocalExtra(id) {
  const sessionId = activeId.value
  if (!sessionId) return null
  const list = localExtras.value[sessionId] || []
  const index = list.findIndex((item) => item.id === id)
  if (index < 0) return null
  return { sessionId, index, message: list[index], list }
}

function updatePlot(id, patch) {
  const found = findLocalExtra(id)
  if (!found || found.message.done) return
  const next = { ...found.message, form: { ...found.message.form, ...patch } }
  const list = [...found.list]
  list[found.index] = next
  localExtras.value = { ...localExtras.value, [found.sessionId]: list }
}

let persistTimer = null
let pendingPersist = null
let persistChain = Promise.resolve()

function enqueueWorkflowPersist(workflowId, group) {
  const sessionId = activeId.value
  const messageId = String(workflowId || '')
  if (!sessionId || !messageId || messageId.startsWith('local-')) return
  const content = serializeAlgorithmGroupMessage(group)
  if (!content) return
  persistChain = persistChain
    .catch(() => {})
    .then(() => updateSessionMessage(sessionId, { messageId, content }))
    .catch((error) => console.warn('[workflow] save progress failed', error))
}

function scheduleWorkflowPersist(workflowId, group) {
  pendingPersist = { workflowId, group }
  clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    const pending = pendingPersist
    pendingPersist = null
    if (pending) enqueueWorkflowPersist(pending.workflowId, pending.group)
  }, 400)
}

function flushWorkflowPersist(workflowId, group) {
  clearTimeout(persistTimer)
  pendingPersist = null
  enqueueWorkflowPersist(workflowId, group)
}

function onWorkflowProgress(workflowId, group) {
  scheduleWorkflowPersist(workflowId, group)
}

function flushPendingWorkflowPersist() {
  const pending = pendingPersist
  if (!pending) return
  flushWorkflowPersist(pending.workflowId, pending.group)
}

async function onWorkflowRunStart(_workflowId, group) {
  const sessionId = activeId.value
  if (!sessionId) return
  const payload = serializeWorkflowRunMessage(group)
  if (!payload) return
  try {
    const saved = await createSessionMessage(sessionId, {
      content: payload,
      messageType: MESSAGE_TYPE_SYSTEM,
      jobId: null,
    })
    messages.value = [...messages.value, toUiMessage(saved)]
  } catch (error) {
    if (error?.message) ElMessage.error(error.message)
  }
}

async function onWorkflowRunCancel(workflowId, group) {
  const sessionId = activeId.value
  if (!sessionId) return
  markGroupCancelled(group)
  flushWorkflowPersist(workflowId, group)
  const payload = serializeWorkflowCancelledMessage(group)
  if (!payload) return
  try {
    const saved = await createSessionMessage(sessionId, {
      content: payload,
      messageType: MESSAGE_TYPE_SYSTEM,
      jobId: null,
    })
    messages.value = [...messages.value, toUiMessage(saved)]
  } catch (error) {
    console.warn('[workflow-cancel] save failed', error)
  }
}

async function onWorkflowRunDone(workflowId, group) {
  markWorkflowMessageDone(workflowId, group)
  const sessionId = activeId.value
  if (!sessionId) return
  const payload = serializeWorkflowDoneMessage(group)
  if (!payload) return
  try {
    const saved = await createSessionMessage(sessionId, {
      content: payload,
      messageType: MESSAGE_TYPE_SYSTEM,
      jobId: null,
    })
    messages.value = [...messages.value, toUiMessage(saved)]
  } catch (error) {
    console.warn('[workflow-done] save failed', error)
  }
}

async function onWorkflowOutputs(_workflowId, files) {
  const sessionId = activeId.value
  if (!sessionId || !Array.isArray(files) || !files.length) return
  const question = String(files.question || '').trim()
  const content = serializeWorkflowOutputsMessage({
    files,
    question,
    imports: Array.isArray(files.imports) ? files.imports : undefined,
  })
  const savedFiles = parseWorkflowOutputsMessage(content) || files
  const visible = {
    role: 'assistant',
    type: 'outputs',
    files: savedFiles,
    question: String(savedFiles.question || question),
  }
  const localId = `local-outputs-${Date.now()}`
  pushLocalExtra(sessionId, { ...visible, id: localId })
  try {
    const saved = await createSessionMessage(sessionId, {
      content,
      messageType: MESSAGE_TYPE_SYSTEM,
      jobId: null,
    })
    const parsed = toUiMessage(saved)
    removeLocalExtra(sessionId, localId)
    const shown =
      parsed?.type === 'outputs' && Array.isArray(parsed.files) && parsed.files.length
        ? parsed
        : { ...visible, id: String(saved?.id || localId), createdAt: saved?.createdAt || null }
    messages.value = [...messages.value, shown]
  } catch (error) {
    if (error?.message) ElMessage.error(error.message)
  }
}

async function runPlot(id) {
  const found = findLocalExtra(id)
  if (!found || found.message.done || !activeId.value) return

  const list = [...found.list]
  list[found.index] = { ...found.message, done: true }
  const now = Date.now()
  list.push(
    { id: `local-plot-choice-${now}`, role: 'user', ...plotChoice(found.message.form) },
    { id: `local-plot-result-${now}`, role: 'assistant', type: 'result', result: plotResult(found.message.form) },
  )
  localExtras.value = { ...localExtras.value, [found.sessionId]: list }
}

function onPageHide() {
  flushPendingWorkflowPersist()
}

onMounted(async () => {
  window.addEventListener('pagehide', onPageHide)
  document.addEventListener('visibilitychange', onPageHide)
  await refreshWorkbench()
  if (sessions.value[0]) {
    await selectSession(sessions.value[0].id)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('pagehide', onPageHide)
  document.removeEventListener('visibilitychange', onPageHide)
  clearTimeout(persistTimer)
})
</script>

<template>
  <div class="workbench" :class="{ 'is-collapsed': collapsed }">
    <WorkbenchSide
      :collapsed="collapsed"
      :sessions="sessions"
      :sections="sessionSections"
      :groups="groups"
      :active-id="activeId"
      :pinned-ids="pinnedIds"
      :loading="loadingSessions"
      @toggle="collapsed = !collapsed"
      @create="onCreateSessionClick"
      @create-in-group="createSession"
      @select="selectSession"
      @rename="onRename"
      @delete="onDelete"
      @pin="onPin"
      @create-group="onCreateGroup"
      @rename-group="onRenameGroup"
      @delete-group="onDeleteGroup"
      @toggle-group="onToggleGroup"
    />
    <section class="chat">
      <ChatStage
        :messages="displayMessages"
        :loading="loadingMessages"
        :session-id="activeId"
        @create="onCreateSessionClick"
        @expand="collapsed = !collapsed"
        @plot-update="updatePlot"
        @plot-run="runPlot"
        @workflow-run-start="onWorkflowRunStart"
        @workflow-run-done="onWorkflowRunDone"
        @workflow-run-cancel="onWorkflowRunCancel"
        @workflow-progress="onWorkflowProgress"
        @workflow-outputs="onWorkflowOutputs"
      />
      <ChatComposer v-model="draft" :disabled="sending" @send="send" />
    </section>
  </div>
</template>

<style scoped>
.workbench {
  display: grid;
  grid-template-columns: 292px minmax(0, 1fr);
  height: 100%;
  min-height: 0;
  min-height: 560px;
  overflow: hidden;
  border: 1px solid rgba(140, 220, 175, 0.2);
  border-radius: 16px;
  background: rgba(4, 20, 15, 0.72);
  box-shadow: inset 0 0 40px rgba(30, 120, 80, 0.08);
}

.workbench.is-collapsed {
  grid-template-columns: 52px minmax(0, 1fr);
}

.chat {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.chat > :first-child {
  flex: 1;
}
</style>
