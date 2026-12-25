import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { ExportOptions, ExportProgress, MediaItem, MediaVisuals, Project, Result, TextLayer, Voice, VoiceProgress } from '../shared/types'
import type { Word } from '../shared/captions'

export interface Session {
  project: Project
  path: string | null
  dirty: boolean
}

const call = <T>(name: string, ...args: unknown[]) => ipcRenderer.invoke(name, ...args) as Promise<T>

const api = {
  pathForFile: (f: File) => webUtils.getPathForFile(f),
  pickMedia: () => call<string[]>('media:pick'),
  probe: (path: string) => call<Result<MediaItem>>('media:probe', path),
  mediaUrl: (m: MediaItem) => call<string>('media:url', m),
  proxy: (m: MediaItem) => call<Result<string>>('media:proxy', m),
  visuals: (m: MediaItem) => call<Result<MediaVisuals>>('media:visuals', m),
  prepareVoice: (key: string, m: MediaItem, v: Voice) => call<Result<{ url: string; peaks: Uint8Array | null }>>('voice:prepare', key, m, v),
  cancelVoice: (key: string) => call<void>('voice:cancel', key),
  onVoiceProgress: (fn: (p: VoiceProgress) => void) => void ipcRenderer.on('voice:progress', (_e, p: VoiceProgress) => fn(p)),
  makeCaptions: (p: Project, language: string) => call<Result<Word[]>>('captions:make', p, language),
  loudness: (m: MediaItem, v: Voice | undefined, from: number, length: number) => call<Result<number | null>>('audio:loudness', m, v, from, length),
  saveText: (name: string, text: string) => call<Result<boolean>>('text:save', name, text),
  saveProject: (p: Project, path: string | null) => call<Result<string | null>>('project:save', p, path),
  openProject: () => call<Result<{ path: string; project: Project } | null>>('project:open'),
  loadSession: () => call<Session | null>('session:load'),
  saveSession: (s: Session) => ipcRenderer.send('session:save', s),
  confirm: (text: string, detail: string, action: string) => call<boolean>('app:confirm', text, detail, action),
  pickOutput: (name: string, format: string) => call<string | null>('export:pick', name, format),
  startExport: (p: Project, o: ExportOptions, texts: TextLayer[]) => call<Result<void>>('export:start', p, o, texts),
  cancelExport: () => call<void>('export:cancel'),
  reveal: (path: string) => call<void>('export:reveal', path),
  hasNvenc: () => call<boolean>('system:nvenc'),
  onExportProgress: (fn: (p: ExportProgress) => void) => {
    const listener = (_e: unknown, p: ExportProgress) => fn(p)
    ipcRenderer.on('export:progress', listener)
    return () => void ipcRenderer.off('export:progress', listener)
  }
}

export type Api = typeof api
contextBridge.exposeInMainWorld('api', api)
