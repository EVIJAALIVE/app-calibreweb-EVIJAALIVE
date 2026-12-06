// Exercise the packaged Calibre-Web the way the core checklist describes.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const python = path.join(root, 'runtime/python/bin/python3')
const dataDir = mkdtempSync(path.join(tmpdir(), 'cw-data-'))
const socketDir = mkdtempSync(path.join(tmpdir(), 'cw-sock-'))
const port = 18765
const base = `http://127.0.0.1:${port}`

if (!existsSync(python)) {
  console.error('bundled Python is missing. Run bun install first.')
  process.exit(1)
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', ...options })
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`))))
  })
}

await run(python, [
  '-c',
  `
import sys, zipfile
from pathlib import Path
dest, title, author, sentence = sys.argv[1:]
path = Path(dest)
path.parent.mkdir(parents=True, exist_ok=True)
chapter = f"""<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>{title}</title></head>
  <body><p>{sentence}</p></body>
</html>
"""
opf = f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>{title}</dc:title>
    <dc:creator>{author}</dc:creator>
    <dc:language>en</dc:language>
    <dc:identifier id="bookid">urn:uuid:{title}</dc:identifier>
  </metadata>
  <manifest>
    <item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>
"""
container = """<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
"""
with zipfile.ZipFile(path, "w") as archive:
    info = zipfile.ZipInfo("mimetype")
    info.compress_type = zipfile.ZIP_STORED
    archive.writestr(info, "application/epub+zip")
    archive.writestr("META-INF/container.xml", container)
    archive.writestr("content.opf", opf)
    archive.writestr("chapter.xhtml", chapter)
print(path)
`,
  path.join(dataDir, 'harbor.epub'),
  'Harbor Notes',
  'Original Author',
  'Dopame excerpt sentinel.',
])

await run(python, [
  '-c',
  `
import sys, zipfile
from pathlib import Path
dest, title, author, sentence = sys.argv[1:]
path = Path(dest)
chapter = f"""<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>{title}</title></head><body><p>{sentence}</p></body></html>
"""
opf = f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>{title}</dc:title>
    <dc:creator>{author}</dc:creator>
    <dc:language>en</dc:language>
    <dc:identifier id="bookid">urn:uuid:second-{title}</dc:identifier>
  </metadata>
  <manifest><item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="c1"/></spine>
</package>
"""
container = """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
"""
with zipfile.ZipFile(path, "w") as archive:
    info = zipfile.ZipInfo("mimetype")
    info.compress_type = zipfile.ZIP_STORED
    archive.writestr(info, "application/epub+zip")
    archive.writestr("META-INF/container.xml", container)
    archive.writestr("content.opf", opf)
    archive.writestr("chapter.xhtml", chapter)
`,
  path.join(dataDir, 'harbor-copy.epub'),
  'Harbor Notes Revised',
  'Other Writer',
  'Second copy sentence.',
])

const jar = new Map()

function storeCookies(response) {
  const list = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
  if (!list.length) {
    const single = response.headers.get('set-cookie')
    if (single) list.push(single)
  }
  for (const cookie of list) {
    const pair = cookie.split(';', 1)[0]
    const eq = pair.indexOf('=')
    if (eq > 0) jar.set(pair.slice(0, eq), pair.slice(eq + 1))
  }
}

function cookieHeader() {
  return [...jar].map(([key, value]) => `${key}=${value}`).join('; ')
}

async function request(urlPath, options = {}) {
  const headers = { ...(options.headers || {}) }
  const cookies = cookieHeader()
  if (cookies) headers.cookie = cookies
  const response = await fetch(base + urlPath, { redirect: 'manual', ...options, headers })
  storeCookies(response)
  const body = await response.text()
  return { status: response.status, headers: response.headers, body }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function csrf(html) {
  const match = html.match(/name="csrf_token" value="([^"]+)"/)
  assert(match, 'page has no csrf token')
  return match[1]
}

function attr(tag, name) {
  const match = tag.match(new RegExp(name + '="([^"]*)"'))
  return match ? match[1] : ''
}

function formPairs(html) {
  const pairs = []
  for (const match of html.matchAll(/<input\b[^>]*>/gi)) {
    const tag = match[0]
    const name = attr(tag, 'name')
    if (!name) continue
    const type = (attr(tag, 'type') || 'text').toLowerCase()
    if (type === 'submit' || type === 'button' || type === 'file') continue
    if ((type === 'checkbox' || type === 'radio') && !/\\bchecked\\b/i.test(tag)) continue
    pairs.push([name, attr(tag, 'value') || (type === 'checkbox' ? 'on' : '')])
  }
  for (const match of html.matchAll(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/gi)) {
    const name = attr(match[1], 'name')
    if (name) pairs.push([name, match[2]])
  }
  return pairs
}

function setPair(pairs, name, value) {
  let found = false
  for (const pair of pairs) {
    if (pair[0] === name) {
      pair[1] = value
      found = true
    }
  }
  if (!found) pairs.push([name, value])
}

async function waitReady(child) {
  const started = Date.now()
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk
    process.stderr.write(chunk)
  })
  child.stdout.on('data', (chunk) => process.stdout.write(chunk))
  while (Date.now() - started < 90000) {
    if (child.exitCode !== null) throw new Error(`server exited early\\n${stderr}`)
    try {
      const response = await fetch(base + '/dopame/ready')
      if (response.status === 200) return
    } catch {
      // still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  throw new Error('server did not become ready')
}

function startServer() {
  return spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      ACDE_APP_DATA: dataDir,
      ACDE_APP_SOCKETS: socketDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

async function stopServer(child) {
  if (child.exitCode !== null) return
  child.kill('SIGTERM')
  const exited = new Promise((resolve) => child.once('exit', resolve))
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
  await exited
  clearTimeout(timer)
}

const server = startServer()
let failed = false
try {
  await waitReady(server)

  const loginPage = await request('/login')
  assert(loginPage.status === 200, `login page ${loginPage.status}`)
  const login = await request('/login', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      csrf_token: csrf(loginPage.body),
      username: 'admin',
      password: 'admin123',
      remember_me: 'on',
      submit: 'Login',
    }),
  })
  assert(login.status === 302, `login did not redirect (${login.status}) ${login.body.slice(0, 200)}`)

  const home = await request('/')
  assert(home.status === 200, `home ${home.status}`)
  assert(home.body.includes('btn-upload'), 'upload control is missing')
  assert(home.body.includes('id="top_dopame"'), 'tools link is missing')

  const configPage = await request('/admin/dbconfig')
  assert(configPage.status === 200, `db config ${configPage.status}`)
  const library = path.join(dataDir, 'library')
  assert(configPage.body.includes(library), `library path is not shown:\\n${configPage.body.slice(0, 500)}`)
  const saved = await request('/admin/dbconfig', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrf_token: csrf(configPage.body), config_calibre_dir: library }),
  })
  assert(saved.status === 200, `save library ${saved.status}`)
  assert(saved.body.includes('Database Settings updated') || saved.body.includes('数据库设置已更新'), 'library save did not confirm')

  const epub = readFileSync(path.join(dataDir, 'harbor.epub'))
  const uploadBody = new FormData()
  uploadBody.set('csrf_token', csrf(home.body))
  uploadBody.set('btn-upload', new File([epub], 'harbor.epub', { type: 'application/epub+zip' }))
  const uploaded = await request('/upload', { method: 'POST', body: uploadBody })
  assert(uploaded.status === 200, `upload ${uploaded.status} ${uploaded.body.slice(0, 300)}`)
  const uploadedJson = JSON.parse(uploaded.body)
  const bookId = Number(String(uploadedJson.location).match(/(\d+)/)?.[1])
  assert(bookId > 0, `upload location ${uploaded.body}`)

  const detail = await request(`/book/${bookId}`)
  assert(detail.status === 200, `detail ${detail.status}`)
  assert(detail.body.includes('Dopame excerpt sentinel.'), 'excerpt is missing on the book page')
  assert(detail.body.includes('Original Author'), 'uploaded author is missing')
  assert(detail.body.includes('id="readbtn"'), 'read button is missing')

  const noted = await request(`/dopame/notes/${bookId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrf_token: csrf(detail.body), body: 'night reading' }),
  })
  assert(noted.status === 302, `note save ${noted.status}`)
  const notedPage = await request(`/book/${bookId}`)
  assert(notedPage.body.includes('night reading'), 'saved note is not on the book page')

  const editPage = await request(`/admin/book/${bookId}`)
  assert(editPage.status === 200, `edit page ${editPage.status}`)
  const pairs = formPairs(editPage.body)
  setPair(pairs, 'csrf_token', csrf(editPage.body))
  setPair(pairs, 'title', 'Harbor Notes Revised')
  setPair(pairs, 'authors', 'Dopame Tester')
  const edited = await request(`/admin/book/${bookId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(pairs),
  })
  const editedPage = edited.status === 302 ? await request(edited.headers.get('location')) : edited
  assert(editedPage.body.includes('Harbor Notes Revised'), `edited title missing (${edited.status})`)
  assert(editedPage.body.includes('Dopame Tester'), 'edited author missing')

  const authors = await request('/author')
  assert(authors.status === 200, `author list ${authors.status} ${authors.body.slice(0, 300)}`)
  assert(authors.body.includes('Dopame Tester'), 'author list does not include the edited author')
  const authorHref = authors.body.match(/href="([^"]*\/author\/[^"]+)"/)?.[1]
  assert(authorHref, 'author filter link is missing')
  const filtered = await request(authorHref.replace(/&amp;/g, '&'))
  assert(filtered.status === 200, `author page ${filtered.status} ${filtered.body.slice(0, 400)}`)
  assert(filtered.body.includes('Harbor Notes Revised'), 'author filter does not show the book')

  const reader = await request(`/read/${bookId}/epub`)
  assert(reader.status === 200, `reader ${reader.status}`)
  assert(reader.body.includes('Harbor Notes Revised') || reader.body.includes('book-title'), 'reader page has no title')
  const bookUrl = reader.body.match(/bookUrl:\s*"([^"]+)"/)?.[1]
  assert(bookUrl, 'reader has no book url')
  const file = await request(bookUrl)
  assert(file.status === 200, `epub fetch ${file.status}`)
  assert(file.body.startsWith('PK'), 'served book is not a zip/epub')

  const copy = readFileSync(path.join(dataDir, 'harbor-copy.epub'))
  const tools = await request('/dopame/tools')
  const secondBody = new FormData()
  secondBody.set('csrf_token', csrf(tools.body))
  secondBody.set('btn-upload', new File([copy], 'harbor-copy.epub', { type: 'application/epub+zip' }))
  const second = await request('/upload', { method: 'POST', body: secondBody })
  assert(second.status === 200, `second upload ${second.status} ${second.body.slice(0, 300)}`)

  const dupes = await request('/dopame/duplicates')
  assert(dupes.status === 200, `duplicates ${dupes.status}`)
  assert(dupes.body.includes('Harbor Notes Revised'), 'duplicate report missed the repeated title')
  assert(dupes.body.includes('id="duplicate-groups"'), 'duplicate list is missing')

  const catalog = await request('/dopame/catalog.md')
  assert(catalog.status === 200, `catalog ${catalog.status}`)
  assert(catalog.body.includes('## Dopame Tester'), 'catalog missed the edited author')
  assert(catalog.body.includes('Harbor Notes Revised'), 'catalog missed the title')
  assert(catalog.body.includes('## Other Writer'), 'catalog missed the second author')

  const apiLogin = await request('/dopame/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' }),
  })
  assert(apiLogin.status === 200, `api login ${apiLogin.status} ${apiLogin.body}`)
  const apiBooks = await request('/dopame/api/books?author=' + encodeURIComponent('Dopame Tester'))
  const books = JSON.parse(apiBooks.body)
  assert(apiBooks.status === 200 && books.books.some((book) => book.title === 'Harbor Notes Revised'), `api filter ${apiBooks.body}`)
  const apiRead = await request(`/dopame/api/read/${bookId}`)
  const reading = JSON.parse(apiRead.body)
  assert(apiRead.status === 200 && reading.excerpt.includes('Dopame excerpt sentinel.'), `api read ${apiRead.body}`)
  const apiLibrary = await request('/dopame/api/library', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: library }),
  })
  assert(apiLibrary.status === 200 && JSON.parse(apiLibrary.body).configured === true, `api library ${apiLibrary.body}`)
  const apiUpload = await request('/dopame/api/upload', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      filename: 'harbor-api.epub',
      content_base64: Buffer.from(epub).toString('base64'),
    }),
  })
  assert(apiUpload.status === 200 && JSON.parse(apiUpload.body).title === 'Harbor Notes', `api upload ${apiUpload.body}`)
  const apiEdit = await request('/dopame/api/metadata', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: bookId, authors: 'Dopame Tester' }),
  })
  assert(apiEdit.status === 200, `api metadata ${apiEdit.status} ${apiEdit.body}`)

  await stopServer(server)
  const again = startServer()
  try {
    await waitReady(again)
    jar.clear()
    const loginAgainPage = await request('/login')
    const loginAgain = await request('/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        csrf_token: csrf(loginAgainPage.body),
        username: 'admin',
        password: 'admin123',
        submit: 'Login',
      }),
    })
    assert(loginAgain.status === 302, `second login ${loginAgain.status}`)
    const kept = await request(`/book/${bookId}`)
    assert(kept.status === 200, `reopened book ${kept.status}`)
    assert(kept.body.includes('Harbor Notes Revised'), 'title was lost after restart')
    assert(kept.body.includes('night reading'), 'note was lost after restart')
    assert(kept.body.includes('Dopame Tester'), 'author was lost after restart')
  } finally {
    await stopServer(again)
  }

  const logPath = path.join(dataDir, 'calibre-web.log')
  if (existsSync(logPath)) {
    const logText = readFileSync(logPath, 'utf8')
    assert(!logText.includes('Traceback (most recent call last)'), `backend log has a traceback:\\n${logText.slice(-2000)}`)
  }
  console.log('verify-core: ok')
} catch (error) {
  failed = true
  console.error(error instanceof Error ? error.stack || error.message : error)
} finally {
  await stopServer(server)
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(socketDir, { recursive: true, force: true })
}
if (failed) process.exit(1)
