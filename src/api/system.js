import request from './request'

/** 宿主机资源与阈值提示（管理员，文档 10.3） */
export function fetchSystemResources() {
  return request.get('/admin/system/resources')
}

/** 在线配置映射（管理员，文档 10.1）：GET /api/admin/system/settings，无 Query、无 Body */
export function fetchSystemSettings() {
  return request({
    url: '/admin/system/settings',
    method: 'GET',
    // 明确不传参
    params: undefined,
    data: undefined,
  })
}

/**
 * 更新单项在线配置。
 * PUT /api/admin/system/settings/{key}  body: { value }
 * 成功返回更新后的完整映射。
 */
export function updateSystemSetting(key, value) {
  return request.put(`/admin/system/settings/${encodeURIComponent(key)}`, {
    value: Number(value),
  })
}

/** 各算法最大运行路数：GET /api/admin/system/algorithm-concurrency，无 Query、无 Body */
export function fetchAlgorithmConcurrency() {
  return request({
    url: '/admin/system/algorithm-concurrency',
    method: 'GET',
    params: undefined,
    data: undefined,
  })
}

/**
 * 修改单个算法路数。
 * PUT /api/admin/system/algorithm-concurrency/{algorithmId}
 * body: { maxConcurrency }，必须是正整数 JSON 数字。
 * 成功返回更新后的单个对象。
 */
export function updateAlgorithmConcurrency(algorithmId, maxConcurrency) {
  return request.put(`/admin/system/algorithm-concurrency/${encodeURIComponent(algorithmId)}`, {
    maxConcurrency: Number(maxConcurrency),
  })
}

/** 队列概况（管理员，文档 10.4）：GET /api/admin/system/queue，无 Query、无 Body */
export function fetchSystemQueue() {
  return request({
    url: '/admin/system/queue',
    method: 'GET',
    params: undefined,
    data: undefined,
  })
}

/** 算法版本分页（管理员，文档 10.2） */
export function fetchAlgorithms(params = {}) {
  return request.get('/admin/algorithms', {
    params: {
      page: params.page || 1,
      pageSize: params.pageSize || 10,
    },
  })
}

/** 登记算法版本，初始 enabled=false */
export function createAlgorithm(body) {
  return request.post('/admin/algorithms', {
    algorithmKey: String(body.algorithmKey || '').trim(),
    version: String(body.version || '').trim(),
    description: body.description != null ? String(body.description) : null,
    compatibility: body.compatibility != null ? String(body.compatibility) : null,
  })
}

export function enableAlgorithm(id) {
  return request.post(`/admin/algorithms/${encodeURIComponent(id)}/enable`)
}

export function disableAlgorithm(id) {
  return request.post(`/admin/algorithms/${encodeURIComponent(id)}/disable`)
}
