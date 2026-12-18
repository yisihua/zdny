<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import WorkflowNode from './WorkflowNode.vue'
import {
  fetchAgentRunSnapshot,
  fetchWorkflowTaskSnapshot,
  streamAgentRun,
  toAgentRunAlgorithm,
} from '@/api/agentRun'
import { fetchWorkflowTask } from '@/api/llmChat'
import { cancelTask, registerQueuedTask } from '@/api/task'
import { markAlgorithmTreeDone } from '@/api/llmChat'
import {
  collectAlgorithmOuts,
  normalizePendingPublications,
  pendingPublicationRecords,
  toProxiedArtifactUrl,
  uploadAlgorithmOutsToDataset,
  uploadBoundaryPreview,
} from '@/api/workflowOutputs'
import { useMapPanel } from '@/components/map/context.js'
import { t } from '@/i18n'

const { openMap, removeLayer, layers } = useMapPanel()
const NUMBERED_PREVIEW_LAYER_ID = 'workflow-numbered-boundary-preview'
const ALIGNED_PREVIEW_LAYER_ID = 'workflow-aligned-boundary-preview'

const props = defineProps({
  group: { type: Object, required: true },
  sessionId: { type: String, default: '' },
})

const emit = defineEmits(['run-start', 'run-done', 'run-cancel', 'progress-sync', 'outputs'])

const starting = ref(false)
const cancelled = ref(Boolean(props.group?.cancelled))
const cancelling = ref(false)
const isCancelled = computed(
  () =>
    cancelled.value ||
    Boolean(props.group?.cancelled) ||
    props.group?.algorithm?.message === t('workflow.cancelled'),
)
const uploadingOuts = ref(false)
const uploadProgress = ref(0)
const uploadPhase = ref('')
const uploadCount = ref(0)
const eventId = ref('')
/** 田间编号确认：流程临时暂停，不把未完成节点刷成 100% */
const awaitingBoundaryInput = ref(false)
let abortCtrl = null
/** 避免同一边界预览在流式进度里重复上传 */
let boundaryPreviewHandledKey = ''
/** 上一次田间编号地图图层，对齐预览到来时移除 */
let numberedPreviewLayerId = ''
let previewChain = Promise.resolve()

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

function dropMapLayer(id) {
  const layerId = String(id || '').trim()
  if (!layerId) return
  removeLayer(layerId)
}

function dropNumberedPreview() {
  dropMapLayer(numberedPreviewLayerId || NUMBERED_PREVIEW_LAYER_ID)
  const stale = (layers.value || []).filter((item) => {
    const name = String(item?.fileName || '')
    return item?.id === NUMBERED_PREVIEW_LAYER_ID || name.includes('待编号')
  })
  stale.forEach((item) => dropMapLayer(item.id))
  numberedPreviewLayerId = ''
}

async function openBoundaryFileOnMap(file, boundaryPreview, layerId) {
  // 田间编号需要标 plot_name，优先矢量 GeoJSON，不走栅格地图服务
  const candidates = [
    file?.previewUrl,
    file?.fileUrl,
    toProxiedArtifactUrl(boundaryPreview?.url || ''),
    toProxiedArtifactUrl(file?.sourceUrl || ''),
  ]
    .map((item) => String(item || '').trim())
    .filter(Boolean)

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
  if (!data) throw lastError || new Error('边界预览加载失败')

  const id = String(layerId || '').trim()
  openMap({
    id,
    fileName: file?.originalName || file?.name || boundaryPreview?.name || 'geojson',
    ext: 'GeoJSON',
    geojson: data,
    mapUrl: '',
    wmsUrl: '',
    labelField: 'plot_name',
  })
  return id
}

function enqueuePreview(task) {
  previewChain = previewChain.then(task, task)
}

