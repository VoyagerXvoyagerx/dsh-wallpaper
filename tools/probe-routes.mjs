// Drive the wallpaper HTTP routes the way the browser does.
//   GET  /dsh-wallpaper/manifest
//   POST /dsh-wallpaper/resolve   { path }
//   POST /dsh-wallpaper/directory { directory }
//
// Usage: node tools/probe-routes.mjs [port] [sampleDir]
//   port      the DSH web port (default 3080)
//   sampleDir an existing folder with images; defaults to ./assets
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const port = Number(process.argv[2] || 3080)
const host = '127.0.0.1'
const here = path.dirname(fileURLToPath(import.meta.url))
const repoAssets = path.resolve(here, '..', 'assets')
const sampleDir = process.argv[3] ? path.resolve(process.argv[3]) : repoAssets

function call(method, pathName, body, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body)
    const headers = Object.assign(
      { origin: 'http://' + host + ':' + port, host: host + ':' + port },
      payload === null ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
      extraHeaders,
    )
    const request = http.request({ host, port, path: pathName, method, headers }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try {
          json = JSON.parse(text)
        } catch (error) {
          json = null
        }
        resolve({ status: response.statusCode, text, json })
      })
    })
    request.on('error', reject)
    if (payload !== null) request.write(payload)
    request.end()
  })
}

function show(label, result) {
  console.log(label.padEnd(28), result.status, result.text.slice(0, 220))
}

const manifest = await call('GET', '/dsh-wallpaper/manifest')
show('manifest', manifest)
console.log('\ncurrent directory:', manifest.json && manifest.json.directory)

show('resolve sample folder', await call('POST', '/dsh-wallpaper/resolve', { path: sampleDir }))
show('resolve quoted+tilde', await call('POST', '/dsh-wallpaper/resolve', { path: '"~/Pictures"' }))
show('resolve missing', await call('POST', '/dsh-wallpaper/resolve', { path: path.join(os.tmpdir(), 'dsh-wallpaper-no-such-folder') }))
show('resolve relative', await call('POST', '/dsh-wallpaper/resolve', { path: 'relative/path' }))
show('resolve file', await call('POST', '/dsh-wallpaper/resolve', { path: path.join(repoAssets, 'wallpaper.jpg') }))
show('resolve empty dir', await call('POST', '/dsh-wallpaper/resolve', { path: path.dirname(repoAssets) }))
show('resolve cross-origin', await call('POST', '/dsh-wallpaper/resolve', { path: os.tmpdir() }, { origin: 'http://evil.example' }))

const current = manifest.json && manifest.json.directory
if (typeof current === 'string' && current !== '') {
  show('save current (no-op)', await call('POST', '/dsh-wallpaper/directory', { directory: current }))
}
