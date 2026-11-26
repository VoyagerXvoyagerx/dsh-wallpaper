/**
 * Host half of @local/dsh-wallpaper.
 *
 * Owns the wallpaper folder and serves it over the Web HTTP carrier:
 *
 *   GET  /dsh-wallpaper/manifest      -> { ok, directory, date, index, name, url, files[] }
 *   GET  /dsh-wallpaper/image/<name>  -> image bytes
 *   POST /dsh-wallpaper/directory     -> { directory } adopt a new folder
 *   POST /dsh-wallpaper/resolve       -> { path } explain a typed path
 *
 * The folder is persisted next to the plugin state in
 * `$DSH_HOME/wallpaper/folder.json`, so a change applies immediately and
 * survives a restart without touching the profile patch. `config.directory`
 * in the row stays as the initial value.
 *
 * Paths are normalised for the host OS: Windows accepts `C:\a\b`, `/c:/a/b`,
 * `%USERPROFILE%\pics`, forward slashes and UNC shares; macOS/Linux accept
 * `~`, `$HOME`, `file://` URLs and strip shell quoting pasted from Finder.
 *
 * IMPORTANT: the webserver forwards only GET and HEAD to a `resource` route.
 * The folder write therefore uses an exact `handler` route, which receives any
 * HTTP method. The listener is loopback-only; the handler additionally checks
 * Origin so a random website cannot rewrite the folder.
 */
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

const ROUTE = '/dsh-wallpaper'
const MANIFEST_PATH = ROUTE + '/manifest'
const IMAGE_PREFIX = ROUTE + '/image/'
const DIRECTORY_PATH = ROUTE + '/directory'
const RESOLVE_PATH = ROUTE + '/resolve'

/**
 * Folder used before the operator has chosen one: `~/Pictures/wallpapers`
 * (or `~/Pictures` on a fresh machine). The settings page always shows the
 * effective path and lets the operator switch it, so this is only a seed.
 */
function defaultDirectory() {
  return path.join(homedir(), 'Pictures', 'wallpapers')
}

/** Image extensions this plugin serves. */
const MEDIA_TYPES = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.avif', 'image/avif'],
])

const IS_WINDOWS = process.platform === 'win32'

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

// --------------------------------------------------------------------------
// Path normalisation (Windows + POSIX)
// --------------------------------------------------------------------------

/**
 * Turn operator input into an absolute path for this host.
 * @param raw - the text the operator typed or pasted.
 * @returns `{ path, error }`; `error` is a short machine code.
 */
