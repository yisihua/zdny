<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { fetchSystemQueue } from '@/api/system'
import { t } from '@/i18n'

const POLL_MS = 45000

const loading = ref(false)
const payload = ref(null)
const errorText = ref('')
const updatedAt = ref(0)

let pollTimer = 0
let visible = true

const cards = computed(() => {
  const data = payload.value || {}
  return [
    { key: 'queued', label: t('system.queueQueued'), value: formatCount(data.queued) },
    { key: 'running', label: t('system.queueRunning'), value: formatCount(data.running) },
    { key: 'overdue', label: t('system.queueOverdue'), value: formatCount(data.overdue) },
    {
      key: 'maxConcurrency',
      label: t('system.queueMaxConcurrency'),
      value: isPresent(data.maxConcurrency) ? String(data.maxConcurrency) : '—',
    },
  ]
})

function isPresent(value) {
  return value !== null && value !== undefined && value !== ''
}

function formatCount(value) {
  if (!isPresent(value)) return '—'
  return String(value)
}

function formatUpdatedAt() {
  if (!updatedAt.value) return ''
  const date = new Date(updatedAt.value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

async function loadQueue() {
  loading.value = true
  errorText.value = ''
  try {
    console.log('[system-queue] request GET /api/admin/system/queue (no params)')
    const data = await fetchSystemQueue()
    console.log('[system-queue] response data', data)
    payload.value = data && typeof data === 'object' ? data : null
    updatedAt.value = Date.now()
  } catch (error) {
    console.warn('[system-queue] failed', error)
    errorText.value = error?.msg || error?.message || t('system.queueLoadFailed')
    payload.value = null
  } finally {
    loading.value = false
  }
}

function startPoll() {
  stopPoll()
  pollTimer = window.setInterval(() => {
    if (!visible) return
    loadQueue()
  }, POLL_MS)
}

function stopPoll() {
  if (pollTimer) {
    window.clearInterval(pollTimer)
    pollTimer = 0
  }
}

function onVisibility() {
  visible = document.visibilityState === 'visible'
  if (visible) loadQueue()
}

onMounted(async () => {
  document.addEventListener('visibilitychange', onVisibility)
  await loadQueue()
  startPoll()
})

onBeforeUnmount(() => {
  visible = false
  stopPoll()
  document.removeEventListener('visibilitychange', onVisibility)
})
</script>

<template>
  <section class="panel">
    <header>
      <div>
        <h1>{{ t('system.queue') }}</h1>
      </div>
      <button type="button" class="ghost" :disabled="loading" @click="loadQueue">
        {{ t('system.queueRefresh') }}
      </button>
    </header>

    <div v-if="loading && !payload" class="state">{{ t('system.loading') }}</div>
    <div v-else-if="errorText && !payload" class="state error">{{ errorText }}</div>
    <template v-else>
      <div class="queue-grid">
        <article v-for="card in cards" :key="card.key" class="queue-card">
          <strong>{{ card.value }}</strong>
          <span>{{ card.label }}</span>
        </article>
      </div>

      <div class="meta">
        <em :class="payload?.executorConnected ? 'on' : 'off'">
          {{
            payload?.executorConnected ? t('system.queueExecutorOn') : t('system.queueExecutorOff')
          }}
        </em>
        <span v-if="payload?.note" class="note">{{ payload.note }}</span>
        <span v-if="updatedAt" class="time">{{ t('system.queueUpdatedAt', { time: formatUpdatedAt() }) }}</span>
      </div>
    </template>
  </section>
</template>

<style scoped>
.panel {
  min-width: 0;
  min-height: 0;
  height: 100%;
  padding: 18px 20px;
  overflow: hidden;
}

header {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: center;
  margin-bottom: 16px;
}

h1 {
  margin: 0;
  font-size: 20px;
}

.state {
  padding: 40px 12px;
  color: rgba(214, 245, 228, 0.62);
  text-align: center;
}

.state.error {
  color: #ffb4a8;
}

.queue-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.queue-card {
  display: grid;
  gap: 8px;
  padding: 18px 16px;
  border: 1px solid rgba(140, 220, 175, 0.16);
  border-radius: 12px;
  background: rgba(3, 18, 14, 0.45);
}

.queue-card strong {
  font-size: 28px;
  line-height: 1;
  color: #9dffc8;
}

.queue-card span {
  color: rgba(214, 245, 228, 0.7);
  font-size: 13px;
}

.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 16px;
  align-items: center;
  margin-top: 16px;
  color: rgba(214, 245, 228, 0.66);
  font-size: 13px;
}

.meta em {
  padding: 2px 8px;
  border-radius: 999px;
  font-style: normal;
  font-size: 12px;
}

.meta em.on {
  color: #042117;
  background: linear-gradient(90deg, #8cf0ae, #2fbf6a);
}

.meta em.off {
  color: #ffd7a8;
  background: rgba(180, 110, 40, 0.22);
}

.note,
.time {
  color: rgba(214, 245, 228, 0.62);
}

.ghost {
  height: 36px;
  padding: 0 14px;
  border: 1px solid rgba(140, 220, 175, 0.32);
  border-radius: 8px;
  color: #f3fff8;
  background: rgba(3, 18, 14, 0.55);
  font: inherit;
  cursor: pointer;
}

button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

@media (max-width: 960px) {
  .queue-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