async function handleWorkflowPreview(event, fallbackTaskId = '', kind = '') {
  const inputRequest = event?.inputRequest || event?.raw?.inputRequest
  const inputKind = String(kind || inputRequest?.kind || '')
  if (inputKind !== 'boundary_numbering_rule' && inputKind !== 'aligned_boundary') return false

  if (inputKind === 'boundary_numbering_rule') {
    // 先标记暂停，避免流结束后把未完成节点刷成 100%
    awaitingBoundaryInput.value = true
  }
  if (inputKind === 'aligned_boundary') {
    awaitingBoundaryInput.value = false
    dropNumberedPreview()
  }

  const boundaryPreview = event?.boundaryPreview || event?.raw?.boundaryPreview
  const taskId = String(event?.taskId || event?.raw?.taskId || fallbackTaskId || '').trim()
  const absolutePath = String(boundaryPreview?.absolutePath || '').trim()
  if (!taskId || !absolutePath) return true

  const key = `${inputKind}|${taskId}|${absolutePath}|${event?.boundaryRevision ?? event?.raw?.boundaryRevision ?? ''}`
  if (key === boundaryPreviewHandledKey) return true
  boundaryPreviewHandledKey = key

  const aligned = inputKind === 'aligned_boundary'
  try {
    const file = await uploadBoundaryPreview({
      taskId,
      boundaryPreview,
      signal: abortCtrl?.signal,
      defaultName: aligned ? '对齐后的小区边界' : '待编号小区边界',
      mapRole: aligned ? 'alignedBoundary' : 'numberedBoundary',
    })
    const files = [file]
    const question = String(inputRequest?.question || '').trim()
    if (question) files.question = question
    emit('outputs', files)
    const layerId = await openBoundaryFileOnMap(
      file,
      boundaryPreview,
      aligned ? ALIGNED_PREVIEW_LAYER_ID : NUMBERED_PREVIEW_LAYER_ID,
    )
    if (!aligned) numberedPreviewLayerId = layerId || NUMBERED_PREVIEW_LAYER_ID
  } catch (error) {
    if (isAbortError(error)) return true
    ElMessage.error(error?.message || error?.msg || '边界预览登记失败')
  }
  return true
}

function collectTreeNodes(node, bag = []) {
  if (!node || typeof node !== 'object') return bag
  bag.push(node)
  const kids = Array.isArray(node.children) ? node.children : []
  kids.forEach((child) => collectTreeNodes(child, bag))
  return bag
}

function treeHasUnfinished(root) {
  return collectTreeNodes(root).some(
    (item) => item.status !== 'succeeded' && item.status !== 'failed',
  )
}

const children = computed(() => props.group.algorithm?.children || [])
const treeNodes = computed(() => collectTreeNodes(props.group.algorithm))
const busy = computed(() =>
  treeNodes.value.filter((item) => item.status !== 'succeeded' && item.status !== 'failed').length,
)
const phase = computed(() => {
  if (starting.value || awaitingBoundaryInput.value) return 'running'
  const root = props.group.algorithm
  if (!root) return 'idle'
  if (root.status === 'failed') return 'done'
  if (treeHasUnfinished(root)) {
    if (
      treeNodes.value.some(
        (item) => item.status === 'running' || item.status === 'queued' || item.status === 'succeeded',
      )
    ) {
      return 'running'
    }
    return 'idle'
  }
  if (root.status === 'succeeded') return 'done'
  return 'idle'
})
const summaryStatus = computed(() => {
  if (phase.value === 'idle') return 'idle'
  if (treeNodes.value.some((item) => item.status === 'failed') || props.group.algorithm?.status === 'failed') {
    return 'failed'
  }
  if (
    treeNodes.value.some((item) => item.status === 'queued') &&
    !treeNodes.value.some((item) => item.status === 'running')
  ) {
    return 'queued'
  }
  if (awaitingBoundaryInput.value || starting.value) return 'running'
  if (treeNodes.value.some((item) => item.status === 'running')) return 'running'
  if (treeNodes.value.length && treeNodes.value.every((item) => item.status === 'succeeded')) {
    return 'succeeded'
  }
  if (treeNodes.value.some((item) => item.status === 'succeeded')) return 'running'
  return 'pending'
})
const summaryProgress = computed(() => {
  const nodes = treeNodes.value
  if (!nodes.length) return 0
  if (nodes.every((item) => item.status === 'succeeded')) return 100
  const total = nodes.reduce((sum, item) => {
    if (item.status === 'succeeded') return sum + 100
    return sum + clampProgress(item.progress)
  }, 0)
  return Math.round(total / nodes.length)
})
const queuedStage = computed(() => {
  const node = treeNodes.value.find((item) => item.status === 'queued')
  return String(node?.stage || node?.message || '').trim()
})
const summaryText = computed(() => {
  if (summaryStatus.value === 'queued') return queuedStage.value || t('workflow.queued')
  if (phase.value === 'idle') return t('workflow.notStarted')
  if (awaitingBoundaryInput.value) {
    return `${t('workflow.awaitingBoundary')} · ${summaryProgress.value}%`
  }
  if (summaryStatus.value === 'succeeded') {
    return `${t('workflow.allDone')} · ${summaryProgress.value}%`
  }
  if (summaryStatus.value === 'failed') {
    if (isCancelled.value) return t('workflow.cancelled')
    return `${t('workflow.failed')} · ${summaryProgress.value}%`
  }
  if (phase.value === 'running') {
    return `${t('workflow.branch', { busy: busy.value, total: treeNodes.value.length })} · ${summaryProgress.value}%`
  }
  return t('workflow.branch', { busy: busy.value, total: treeNodes.value.length })
})
const showCancel = computed(() => {
  if (isCancelled.value || phase.value === 'done') return false
  return starting.value || phase.value === 'running'
})
const runLabel = computed(() => {
  if (isCancelled.value) return t('workflow.cancelled')
  if (phase.value === 'done') return t('workflow.done')
  if (awaitingBoundaryInput.value) return t('workflow.awaitingBoundaryShort')
  if (phase.value === 'running') return t('workflow.running')
  return t('workflow.start')
})
const uploadPhaseText = computed(() => {
  if (uploadPhase.value === 'processing') return t('data.uploadProcessing')
  if (uploadPhase.value === 'done') return t('data.uploadDone')
  return t('data.uploadProgress', { n: uploadProgress.value })
})

