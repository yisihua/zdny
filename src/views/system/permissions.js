import { ref } from 'vue'

/** 前端维护的权限目录；后端无独立目录接口，未知码保存时会自动登记。 */
export const permissionCatalog = [
  {
    id: 'session',
    nameKey: 'perm.group.session',
    items: [{ code: 'session:use', nameKey: 'perm.session.use', tipKey: 'perm.session.useTip' }],
  },
  {
    id: 'file',
    nameKey: 'perm.group.file',
    items: [
      { code: 'file:use', nameKey: 'perm.file.use', tipKey: 'perm.file.useTip' },
      { code: 'file:download', nameKey: 'perm.file.download', tipKey: 'perm.file.downloadTip' },
    ],
  },
  {
    id: 'user',
    nameKey: 'perm.group.user',
    items: [
      { code: 'user:read', nameKey: 'perm.user.read', tipKey: 'perm.user.readTip' },
      { code: 'user:write', nameKey: 'perm.user.write', tipKey: 'perm.user.writeTip' },
    ],
  },
  {
    id: 'role',
    nameKey: 'perm.group.role',
    items: [
      { code: 'role:read', nameKey: 'perm.role.read', tipKey: 'perm.role.readTip' },
      { code: 'role:write', nameKey: 'perm.role.write', tipKey: 'perm.role.writeTip' },
    ],
  },
  {
    id: 'breeding',
    nameKey: 'perm.group.breeding',
    items: [
      { code: 'breeding.data.view', nameKey: 'perm.breeding.dataView', tipKey: 'perm.breeding.dataViewTip' },
      { code: 'breeding.task.create', nameKey: 'perm.breeding.taskCreate', tipKey: 'perm.breeding.taskCreateTip' },
    ],
  },
  {
    id: 'page',
    nameKey: 'perm.group.page',
    items: [
      { code: 'page:agent', nameKey: 'perm.page.agent', tipKey: 'perm.page.agentTip' },
      { code: 'page:data', nameKey: 'perm.page.data', tipKey: 'perm.page.dataTip' },
      { code: 'page:system', nameKey: 'perm.page.system', tipKey: 'perm.page.systemTip' },
      { code: 'page:system.role', nameKey: 'perm.page.systemRole', tipKey: 'perm.page.systemItemTip' },
      { code: 'page:system.user', nameKey: 'perm.page.systemUser', tipKey: 'perm.page.systemItemTip' },
      { code: 'page:system.team', nameKey: 'perm.page.systemTeam', tipKey: 'perm.page.systemItemTip' },
      { code: 'page:system.project', nameKey: 'perm.page.systemProject', tipKey: 'perm.page.systemItemTip' },
      { code: 'page:system.permission', nameKey: 'perm.page.systemPermission', tipKey: 'perm.page.systemItemTip' },
      { code: 'page:system.algorithm', nameKey: 'perm.page.systemAlgorithm', tipKey: 'perm.page.systemItemTip' },
      { code: 'page:system.resource', nameKey: 'perm.page.systemResource', tipKey: 'perm.page.systemItemTip' },
      { code: 'page:system.sessionLog', nameKey: 'perm.page.systemSessionLog', tipKey: 'perm.page.systemItemTip' },
      { code: 'page:system.config', nameKey: 'perm.page.systemConfig', tipKey: 'perm.page.systemItemTip' },
      { code: 'page:system.queue', nameKey: 'perm.page.systemQueue', tipKey: 'perm.page.systemItemTip' },
      { code: 'page:system.task', nameKey: 'perm.page.systemTask', tipKey: 'perm.page.systemItemTip' },
    ],
  },
]

const PAGE_CODES = permissionCatalog
  .find((group) => group.id === 'page')
  .items.map((item) => item.code)

function readStoredUser() {
  try {
    const raw = localStorage.getItem('user')
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

/** 多角色取权限并集，即当前用户最高权限。 */
function highestPermissions(user) {
  const codes = new Set()
  if (Array.isArray(user?.permissions)) {
    user.permissions.forEach((code) => codes.add(String(code)))
  }
  const roles = Array.isArray(user?.roles) ? user.roles : []
  roles.forEach((role) => {
    if (!role || typeof role !== 'object' || !Array.isArray(role.permissions)) return
    role.permissions.forEach((code) => codes.add(String(code)))
  })
  return codes
}

/** 当前用户可见的页面模块，只认权限并集里的 page:*，管理员也不例外。 */
export const pageAccess = ref({ codes: [] })

export function applyCurrentUser(user) {
  pageAccess.value = {
    codes: [...highestPermissions(user)],
  }
}

export function hasPermission(code) {
  return pageAccess.value.codes.includes(String(code || ''))
}

export function canShowPage(code) {
  return hasPermission(code)
}

const PAGE_ROUTES = [
  ['page:agent', '/agent'],
  ['page:data', '/data'],
  ['page:system', '/system'],
]

export function firstVisiblePath() {
  const hit = PAGE_ROUTES.find(([code]) => canShowPage(code))
  return hit ? hit[1] : '/agent'
}

applyCurrentUser(readStoredUser())

export const catalogCodes = permissionCatalog.flatMap((group) => group.items.map((item) => item.code))

export const MAX_ROLE_PERMISSIONS = 64
