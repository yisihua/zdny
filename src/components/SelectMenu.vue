<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps({
  modelValue: { type: [String, Number, Array], default: '' },
  options: { type: Array, default: () => [] },
  disabled: { type: Boolean, default: false },
  multiple: { type: Boolean, default: false },
  placeholder: { type: String, default: '' },
})

const emit = defineEmits(['update:modelValue'])

const open = ref(false)
const root = ref(null)
const menuStyle = ref({})

const items = computed(() =>
  props.options.map((item) =>
    item && typeof item === 'object' ? { value: item.value, label: item.label } : { value: item, label: item },
  ),
)

const selected = computed(() => {
  if (!props.multiple) return []
  const raw = props.modelValue
  if (Array.isArray(raw)) return raw
  if (raw == null || raw === '') return []
  return [raw]
})

const current = computed(() => {
  if (props.multiple) {
    return selected.value
      .map((value) => items.value.find((item) => item.value === value)?.label)
      .filter(Boolean)
      .join('、')
  }
  return items.value.find((item) => item.value === props.modelValue)?.label ?? ''
})

function place() {
  const rect = root.value?.getBoundingClientRect()
  if (!rect) return
  const below = window.innerHeight - rect.bottom
  const upward = below < 160 && rect.top > below
  menuStyle.value = {
    left: `${rect.left}px`,
    width: `${rect.width}px`,
    ...(upward
      ? { bottom: `${window.innerHeight - rect.top + 6}px` }
      : { top: `${rect.bottom + 6}px` }),
  }
}

function toggle() {
  if (props.disabled) return
  open.value = !open.value
  if (open.value) place()
}

function isOn(value) {
  if (props.multiple) return selected.value.some((item) => item === value)
  return value === props.modelValue
}

function pick(value) {
  if (!props.multiple) {
    emit('update:modelValue', value)
    open.value = false
    return
  }
  const next = isOn(value)
    ? selected.value.filter((item) => item !== value)
    : [...selected.value, value]
  emit('update:modelValue', next)
}

function onPointer(event) {
  const target = event.target
  if (root.value?.contains(target) || target.closest?.('.field-menu')) return
  open.value = false
}

function onMove() {
  if (open.value) place()
}

onMounted(() => {
  document.addEventListener('pointerdown', onPointer)
  window.addEventListener('resize', onMove)
  window.addEventListener('scroll', onMove, true)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onPointer)
  window.removeEventListener('resize', onMove)
  window.removeEventListener('scroll', onMove, true)
})
</script>

<template>
  <div ref="root" class="field" :class="{ 'is-open': open, 'is-disabled': disabled }">
    <button type="button" :disabled="disabled" :aria-expanded="open" @click="toggle">
      <span :class="{ 'is-placeholder': !current }">{{ current || placeholder }}</span>
      <i aria-hidden="true"></i>
    </button>
    <Teleport to="body">
      <ul v-if="open" class="field-menu" :class="{ 'is-multiple': multiple }" :style="menuStyle" role="listbox">
        <li v-for="item in items" :key="item.value">
          <button type="button" role="option" :aria-selected="isOn(item.value)" :class="{ 'is-on': isOn(item.value) }" @click="pick(item.value)">
            <i v-if="multiple" class="tick" aria-hidden="true"></i>
            <span>{{ item.label }}</span>
          </button>
        </li>
      </ul>
    </Teleport>
  </div>
</template>

<style scoped>
.field {
  min-width: 220px;
}

.field > button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  height: 34px;
  padding: 0 12px;
  border: 1px solid rgba(140, 220, 175, 0.32);
  border-radius: 8px;
  color: #f3fff8;
  background: rgba(3, 18, 14, 0.55);
  font: inherit;
  cursor: pointer;
}

.field > button:hover:not(:disabled),
.field.is-open > button {
  border-color: rgba(140, 240, 174, 0.75);
}

.field > button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.field > button span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.field > button span.is-placeholder {
  color: rgba(214, 245, 228, 0.45);
}

.field i {
  flex: 0 0 auto;
  width: 0;
  height: 0;
  border-right: 4px solid transparent;
  border-left: 4px solid transparent;
  border-top: 5px solid #8cf0ae;
}

.field.is-open i {
  transform: rotate(180deg);
}

.field-menu {
  position: fixed;
  z-index: 50;
  max-height: 240px;
  margin: 0;
  padding: 6px;
  overflow: auto;
  list-style: none;
  border: 1px solid rgba(140, 220, 175, 0.32);
  border-radius: 10px;
  background: #071910;
  box-shadow: 0 14px 32px rgba(0, 0, 0, 0.38);
}

.field-menu button {
  width: 100%;
  padding: 8px 10px;
  border: none;
  border-radius: 8px;
  color: #e7fff4;
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.field-menu button:hover,
.field-menu button.is-on {
  color: #042117;
  background: linear-gradient(90deg, #8cf0ae, #2fbf6a);
  font-weight: 700;
}

.field-menu.is-multiple button {
  display: flex;
  align-items: center;
  gap: 10px;
  color: #e7fff4;
  background: transparent;
  font-weight: 500;
}

.field-menu.is-multiple button:hover {
  color: #f4fff8;
  background: rgba(140, 240, 174, 0.1);
  font-weight: 500;
}

.field-menu.is-multiple button.is-on {
  color: #e9fff3;
  background: rgba(140, 240, 174, 0.14);
  font-weight: 600;
}

.field-menu.is-multiple button.is-on:hover {
  background: rgba(140, 240, 174, 0.2);
}

.field-menu.is-multiple .tick {
  position: relative;
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
  border: 1px solid rgba(140, 220, 175, 0.45);
  border-radius: 4px;
  background: rgba(3, 18, 14, 0.45);
}

.field-menu.is-multiple button.is-on .tick {
  border-color: #1f9a52;
  background: #8cf0ae;
}

.field-menu.is-multiple button.is-on .tick::after {
  content: '';
  position: absolute;
  left: 4px;
  top: 1px;
  width: 3px;
  height: 7px;
  border: solid #042117;
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
}
</style>
