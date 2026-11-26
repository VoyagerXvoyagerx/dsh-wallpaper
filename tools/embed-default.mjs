// Build client.js from client.template.js, embedding assets/wallpaper.jpg as the
// fallback wallpaper data URL. Idempotent: always rebuilds from the template.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const packageDir = path.resolve(here, '..')
const templatePath = path.join(packageDir, 'client.template.js')
const imagePath = path.join(packageDir, 'assets', 'wallpaper.jpg')
const clientPath = path.join(packageDir, 'client.js')

const template = fs.readFileSync(templatePath, 'utf8')
const image = fs.readFileSync(imagePath)
const dataUrl = 'data:image/jpeg;base64,' + image.toString('base64')
const marker = "'__DEFAULT_WALLPAPER_DATA_URL__'"
if (!template.includes(marker)) {
  console.error('embed-default: DEFAULT_IMAGE marker not found in client.template.js')
  process.exit(1)
}
const next = template.replace(marker, "'" + dataUrl + "'")
fs.writeFileSync(clientPath, next)
console.log(
  'embed-default: built client.js (' + next.length + ' bytes) from template with ' +
    image.length + ' bytes of fallback JPEG',
)
