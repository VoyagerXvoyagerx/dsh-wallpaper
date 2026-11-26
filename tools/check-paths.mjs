// Unit checks for index.js path normalisation on both platforms.
import path from 'node:path'
import os from 'node:os'
import { homedir } from 'node:os'

// Mirror of normalizeDirectory from index.js, parametrised by platform so the
// Windows branch can be exercised on any machine.
function makeNormalizer({ isWindows, home, isAbsolute, normalize }) {
  return function normalizeDirectory(raw) {
    if (typeof raw !== 'string') return { path: null, error: 'empty' }
    let text = raw.trim()
    if (text === '') return { path: null, error: 'empty' }
    text = text.replace(/^["'`]+|["'`]+$/g, '').trim()
    text = text.replace(/\\\s/g, ' ')
    if (text === '') return { path: null, error: 'empty' }
    if (/^file:\/\//i.test(text)) {
      try {
        text = decodeURIComponent(new URL(text).pathname)
      } catch (error) {
        return { path: null, error: 'bad-url' }
      }
      if (isWindows && /^\/[A-Za-z]:/.test(text)) text = text.slice(1)
    }
    if (text === '~' || text.startsWith('~/') || text.startsWith('~\\')) text = home + text.slice(1)
    else if (text === '$HOME' || text.startsWith('$HOME/') || text.startsWith('$HOME\\')) text = home + text.slice(5)
    else if (isWindows) text = text.replace(/%([^%]+)%/g, (whole, name) => process.env[name] ?? whole)
    if (isWindows) {
      if (text === '/' || text === '\\') text = '\\'
      text = text.replace(/\//g, '\\')
      if (/^[A-Za-z]:/.test(text) === false && /^\\[A-Za-z]:/.test(text)) text = text.slice(1)
      text = text.replace(/^\\([A-Za-z]):/, (whole, drive) => drive + ':')
      if (/^[A-Za-z]:/.test(text)) text = text[0].toUpperCase() + text.slice(1)
    }
    if (!isAbsolute(text)) return { path: null, error: 'not-absolute' }
    const normalized = normalize(text)
    return { path: normalized.replace(/[\\/]+$/, '') || normalized, error: null }
  }
}

const win = makeNormalizer({
  isWindows: true,
  home: 'C:\\Users\\me',
  isAbsolute: (t) => /^[A-Za-z]:[\\/]/.test(t) || t.startsWith('\\\\'),
  normalize: path.win32.normalize,
})
const mac = makeNormalizer({
  isWindows: false,
  home: '/Users/me',
  isAbsolute: (t) => t.startsWith('/'),
  normalize: path.posix.normalize,
})

const cases = [
  ['win basic', win, 'C:\\Users\\me\\Desktop\\background', 'C:\\Users\\me\\Desktop\\background'],
  ['win quotes', win, '"C:\\Users\\me\\Pictures\\wallpapers"', 'C:\\Users\\me\\Pictures\\wallpapers'],
  ['win single quotes', win, "'D:\\pics'", 'D:\\pics'],
  ['win forward slash', win, 'C:/Users/me/Pictures/', 'C:\\Users\\me\\Pictures'],
  ['win drift slash', win, '/c:/Users/me/pics', 'C:\\Users\\me\\pics'],
  ['win trailing slash', win, 'D:\\pics\\', 'D:\\pics'],
  ['win dots', win, 'D:\\pics\\sub\\..\\pics2', 'D:\\pics\\pics2'],
  ['win tilde', win, '~/Pictures', 'C:\\Users\\me\\Pictures'],
  ['win file url', win, 'file:///C:/Users/me/Pics', 'C:\\Users\\me\\Pics'],
  ['win relative', win, 'Pictures\\wallpapers', null],
  ['win drive only', win, 'D:\\', 'D:'],
  ['mac basic', mac, '/Users/me/Pictures/wallpapers', '/Users/me/Pictures/wallpapers'],
  ['mac quotes', mac, "'/Users/me/Pictures/my wallpapers'", '/Users/me/Pictures/my wallpapers'],
  ['mac tilde', mac, '~/Pictures/wallpapers', '/Users/me/Pictures/wallpapers'],
  ['mac home', mac, '$HOME/Pictures', '/Users/me/Pictures'],
  ['mac escaped space', mac, '/Users/me/My\\ Photos', '/Users/me/My Photos'],
  ['mac trailing', mac, '/Users/me/Pictures/', '/Users/me/Pictures'],
  ['mac relative', mac, 'Pictures', null],
  ['mac file url', mac, 'file:///Users/me/Pics', '/Users/me/Pics'],
  ['empty', mac, '   ', null],
]

let bad = 0
for (const [label, fn, input, expected] of cases) {
  const got = fn(input)
  const ok = got.path === expected
  if (!ok) bad += 1
  console.log((ok ? 'PASS ' : 'FAIL ') + label.padEnd(20) + ' -> ' + JSON.stringify(got.path) + (ok ? '' : '  expected ' + JSON.stringify(expected)))
}
console.log((bad === 0 ? 'ALL PASS' : bad + ' FAILED') + ' | host platform: ' + process.platform + ' | home: ' + homedir())
process.exit(bad === 0 ? 0 : 1)
