/**
 * Client half of @local/dsh-wallpaper (source template).
 *
 * The wallpaper is a photo painted on `body` behind the whole Web UI, combined
 * with a theme-token override that makes the base surfaces translucent so the
 * photo shows through the chat column and the sidebar.
 *
 * Photo source: by default the Host serves one image per local day from the
 * configured folder (`GET /dsh-wallpaper/manifest` + `/image/<name>`); the
 * settings page can override it with a photo picked from this browser or a
 * remote image URL. Settings persist per browser in localStorage.
 *
 * `tools/embed-default.mjs` writes client.js from this template, replacing the
 * DEFAULT_IMAGE marker with the embedded fallback artwork.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-wallpaper',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PACKAGE_ID = '@local/dsh-wallpaper'
    const NS = 'desk-wallpaper'
    const SECTION_ID = 'wallpaper'
    const ROUTE = '/dsh-wallpaper'
    const MANIFEST_URL = ROUTE + '/manifest'
    const DIRECTORY_URL = ROUTE + '/directory'
    const STORAGE_KEY = 'dsh-wallpaper/settings/v2'
    const CSS_TAG_BASE = PACKAGE_ID + '/base.css'
    const CSS_TAG_IMAGE = PACKAGE_ID + '/image.css'

    /** Original dawn-lake fallback artwork, embedded as a data URL. */
    const DEFAULT_IMAGE = '__DEFAULT_WALLPAPER_DATA_URL__'

    const MIN_OPACITY = 15
    const MAX_OPACITY = 98
    const SIDEBAR_DELTA = 6
    const MAX_IMAGE_SIDE = 1920
    const DEFAULT_OPACITY = 50
    /**
     * Per-photo opacity overrides keyed by file name, e.g. the cloud shot needs
     * a much lower surface opacity than the others. Only the manual slider
     * writes these; a photo without an entry uses the shared default.
     */
    const MAX_OPACITY_OVERRIDES = 64

    /**
     * Crop anchor per aspect orientation, applied while the photo loads.
     * The background is painted with `cover`, which crops one axis:
     *   - landscape photos are cropped left/right -> keep the horizontal centre;
     *   - portrait photos are cropped top/bottom -> keep the BOTTOM part, as the
     *     user asked for the tall beach shot.
     * Keyed by aspect class so both the saved setting and the DOM lookup agree.
     */
    const ANCHOR_LANDSCAPE = 'center'
    const ANCHOR_PORTRAIT = '50% 100%'
    const ASPECT_ANCHORS = { portrait: ANCHOR_PORTRAIT, landscape: ANCHOR_LANDSCAPE }

    // ------------------------------------------------------------------ state

    const DEFAULT_SETTINGS = Object.freeze({
      enabled: true,
      source: 'folder',
      image: null,
      opacity: DEFAULT_OPACITY,
      opacityByPhoto: {},
    })

    function clamp(value, min, max) {
      return Math.min(max, Math.max(min, value))
    }

    /** A photo chosen in this browser or a remote URL; both are inline CSS sources. */
    function isCustomImage(src) {
      return typeof src === 'string' && /^(data:image\/|https?:\/\/)/i.test(src)
    }

    /** A URL served by this plugin's Host route, chosen by the daily rotation. */
    function isServedImage(src) {
      return typeof src === 'string' && src.startsWith(ROUTE + '/image/')
    }

    /** Keep only well-formed per-photo opacity entries. */
    function readOpacityOverrides(raw) {
      const out = {}
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
      let kept = 0
      for (const [name, value] of Object.entries(raw)) {
        if (kept >= MAX_OPACITY_OVERRIDES) break
        if (typeof name !== 'string' || name === '') continue
        if (typeof value !== 'number' || !Number.isFinite(value)) continue
        out[name] = clamp(Math.round(value), MIN_OPACITY, MAX_OPACITY)
        kept += 1
      }
      return out
    }

    function readStored() {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object') return null
        const next = {}
        if (typeof parsed.enabled === 'boolean') next.enabled = parsed.enabled
        if (typeof parsed.opacity === 'number' && Number.isFinite(parsed.opacity)) {
          next.opacity = clamp(Math.round(parsed.opacity), MIN_OPACITY, MAX_OPACITY)
        }
        if (parsed.source === 'folder' || parsed.source === 'custom') next.source = parsed.source
        if (parsed.source === 'custom' && isCustomImage(parsed.image)) next.image = parsed.image
        next.opacityByPhoto = readOpacityOverrides(parsed.opacityByPhoto)
        return next
      } catch (error) {
        return null
      }
    }

    let state = Object.assign({}, DEFAULT_SETTINGS, readStored() || {})

    /**
     * Fold one Host manifest answer into the rotation state.
     * @param data - the `/manifest` body (or the `manifest` field of a save answer).
     * @param requestedPick - a file name to pin, or null/undefined for the daily photo.
     */
    function applyManifest(data, requestedPick) {
      const files = Array.isArray(data && data.files) ? data.files.filter(isPickableFile) : []
      if (data && data.ok === true && typeof data.url === 'string' && data.url !== '' && files.length > 0) {
        const count = files.length
        const index = typeof data.index === 'number' && data.index >= 0 && data.index < count ? data.index : 0
        const today = typeof data.name === 'string' && data.name !== '' ? data.name : files[index].name
        const pinned = typeof requestedPick === 'string' ? files.find((file) => file.name === requestedPick) : undefined
        const manual = pinned !== undefined && pinned.name !== today ? { name: pinned.name, url: pinned.url } : null
        rotation = {
          status: 'ready',
          date: typeof data.date === 'string' ? data.date : localDateKey(),
          url: typeof data.url === 'string' ? data.url : '',
          name: today,
          count,
          directory: typeof data.directory === 'string' ? data.directory : '',
          index,
          files,
          pickName: manual === null ? null : manual.name,
          manual,
          reason: null,
        }
        return
      }
      rotation = {
        status: 'empty',
        date: data && typeof data.date === 'string' ? data.date : localDateKey(),
        url: null,
        name: null,
        count: 0,
        directory: data && typeof data.directory === 'string' ? data.directory : '',
        index: -1,
        files: [],
        pickName: null,
        manual: null,
        reason: data && typeof data.reason === 'string' ? data.reason : 'empty',
      }
    }

    /** Latest answer from the Host rotation route. Kept outside React state. */
    let rotation = {
      status: 'loading',
      date: null,
      url: null,
      name: null,
      count: 0,
      directory: '',
      index: -1,
      files: [],
      /** File name the user pinned manually, or null while following the day. */
      pickName: null,
      manual: null,
      reason: null,
    }

    /**
     * Aspect ratio in CSS terms (width / height) of every displayed photo,
     * measured once at load. Values <= 1 mean portrait. Missing entries fall
     * back to the landscape anchor, so an unmeasured photo is never mis-anchored.
     */
    const aspectRatios = new Map()

    const listeners = new Set()

    function getState() {
      return state
    }

    function getRotation() {
      return rotation
    }

    function subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }

    function notify() {
      for (const listener of Array.from(listeners)) {
        try {
          listener()
        } catch (error) {
          /* a broken subscriber must not break the store */
        }
      }
    }

    function persist() {
      try {
        window.localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            enabled: state.enabled,
            source: state.source,
            image: state.source === 'custom' && isCustomImage(state.image) ? state.image : null,
            opacity: state.opacity,
            opacityByPhoto: state.opacityByPhoto,
          }),
        )
        return true
      } catch (error) {
        return false
      }
    }

    /** Merge a settings patch, persist it, and repaint. Returns false on a storage rejection. */
    function patchSettings(patch) {
      state = Object.assign({}, state, patch)
      const saved = persist()
      notify()
      return saved
    }

    /** The image the page should paint right now. */
    function currentImageUrl() {
      if (state.source === 'custom' && isCustomImage(state.image)) return state.image
      if (rotation.status === 'ready') {
        if (rotation.manual !== null && isServedImage(rotation.manual.url)) return rotation.manual.url
        if (isServedImage(rotation.url)) return rotation.url
      }
      return DEFAULT_IMAGE
    }

    /** File name of the photo currently painted, or null for custom/served fallbacks. */
    function currentPhotoName() {
      if (state.source !== 'folder' || rotation.status !== 'ready') return null
      if (rotation.manual !== null) return rotation.manual.name
      return rotation.name || null
    }

    /** Surface opacity for the photo painted now: its own override, else the shared value. */
    function effectiveOpacity(name = currentPhotoName()) {
      if (typeof name === 'string' && Object.prototype.hasOwnProperty.call(state.opacityByPhoto, name)) {
        return state.opacityByPhoto[name]
      }
      return state.opacity
    }

    /** One entry of the Host picker list; anything malformed is skipped. */
    function isPickableFile(file) {
      return (
        file !== null &&
        typeof file === 'object' &&
        typeof file.name === 'string' &&
        typeof file.url === 'string' &&
        isServedImage(file.url)
      )
    }

    function localDateKey(date = new Date()) {
      const year = date.getFullYear()
      const month = String(date.getMonth() + 1).padStart(2, '0')
      const day = String(date.getDate()).padStart(2, '0')
      return year + '-' + month + '-' + day
    }

    // ------------------------------------------------------------------ style

    const BASE_CSS = [
      '/* dsh-wallpaper: photo behind the app + settings page controls */',
      ':root { --dsh-wallpaper-veil: rgba(255, 255, 255, 0.06); }',
      'body[data-ds-dark-theme] { --dsh-wallpaper-veil: rgba(0, 0, 0, 0.26); }',
      'body {',
      '  background-size: cover !important;',
      '  background-position: center center !important;',
      '  background-repeat: no-repeat !important;',
      '}',
      '.dsh-wallpaper-root { display: flex; flex-direction: column; padding-top: 4px; }',
      '.dsh-wallpaper-hint {',
      '  color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; padding: 4px 0 8px;',
      '}',
      '.dsh-wallpaper-row {',
      '  display: flex; align-items: center; justify-content: space-between; gap: 20px;',
      '  padding: 16px 0; border-bottom: .5px solid var(--dsw-alias-border-l2);',
      '}',
      '.dsh-wallpaper-row:last-of-type { border-bottom: none; }',
      '.dsh-wallpaper-row--stack { flex-direction: column; align-items: stretch; gap: 12px; }',
      '.dsh-wallpaper-picker { display: flex; flex-direction: column; gap: 10px; min-width: 0; }',
      '.dsh-wallpaper-strip { display: flex; gap: 8px; overflow-x: auto; padding: 2px 0 6px; min-width: 0; }',
      '.dsh-wallpaper-thumb {',
      '  position: relative; flex: none; width: 72px; height: 44px; padding: 0; cursor: pointer;',
      '  border-radius: var(--dsw-radius-md, 8px); border: 2px solid transparent;',
      '  background-color: var(--dsw-alias-bg-layer-2); background-size: cover; background-position: center;',
      '  box-shadow: 0 0 0 .5px var(--dsw-alias-border-l2) inset;',
      '}',
      '.dsh-wallpaper-thumb--active { border-color: var(--dsw-alias-brand-primary); }',
      '.dsh-wallpaper-thumb:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }',
      '.dsh-wallpaper-today {',
      '  position: absolute; left: 3px; bottom: 3px; padding: 0 4px; border-radius: 4px;',
      '  font-size: 9px; line-height: 13px; color: var(--dsw-alias-brand-primary);',
      '  background: var(--dsw-alias-bg-layer-1);',
      '}',
      '.dsh-wallpaper-pickerActions { display: flex; gap: 10px; flex-wrap: wrap; }',
      '.dsh-wallpaper-picker--disabled { opacity: .5; }',
      '.dsh-wallpaper-button:disabled { cursor: default; opacity: .6; }',
      '.dsh-wallpaper-button:disabled:hover { background: transparent; }',
      '.dsh-wallpaper-text { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1 1 auto; }',
      '.dsh-wallpaper-title { color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 22px; }',
      '.dsh-wallpaper-desc {',
      '  color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px;',
      '  overflow-wrap: anywhere;',
      '}',
      '.dsh-wallpaper-controls { display: flex; align-items: center; gap: 10px; flex: none; min-width: 0; }',
      '.dsh-wallpaper-preview {',
      '  flex: none; width: 104px; height: 59px; border-radius: var(--dsw-radius-md, 8px);',
      '  border: .5px solid var(--dsw-alias-border-l2);',
      '  background-color: var(--dsw-alias-bg-layer-2); background-size: cover; background-position: center;',
      '}',
      '.dsh-wallpaper-button {',
      '  font-family: inherit; font-size: 13px; line-height: 18px; white-space: nowrap;',
      '  color: var(--dsw-alias-label-primary); background: transparent;',
      '  border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 8px);',
      '  padding: 6px 12px; cursor: pointer;',
      '}',
      '.dsh-wallpaper-button:hover { background: var(--dsw-alias-interactive-bg-hover); }',
      '.dsh-wallpaper-button:focus-visible {',
      '  outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px;',
      '}',
      '.dsh-wallpaper-url { display: flex; align-items: center; gap: 10px; min-width: 0; }',
      '.dsh-wallpaper-input {',
      '  font-family: inherit; font-size: 13px; line-height: 18px; height: 32px; box-sizing: border-box;',
      '  width: 220px; min-width: 0; padding: 0 10px;',
      '  color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1);',
      '  border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 8px);',
      '}',
      '.dsh-wallpaper-input::placeholder { color: var(--dsw-alias-label-tertiary); }',
      '.dsh-wallpaper-input--path { width: 320px; font-family: var(--ds-font-family-code, ui-monospace, Consolas, monospace); font-size: 12px; }',
      '.dsh-wallpaper-switch {',
      '  position: relative; flex: none; width: 36px; height: 20px; padding: 0; border: none;',
      '  border-radius: 10px; corner-shape: round; cursor: pointer;',
      '  background: var(--dsw-alias-border-l2); transition: background-color .15s ease;',
      '}',
      '.dsh-wallpaper-switch[aria-checked="true"] { background: var(--dsw-alias-brand-primary); }',
      '.dsh-wallpaper-switch::after {',
      '  content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px;',
      '  border-radius: 50%; corner-shape: round; background: var(--dsw-alias-switch-thumb, #fff);',
      '  transition: transform .15s ease;',
      '}',
      '.dsh-wallpaper-switch[aria-checked="true"]::after { transform: translateX(16px); }',
      '.dsh-wallpaper-switch:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }',
      '.dsh-wallpaper-rangeWrap { display: flex; align-items: center; gap: 10px; flex: none; }',
      '.dsh-wallpaper-range { width: 168px; cursor: pointer; accent-color: var(--dsw-alias-brand-primary); }',
      '.dsh-wallpaper-value {',
      '  color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px;',
      '  min-width: 34px; text-align: right; font-variant-numeric: tabular-nums;',
      '}',
      '.dsh-wallpaper-error { color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 18px; padding-top: 8px; }',
      '.dsh-wallpaper-footer { display: flex; justify-content: flex-end; gap: 10px; padding: 8px 0 4px; }',
    ].join('\n')

    /**
     * The background position for one photo URL. Portrait photos keep the
     * bottom of the frame (the beach), landscape photos keep the centre.
     */
    function positionFor(url) {
      const ratio = aspectRatios.get(url)
      if (typeof ratio === 'number' && ratio <= 1) return ANCHOR_PORTRAIT
      return ANCHOR_LANDSCAPE
    }

    function imageCss(image) {
      const layers = ['linear-gradient(var(--dsh-wallpaper-veil), var(--dsh-wallpaper-veil))']
      const usable = isCustomImage(image) || isServedImage(image)
      if (usable) layers.push('url("' + image.replace(/["\\\n\r]/g, '') + '")')
      // Photographs are cropped by aspect: portrait shots keep their bottom edge.
      // The picker's preview card uses the same rule so it matches the result.
      const position = usable ? positionFor(image) : ANCHOR_LANDSCAPE
      return (
        '/* dsh-wallpaper: current photo layer */\n' +
        'body { background-image: ' + layers.join(', ') + ' !important;' +
        ' background-position: ' + position + ' !important; }\n' +
        '.dsh-wallpaper-preview { background-position: ' + position + '; }'
      )
    }

    /** Insert or refresh one tagged stylesheet owned by this package. */
    function ensureStyle(tagId, css) {
      if (typeof document === 'undefined') return
      let tag = document.querySelector('style[data-plugin-css="' + tagId + '"]')
      if (tag === null) {
        tag = document.createElement('style')
        tag.setAttribute('data-plugin', PACKAGE_ID)
        tag.setAttribute('data-plugin-css', tagId)
        document.head.appendChild(tag)
      }
      if (tag.textContent !== css) tag.textContent = css
    }

    // ------------------------------------------------------------- image input

    function readAsDataUrl(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error || new Error('read failed'))
        reader.readAsDataURL(file)
      })
    }

    function decodeImage(src) {
      return new Promise((resolve, reject) => {
        const image = new Image()
        image.onload = () => resolve(image)
        image.onerror = () => reject(new Error('decode failed'))
        image.src = src
      })
    }

    /** Read a picked file and shrink it to a JPEG data URL small enough for localStorage. */
    async function fileToWallpaper(file) {
      const raw = await readAsDataUrl(file)
      const image = await decodeImage(raw)
      const naturalWidth = image.naturalWidth || image.width
      const naturalHeight = image.naturalHeight || image.height
      if (!naturalWidth || !naturalHeight) throw new Error('empty image')
      const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(naturalWidth, naturalHeight))
      const width = Math.max(1, Math.round(naturalWidth * scale))
      const height = Math.max(1, Math.round(naturalHeight * scale))
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      if (context === null) throw new Error('no canvas')
      context.fillStyle = '#000'
      context.fillRect(0, 0, width, height)
      context.drawImage(image, 0, 0, width, height)
      return canvas.toDataURL('image/jpeg', 0.82)
    }

    // ------------------------------------------------------------------- i18n

    const EN = {
      nav: 'Wallpaper',
      hint: 'A photo sits behind the chat and sidebar; the theme keeps text and menus readable. The folder rotates one photo per local day.',
      'rotation.title': 'Daily rotation',
      'rotation.ready': '{directory} · {count} photos · today: {name}',
      'rotation.empty': '{directory} has no images yet (JPG / PNG / WebP).',
      'rotation.unreadable': 'Cannot read the folder {directory}.',
      'rotation.error': 'The wallpaper folder route did not answer.',
      'rotation.missing': 'The folder {directory} does not exist (renamed or unmounted?).',
      'rotation.denied': 'No permission to read {directory}.',
      'rotation.notDirectory': '{directory} is a file, not a folder.',
      'rotation.loading': 'Reading the wallpaper folder…',
      'rotation.paused': 'A custom photo overrides the daily rotation.',
      'rotation.refresh': 'Refresh',
      'rotation.enable': 'Use rotation',
      'dir.title': 'Wallpaper folder',
      'dir.desc': 'Paste a folder path or open the system folder chooser. The folder is saved in this DSH profile and applies to every browser.',
      'dir.apply': 'Use folder',
      'dir.applying': 'Checking…',
      'dir.browse': 'Open folder…',
      'dir.placeholder': 'D:\\Pictures\\wallpapers',
      'dir.hint': 'Accepts Windows (D:\\pics) and macOS (/Users/me/Pictures) paths, ~ and $HOME; pasted quotes are stripped.',
      'dir.error.missing': 'That folder does not exist: {directory}',
      'dir.error.denied': 'No permission to read: {directory}',
      'dir.error.notDirectory': 'That is a file, not a folder: {directory}',
      'dir.error.empty': 'That folder has no images yet: {directory}',
      'dir.error.notAbsolute': 'Enter a full path, starting from the drive or /.',
      'dir.error.saveFailed': 'The folder is valid but could not be saved to this profile.',
      'dir.error.forbidden': 'The request was rejected by the Host.',
      'dir.error.generic': 'That folder was not accepted.',
      'picker.title': 'Current wallpaper',
      'picker.desc': 'Click a photo to switch now. Your pick stays until you switch back to the daily rotation.',
      'picker.manual': 'Manual: {name}. The daily rotation resumes with “Use daily rotation”.',
      'picker.auto': 'Following the daily rotation.',
      'picker.today': 'Today’s photo',
      'picker.prev': 'Previous',
      'picker.next': 'Next',
      'picker.resume': 'Use daily rotation',
      'picker.empty': 'No photos in the wallpaper folder yet.',
      'custom.title': 'Custom photo',
      'custom.desc': 'Pick one photo to override the rotation. It is stored in this browser only.',
      'custom.choose': 'Choose photo',
      'custom.clear': 'Back to rotation',
      'custom.preview': 'Current wallpaper',
      'picker.paused': 'A custom photo is active, so folder photos are not selectable right now.',
      'picker.crop': 'Landscape photos keep their centre; portrait photos keep the bottom (the beach).',
      'url.title': 'Image link',
      'url.desc': 'Or paste a direct http(s) link to an image (also overrides the rotation).',
      'url.apply': 'Apply',
      'url.placeholder': 'https://example.com/scenery.jpg',
      'toggle.title': 'Show wallpaper',
      'toggle.desc': 'Off returns the interface to the plain theme.',
      'opacity.title': 'Surface opacity',
      'opacity.desc': 'How much of the interface covers the photo. Lower means a more transparent chat background.',
      'opacity.descPhoto': 'Applies to {name} only — each photo remembers its own value.',
      'opacity.resetPhoto': 'Use default',
      'opacity.value': '{value}%',
      reset: 'Restore defaults',
      'errors.decode': 'That file could not be read as an image.',
      'errors.url': 'Enter an http(s) or data:image link.',
      'errors.storage': 'This browser could not save that photo (storage is full). A smaller image may work.',
    }

    const ZH = {
      nav: '壁纸',
      hint: '照片铺在聊天区和侧栏背后，文字与菜单仍由主题控制；文件夹里的图片每天轮换一张。',
      'rotation.title': '每日轮播',
      'rotation.ready': '{directory} · 共 {count} 张 · 今天：{name}',
      'rotation.empty': '{directory} 里还没有图片（JPG / PNG / WebP）。',
      'rotation.unreadable': '读取不了文件夹 {directory}。',
      'rotation.error': '壁纸文件夹路由没有响应。',
      'rotation.missing': '文件夹 {directory} 不存在（被改名或磁盘未挂载？）。',
      'rotation.denied': '没有权限读取 {directory}。',
      'rotation.notDirectory': '{directory} 是文件而不是文件夹。',
      'rotation.loading': '正在读取壁纸文件夹…',
      'rotation.paused': '当前使用自定义照片，暂停了每日轮播。',
      'rotation.refresh': '重新读取',
      'rotation.enable': '使用轮播',
      'dir.title': '壁纸文件夹',
      'dir.desc': '粘贴目录路径，或点右侧打开系统文件夹选择器。路径保存在当前 DSH 配置里，所有浏览器共用。',
      'dir.apply': '使用此目录',
      'dir.applying': '检查中…',
      'dir.browse': '打开文件夹…',
      'dir.placeholder': 'D:\\图片\\壁纸',
      'dir.hint': '支持 Windows（D:\\图片）与 macOS（/Users/me/Pictures）路径，也认 ~ 和 $HOME；粘贴时带上的引号会自动去掉。',
      'dir.error.missing': '目录不存在：{directory}',
      'dir.error.denied': '没有权限读取：{directory}',
      'dir.error.notDirectory': '这是一个文件而不是文件夹：{directory}',
      'dir.error.empty': '这个目录里还没有图片：{directory}',
      'dir.error.notAbsolute': '请填完整路径（从盘符或 / 开始）。',
      'dir.error.saveFailed': '目录有效，但写入当前配置失败。',
      'dir.error.forbidden': '请求被 Host 拒绝。',
      'dir.error.generic': '这个目录没有被接受。',
      'picker.title': '当前背景',
      'picker.desc': '点一张图立即切换；手动选中的图会一直保留，直到你切回每日轮播。',
      'picker.manual': '手动选择：{name}。点「恢复每日轮播」后重新按天自动切换。',
      'picker.auto': '正在跟随每日轮播。',
      'picker.today': '今日图片',
      'picker.prev': '上一张',
      'picker.next': '下一张',
      'picker.resume': '恢复每日轮播',
      'picker.empty': '壁纸文件夹里还没有照片。',
      'custom.title': '自定义照片',
      'custom.desc': '选一张照片覆盖每日轮播，只保存在当前浏览器里。',
      'custom.choose': '选择照片',
      'custom.clear': '恢复轮播',
      'custom.preview': '当前壁纸',
      'picker.paused': '当前使用自定义照片，文件夹图片暂时不能切换。',
      'picker.crop': '横图保留中间，竖图保留下半部分（海滩）。',
      'url.title': '图片链接',
      'url.desc': '也可以直接粘贴图片的 http(s) 地址（同样会覆盖轮播）。',
      'url.apply': '应用',
      'url.placeholder': 'https://example.com/scenery.jpg',
      'toggle.title': '显示壁纸',
      'toggle.desc': '关闭后界面恢复为原本的主题外观。',
      'opacity.title': '界面不透明度',
      'opacity.desc': '界面盖住照片的程度；越低，聊天区背景越透。',
      'opacity.descPhoto': '只对「{name}」生效——每张图会记住自己的数值。',
      'opacity.resetPhoto': '恢复默认',
      'opacity.value': '{value}%',
      reset: '恢复默认设置',
      'errors.decode': '这个文件无法作为图片读取。',
      'errors.url': '请输入 http(s) 或 data:image 开头的图片地址。',
      'errors.storage': '浏览器没能保存这张照片（存储空间不足），换一张小一点的图试试。',
    }

    // -------------------------------------------------------------- components

    function useWallpaper() {
      const [snapshot, setSnapshot] = React.useState(() => ({ settings: getState(), rotation: getRotation() }))
      React.useEffect(
        () => subscribe(() => setSnapshot({ settings: getState(), rotation: getRotation() })),
        [],
      )
      return snapshot
    }

    /** Bound translator for the active locale; replaced with the real binding in apply(). */
    let translate = (key) => key

    function rotationDescription(t, settings, rotation) {
      if (settings.source === 'custom') return t('rotation.paused')
      if (rotation.status === 'ready') {
        return t('rotation.ready', { directory: rotation.directory, count: rotation.count, name: rotation.name })
      }
      if (rotation.status === 'empty') {
        switch (rotation.reason) {
          case 'unreadable':
            return t('rotation.unreadable', { directory: rotation.directory })
          case 'missing':
            return t('rotation.missing', { directory: rotation.directory })
          case 'denied':
            return t('rotation.denied', { directory: rotation.directory })
          case 'not-a-directory':
            return t('rotation.notDirectory', { directory: rotation.directory })
          default:
            return t('rotation.empty', { directory: rotation.directory })
        }
      }
      if (rotation.status === 'error') return t('rotation.error')
      return t('rotation.loading')
    }

    /** Short, local-language explanation for a folder rejection from the Host. */
    function directoryErrorText(t, code, directory) {
      switch (code) {
        case 'missing':
          return t('dir.error.missing', { directory: directory || '' })
        case 'denied':
          return t('dir.error.denied', { directory: directory || '' })
        case 'not-a-directory':
          return t('dir.error.notDirectory', { directory: directory || '' })
        case 'empty':
          return t('dir.error.empty', { directory: directory || '' })
        case 'not-absolute':
          return t('dir.error.notAbsolute')
        case 'save-failed':
          return t('dir.error.saveFailed')
        case 'forbidden':
          return t('dir.error.forbidden')
        default:
          return t('dir.error.generic', { directory: directory || '' })
      }
    }

    function WallpaperSection(props) {
      const t = props && typeof props.t === 'function' ? props.t : translate
      const snapshot = useWallpaper()
      const settings = snapshot.settings
      const rotation = snapshot.rotation
      const [error, setError] = React.useState('')
      const [url, setUrl] = React.useState('')
      const [directoryDraft, setDirectoryDraft] = React.useState('')
      const [directoryBusy, setDirectoryBusy] = React.useState(false)
      const [directoryError, setDirectoryError] = React.useState('')
      const fileRef = React.useRef(null)
      const refreshRotation = props && typeof props.refreshRotation === 'function' ? props.refreshRotation : () => {}
      const adoptDirectory = props && typeof props.adoptDirectory === 'function' ? props.adoptDirectory : null

      const commit = (patch) => {
        const saved = patchSettings(patch)
        setError(saved ? '' : t('errors.storage'))
      }

      // ---- wallpaper folder ---------------------------------------------
      /** Adopt a folder through the Host (it validates and persists it). */
      const applyDirectory = async (raw) => {
        if (adoptDirectory === null || directoryBusy) return
        setDirectoryError('')
        setDirectoryBusy(true)
        try {
          const result = await adoptDirectory(raw)
          if (result && result.ok) {
            setDirectoryDraft('')
            setDirectoryError('')
          } else {
            setDirectoryError(directoryErrorText(t, result && result.error, result && result.directory))
          }
        } catch (failure) {
          setDirectoryError(directoryErrorText(t, 'generic'))
        } finally {
          setDirectoryBusy(false)
        }
      }

      /** Open the OS folder chooser (native picker, or the in-app browser). */
      const browseDirectory = async () => {
        const pickDirectory = props && typeof props.pickDirectory === 'function' ? props.pickDirectory : null
        if (pickDirectory === null || directoryBusy) return
        setDirectoryError('')
        try {
          const picked = await pickDirectory()
          if (typeof picked === 'string' && picked !== '') applyDirectory(picked)
        } catch (failure) {
          setDirectoryError(directoryErrorText(t, 'generic'))
        }
      }

      const onPick = () => {
        if (fileRef.current !== null) fileRef.current.click()
      }

      const onFile = async (event) => {
        const file = event.target.files && event.target.files[0]
        event.target.value = ''
        if (!file) return
        setError('')
        try {
          commit({ source: 'custom', image: await fileToWallpaper(file) })
        } catch (failure) {
          setError(t('errors.decode'))
        }
      }

      const onApplyUrl = () => {
        const next = url.trim()
        if (!/^(https?:\/\/|data:image\/)/i.test(next)) {
          setError(t('errors.url'))
          return
        }
        setError('')
        commit({ source: 'custom', image: next })
      }

      const backToRotation = () => {
        setUrl('')
        setError('')
        commit({ source: 'folder', image: null })
        refreshRotation()
      }

      const reset = () => {
        setUrl('')
        setError('')
        commit({
          enabled: DEFAULT_SETTINGS.enabled,
          source: DEFAULT_SETTINGS.source,
          image: DEFAULT_SETTINGS.image,
          opacity: DEFAULT_SETTINGS.opacity,
          opacityByPhoto: {},
        })
        refreshRotation({ pick: null })
      }

      // ---- opacity for the photo on screen -------------------------------
      const photoName = currentPhotoName()
      const opacity = effectiveOpacity(photoName)
      /** The slider writes the override of the photo currently shown, not a global value. */
      const setOpacityForCurrentPhoto = (value) => {
        const next = clamp(Math.round(value), MIN_OPACITY, MAX_OPACITY)
        if (photoName === null) {
          commit({ opacity: next })
          return
        }
        commit({ opacityByPhoto: Object.assign({}, settings.opacityByPhoto, { [photoName]: next }) })
      }
      const clearOpacityFor = (name) => {
        const next = Object.assign({}, settings.opacityByPhoto)
        delete next[name]
        commit({ opacityByPhoto: next })
      }

      // ---- manual picker state -------------------------------------------
      // A pick is stored by FILE NAME, never by "steps from today": the today
      // baseline shifts at midnight and whenever the folder changes, and the
      // offset-based version then highlighted one photo while showing another.
      const files = Array.isArray(rotation.files) ? rotation.files : []
      const todayIndex = typeof rotation.index === 'number' ? rotation.index : -1
      const manualPick = rotation.manual && isServedImage(rotation.manual.url) ? rotation.manual : null
      const manualIndex = manualPick === null ? -1 : files.findIndex((file) => file.name === manualPick.name)
      const selectedIndex = manualIndex >= 0 ? manualIndex : todayIndex
      const canPick = settings.source === 'folder' && files.length > 0
      const pickFile = (name) => {
        if (!canPick) return
        setError('')
        refreshRotation({ pick: name === (rotation.name || '') ? null : name })
      }
      const stepBy = (delta) => {
        if (!canPick || delta === 0) {
          refreshRotation({ pick: null })
          return
        }
        const from = selectedIndex >= 0 ? selectedIndex : todayIndex
        if (from < 0) return
        const next = ((from + delta) % files.length + files.length) % files.length
        setError('')
        refreshRotation({ pick: next === todayIndex ? null : files[next].name })
      }

      const preview = currentImageUrl()
      const previewStyle = isCustomImage(preview) || isServedImage(preview)
        ? { backgroundImage: 'url("' + preview.replace(/["\\\n\r]/g, '') + '")' }
        : undefined

      return h(
        'div',
        { className: 'dsh-wallpaper-root' },
        h('div', { className: 'dsh-wallpaper-hint' }, t('hint')),

        h(
          'div',
          { className: 'dsh-wallpaper-row' },
          h(
            'div',
            { className: 'dsh-wallpaper-text' },
            h('div', { className: 'dsh-wallpaper-title' }, t('rotation.title')),
            h('div', { className: 'dsh-wallpaper-desc' }, rotationDescription(t, settings, rotation)),
          ),
          h(
            'div',
            { className: 'dsh-wallpaper-controls' },
            settings.source === 'custom'
              ? h('button', { type: 'button', className: 'dsh-wallpaper-button', onClick: backToRotation }, t('rotation.enable'))
              : null,
            h('button', { type: 'button', className: 'dsh-wallpaper-button', onClick: () => refreshRotation(), disabled: settings.source !== 'folder' ? true : undefined }, t('rotation.refresh')),
          ),
        ),

        adoptDirectory !== null
          ? h(
              'div',
              { className: 'dsh-wallpaper-row dsh-wallpaper-row--stack' },
              h(
                'div',
                { className: 'dsh-wallpaper-text' },
                h('div', { className: 'dsh-wallpaper-title' }, t('dir.title')),
                h('div', { className: 'dsh-wallpaper-desc' }, t('dir.desc')),
              ),
              h(
                'div',
                { className: 'dsh-wallpaper-url' },
                h('input', {
                  className: 'dsh-wallpaper-input dsh-wallpaper-input--path',
                  type: 'text',
                  spellCheck: false,
                  value: directoryDraft,
                  placeholder: rotation.directory || t('dir.placeholder'),
                  'aria-label': t('dir.title'),
                  onChange: (event) => {
                    setDirectoryDraft(event.target.value)
                    if (directoryError !== '') setDirectoryError('')
                  },
                  onKeyDown: (event) => {
                    if (event.key === 'Enter' && directoryDraft.trim() !== '') applyDirectory(directoryDraft)
                  },
                }),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-wallpaper-button',
                    disabled: directoryBusy || directoryDraft.trim() === '',
                    onClick: () => applyDirectory(directoryDraft),
                  },
                  directoryBusy ? t('dir.applying') : t('dir.apply'),
                ),
                h('button', { type: 'button', className: 'dsh-wallpaper-button', disabled: directoryBusy, onClick: browseDirectory }, t('dir.browse')),
              ),
              h('div', { className: 'dsh-wallpaper-desc' }, t('dir.hint')),
              directoryError === '' ? null : h('div', { className: 'dsh-wallpaper-error', role: 'alert' }, directoryError),
            )
          : null,

        h(
          'div',
          { className: 'dsh-wallpaper-row dsh-wallpaper-row--stack' },
          h(
            'div',
            { className: 'dsh-wallpaper-text' },
            h('div', { className: 'dsh-wallpaper-title' }, t('picker.title')),
            h(
              'div',
              { className: 'dsh-wallpaper-desc' },
              canPick
                ? manualPick !== null
                  ? t('picker.manual', { name: manualPick.name })
                  : t('picker.auto')
                : settings.source === 'custom'
                  ? t('picker.paused')
                  : t('picker.empty'),
            ),
            h('div', { className: 'dsh-wallpaper-desc' }, t('picker.crop')),
          ),
          files.length > 0
            ? h(
                'div',
                { className: 'dsh-wallpaper-picker' + (canPick ? '' : ' dsh-wallpaper-picker--disabled') },
                h(
                  'div',
                  { className: 'dsh-wallpaper-strip', role: 'group', 'aria-label': t('picker.title') },
                  files.map((file, index) =>
                    h(
                      'button',
                      {
                        key: file.name,
                        type: 'button',
                        className:
                          'dsh-wallpaper-thumb' + (index === selectedIndex ? ' dsh-wallpaper-thumb--active' : ''),
                        title: file.name,
                        'aria-label': file.name,
                        'aria-pressed': index === selectedIndex ? 'true' : 'false',
                        disabled: canPick ? undefined : true,
                        style: { backgroundImage: 'url("' + file.url.replace(/["\\\n\r]/g, '') + '")' },
                        onClick: () => pickFile(file.name),
                      },
                      index === todayIndex ? h('span', { className: 'dsh-wallpaper-today' }, t('picker.today')) : null,
                    ),
                  ),
                ),
                h(
                  'div',
                  { className: 'dsh-wallpaper-pickerActions' },
                  h('button', { type: 'button', className: 'dsh-wallpaper-button', disabled: !canPick, onClick: () => stepBy(-1) }, t('picker.prev')),
                  h('button', { type: 'button', className: 'dsh-wallpaper-button', disabled: !canPick, onClick: () => stepBy(1) }, t('picker.next')),
                  manualPick !== null
                    ? h('button', { type: 'button', className: 'dsh-wallpaper-button', disabled: !canPick, onClick: () => stepBy(0) }, t('picker.resume'))
                    : null,
                ),
              )
            : null,
        ),

        h(
          'div',
          { className: 'dsh-wallpaper-row' },
          h(
            'div',
            { className: 'dsh-wallpaper-text' },
            h('div', { className: 'dsh-wallpaper-title' }, t('custom.title')),
            h('div', { className: 'dsh-wallpaper-desc' }, t('custom.desc')),
          ),
          h(
            'div',
            { className: 'dsh-wallpaper-controls' },
            h('div', {
              className: 'dsh-wallpaper-preview',
              role: 'img',
              'aria-label': t('custom.preview'),
              style: previewStyle,
            }),
            h('button', { type: 'button', className: 'dsh-wallpaper-button', onClick: onPick }, t('custom.choose')),
            settings.source === 'custom'
              ? h('button', { type: 'button', className: 'dsh-wallpaper-button', onClick: backToRotation }, t('custom.clear'))
              : null,
            h('input', {
              ref: fileRef,
              type: 'file',
              accept: 'image/*',
              style: { display: 'none' },
              onChange: onFile,
            }),
          ),
        ),

        h(
          'div',
          { className: 'dsh-wallpaper-row' },
          h(
            'div',
            { className: 'dsh-wallpaper-text' },
            h('div', { className: 'dsh-wallpaper-title' }, t('url.title')),
            h('div', { className: 'dsh-wallpaper-desc' }, t('url.desc')),
          ),
          h(
            'div',
            { className: 'dsh-wallpaper-url' },
            h('input', {
              className: 'dsh-wallpaper-input',
              type: 'text',
              spellCheck: false,
              value: url,
              placeholder: t('url.placeholder'),
              'aria-label': t('url.title'),
              onChange: (event) => setUrl(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') onApplyUrl()
              },
            }),
            h('button', { type: 'button', className: 'dsh-wallpaper-button', onClick: onApplyUrl }, t('url.apply')),
          ),
        ),

        h(
          'div',
          { className: 'dsh-wallpaper-row' },
          h(
            'div',
            { className: 'dsh-wallpaper-text' },
            h('div', { className: 'dsh-wallpaper-title' }, t('toggle.title')),
            h('div', { className: 'dsh-wallpaper-desc' }, t('toggle.desc')),
          ),
          h('button', {
            type: 'button',
            role: 'switch',
            className: 'dsh-wallpaper-switch',
            'aria-checked': settings.enabled ? 'true' : 'false',
            'aria-label': t('toggle.title'),
            onClick: () => commit({ enabled: !settings.enabled }),
          }),
        ),

        h(
          'div',
          { className: 'dsh-wallpaper-row' },
          h(
            'div',
            { className: 'dsh-wallpaper-text' },
            h('div', { className: 'dsh-wallpaper-title' }, t('opacity.title')),
            h(
              'div',
              { className: 'dsh-wallpaper-desc' },
              photoName !== null
                ? t('opacity.descPhoto', { name: photoName })
                : t('opacity.desc'),
            ),
          ),
          h(
            'div',
            { className: 'dsh-wallpaper-rangeWrap' },
            h('input', {
              className: 'dsh-wallpaper-range',
              type: 'range',
              min: MIN_OPACITY,
              max: MAX_OPACITY,
              step: 1,
              value: opacity,
              'aria-label': t('opacity.title'),
              onChange: (event) => setOpacityForCurrentPhoto(Number(event.target.value)),
            }),
            h('span', { className: 'dsh-wallpaper-value' }, t('opacity.value', { value: opacity })),
            photoName !== null && Object.prototype.hasOwnProperty.call(settings.opacityByPhoto, photoName)
              ? h('button', { type: 'button', className: 'dsh-wallpaper-button', onClick: () => clearOpacityFor(photoName) }, t('opacity.resetPhoto'))
              : null,
          ),
        ),

        error === '' ? null : h('div', { className: 'dsh-wallpaper-error', role: 'alert' }, error),

        h(
          'div',
          { className: 'dsh-wallpaper-footer' },
          h('button', { type: 'button', className: 'dsh-wallpaper-button', onClick: reset }, t('reset')),
        ),
      )
    }

    function SectionIcon(props) {
      const size = props && typeof props.size === 'number' ? props.size : 16
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        h('circle', { cx: 11.2, cy: 4.6, r: 1.7, fill: 'currentColor' }),
        h('path', { d: 'M1.4 12.6 L5.1 7.2 L7.6 10.4 L9.8 7.5 L14.6 12.6 Z', fill: 'currentColor' }),
      )
    }

    // --------------------------------------------------------------- rendering

    function alphaColor(color, percent) {
      return 'color-mix(in srgb, ' + color + ' ' + percent + '%, transparent)'
    }

    /**
     * Built-in palette fallbacks (the token sheets define exactly these on body
     * and body[data-ds-dark-theme]). They are only used when the live palette
     * cannot be read, for example before the theme stylesheets are installed.
     */
    const FALLBACK_PALETTE = {
      light: { base: '#fff', sidebar: '#f9fafb' },
      dark: { base: '#151517', sidebar: '#1b1b1c' },
    }

    /**
     * Read both palettes from the live theme. The built-in themes key the dark
     * palette on body[data-ds-dark-theme], so a synchronous marker round-trip
     * exposes both computed palettes; no paint happens before it is restored.
     * Our own override layer must be absent while reading, or the read would
     * capture the previous override values instead of the theme palette.
     */
    function readPalette() {
      const palette = {
        light: { base: FALLBACK_PALETTE.light.base, sidebar: FALLBACK_PALETTE.light.sidebar },
        dark: { base: FALLBACK_PALETTE.dark.base, sidebar: FALLBACK_PALETTE.dark.sidebar },
      }
      if (typeof document === 'undefined' || document.body === null) return palette
      const body = document.body
      const hadDark = body.hasAttribute('data-ds-dark-theme')
      const previousDarkValue = body.getAttribute('data-ds-dark-theme')
      const read = () => {
        const computed = window.getComputedStyle(body)
        return {
          base: computed.getPropertyValue('--dsw-alias-bg-base').trim(),
          sidebar: computed.getPropertyValue('--dsw-specific-sidebar-fill').trim(),
        }
      }
      try {
        if (hadDark) body.removeAttribute('data-ds-dark-theme')
        const light = read()
        body.setAttribute('data-ds-dark-theme', '')
        const dark = read()
        if (light.base !== '') palette.light.base = light.base
        if (light.sidebar !== '') palette.light.sidebar = light.sidebar
        if (dark.base !== '') palette.dark.base = dark.base
        if (dark.sidebar !== '') palette.dark.sidebar = dark.sidebar
      } catch (error) {
        /* keep the built-in palette */
      } finally {
        if (hadDark) body.setAttribute('data-ds-dark-theme', previousDarkValue === null ? '' : previousDarkValue)
        else body.removeAttribute('data-ds-dark-theme')
      }
      return palette
    }

    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      translate = t
      let layerDisposer = null
      let paletteCache = null
      let refreshToken = 0
      /** Bumped per manifest load so stale probes never adopt. */
      let probeToken = 0
      const pendingProbes = new Set()

      function getTheme() {
        try {
          return ctx.get('theme')
        } catch (error) {
          return undefined
        }
      }

      /**
       * Measure one photo's aspect ratio in the browser and repaint once known.
       * Fi-ﬁred per manifest load; a failure leaves the landscape fallback in
       * place (the photo then keeps its centre).
       */
      function probeAspect(url) {
        if (typeof url !== 'string' || aspectRatios.has(url)) return
        if (typeof Image === 'undefined') return
        const token = probeToken
        const image = new Image()
        pendingProbes.add(image)
        const finish = () => {
          pendingProbes.delete(image)
          if (token !== probeToken) return
          syncVisual()
        }
        image.onload = () => {
          const width = image.naturalWidth || image.width
          const height = image.naturalHeight || image.height
          if (width > 0 && height > 0) aspectRatios.set(url, width / height)
          finish()
        }
        image.onerror = finish
        image.src = url
      }

      function probeCurrent() {
        const current = currentImageUrl()
        probeAspect(current)
        if (state.source === 'folder' && rotation.status === 'ready') {
          for (const file of rotation.files) probeAspect(file.url)
        }
      }

      function dropProbes() {
        probeToken += 1
        for (const image of pendingProbes) {
          image.onload = null
          image.onerror = null
          image.src = ''
        }
        pendingProbes.clear()
      }

      /** Repaint the photo layer and restack the translucency token layer. */
      function syncVisual() {
        ensureStyle(CSS_TAG_BASE, BASE_CSS)
        ensureStyle(CSS_TAG_IMAGE, imageCss(currentImageUrl()))

        const theme = getTheme()
        if (!theme) return
        if (!state.enabled) {
          if (layerDisposer !== null) {
            const dispose = layerDisposer
            layerDisposer = null
            try {
              dispose()
            } catch (error) {
              /* the layer may already be gone with the plugin context */
            }
          }
          return
        }

        if (paletteCache === null) paletteCache = readPalette()
        const palette = paletteCache
        const surface = effectiveOpacity()
        const sidebar = clamp(surface - SIDEBAR_DELTA, MIN_OPACITY - 8, MAX_OPACITY)
        // Calling again with the same source replaces the previous layer in place.
        layerDisposer = theme.overrideTokens(PACKAGE_ID, {
          '--dsw-alias-bg-base': {
            light: alphaColor(palette.light.base, surface),
            dark: alphaColor(palette.dark.base, surface),
          },
          '--dsw-specific-sidebar-fill': {
            light: alphaColor(palette.light.sidebar, sidebar),
            dark: alphaColor(palette.dark.sidebar, sidebar),
          },
        })
      }

      /**
       * Fetch the Host answer for the current local day and decide which photo
       * to show. The pick is a FILE NAME recorded here, resolved against the
       * fresh list: a name that disappeared falls back to the daily photo.
       * @param options.pick - a file name to pin, or null for the daily photo.
       *   Omitted keeps the current pick (background polls use this so a manual
       *   choice survives a refresh).
       */
      async function refreshRotation(options = {}) {
        const token = ++refreshToken
        const wantsPick = Object.prototype.hasOwnProperty.call(options, 'pick')
        const requestedPick = wantsPick ? options.pick : rotation.pickName
        try {
          const response = await fetch(MANIFEST_URL, { cache: 'no-store', credentials: 'same-origin' })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          const data = await response.json()
          if (token !== refreshToken) return
          applyManifest(data, requestedPick)
        } catch (error) {
          if (token !== refreshToken) return
          // Keep showing whatever is painted; only the rotation metadata is unknown.
          rotation = Object.assign({}, rotation, { status: 'error', reason: 'error' })
        }
        // Only the newest manifest load may own the pending ratio probes.
        if (token === refreshToken) {
          dropProbes()
          probeCurrent()
        }
        notify()
      }

      /**
       * Adopt a folder: the Host validates it, saves it in its own config and
       * answers the fresh manifest. Returns the Host result for the UI.
       */
      async function adoptDirectory(raw) {
        if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, error: 'empty' }
        try {
          const response = await fetch(DIRECTORY_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ directory: raw }),
            credentials: 'same-origin',
          })
          const data = await response.json().catch(() => null)
          if (data === null) return { ok: false, error: 'bad-answer' }
          if (data.ok === true) {
            // Repaint from the answer instead of waiting for the next poll.
            if (data.manifest && typeof data.manifest === 'object') {
              refreshToken += 1
              applyManifest(data.manifest)
              dropProbes()
              probeCurrent()
              notify()
            } else {
              refreshRotation({ pick: null })
            }
          }
          return data
        } catch (error) {
          return { ok: false, error: 'network' }
        }
      }

      /**
       * Open the OS folder chooser. The native picker (Desktop) is exposed on
       * `globalThis.__DSH_DIRECTORY_PICKER__`; otherwise the generated
       * `remote.directoryPicker.pick()` answers `{ ok, value }`. Returns the
       * chosen path, or null when cancelled or unavailable.
       */
      async function pickDirectory() {
        const desktop = typeof globalThis !== 'undefined' ? globalThis.__DSH_DIRECTORY_PICKER__ : undefined
        if (desktop !== undefined && typeof desktop.pick === 'function') {
          const picked = await desktop.pick()
          return typeof picked === 'string' && picked !== '' ? picked : null
        }
        const controller = new AbortController()
        try {
          const registry = ctx.get('remote')
          const picker = registry && registry.directoryPicker
          let answer
          if (picker && typeof picker.pick === 'function') answer = await picker.pick(controller.signal)
          else {
            const workspace = ctx.get('uiWorkspace')
            if (!workspace || typeof workspace.pickDirectory !== 'function') return null
            const picked = await workspace.pickDirectory()
            return typeof picked === 'string' && picked !== '' ? picked : null
          }
          if (answer !== null && typeof answer === 'object') {
            if (answer.ok === true && typeof answer.value === 'string') return answer.value
            return null
          }
          return typeof answer === 'string' && answer !== '' ? answer : null
        } catch (error) {
          return null
        } finally {
          controller.abort()
        }
      }

      ctx.effect(() => ctx.locale.register(NS, { en: EN, zh: ZH }), 'desk-wallpaper: dictionaries')

      ctx.effect(() => {
        syncVisual()
        const off = subscribe(syncVisual)
        // The theme service is a boot dependency, but if it is still missing
        // retry briefly instead of leaving the surfaces opaque.
        let retryTimer = null
        let attempts = 0
        const retry = () => {
          retryTimer = null
          if (getTheme() !== undefined || attempts >= 20) return
          attempts += 1
          syncVisual()
          retryTimer = setTimeout(retry, 250)
        }
        retryTimer = setTimeout(retry, 0)
        return () => {
          off()
          if (retryTimer !== null) clearTimeout(retryTimer)
          if (layerDisposer !== null) {
            const dispose = layerDisposer
            layerDisposer = null
            try {
              dispose()
            } catch (error) {
              /* already disposed by the failed plugin context */
            }
          }
        }
      }, 'desk-wallpaper: visuals')

      ctx.effect(() => {
        refreshRotation({ pick: null })
        // Re-check the day (and the folder) while the page stays open. The poll
        // passes no `pick`, so a manual choice survives; midnight resets it.
        const timer = window.setInterval(() => {
          if (state.source !== 'folder') return
          if (rotation.status === 'ready' && rotation.date === localDateKey()) return
          refreshRotation({ pick: null })
        }, 60 * 1000)
        const onVisibility = () => {
          if (document.visibilityState === 'visible' && state.source === 'folder') refreshRotation({})
        }
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          window.clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisibility)
          refreshToken += 1
          dropProbes()
        }
      }, 'desk-wallpaper: daily rotation')

      ctx.slots.inject('settings.section', () =>
        ctx.slots.register(
          {
            name: 'settings.section',
            id: SECTION_ID,
            order: 5,
            label: () => t('nav'),
            locale: NS,
            inject: () => ({ refreshRotation, adoptDirectory, pickDirectory }),
          },
          WallpaperSection,
        ),
      )

      ctx.slots.inject('settings.section.icon', () =>
        ctx.slots.register(
          {
            name: 'settings.section.icon',
            id: SECTION_ID,
            locale: NS,
          },
          SectionIcon,
        ),
      )
    }

    return {
      apply,
      inject: ['slots', 'locale'],
    }
  },
})