function resetNode(node) {
  if (!node) return
  node.status = 'pending'
  node.progress = 0
  node.outs = null
  ;(node.children || []).forEach(resetNode)
}

function clampProgress(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(100, Math.round(n)))
}

function indexAlgorithmNodes(node, map = new Map()) {
  if (!node || typeof node !== 'object') return map
  const id = String(node.id || '').trim()
  if (id) map.set(id, node)
  const kids = Array.isArray(node.children) ? node.children : []
  kids.forEach((child) => indexAlgorithmNodes(child, map))
  return map
}

function applyRemoteNodeState(local, remote) {
  if (!local || !remote) return
  local.status = remote.status || 'pending'
  local.progress = clampProgress(remote.progress)
  if (remote.description != null) local.description = remote.description
  if (remote.stage != null) local.stage = remote.stage
  if (remote.message != null) local.message = remote.message
  if (remote.operation != null) local.operation = remote.operation
  if ('outs' in remote) local.outs = remote.outs

  const remoteInputs = Array.isArray(remote.inputs) ? remote.inputs : []
  const localInputs = Array.isArray(local.inputs) ? local.inputs : []
  remoteInputs.forEach((rInput) => {
    const lInput = localInputs.find((item) => item.name === rInput.name)
    if (!lInput) return
    if ('value' in rInput) lInput.value = rInput.value
  })
}

function findLocalNodeForRemote(localRoot, localMap, remote) {
  const id = String(remote?.id || '').trim()
  if (id && localMap.has(id)) return localMap.get(id)
  const operation = String(remote?.operation || '').trim()
  if (!operation) return null
  const matched = collectTreeNodes(localRoot).filter(
    (item) => String(item.operation || '').trim() === operation,
  )
  return matched.length === 1 ? matched[0] : null
}

/** 按节点 id/operation 同步进度，禁止按 children 下标错配（避免把对齐节点刷成 100%） */
function syncNode(localRoot, remoteRoot) {
  if (!localRoot || !remoteRoot) return
  const localMap = indexAlgorithmNodes(localRoot)
  const remoteList = collectTreeNodes(remoteRoot)

  console.log(
    '%c[workflow] stream algorithm progress',
    'color:#69b1ff;font-weight:700',
    remoteList.map((item) => ({
      id: item.id,
      name: item.name,
      operation: item.operation || '',
      status: item.status || 'pending',
      progress: item.progress ?? 0,
      stage: item.stage || '',
    })),
  )

  remoteList.forEach((remote) => {
    const local = findLocalNodeForRemote(localRoot, localMap, remote)
    if (local) applyRemoteNodeState(local, remote)
  })
  emit('progress-sync', props.group)
}

