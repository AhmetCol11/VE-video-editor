import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, shell } from 'electron'
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { Readable } from 'node:stream'
import type { ExportOptions, MediaItem, Project, Result, TextLayer, Voice } from '../shared/types'
import { voiceKey } from '../shared/effects'
import { transcribe } from './captions'
import { clipPeaks, exportProject, hasNvenc, loudness, makeProxy, makeVisuals, probe, type ExportJob } from './ffmpeg'
import { voiceFile, VoiceEngine } from './voice'

// Testler kullanıcının gerçek oturumuna dokunmasın diye ayrı veri klasörü verebilir
if (process.env.VIDEO_EDITOR_DATA) app.setPath('userData', process.env.VIDEO_EDITOR_DATA)

protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }
])

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg', '.flac': 'audio/flac', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.bmp': 'image/bmp', '.avif': 'image/avif'
}
const VIDEO_EXT = ['mp4', 'mov', 'mkv', 'webm', 'm4v', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', 'ts', 'mts', '3gp']
const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'avif', 'heic', 'heif']
const AUDIO_EXT = ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma']

// Arayüz yalnızca içe aktarılmış dosyaları okuyabilir
const allowed = new Set<string>()
const toUrl = (path: string) => {
  allowed.add(path)
  return `media://local/${encodeURIComponent(path)}`
}

