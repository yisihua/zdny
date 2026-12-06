<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { fetchSystemSettings, updateSystemSetting } from '@/api/system'
import { t } from '@/i18n'

const SETTING_META = [
  {
    key: 'monitor.cpu.percent',
    labelKey: 'system.configCpu',
    min: 1,
    max: 100,
    unitKey: 'system.configUnitPercent',
  },
  {
    key: 'monitor.memory.percent',
    labelKey: 'system.configMemory',
    min: 1,
    max: 100,
    unitKey: 'system.configUnitPercent',
  },
  {
    key: 'monitor.disk.percent',
    labelKey: 'system.configDisk',
    min: 1,
    max: 100,
    unitKey: 'system.configUnitPercent',
  },
  {
    key: 'monitor.gpu.percent',
    labelKey: 'system.configGpu',
    min: 1,
    max: 100,
    unitKey: 'system.configUnitPercent',
  },
  {
    key: 'task.max-concurrency',
    labelKey: 'system.configMaxConcurrency',
    min: 1,
    max: 64,
    unitKey: '',
  },
  {
    key: 'task.timeout-seconds',
    labelKey: 'system.configTimeout',
    min: 1,
    max: 604800,
    unitKey: 'system.configUnitSeconds',
  },
  {
    key: 'task.max-queued',
    labelKey: 'system.configMaxQueued',
    min: 1,
    max: 10000,
    unitKey: '',
  },
]

const loading = ref(false)
const savingKey = ref('')
const settings = ref({})
const draft = reactive({})
const errorText = ref('')

const settingRows = computed(() =>
  SETTING_META.map((item) => ({
    ...item,
    value: settings.value?.[item.key],
  })),
)

function isPresent(value) {
  return value !== null && value !== undefined && value !== ''
}

function onDraftInput(key, event) {
  const raw = String(event?.target?.value ?? '').trim()
  if (raw === '') {
    draft[key] = ''
    return
  }
  const next = Number(raw)
  draft[key] = Number.isFinite(next) ? next : draft[key]
}

function applySettings(map) {
  const next = map && typeof map === 'object' ? { ...map } : {}
  settings.value = next
  SETTING_META.forEach((item) => {
    draft[item.key] = isPresent(next[item.key]) ? Number(next[item.key]) : item.min
  })
}

async function loadSettings() {
  loading.value = true
  errorText.value = ''
  try {
    console.log('[system-settings] request GET /api/admin/system/settings (no params)')
    const data = await fetchSystemSettings()
    console.log('[system-settings] response data', data)
    applySettings(data)
  } catch (error) {
    console.warn('[system-settings] failed', error)
    errorText.value = error?.msg || error?.message || t('system.configLoadFailed')
    settings.value = {}
  } finally {
    loading.value = false
  }
}

async function saveSetting(row) {
  const value = Number(draft[row.key])
  if (!Number.isInteger(value)) {
    ElMessage.warning(t('system.configValueInteger'))
    return
  }
  if (value < row.min || value > row.max) {
    ElMessage.warning(t('system.configValueRange', { min: row.min, max: row.max }))
    return
  }

  savingKey.value = row.key
  try {
    console.log('[system-settings] PUT /api/admin/system/settings/' + row.key, { value })
    const data = await updateSystemSetting(row.key, value)
    console.log('[system-settings] PUT response data', data)
    applySettings(data)
    ElMessage.success(t('system.configSaved'))
  } catch {
    // request 拦截器已提示
  } finally {
    savingKey.value = ''
  }
}

onMounted(loadSettings)
</script>

<template>
  <section class="panel">
    <header>
      <div>
        <h1>{{ t('system.config') }}</h1>
      </div>
      <button type="button" class="ghost" :disabled="loading || Boolean(savingKey)" @click="loadSettings">
        {{ t('system.configRefresh') }}
      </button>
    </header>

    <div v-if="loading" class="state">{{ t('system.loading') }}</div>
    <div v-else-if="errorText" class="state error">{{ errorText }}</div>
    <table v-else>
      <thead>
        <tr>
          <th>{{ t('system.configSetting') }}</th>
          <th>{{ t('system.configKey') }}</th>
          <th>{{ t('system.configValue') }}</th>
          <th>{{ t('system.configRange') }}</th>
          <th>{{ t('system.action') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in settingRows" :key="row.key">
          <td>{{ t(row.labelKey) }}</td>
          <td class="mono">{{ row.key }}</td>
          <td>
            <div class="value-edit">
              <input
                class="value-input"
                :value="draft[row.key]"
                type="text"
                inputmode="numeric"
                autocomplete="off"
                @input="onDraftInput(row.key, $event)"
              />
              <span v-if="row.unitKey" class="unit">{{ t(row.unitKey) }}</span>
            </div>
          </td>
          <td class="range">{{ row.min }} – {{ row.max }}</td>
          <td class="actions">
            <button
              type="button"
              class="save"
              :disabled="savingKey === row.key || Number(draft[row.key]) === Number(row.value)"
              @click="saveSetting(row)"
            >
              {{ savingKey === row.key ? t('system.loading') : t('system.save') }}
            </button>
          </td>
        </tr>
      </tbody>
    </table>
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

table {
  width: 100%;
  border-collapse: collapse;
}

th,
td {
  padding: 12px 10px;
  border-bottom: 1px solid rgba(140, 220, 175, 0.14);
  text-align: left;
  vertical-align: middle;
}

th {
  color: rgba(214, 245, 228, 0.72);
  font-weight: 600;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: rgba(214, 245, 228, 0.78);
  word-break: break-all;
}

.range {
  color: rgba(214, 245, 228, 0.7);
  white-space: nowrap;
}

.value-edit {
  display: flex;
  align-items: center;
  gap: 8px;
}

.value-input {
  box-sizing: border-box;
  width: 112px;
  height: 36px;
  padding: 0 12px;
  border: 1px solid rgba(140, 220, 175, 0.28);
  border-radius: 8px;
  color: #f3fff8;
  background: rgba(3, 18, 14, 0.55);
  font: inherit;
  outline: none;
  appearance: textfield;
  -moz-appearance: textfield;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.value-input:hover {
  border-color: rgba(140, 220, 175, 0.48);
}

.value-input:focus {
  border-color: rgba(140, 240, 175, 0.85);
  box-shadow: 0 0 0 1px rgba(140, 240, 175, 0.35);
}

.unit {
  min-width: 1.5em;
  color: rgba(214, 245, 228, 0.68);
  font-size: 13px;
}

.actions {
  display: flex;
  gap: 8px;
}

.ghost,
.save {
  height: 36px;
  padding: 0 14px;
  border-radius: 8px;
  font: inherit;
  cursor: pointer;
}

.ghost {
  border: 1px solid rgba(140, 220, 175, 0.32);
  color: #f3fff8;
  background: rgba(3, 18, 14, 0.55);
}

.save {
  border: none;
  color: #042117;
  background: linear-gradient(90deg, #8cf0ae, #2fbf6a);
  font-weight: 700;
}

.save:disabled {
  border: 1px solid rgba(140, 220, 175, 0.22);
  color: rgba(243, 255, 248, 0.55);
  background: rgba(3, 18, 14, 0.35);
  font-weight: 500;
}

button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
</style>
