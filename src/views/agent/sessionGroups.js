import { sortSessionsByPinOrder } from './sessionPins.js'

const COLLAPSE_KEY = 'agent.sessionGroupCollapse'
export const UNGROUPED_ID = ''

function storageKey() {
  const userId = localStorage.getItem('userId') || localStorage.getItem('username') || 'anonymous'
  return `${COLLAPSE_KEY}:${userId}`
}

/** 仅本地保存折叠状态；分组与归属以服务端为准 */
export function readGroupCollapseState() {
  try {
    const raw = localStorage.getItem(storageKey())
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const next = {}
    Object.entries(parsed).forEach(([id, collapsed]) => {
      next[String(id)] = Boolean(collapsed)
    })
    return next
  } catch {
    return {}
  }
}

export function writeGroupCollapseState(state) {
  const next = state && typeof state === 'object' ? state : {}
  localStorage.setItem(storageKey(), JSON.stringify(next))
  return next
}

/** 未记录时默认收起 */
export function isGroupCollapsed(groupId, state = {}) {
  const id = groupId == null ? UNGROUPED_ID : String(groupId)
  return state[id] !== false
}

export function toggleGroupCollapsed(groupId, state = readGroupCollapseState()) {
  const id = groupId == null ? UNGROUPED_ID : String(groupId)
  return writeGroupCollapseState({
    ...state,
    [id]: !isGroupCollapsed(id, state),
  })
}

export function pruneGroupCollapseState(aliveGroupIds, state = readGroupCollapseState()) {
  const alive = new Set((aliveGroupIds || []).map(String))
  alive.add(UNGROUPED_ID)
  const next = {}
  Object.entries(state || {}).forEach(([id, collapsed]) => {
    if (!alive.has(String(id))) return
    next[String(id)] = Boolean(collapsed)
  })
  return writeGroupCollapseState(next)
}

/**
 * 按服务端 groupId 组装侧栏分区。
 * @param {Array} sessions 含 groupId 的会话
 * @param {Array} groups 服务端分组列表
 * @param {Array} pinnedIds 置顶顺序
 * @param {Record<string, boolean>} collapseState 本地折叠
 */
export function buildSessionSections(sessions, groups = [], pinnedIds = [], collapseState = {}) {
  const list = Array.isArray(sessions) ? sessions : []
  const groupList = Array.isArray(groups) ? groups : []

  const sections = groupList.map((group) => {
    const id = String(group.id)
    const items = list.filter((item) => String(item.groupId || '') === id)
    return {
      id,
      name: group.name,
      collapsed: isGroupCollapsed(id, collapseState),
      sessions: sortSessionsByPinOrder(items, pinnedIds),
    }
  })

  const ungrouped = list.filter((item) => item.groupId == null || item.groupId === '')
  sections.push({
    id: UNGROUPED_ID,
    nameKey: 'agent.ungrouped',
    collapsed: isGroupCollapsed(UNGROUPED_ID, collapseState),
    sessions: sortSessionsByPinOrder(ungrouped, pinnedIds),
  })

  return sections
}
