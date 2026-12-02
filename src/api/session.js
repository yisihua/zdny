import request from './request'

function cleanParams(params = {}) {
  const next = {}
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return
    next[key] = value
  })
  return next
}

export function fetchSessions(params = {}) {
  return request.get('/sessions', {
    params: cleanParams({
      page: params.page || 1,
      pageSize: params.pageSize || 10,
      groupId: params.groupId,
      ungrouped: params.ungrouped === true ? true : undefined,
    }),
  })
}

export function createSession(body) {
  const payload = {
    title: String(body?.title || '').trim(),
  }
  if (Object.prototype.hasOwnProperty.call(body || {}, 'groupId')) {
    payload.groupId = body.groupId == null || body.groupId === '' ? null : String(body.groupId)
  }
  return request.post('/sessions', payload)
}

export function renameSession(id, title) {
  return request.post(`/sessions/${id}/rename`, { title })
}

/** 移动会话到分组；groupId 显式 null 表示移出到未分组 */
export function moveSessionToGroup(id, groupId) {
  return request.post(`/sessions/${id}/group`, {
    groupId: groupId == null || groupId === '' ? null : String(groupId),
  })
}

export function deleteSession(id) {
  return request.post(`/sessions/${id}/delete`)
}

export function fetchSessionGroups(params = {}) {
  return request.get('/session-groups', {
    params: {
      page: params.page || 1,
      pageSize: params.pageSize || 10,
    },
  })
}

export function createSessionGroup(name) {
  return request.post('/session-groups', {
    name: String(name || '').trim(),
  })
}

export function renameSessionGroup(id, name) {
  return request.post(`/session-groups/${id}/rename`, {
    name: String(name || '').trim(),
  })
}

export function deleteSessionGroup(id) {
  return request.post(`/session-groups/${id}/delete`)
}

export function fetchSessionMessages(id, params = {}) {
  return request.get(`/sessions/${id}/messages`, {
    params: {
      page: params.page || 1,
      pageSize: params.pageSize || 10,
    },
  })
}

export function createSessionMessage(id, body) {
  return request.post(`/sessions/${id}/messages`, body)
}

export function updateSessionMessage(sessionId, body) {
  return request.post(`/sessions/${sessionId}/messages/update`, body)
}

export const MESSAGE_TYPE_USER = 1
export const MESSAGE_TYPE_SYSTEM = 2