function onUploadProgress(event) {
  uploadPhase.value = event?.phase || 'upload'
  uploadProgress.value = Number(event?.percent) || 0
}

async function resolvePendingPublications(pendingList = [], runEventId = '', taskId = '') {
  let publications = pendingPublicationRecords({ pendingPublications: pendingList })
  if (!publications.length) publications = pendingPublicationRecords(pendingList)
  const hasOutputs = publications.some((pub) => Array.isArray(pub?.outputs) && pub.outputs.length)
  if (hasOutputs) return publications

  // 结束帧经常不带 outputs，成果在 GET /v1/workflow-tasks/{taskId}
  const numericTaskId = String(taskId || '').trim()
  if (numericTaskId) {
    try {
      const taskSnapshot = await fetchWorkflowTaskSnapshot(numericTaskId, { signal: abortCtrl?.signal })
      const fromTask = pendingPublicationRecords(taskSnapshot)
      if (fromTask.length) return fromTask
    } catch {
      // 任务快照失败时再试 event 快照
    }
  }

  if (!runEventId) return publications

  try {
    const snapshot = await fetchAgentRunSnapshot(runEventId, { signal: abortCtrl?.signal })
    const fromSnapshot = pendingPublicationRecords(snapshot)
    if (fromSnapshot.length) {
      console.log(
        '[workflow] pendingPublications.outputs',
        fromSnapshot.flatMap((pub) =>
          (pub.outputs || []).map((output) => ({
            filename: output.filename || output.name,
            title: output.presentation?.title || '',
            absolutePath: output.absolutePath || '',
          })),
        ),
      )
      return fromSnapshot
    }
  } catch {
    // 快照失败时沿用已有 pendingList
  }
  return publications
}

async function publishOutputs(root, pendingList = [], runEventId = '', taskId = '') {
  if (uploadingOuts.value) return
  uploadingOuts.value = true
  uploadProgress.value = 0
  uploadPhase.value = 'upload'

  const publications = await resolvePendingPublications(pendingList, runEventId, taskId)
  const treeOuts = collectAlgorithmOuts(root)
  const resolvedTaskId =
    String(publications.find((item) => item?.taskId)?.taskId || '') ||
    String(taskId || '')
  // plotPhotoSet → output-folders 得 folderId；同任务 geojson → outputs+relatedFileId+dates
  uploadCount.value =
    publications.reduce((sum, pub) => sum + (Array.isArray(pub?.outputs) ? pub.outputs.length : 0), 0) ||
    treeOuts.filter((item) => item.url || item.absolutePath).length

  try {
    const files = await uploadAlgorithmOutsToDataset(root, undefined, {
      onProgress: onUploadProgress,
      pendingPublications: publications,
      taskId: resolvedTaskId,
      signal: abortCtrl?.signal,
    })
    if (!files.length) {
      ElMessage.info(t('workflow.outputsEmpty'))
      return
    }
    emit('outputs', files)
    ElMessage.success(t('workflow.uploadOutsOk', { n: files.length }))
  } catch (error) {
    ElMessage.error(error?.message || t('workflow.uploadOutsFailed'))
  } finally {
    uploadingOuts.value = false
    uploadPhase.value = ''
    uploadProgress.value = 0
    uploadCount.value = 0
  }
}

function isAbortError(error) {
  if (!error) return false
  if (error.name === 'AbortError') return true
  if (error.code === 20) return true // DOMException.ABORT_ERR
  const message = String(error.message || error || '')
  return /aborted|BodyStreamBuffer was aborted/i.test(message)
}

function stop() {
  if (abortCtrl) {
    abortCtrl.abort()
    abortCtrl = null
  }
  starting.value = false
}

function markTreeCancelled(node) {
  if (!node || typeof node !== 'object') return
  node.message = t('workflow.cancelled')
  if (node.status !== 'succeeded') {
    node.status = 'failed'
    node.stage = ''
  }
  const children = Array.isArray(node.children) ? node.children : []
  children.forEach(markTreeCancelled)
}

