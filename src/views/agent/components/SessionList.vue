<script setup>
import { computed } from 'vue'
import { ArrowDown, Delete, EditPen, FolderAdd, FolderOpened, Plus, Top } from '@element-plus/icons-vue'
import { UNGROUPED_ID } from '../sessionGroups.js'
import { t } from '@/i18n'

const props = defineProps({
  sessions: { type: Array, required: true },
  sections: { type: Array, default: () => [] },
  groups: { type: Array, default: () => [] },
  activeId: { type: String, default: null },
  pinnedIds: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
})

const emit = defineEmits([
  'select',
  'rename',
  'delete',
  'pin',
  'create',
  'create-group',
  'rename-group',
  'delete-group',
  'toggle-group',
])

const hasGroups = computed(() => props.groups.length > 0)
const showGrouped = computed(() => hasGroups.value || props.sections.some((item) => item.id !== UNGROUPED_ID))

function isPinned(id) {
  return props.pinnedIds.includes(String(id))
}

function sectionTitle(section) {
  if (section?.nameKey) return t(section.nameKey)
  return section?.name || t('agent.ungrouped')
}
</script>

<template>
  <section class="history">
    <div class="label-row">
      <p class="label">{{ t('agent.recent') }}</p>
      <button type="button" class="group-add" :title="t('agent.groupCreate')" @click="emit('create-group')">
        <el-icon :size="14"><FolderAdd /></el-icon>
        <span>{{ t('agent.groupCreateShort') }}</span>
      </button>
    </div>

    <div v-if="loading" class="state">{{ t('system.loading') }}</div>
    <div v-else-if="!sessions.length && !groups.length" class="state">{{ t('agent.sessionEmpty') }}</div>

    <div v-else class="scroll">
      <template v-if="showGrouped">
        <section v-for="section in sections" :key="section.id || 'ungrouped'" class="group">
          <header class="group-head">
            <button type="button" class="group-toggle" @click="emit('toggle-group', section.id)">
              <el-icon class="chevron" :class="{ 'is-collapsed': section.collapsed }" :size="12">
                <ArrowDown />
              </el-icon>
              <el-icon :size="14"><FolderOpened /></el-icon>
              <strong>{{ sectionTitle(section) }}</strong>
              <em>{{ section.sessions.length }}</em>
            </button>
            <div class="group-actions">
              <button
                type="button"
                :title="t('agent.groupNewSession')"
                @click.stop="emit('create', section.id || null)"
              >
                <el-icon :size="13"><Plus /></el-icon>
              </button>
              <template v-if="section.id">
                <button type="button" :title="t('agent.groupRename')" @click.stop="emit('rename-group', section)">
                  <el-icon :size="13"><EditPen /></el-icon>
                </button>
                <button type="button" :title="t('agent.groupDelete')" @click.stop="emit('delete-group', section)">
                  <el-icon :size="13"><Delete /></el-icon>
                </button>
              </template>
            </div>
          </header>

          <ul v-show="!section.collapsed">
            <li v-if="!section.sessions.length" class="empty-group">{{ t('agent.groupEmpty') }}</li>
            <li
              v-for="item in section.sessions"
              :key="item.id"
              :class="{ 'is-pinned': isPinned(item.id) }"
            >
              <button
                type="button"
                class="session"
                :class="{ 'is-active': item.id === activeId }"
                @click="emit('select', item.id)"
              >
                <span>{{ item.title }}</span>
              </button>
              <div class="actions">
                <button
                  type="button"
                  :class="{ 'is-on': isPinned(item.id) }"
                  :title="isPinned(item.id) ? t('agent.unpin') : t('agent.pin')"
                  @click.stop="emit('pin', item)"
                >
                  <el-icon :size="14"><Top /></el-icon>
                </button>
                <button type="button" :title="t('agent.rename')" @click.stop="emit('rename', item)">
                  <el-icon :size="14"><EditPen /></el-icon>
                </button>
                <button type="button" :title="t('agent.delete')" @click.stop="emit('delete', item)">
                  <el-icon :size="14"><Delete /></el-icon>
                </button>
              </div>
            </li>
          </ul>
        </section>
      </template>

      <ul v-else>
        <li v-for="item in sessions" :key="item.id" :class="{ 'is-pinned': isPinned(item.id) }">
          <button
            type="button"
            class="session"
            :class="{ 'is-active': item.id === activeId }"
            @click="emit('select', item.id)"
          >
            <span>{{ item.title }}</span>
          </button>
          <div class="actions">
            <button
              type="button"
              :class="{ 'is-on': isPinned(item.id) }"
              :title="isPinned(item.id) ? t('agent.unpin') : t('agent.pin')"
              @click.stop="emit('pin', item)"
            >
              <el-icon :size="14"><Top /></el-icon>
            </button>
            <button type="button" :title="t('agent.rename')" @click.stop="emit('rename', item)">
              <el-icon :size="14"><EditPen /></el-icon>
            </button>
            <button type="button" :title="t('agent.delete')" @click.stop="emit('delete', item)">
              <el-icon :size="14"><Delete /></el-icon>
            </button>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.history {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.label-row {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.label {
  margin: 0;
  color: rgba(214, 245, 228, 0.62);
  font-size: 12px;
}

.group-add {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  height: 26px;
  padding: 0 8px;
  border: 1px solid rgba(140, 220, 175, 0.28);
  border-radius: 8px;
  color: rgba(214, 245, 228, 0.88);
  background: rgba(3, 18, 14, 0.45);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.group-add:hover {
  border-color: rgba(140, 240, 174, 0.5);
  color: #edfff6;
}

.state {
  padding: 24px 8px;
  color: rgba(214, 245, 228, 0.55);
  font-size: 13px;
  text-align: center;
}

.scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding-right: 2px;
}

.group {
  margin-bottom: 10px;
}

.group-head {
  display: flex;
  gap: 4px;
  align-items: center;
  margin-bottom: 6px;
}

.group-toggle {
  display: flex;
  flex: 1;
  min-width: 0;
  gap: 6px;
  align-items: center;
  padding: 4px 6px;
  border: 0;
  border-radius: 8px;
  color: rgba(214, 245, 228, 0.82);
  background: transparent;
  font: inherit;
  cursor: pointer;
}

.group-toggle:hover {
  background: rgba(8, 36, 28, 0.55);
}

.group-toggle strong {
  overflow: hidden;
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.group-toggle em {
  margin-left: auto;
  color: rgba(214, 245, 228, 0.5);
  font-style: normal;
  font-size: 12px;
}

.chevron {
  transition: transform 0.15s ease;
}

.chevron.is-collapsed {
  transform: rotate(-90deg);
}

.group-actions {
  display: flex;
  flex: 0 0 auto;
  gap: 2px;
}

.group-actions button {
  display: grid;
  width: 24px;
  height: 24px;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 6px;
  color: rgba(214, 245, 228, 0.72);
  background: transparent;
  cursor: pointer;
}

.group-actions button:hover {
  color: #8dffc8;
  background: rgba(8, 36, 28, 0.7);
}

ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.empty-group {
  padding: 8px 10px;
  color: rgba(214, 245, 228, 0.45);
  font-size: 12px;
}

li {
  position: relative;
  margin-bottom: 6px;
}

.session {
  display: block;
  width: 100%;
  padding: 10px 12px;
  padding-right: 96px;
  border: 1px solid transparent;
  border-radius: 10px;
  color: #e7fff4;
  background: rgba(8, 36, 28, 0.45);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.session span {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

li:hover .session {
  border-color: rgba(140, 220, 175, 0.22);
}

.session:hover,
.session.is-active {
  border-color: rgba(140, 240, 174, 0.42);
  background: rgba(16, 64, 48, 0.72);
}

li.is-pinned .session {
  border-color: rgba(140, 240, 174, 0.28);
}

.actions {
  position: absolute;
  top: 50%;
  right: 8px;
  display: flex;
  gap: 4px;
  align-items: center;
  opacity: 0;
  pointer-events: none;
  transform: translateY(-50%);
  transition: opacity 0.15s ease;
}

li:hover .actions,
li:focus-within .actions {
  opacity: 1;
  pointer-events: auto;
}

.actions button {
  display: grid;
  width: 26px;
  height: 26px;
  place-items: center;
  padding: 0;
  border: 1px solid rgba(140, 220, 175, 0.28);
  border-radius: 8px;
  color: rgba(214, 245, 228, 0.86);
  background: rgba(6, 32, 24, 0.92);
  cursor: pointer;
}

.actions button:hover,
.actions button.is-on {
  color: #8dffc8;
  border-color: rgba(140, 220, 175, 0.55);
  background: rgba(12, 48, 34, 0.98);
}

.actions button.is-on {
  color: #042117;
  border-color: transparent;
  background: linear-gradient(180deg, #8cf0ae, #2fbf6a);
}
</style>
