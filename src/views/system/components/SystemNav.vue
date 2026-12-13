<script setup>
import { computed, watch } from 'vue'
import { t } from '@/i18n'
import { canShowPage } from '../permissions.js'

const props = defineProps({
  active: { type: String, required: true },
})

const emit = defineEmits(['change'])

const items = [
  { id: 'role', key: 'system.role', code: 'page:system.role' },
  { id: 'user', key: 'system.user', code: 'page:system.user' },
  { id: 'team', key: 'system.team', code: 'page:system.team' },
  { id: 'project', key: 'system.project', code: 'page:system.project' },
  { id: 'permission', key: 'system.permission', code: 'page:system.permission' },
  { id: 'algorithmConfig', key: 'system.algorithmConfig', code: 'page:system.algorithm' },
  { id: 'resource', key: 'system.resource', code: 'page:system.resource' },
  { id: 'sessionLog', key: 'system.sessionLog', code: 'page:system.sessionLog' },
  { id: 'config', key: 'system.config', code: 'page:system.config' },
  { id: 'queue', key: 'system.queue', code: 'page:system.queue' },
  { id: 'task', key: 'system.task', code: 'page:system.task' },
]

const visibleItems = computed(() => items.filter((item) => canShowPage(item.code)))

watch(
  visibleItems,
  (list) => {
    if (!list.length || list.some((item) => item.id === props.active)) return
    emit('change', list[0].id)
  },
  { immediate: true },
)
</script>

<template>
  <nav class="nav" :aria-label="t('system.aria')">
    <button
      v-for="item in visibleItems"
      :key="item.id"
      type="button"
      :class="{ 'is-active': item.id === active }"
      @click="$emit('change', item.id)"
    >
      {{ t(item.key) }}
    </button>
  </nav>
</template>

<style scoped>
.nav {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  height: 100%;
  padding: 16px 14px;
  overflow: auto;
  border-right: 1px solid rgba(140, 220, 175, 0.16);
  background: rgba(3, 22, 16, 0.72);
  scrollbar-width: thin;
}

button {
  height: 42px;
  border: 1px solid rgba(140, 220, 175, 0.2);
  border-radius: 10px;
  color: #e7fff4;
  background: rgba(3, 18, 14, 0.45);
  font: inherit;
  cursor: pointer;
}

button.is-active {
  border-color: transparent;
  color: #042117;
  background: linear-gradient(90deg, #8cf0ae, #2fbf6a);
  font-weight: 700;
}
</style>
