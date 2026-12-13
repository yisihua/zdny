<script setup>
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { fetchAlgorithmConcurrency, updateAlgorithmConcurrency } from '@/api/system'
import { t } from '@/i18n'

const MAX_CONCURRENCY = 2147483647

const loading = ref(false)
const savingId = ref('')
const rows = ref([])
const draft = reactive({})
const errorText = ref('')

function normalizeRow(item) {
  const maxConcurrency = Number(item?.maxConcurrency)
  return {
    algorithmId: String(item?.algorithmId ?? ''),
    algorithmName: String(item?.algorithmName ?? ''),
    maxConcurrency: Number.isInteger(maxConcurrency) ? maxConcurrency : '',
  }
}

function normalizeRows(data) {
  const list = Array.isArray(data) ? data : []
  return list.map(normalizeRow)
}

function applyRows(list) {
  rows.value = list
  list.forEach((row) => {
    draft[row.algorithmId] = row.maxConcurrency
  })
}

function onDraftInput(algorithmId, event) {
  const raw = String(event?.target?.value ?? '').trim()
  if (raw === '') {
    draft[algorithmId] = ''
    return
  }
  if (!/^\d+$/.test(raw)) return
  const next = Number(raw)
  draft[algorithmId] = Number.isSafeInteger(next) ? next : draft[algorithmId]
}

function applySavedRow(data) {
  const next = normalizeRow(data)
  if (!next.algorithmId) return
  const index = rows.value.findIndex((row) => row.algorithmId === next.algorithmId)
  if (index < 0) {
    rows.value = [...rows.value, next]
  } else {
    const copy = rows.value.slice()
    copy[index] = { ...copy[index], ...next }
    rows.value = copy
  }
  draft[next.algorithmId] = next.maxConcurrency
}

async function loadConfigs() {
  if (savingId.value) return
  loading.value = true
  errorText.value = ''
  try {
    const data = await fetchAlgorithmConcurrency()
    applyRows(normalizeRows(data))
  } catch (error) {
    errorText.value = error?.msg || error?.message || t('system.algorithmConfigLoadFailed')
    rows.value = []
  } finally {
    loading.value = false
  }
}

async function saveRow(row) {
  const value = Number(draft[row.algorithmId])
  if (!Number.isInteger(value) || value < 1) {
    ElMessage.warning(t('system.algorithmConfigInteger'))
    return
  }
  if (value > MAX_CONCURRENCY) {
    ElMessage.warning(t('system.algorithmConfigRange'))
    return
  }
  if (savingId.value) return

  savingId.value = row.algorithmId
  try {
    const data = await updateAlgorithmConcurrency(row.algorithmId, value)
    applySavedRow(data)
    ElMessage.success(t('system.algorithmConfigSaved'))
  } catch {
    // request 拦截器已提示
  } finally {
    savingId.value = ''
  }
}

onMounted(loadConfigs)
</script>

<template>
  <section class="panel">
    <header>
      <div>
        <h1>{{ t('system.algorithmConfig') }}</h1>
      </div>
      <button type="button" class="ghost" :disabled="loading || Boolean(savingId)" @click="loadConfigs">
        {{ t('system.algorithmConfigRefresh') }}
      </button>
    </header>

    <div v-if="loading" class="state">{{ t('system.loading') }}</div>
    <div v-else-if="errorText" class="state error">{{ errorText }}</div>
    <p v-else-if="!rows.length" class="state">{{ t('system.algorithmConfigEmpty') }}</p>
    <ul v-else class="tiles">
      <li v-for="row in rows" :key="row.algorithmId">
        <strong>{{ row.algorithmName }}</strong>
        <div class="edit">
          <input
            class="value-input"
            :value="draft[row.algorithmId]"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            :aria-label="t('system.algorithmMaxConcurrency')"
            :disabled="savingId === row.algorithmId"
            @input="onDraftInput(row.algorithmId, $event)"
          />
          <button
            type="button"
            class="save"
            :disabled="savingId === row.algorithmId || Number(draft[row.algorithmId]) === Number(row.maxConcurrency)"
            @click="saveRow(row)"
          >
            {{ savingId === row.algorithmId ? t('system.loading') : t('system.save') }}
          </button>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.panel {
  min-width: 0;
  min-height: 0;
  height: 100%;
  padding: 18px 20px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

header {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: center;
  margin-bottom: 16px;
}

h1,
p {
  margin: 0;
}

h1 {
  font-size: 20px;
}

p {
  margin-top: 6px;
  color: rgba(214, 245, 228, 0.62);
  font-size: 13px;
}

.ghost {
  height: 34px;
  padding: 0 14px;
  border: 1px solid rgba(140, 220, 175, 0.35);
  border-radius: 8px;
  color: #8cf0ae;
  background: rgba(47, 191, 106, 0.12);
  font: inherit;
  cursor: pointer;
}

.ghost:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.state {
  padding: 40px 12px;
  color: rgba(214, 245, 228, 0.62);
  text-align: center;
}

.state.error {
  color: #ffb4a8;
}

.tiles {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  align-content: start;
  min-height: 0;
  margin: 0;
  padding: 0;
  overflow: auto;
  list-style: none;
}

.tiles li {
  display: grid;
  gap: 4px;
  min-width: 0;
  padding: 12px;
  border: 1px solid rgba(140, 220, 175, 0.16);
  border-radius: 12px;
  background: rgba(8, 32, 24, 0.45);
}

.tiles strong {
  overflow: hidden;
  color: #f3fff8;
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.edit {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 8px;
}

.value-input {
  box-sizing: border-box;
  width: 72px;
  height: 34px;
  padding: 0 10px;
  border: 1px solid rgba(140, 220, 175, 0.28);
  border-radius: 8px;
  color: #f3fff8;
  background: rgba(3, 18, 14, 0.55);
  font: inherit;
  outline: none;
}

.value-input:focus {
  border-color: rgba(140, 240, 175, 0.85);
}

.save {
  height: 34px;
  padding: 0 14px;
  border: 0;
  border-radius: 8px;
  color: #042117;
  background: linear-gradient(90deg, #8cf0ae, #2fbf6a);
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}

.save:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

@media (max-width: 1100px) {
  .tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 720px) {
  .tiles {
    grid-template-columns: 1fr;
  }
}
</style>
