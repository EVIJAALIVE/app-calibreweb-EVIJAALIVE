// Registered on every Calibre-Web page so the Dopame manager can call the app.
import { actions } from 'acde:actions'

if (!globalThis.__calibreWebDopameActions) {
  globalThis.__calibreWebDopameActions = true

  function csrf() {
    const input = document.querySelector('input[name="csrf_token"]')
    return input && typeof input.value === 'string' ? input.value : ''
  }

  async function call(path, args, callInfo, method) {
    const headers = { accept: 'application/json' }
    const init = { method, headers, credentials: 'same-origin', redirect: 'manual', signal: callInfo.signal }
    if (method !== 'GET') {
      headers['content-type'] = 'application/json'
      const token = csrf()
      if (token) headers['x-csrftoken'] = token
      init.body = JSON.stringify(args)
    }
    let response
    try {
      response = await fetch(path, init)
    } catch (error) {
      return { error: { code: 'failed', message: error instanceof Error ? error.message : String(error) } }
    }
    let data = {}
    try {
      data = await response.json()
    } catch {
      data = {}
    }
    if (response.type === 'opaqueredirect' || response.status === 0) {
      return { error: { code: 'unauthorized', message: '还没有登录。请先 login。' } }
    }
    if (!response.ok) {
      return {
        error: {
          code: typeof data.code === 'string' ? data.code : 'failed',
          message: typeof data.message === 'string' ? data.message : `HTTP ${response.status}`,
        },
      }
    }
    return { ok: true, output: data }
  }

  actions.handle('login', async (args, callInfo) => {
    if (typeof args.username !== 'string' || typeof args.password !== 'string') {
      return { error: { code: 'bad_args', message: 'username 和 password 都必须是字符串' } }
    }
    return call('/dopame/api/login', args, callInfo, 'POST')
  })

  actions.handle('set_library', async (args, callInfo) => {
    if (args.path !== undefined && typeof args.path !== 'string') {
      return { error: { code: 'bad_args', message: 'path 必须是字符串' } }
    }
    return call('/dopame/api/library', args, callInfo, 'POST')
  })

  actions.handle('upload_epub', async (args, callInfo) => {
    if (typeof args.content_base64 !== 'string' || !args.content_base64) {
      return { error: { code: 'bad_args', message: 'content_base64 必须是非空字符串' } }
    }
    if (args.filename !== undefined && typeof args.filename !== 'string') {
      return { error: { code: 'bad_args', message: 'filename 必须是字符串' } }
    }
    return call('/dopame/api/upload', args, callInfo, 'POST')
  })

  actions.handle('edit_metadata', async (args, callInfo) => {
    const hasId = typeof args.id === 'number' || (typeof args.id === 'string' && args.id !== '')
    const hasTitle = typeof args.title === 'string' && args.title !== ''
    if (!hasId && !hasTitle) {
      return { error: { code: 'bad_args', message: '需要 id 或 title 来指定书' } }
    }
    return call('/dopame/api/metadata', args, callInfo, 'POST')
  })

  actions.handle('filter_by_author', async (args, callInfo) => {
    if (typeof args.author !== 'string' || !args.author) {
      return { error: { code: 'bad_args', message: 'author 必须是非空字符串' } }
    }
    const query = new URLSearchParams({ author: args.author })
    return call(`/dopame/api/books?${query.toString()}`, args, callInfo, 'GET')
  })

  actions.handle('read_book', async (args, callInfo) => {
    const id = typeof args.id === 'number' ? args.id : Number(args.id)
    if (!Number.isInteger(id) || id <= 0) {
      return { error: { code: 'bad_args', message: 'id 必须是书的编号' } }
    }
    return call(`/dopame/api/read/${id}`, args, callInfo, 'GET')
  })
}