function normalizeDirectory(raw) {
  if (typeof raw !== 'string') return { path: null, error: 'empty' }
  let text = raw.trim()
  if (text === '') return { path: null, error: 'empty' }
  // Quoting pasted from Explorer, Finder ("Copy as Pathname"), or PowerShell.
  text = text.replace(/^["'`]+|["'`]+$/g, '').trim()
  // Finder/PowerShell escape spaces as `\ `.
  text = text.replace(/\\\s/g, ' ')
  text = text.trim()
  if (text === '') return { path: null, error: 'empty' }
  // file:// URLs copied from a browser or Finder.
  if (/^file:\/\//i.test(text)) {
    try {
      text = decodeURIComponent(new URL(text).pathname)
    } catch (error) {
      return { path: null, error: 'bad-url' }
    }
    if (IS_WINDOWS && /^\/[A-Za-z]:/.test(text)) text = text.slice(1)
  }
  // `~`, `$HOME`, and on Windows `%VAR%`.
  if (text === '~' || text.startsWith('~/') || text.startsWith('~\\')) {
    text = homedir() + text.slice(1)
  } else if (text === '$HOME' || text.startsWith('$HOME/') || text.startsWith('$HOME\\')) {
    text = homedir() + text.slice(5)
  } else if (IS_WINDOWS) {
    text = text.replace(/%([^%]+)%/g, (whole, name) => (process.env[name] === undefined ? whole : process.env[name]))
  }
  if (IS_WINDOWS) {
    if (text === '/' || text === '\\') text = '\\'
    text = text.replace(/\//g, '\\')
    // `/c:/x` -> `C:\x`
    text = text.replace(/^\\([A-Za-z]):/, (whole, drive) => drive + ':')
    // Upper-case the drive letter so `c:` and `C:` compare equal.
    if (/^[A-Za-z]:/.test(text)) text = text[0].toUpperCase() + text.slice(1)
  }
  if (!path.isAbsolute(text)) return { path: null, error: 'not-absolute' }
  const normalized = path.normalize(text)
  // `C:\` normalizes to `C:\`; drop a trailing separator except at the root.
  const trimmed = normalized.length > 1 ? normalized.replace(/[\\/]+$/, '') : normalized
  return { path: trimmed === '' ? normalized : trimmed, error: null }
}

/** Image file names in a folder, in a stable natural order. */
async function listImages(directory) {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    return { ok: false, reason: 'unreadable', files: [] }
  }
  const files = entries
    .filter((entry) => entry.isFile() && MEDIA_TYPES.has(path.extname(entry.name).toLowerCase()))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
  if (files.length === 0) return { ok: false, reason: 'empty', files: [] }
  return { ok: true, reason: null, files }
}

/** Explain what a path is right now, without adopting it. */
async function inspectDirectory(raw) {
  const { path: normalized, error } = normalizeDirectory(raw)
  if (normalized === null) return { ok: false, error, directory: null, count: 0 }
  try {
    const info = await stat(normalized)
    if (!info.isDirectory()) return { ok: false, error: 'not-a-directory', directory: normalized, count: 0 }
  } catch (failure) {
    const code = failure && failure.code
    const reason = code === 'ENOENT' ? 'missing' : code === 'EACCES' || code === 'EPERM' ? 'denied' : 'unreadable'
    return { ok: false, error: reason, directory: normalized, count: 0 }
  }
  const listed = await listImages(normalized)
  return { ok: listed.ok, error: listed.reason, directory: normalized, count: listed.files.length }
}

/** `YYYY-MM-DD` in the machine's local time zone, so the photo changes at local midnight. */
function localDateKey(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return year + '-' + month + '-' + day
}

/** Stable day number for a local date, used to rotate deterministically. */
function dayOrdinal(dateKey) {
  const parts = dateKey.split('-').map(Number)
  return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / 86400000)
}

function pickIndex(dateKey, count) {
  if (count <= 0) return -1
  return ((dayOrdinal(dateKey) % count) + count) % count
}

/** The rotation answer for one local day, including every image the picker offers. */
async function describe(directory) {
  const date = localDateKey()
  const listed = await listImages(directory)
  if (!listed.ok) {
    return {
      ok: false,
      directory,
      date,
      count: 0,
      index: -1,
      name: null,
      url: null,
      files: [],
      reason: listed.reason,
      message: null,
    }
  }
  const index = pickIndex(date, listed.files.length)
  const name = listed.files[index]
  return {
    ok: true,
    directory,
    date,
    count: listed.files.length,
    index,
    name,
    url: IMAGE_PREFIX + encodeURIComponent(name) + '?d=' + date,
    files: listed.files.map((file) => ({
      name: file,
      url: IMAGE_PREFIX + encodeURIComponent(file) + '?d=' + date,
    })),
    reason: null,
    message: null,
  }
}

/** Serve one photo from the folder. */
async function serveImage(directory, rawPath) {
  const mark = rawPath.indexOf('?')
  const rawName = mark === -1 ? rawPath : rawPath.slice(0, mark)
  let name
  try {
    name = decodeURIComponent(rawName)
  } catch (error) {
    return jsonResponse({ ok: false, error: 'bad-name' }, 400)
  }
  if (name === '' || name !== path.basename(name) || name.includes('/') || name.includes('\\')) {
    return jsonResponse({ ok: false, error: 'bad-name' }, 400)
  }
  const mediaType = MEDIA_TYPES.get(path.extname(name).toLowerCase())
  if (mediaType === undefined) return jsonResponse({ ok: false, error: 'unsupported' }, 404)
  const root = path.resolve(directory)
  const target = path.resolve(root, name)
  if (target !== path.join(root, name)) return jsonResponse({ ok: false, error: 'bad-path' }, 403)
  let bytes
  try {
    bytes = await readFile(target)
  } catch (error) {
    return jsonResponse({ ok: false, error: 'missing', name }, 404)
  }
  return new Response(bytes, {
    status: 200,
    headers: {
      'content-type': mediaType,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

/** Read-only route (GET/HEAD): manifest and image bytes. */
function createResourceRoute(getDirectory) {
  return async (request) => {
    const url = new URL(request.url, 'http://localhost')
    if (url.pathname === MANIFEST_PATH) return jsonResponse(await describe(getDirectory()))
    if (url.pathname.startsWith(IMAGE_PREFIX)) {
      return serveImage(getDirectory(), url.pathname.slice(IMAGE_PREFIX.length) + (url.search || ''))
    }
    return jsonResponse({ ok: false, error: 'not-found' }, 404)
  }
}

/** Collect a request body, bounded so a stray upload cannot exhaust memory. */
function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > 16 * 1024) {
        const error = new Error('too-large')
        error.code = 'TOO_LARGE'
        reject(error)
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

/**
 * Raw node:http handler for the folder write. A `handler` route receives every
 * method (a `resource` route would answer 405 first), which is what a write
 * needs. The listener is loopback-only; the Origin check keeps any other web
 * page from calling it.
 */
function createWriteRoute(getDirectory, adoptDirectory) {
  return async (request, response) => {
    const send = (status, body) => {
      const text = JSON.stringify(body)
      response.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(text),
      })
      response.end(text)
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { allow: 'POST' })
      response.end()
      return
    }
    const origin = request.headers.origin
    const host = request.headers.host
    let sameOrigin = true
    if (typeof origin === 'string' && typeof host === 'string') {
      try {
        sameOrigin = new URL(origin).host === host
      } catch (error) {
        sameOrigin = false
      }
    }
    if (!sameOrigin) return send(403, { ok: false, error: 'forbidden' })

    const url = new URL(request.url ?? '/', 'http://localhost')
    const action = url.pathname === RESOLVE_PATH ? 'resolve' : 'adopt'
    let claimed
    try {
      claimed = JSON.parse(await readBody(request))
    } catch (error) {
      const tooLarge = error && error.code === 'TOO_LARGE'
      return send(tooLarge ? 413 : 400, { ok: false, error: tooLarge ? 'too-large' : 'bad-body' })
    }
    if (claimed === null || typeof claimed !== 'object') return send(400, { ok: false, error: 'bad-body' })
    const raw = typeof claimed.directory === 'string' ? claimed.directory : claimed.path
    const checked = await inspectDirectory(raw)
    if (action === 'resolve' || !checked.ok) return send(200, checked)
    try {
      await adoptDirectory(checked.directory)
    } catch (error) {
      return send(500, { ok: false, error: 'save-failed', directory: checked.directory, count: checked.count })
    }
    return send(200, {
      ok: true,
      error: null,
      directory: checked.directory,
      count: checked.count,
      manifest: await describe(getDirectory()),
    })
  }
}

// --------------------------------------------------------------------------
// Persistence
// --------------------------------------------------------------------------

/** File holding the chosen folder, under the DSH home. */
function stateFile() {
  const home = process.env.DSH_HOME !== undefined && process.env.DSH_HOME !== '' ? process.env.DSH_HOME : path.join(homedir(), '.dsh')
  return path.join(home, 'wallpaper', 'folder.json')
}

/** Initial folder: an explicit row config wins, then the saved state, then the default. */
async function initialDirectory(config) {
  const configured = config && typeof config.directory === 'string' ? config.directory : ''
  const fromConfig = normalizeDirectory(configured).path
  const builtIn = normalizeDirectory(defaultDirectory()).path
  // An explicit config that differs from the built-in default is a deliberate
  // choice and outranks the saved state; otherwise the saved state wins so the
  // operator's in-app change survives a restart.
  const configuredExplicitly = fromConfig !== null && fromConfig !== builtIn
  try {
    const saved = JSON.parse(await readFile(stateFile(), 'utf8'))
    const fromState = saved && typeof saved.directory === 'string' ? normalizeDirectory(saved.directory).path : null
    if (configuredExplicitly) return fromConfig
    return fromState === null ? (fromConfig ?? builtIn) : fromState
  } catch (error) {
    return fromConfig ?? builtIn
  }
}

/** Save the chosen folder for the next start. */
async function persistDirectory(directory) {
  const file = stateFile()
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify({ directory, savedAt: new Date().toISOString() }, null, 2) + '\n', 'utf8')
}

/** The HTTP carrier is a hard dependency: no server means no wallpaper route. */
export const inject = ['webServer']

/**
 * Register the wallpaper routes for one profile.
 * @param ctx - Host plugin context.
 * @param config - optional `{ directory }` row config used as the initial value.
 */
export function apply(ctx, config) {
  /** Live folder; replaced on adoption without restarting this row. */
  let directory = null

  /** Adopt a validated folder: apply immediately, then persist for the next start. */
  async function adoptDirectory(next) {
    directory = next
    await persistDirectory(next)
  }

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: ROUTE,
        resource: (request) => createResourceRoute(() => directory ?? defaultDirectory())(request),
      }),
    'desk-wallpaper: photo route',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: DIRECTORY_PATH,
        handler: (request, response) => createWriteRoute(() => directory ?? defaultDirectory(), adoptDirectory)(request, response),
      }),
    'desk-wallpaper: folder write route',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: RESOLVE_PATH,
        handler: (request, response) => createWriteRoute(() => directory ?? defaultDirectory(), adoptDirectory)(request, response),
      }),
    'desk-wallpaper: folder resolve route',
  )

  ctx.effect(() => {
    let disposed = false
    initialDirectory(config).then(
      (resolved) => {
        if (!disposed) directory = resolved
      },
      () => {
        if (!disposed) directory = defaultDirectory()
      },
    )
    return () => {
      disposed = true
    }
  }, 'desk-wallpaper: initial folder')
}