async function onCancel() {
  if (!showCancel.value || cancelling.value) return
  const id = String(props.group?.taskId || '').trim()
  if (!id) {
    ElMessage.warning(t('workflow.cancelNeedTask'))
    return
  }
  try {
    await ElMessageBox.confirm(t('system.taskCancelConfirm', { id }), t('system.taskCancel'), {
      type: 'warning',
      customClass: 'system-message-box',
      confirmButtonText: t('system.taskCancel'),
      cancelButtonText: t('system.cancel'),
    })
  } catch {
    return
  }
  cancelling.value = true
  try {
    await cancelTask(id)
    cancelled.value = true
    if (props.group) props.group.cancelled = true
    awaitingBoundaryInput.value = false
    markTreeCancelled(props.group?.algorithm)
    stop()
    emit('run-cancel', props.group)
    ElMessage.success(t('workflow.cancelled'))
  } catch {
    // 拦截器已提示
  } finally {
    cancelling.value = false
  }
}

function collectSelectedInputs(root, workflow) {
  const selected = {}

  function takeInputs(inputs) {
    if (!Array.isArray(inputs)) return
    inputs.forEach((input) => {
      const name = String(input?.name || '').trim()
      if (!name) return
      const value = input.value ?? input.default
      if (value === undefined) return
      selected[name] = value
    })
  }

  function walk(node) {
    if (!node || typeof node !== 'object') return
    takeInputs(node.inputs)
    const children = Array.isArray(node.children) ? node.children : []
    children.forEach(walk)
  }

  // 先取卡上的原始节点，再用当前算法树覆盖。面板改的是算法树，不能被未编辑的 workflow.nodes 盖回旧值。
  const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : []
  nodes.forEach((node) => takeInputs(node?.inputs))
  walk(root)
  return selected
}

async function start() {
  if (phase.value !== 'idle' || starting.value) return
  const root = props.group.algorithm
  if (!root) {
    ElMessage.error(t('workflow.missingAlgorithm'))
    return
  }

  stop()
  resetNode(root)
  starting.value = true
  awaitingBoundaryInput.value = false
  eventId.value = ''
  boundaryPreviewHandledKey = ''
  previewChain = Promise.resolve()
  abortCtrl = new AbortController()

  try {
    let workflowTask = props.group?.workflowTask || null

    if (!workflowTask?.startUrl && props.group?.workflowTaskUrl) {
      workflowTask = await fetchWorkflowTask(props.group.workflowTaskUrl)
    }

    const startUrl = workflowTask?.startUrl || ''
    const projectId = workflowTask?.body?.projectId || props.group?.projectId || ''

    if (!projectId) {
      throw new Error('缺少 workflowTask.body.projectId，无法创建任务')
    }
    if (!startUrl) {
      throw new Error('缺少 workflowTask.startUrl，无法启动执行')
    }

    const selectedInputs = collectSelectedInputs(root, props.group?.workflow)
    const recalculate = selectedInputs.recalculate

    const queued = await registerQueuedTask({
      sessionId: props.sessionId,
      algorithm: root,
      confirmation: workflowTask?.body?.confirmation || '确认计划及输入数据',
      projectId,
      workflowTask,
      selectedInputs,
    })
    const taskId = String(queued?.id || '')
    props.group.taskId = taskId

    emit('run-start', props.group)

    const selectedAlgorithm = toAgentRunAlgorithm(root)
    const runBody = {
      taskId,
      inputs: selectedInputs,
      algorithm: selectedAlgorithm,
    }
    if (recalculate != null && recalculate !== '') {
      runBody.recalculate = String(recalculate)
    }
    let pendingPublications = []
    let runStatus = ''
    await streamAgentRun({
      taskId,
      recalculate: runBody.recalculate,
      inputs: selectedInputs,
      algorithm: selectedAlgorithm,
      startUrl,
      signal: abortCtrl.signal,
      onEvent: (event) => {
        if (event.type === 'progress') {
          if (event.eventId) eventId.value = event.eventId
          if (event.status) runStatus = event.status
          if (event.algorithm) syncNode(root, event.algorithm)
          const nextPending = pendingPublicationRecords(event.raw || event)
          if (nextPending.length) {
            pendingPublications = nextPending
            console.log(
              '[workflow] pendingPublications.outputs',
              nextPending.flatMap((pub) =>
                (pub.outputs || []).map((output) => ({
                  filename: output.filename || output.name,
                  title: output.presentation?.title || '',
                  absolutePath: output.absolutePath || '',
                  dataType: output.dataType || '',
                  module: output.module || '',
                })),
              ),
            )
          } else {
            const nextShell = normalizePendingPublications(event.pendingPublications)
            if (nextShell.length && !pendingPublications.length) pendingPublications = nextShell
          }
          // 田间编号 / 对齐边界：登记预览并上图；对齐时先移除上一次编号预览
          const inputKind = String(event?.inputRequest?.kind || event?.raw?.inputRequest?.kind || '')
          if (inputKind === 'boundary_numbering_rule' || inputKind === 'aligned_boundary') {
            enqueuePreview(() => handleWorkflowPreview(event, taskId, inputKind))
          }
          return
        }
        if (event.type === 'error') {
          ElMessage.error(event.error || t('workflow.runFailed'))
          if (root.status === 'pending') root.status = 'failed'
          return
        }
        if (event.type === 'done') {
          starting.value = false
        }
      },
    })
    await previewChain
    if (isCancelled.value) return
    const waiting = awaitingBoundaryInput.value || treeHasUnfinished(root)
    // 等待田间编号时只登记流里已经带上的成果；真正跑完后用任务快照补齐再登记
    if (pendingPublications.length || !waiting) {
      await publishOutputs(root, pendingPublications, eventId.value, taskId)
    }
    if (waiting) {
      starting.value = false
      return
    }
    if (root.status !== 'failed') {
      markAlgorithmTreeDone(root)
      emit('run-done', props.group)
    }
  } catch (error) {
    // 组件卸载 / 重新开跑时主动 abort，不算失败
    if (isAbortError(error)) return
    const message = error?.message || error?.msg || t('workflow.runFailed')
    if (!error?.payload && !error?.response) ElMessage.error(message)
    if (root.status === 'pending') root.status = 'failed'
  } finally {
    starting.value = false
    abortCtrl = null
  }
}

