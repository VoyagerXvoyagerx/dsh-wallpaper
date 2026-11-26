// End-to-end: switch the folder, read it back, then restore the original.
//
// Usage: node tools/probe-switch.mjs [port] [sampleDir]
//   port      the DSH web port (default 3080)
//   sampleDir an existing folder with images; defaults to ./assets
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const port = Number(process.argv[2] || 3080)
const host = '127.0.0.1'
const here = path.dirname(fileURLToPath(import.meta.url))
const sampleDir = process.argv[3] ? path.resolve(process.argv[3]) : path.resolve(here, '..', 'assets')

function call(method, pathName, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body)
    const headers = { origin: 'http://' + host + ':' + port, host: host + ':' + port }
    if (payload !== null) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = Buffer.byteLength(payload)
    }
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
        resolve({ status: response.statusCode, json, text })
      })
    })
    request.on('error', reject)
    if (payload !== null) request.write(payload)
    request.end()
  })
}

const before = await call('GET', '/dsh-wallpaper/manifest')
const original = before.json && before.json.directory
console.log('original folder:', original, '| count:', before.json && before.json.count)

const switched = await call('POST', '/dsh-wallpaper/directory', { directory: sampleDir })
console.log('switch ->', switched.status, 'ok=' + (switched.json && switched.json.ok), 'dir=' + (switched.json && switched.json.directory), 'count=' + (switched.json && switched.json.count))

const after = await call('GET', '/dsh-wallpaper/manifest')
console.log('manifest now ->', after.json && after.json.directory, '| count:', after.json && after.json.count)

if (typeof original === 'string' && original !== '') {
  const restored = await call('POST', '/dsh-wallpaper/directory', { directory: original })
  console.log('restore ->', restored.status, 'dir=' + (restored.json && restored.json.directory), 'count=' + (restored.json && restored.json.count))
  const final = await call('GET', '/dsh-wallpaper/manifest')
  console.log('manifest final ->', final.json && final.json.directory, '| count:', final.json && final.json.count)
}