async function serveMedia(req: Request): Promise<Response> {
  const path = decodeURIComponent(new URL(req.url).pathname.slice(1))
  if (!allowed.has(path)) return new Response(null, { status: 403 })
  let size: number
  try {
    size = (await stat(path)).size
  } catch {
    return new Response(null, { status: 404 })
  }
  const headers: Record<string, string> = {
    'Content-Type': MIME[extname(path).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': '*'
  }
  let start = 0
  let end = size - 1
  const range = req.headers.get('range')?.match(/bytes=(\d*)-(\d*)/)
  if (range) {
    if (range[1]) {
      start = Number(range[1])
      if (range[2]) end = Math.min(end, Number(range[2]))
    } else start = Math.max(0, size - Number(range[2]))
    if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  }
  headers['Content-Length'] = String(end - start + 1)
  const stream = createReadStream(path, { start, end })
  stream.on('error', () => {})
  return new Response(Readable.toWeb(stream) as ReadableStream, { status: range ? 206 : 200, headers })
}

let win: BrowserWindow | null = null
let job: ExportJob | null = null
let voices: VoiceEngine
const cacheDir = () => join(app.getPath('userData'), 'media-cache')
const sessionFile = () => join(app.getPath('userData'), 'son-oturum.json')

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const attempt = async <T>(fn: () => Promise<T>): Promise<Result<T>> => {
  try {
    return { ok: true, value: await fn() }
  } catch (e) {
    return { ok: false, error: message(e) }
  }
}

function revive(project: Project): Project {
  if (project?.version !== 1 || !Array.isArray(project.clips) || !Array.isArray(project.media) || !project.tracks?.some((t) => t.kind === 'video'))
    throw new Error('Bu dosya geçerli bir proje değil.')
  return { ...project, media: project.media.map((m) => ({ ...m, missing: !existsSync(m.path) })) }
}

const mediaFilters = [
  { name: 'Video, fotoğraf ve ses', extensions: [...VIDEO_EXT, ...IMAGE_EXT, ...AUDIO_EXT] },
  { name: 'Tüm dosyalar', extensions: ['*'] }
]

function registerIpc() {
  const handle = (name: string, fn: (...args: any[]) => unknown) => ipcMain.handle(name, (_e, ...args) => fn(...args))

  handle('media:pick', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Medya ekle', properties: ['openFile', 'multiSelections'], filters: mediaFilters })
    return r.canceled ? [] : r.filePaths
  })
  handle('media:probe', (path: string) => attempt(() => probe(path)))
  handle('media:url', (m: MediaItem) => toUrl(m.path))
  handle('media:proxy', (m: MediaItem) => attempt(async () => toUrl(await makeProxy(m, cacheDir()))))
  handle('media:visuals', (m: MediaItem) => attempt(() => makeVisuals(m, cacheDir(), toUrl)))

  handle('voice:prepare', (key: string, m: MediaItem, v: Voice) => {
    let last = 0
    return attempt(async () => {
      const path = await voices.prepare(key, m, v, (ratio) => {
        const now = Date.now()
        if (now - last < 150 || !win || win.isDestroyed()) return
        last = now
        win.webContents.send('voice:progress', { key, ratio })
      })
      const peaks = v.stem === 'mix' ? null : await clipPeaks(m, v, path, cacheDir()).catch(() => null)
      return { url: toUrl(path), peaks }
    })
  })
  handle('voice:cancel', (key: string) => voices.cancel(key))

  handle('captions:make', (project: Project, language: string) => {
    let last = 0
    return attempt(() => voices.exclusive('altyazi', (onChild) => transcribe(project, language, app.getAppPath(), cacheDir(), (ratio) => {
      const now = Date.now()
      if (now - last < 150 || !win || win.isDestroyed()) return
      last = now
      win.webContents.send('voice:progress', { key: 'altyazi', ratio })
    }, onChild)))
  })
  handle('audio:loudness', (m: MediaItem, v: Voice | undefined, from: number, length: number) => attempt(async () => {
    const file = voiceKey(v) && v!.stem !== 'mix' ? await voiceFile(m.path, v!, cacheDir()) : m.path
    return loudness(existsSync(file) ? file : m.path, from, length)
  }))
  handle('text:save', async (name: string, text: string) => {
    const r = await dialog.showSaveDialog(win!, { title: 'Altyazıyı kaydet', defaultPath: join(app.getPath('videos'), `${name}.srt`), filters: [{ name: 'Altyazı', extensions: ['srt'] }] })
    if (r.canceled || !r.filePath) return { ok: true, value: false }
    // Eski oynatıcılar Türkçe harfleri ancak BOM ile tanıyor
    return attempt(async () => (await writeFile(r.filePath!, `\ufeff${text}`, 'utf8'), true))
  })

  handle('project:save', async (project: Project, path: string | null) => {
    if (!path) {
      const r = await dialog.showSaveDialog(win!, {
        title: 'Projeyi kaydet', defaultPath: join(app.getPath('videos'), 'Yeni proje.vedit'), filters: [{ name: 'Video Editör projesi', extensions: ['vedit'] }]
      })
      if (r.canceled || !r.filePath) return { ok: true, value: null }
      path = r.filePath
    }
    const target = path
    return attempt(async () => {
      await writeFile(target, JSON.stringify(project, null, 1), 'utf8')
      return target
    })
  })
  handle('project:open', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Proje aç', properties: ['openFile'], filters: [{ name: 'Video Editör projesi', extensions: ['vedit'] }] })
    if (r.canceled) return { ok: true, value: null }
    return attempt(async () => ({ path: r.filePaths[0], project: revive(JSON.parse(await readFile(r.filePaths[0], 'utf8'))) }))
  })

  handle('session:load', () => {
    try {
      const s = JSON.parse(readFileSync(sessionFile(), 'utf8'))
      return { ...s, project: revive(s.project) }
    } catch {
      return null
    }
  })
  // Kapanışta kaybolmasın diye eşzamanlı ve tek hamlede yazılır
  ipcMain.on('session:save', (_e, session) => {
    try {
      mkdirSync(app.getPath('userData'), { recursive: true })
      const tmp = `${sessionFile()}.tmp`
      writeFileSync(tmp, JSON.stringify(session), 'utf8')
      renameSync(tmp, sessionFile())
    } catch (e) {
      console.error('Oturum kaydedilemedi', e)
    }
  })

  handle('app:confirm', async (text: string, detail: string, action: string) => {
    const r = await dialog.showMessageBox(win!, { type: 'question', message: text, detail, buttons: [action, 'Vazgeç'], defaultId: 1, cancelId: 1, noLink: true })
    return r.response === 0
  })

  handle('export:pick', async (name: string, format: string) => {
    const r = await dialog.showSaveDialog(win!, {
      title: 'Videoyu kaydet', defaultPath: join(app.getPath('videos'), `${name}.${format}`), filters: [{ name: format.toUpperCase(), extensions: [format] }]
    })
    return r.canceled ? null : r.filePath
  })
  handle('export:start', async (project: Project, opt: ExportOptions, texts: TextLayer[]) => {
    if (job) return { ok: false, error: 'Zaten bir dışa aktarma sürüyor.' }
    let last = 0
    const current = exportProject(project, opt, app.getPath('temp'), cacheDir(), (p) => {
      const now = Date.now()
      if (now - last < 120 && p.ratio < 1) return
      last = now
      if (win && !win.isDestroyed()) {
        win.webContents.send('export:progress', p)
        win.setProgressBar(p.ratio)
      }
    }, texts)
    job = current
    const result = await attempt(() => current.done)
    job = null
    if (win && !win.isDestroyed()) win.setProgressBar(-1)
    return result
  })
  handle('export:cancel', () => job?.cancel())
  handle('export:reveal', (path: string) => shell.showItemInFolder(path))
  handle('system:nvenc', () => hasNvenc())
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1080, minHeight: 660, show: false, backgroundColor: '#0e0f11', title: 'Video Editör',
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#0e0f11', symbolColor: '#a4a8b0', height: 47 },
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/preload.cjs'),
      sandbox: true, contextIsolation: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required'
    }
  })
  win.once('ready-to-show', () => win?.show())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.on('close', (e) => {
    if (!job) return
    e.preventDefault()
    const choice = dialog.showMessageBoxSync(win!, {
      type: 'warning', message: 'Dışa aktarma sürüyor', detail: 'Şimdi kapatırsan video tamamlanmaz.', buttons: ['Beklemeye devam et', 'İptal et ve kapat'], defaultId: 0, cancelId: 0, noLink: true
    })
    if (choice !== 1) return
    const running = job
    running.cancel()
    running.done.catch(() => {}).finally(() => {
      job = null
      win?.close()
    })
  })
  win.on('closed', () => (win = null))
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
  })
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null)
    protocol.handle('media', serveMedia)
    voices = new VoiceEngine(cacheDir(), app.getAppPath())
    registerIpc()
    createWindow()
    if (process.env.ELECTRON_RENDERER_URL) win?.webContents.openDevTools({ mode: 'detach' })
  })
  app.on('window-all-closed', () => {
    voices.cancelAll()
    app.quit()
  })
}