function treeHasRuntimeProgress(node) {
  if (!node || typeof node !== 'object') return false
  const progress = Number(node.progress)
  if (Number.isFinite(progress) && progress > 0) return true
  if (node.status && node.status !== 'pending') return true
  const children = Array.isArray(node.children) ? node.children : []
  return children.some(treeHasRuntimeProgress)
}

onMounted(() => {
  if (treeHasRuntimeProgress(props.group?.algorithm)) emit('progress-sync', props.group)
})

onBeforeUnmount(stop)
</script>

<template>
  <section class="board">
    <header>
      <div>
        <h3>{{ group.name || t('workflow.title') }}</h3>
        <p>{{ group.description || t('workflow.hint') }}</p>
      </div>
      <div class="tools">
        <button
          v-if="showCancel"
          type="button"
          class="cancel"
          :disabled="cancelling"
          @click="onCancel"
        >
          {{ cancelling ? t('system.loading') : t('system.taskCancel') }}
        </button>
        <button type="button" class="run" :class="{ 'is-cancelled': isCancelled }" :disabled="phase !== 'idle' || isCancelled" @click="start">{{ runLabel }}</button>
      </div>
    </header>
    <div v-if="uploadingOuts && uploadCount" class="upload-progress">
      <div class="upload-progress-head">
        <strong>{{ t('workflow.uploadingOuts', { n: uploadCount }) }}</strong>
        <p>{{ uploadPhaseText }}</p>
        <em>{{ uploadProgress }}%</em>
      </div>
      <div
        class="upload-bar"
        role="progressbar"
        :aria-valuenow="uploadProgress"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <i :style="{ width: `${uploadProgress}%` }" />
      </div>
    </div>
    <div class="canvas">
      <div class="paper">
        <WorkflowNode :node="group.algorithm" />
        <div v-if="children.length" class="summary">
          <div class="merge" :style="{ '--count': children.length }">
            <i v-for="item in children" :key="item.id" aria-hidden="true"></i>
            <span class="merge-stem" aria-hidden="true"></span>
          </div>
          <div class="card" :class="summaryStatus">
            <div class="head">
              <span>
                <strong>{{ t('workflow.summary') }}</strong>
                <small>
                  <span v-if="summaryStatus === 'queued'" class="wait" aria-hidden="true"><i /><i /><i /></span>
                  <span>{{ summaryText }}</span>
                </small>
              </span>
              <em v-if="phase !== 'idle' && summaryStatus !== 'queued'" class="pct">{{ summaryProgress }}%</em>
              <i class="dot" />
            </div>
            <div
              v-if="summaryStatus === 'queued'"
              class="bar is-wait"
              role="progressbar"
              aria-busy="true"
            >
              <i />
            </div>
            <div v-else-if="phase !== 'idle'" class="bar" role="progressbar" :aria-valuenow="summaryProgress">
              <i :style="{ width: `${summaryProgress}%` }" />
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.board {
  overflow: hidden;
  border: 1px solid rgba(140, 220, 175, 0.22);
  border-radius: 16px;
  color: #edfff6;
  background: #0c241c;
}

header,
.tools {
  display: flex;
  align-items: center;
}

.board > header {
  justify-content: space-between;
  gap: 12px;
}

.board > header {
  padding: 14px 16px 10px;
}

h3,
p {
  margin: 0;
}

h3 {
  font-size: 16px;
}

.board > header p,
small {
  color: rgba(214, 245, 228, 0.68);
  font-size: 12px;
}

.tools {
  gap: 6px;
}

.tools button {
  height: 30px;
  padding: 0 10px;
  border: 1px solid rgba(140, 220, 175, 0.28);
  border-radius: 8px;
  color: #d8ffe9;
  background: rgba(4, 24, 18, 0.45);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.tools button:hover:not(:disabled) {
  border-color: rgba(140, 240, 174, 0.75);
}

.tools button.run {
  border-color: transparent;
  color: #042117;
  background: linear-gradient(90deg, #8cf0ae, #2fbf6a);
  font-weight: 700;
}

.tools button.cancel {
  color: #ffb4b4;
  border-color: rgba(224, 112, 112, 0.55);
  background: transparent;
}

.tools button.cancel:hover:not(:disabled) {
  border-color: rgba(255, 160, 160, 0.9);
}

.tools button.run.is-cancelled,
.tools button.run.is-cancelled:disabled {
  opacity: 1;
  color: #ffd7d7;
  border: 1px solid rgba(224, 112, 112, 0.55);
  background: rgba(80, 24, 24, 0.72);
}

.tools button.run:disabled {
  opacity: 0.55;
}

.tools button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.tools button.run.is-cancelled:disabled {
  opacity: 1;
  cursor: default;
}

.upload-progress {
  display: grid;
  gap: 8px;
  margin: 0 16px 10px;
  padding: 10px 12px;
  border: 1px solid rgba(120, 200, 230, 0.45);
  border-radius: 12px;
  background: rgba(8, 32, 24, 0.88);
}

.upload-progress-head {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 8px;
  align-items: baseline;
}

.upload-progress-head strong {
  font-size: 13px;
}

.upload-progress-head p {
  flex: 1;
  min-width: 0;
  color: rgba(214, 245, 228, 0.68);
  font-size: 12px;
}

.upload-progress-head em {
  flex: 0 0 auto;
  color: #8dffc8;
  font-style: normal;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
}

.upload-bar {
  overflow: hidden;
  height: 8px;
  border-radius: 999px;
  background: rgba(140, 220, 175, 0.16);
}

.upload-bar > i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #5ec8e8, #8cf0ae 45%, #2fbf6a);
  background-size: 200% 100%;
  animation: upload-shine 1.2s linear infinite;
  transition: width 0.2s ease;
}

@keyframes upload-shine {
  0% {
    background-position: 100% 0;
  }
  100% {
    background-position: -100% 0;
  }
}

.canvas {
  overflow: auto;
  padding: 4px 12px 16px;
  background-image: radial-gradient(rgba(140, 220, 175, 0.22) 1.15px, transparent 1.15px);
  background-size: 18px 18px;
}

.paper {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: max-content;
  min-width: 100%;
}

.summary {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
}

/* 由上一级并行节点汇合到汇总卡片 */
.merge {
  --gap: 12px;
  --col: 320px;
  --line: rgba(160, 230, 190, 0.8);
  position: relative;
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: var(--col);
  gap: var(--gap);
  width: max-content;
  min-height: 40px;
  margin-top: 2px;
  margin-bottom: 8px;
  padding-bottom: 22px;
}

.merge > i {
  position: relative;
  display: block;
  height: 18px;
}

.merge > i::before {
  content: '';
  position: absolute;
  top: 0;
  left: 50%;
  width: 1.5px;
  height: 18px;
  background: var(--line);
  transform: translateX(-50%);
}

.merge > i::after {
  content: '';
  position: absolute;
  top: 18px;
  right: calc(var(--gap) * -1);
  left: 0;
  height: 1.5px;
  background: var(--line);
}

.merge > i:first-of-type::after {
  left: 50%;
}

.merge > i:last-of-type::after {
  right: 50%;
}

.merge > i:only-of-type::after {
  display: none;
}

.merge-stem {
  position: absolute;
  top: 18px;
  left: 50%;
  width: 1.5px;
  height: 22px;
  background: var(--line);
  transform: translateX(-50%);
}

.merge-stem::after {
  content: '';
  position: absolute;
  bottom: -6px;
  left: 50%;
  border-right: 4px solid transparent;
  border-left: 4px solid transparent;
  border-top: 6px solid rgba(160, 230, 190, 0.95);
  transform: translateX(-50%);
}

.card {
  display: grid;
  gap: 6px;
  width: min(320px, 100%);
  min-height: 56px;
  padding: 8px 10px;
  border: 1px solid rgba(140, 220, 175, 0.28);
  border-radius: 12px;
  color: #edfff6;
  background: rgba(8, 32, 24, 0.88);
}

.card .head {
  display: flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
}

.card .head > span {
  display: grid;
  gap: 4px;
  min-width: 0;
  flex: 1;
}

.card strong {
  overflow: hidden;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card small {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  overflow: hidden;
  color: rgba(214, 245, 228, 0.68);
  font-size: 10px;
  line-height: 1.25;
}

.card small > span:last-child {
  display: -webkit-box;
  overflow: hidden;
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-word;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.wait {
  display: inline-flex;
  gap: 3px;
  flex: 0 0 auto;
  height: 12px;
  align-items: center;
}

.wait i {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: #f0c36a;
  animation: wait-bounce 1s ease-in-out infinite;
}

.wait i:nth-child(2) {
  animation-delay: 0.15s;
}

.wait i:nth-child(3) {
  animation-delay: 0.3s;
}

.card .pct {
  flex: 0 0 auto;
  color: #8dffc8;
  font-size: 12px;
  font-style: normal;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
}

.card .dot {
  width: 10px;
  height: 10px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: rgba(214, 245, 228, 0.4);
}

.card .bar {
  overflow: hidden;
  height: 4px;
  border-radius: 999px;
  background: rgba(140, 220, 175, 0.16);
}

.card .bar > i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #5ec8e8, #8cf0ae);
  transition: width 0.25s ease;
}

.card.running {
  border-color: rgba(120, 200, 230, 0.7);
}

.card.running .dot {
  background: #5ec8e8;
}

.card.queued {
  border-color: rgba(240, 195, 106, 0.72);
}

.card.queued .dot {
  background: #f0c36a;
  animation: wait-pulse 1.4s ease-in-out infinite;
}

.card .bar.is-wait > i {
  width: 36%;
  background: linear-gradient(90deg, transparent, #f0c36a, transparent);
  animation: wait-slide 1.2s ease-in-out infinite;
}

@keyframes wait-bounce {
  0%,
  80%,
  100% {
    opacity: 0.25;
    transform: translateY(0);
  }
  40% {
    opacity: 1;
    transform: translateY(-3px);
  }
}

@keyframes wait-pulse {
  0%,
  100% {
    opacity: 0.45;
  }
  50% {
    opacity: 1;
  }
}

@keyframes wait-slide {
  0% {
    transform: translateX(-130%);
  }
  100% {
    transform: translateX(320%);
  }
}

.card.succeeded {
  border-color: rgba(140, 240, 174, 0.75);
}

.card.succeeded .dot {
  background: #3dce7c;
}

.card.succeeded .bar > i {
  background: linear-gradient(90deg, #8cf0ae, #2fbf6a);
}

.card.failed {
  border-color: rgba(224, 112, 112, 0.75);
}

.card.failed .dot {
  background: #e07070;
}

.card.failed .pct {
  color: #ffb4b4;
}

.card.failed .bar > i {
  background: linear-gradient(90deg, #e07070, #ff9b9b);
}

.card.pending .dot,
.card.idle .dot {
  background: rgba(214, 245, 228, 0.4);
}
</style>
