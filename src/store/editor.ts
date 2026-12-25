import { create } from 'zustand'
import type { Clip, MediaItem, MediaVisuals, Project, TextProps, Timeline } from '../../shared/types'
import * as T from '../../shared/timeline'
import { voiceKey } from '../../shared/effects'
import { quietRanges, type QuietOptions } from '../../shared/audio'
import { toLines, toSrt } from '../../shared/captions'

export interface Preview {
  status: 'loading' | 'ready' | 'error'
  url: string | null
  proxying: boolean
}

export interface VoiceState {
  status: 'running' | 'ready' | 'error'
  ratio: number
  url: string | null
  peaks: Uint8Array | null
}

export type Tab = 'clip' | 'sound' | 'picture'

export interface Toast {
  id: string
  text: string
  tone: 'info' | 'error'
}

interface State {
  tl: Timeline
  media: MediaItem[]
  canvas: Project['canvas']
  path: string | null
  dirty: boolean
  past: Timeline[]
  future: Timeline[]
  /** Sürükleme/kaydırıcı başladığındaki hal; bitince tek geçmiş adımı olur */
  base: Timeline | null
  selection: string[]
  magnet: boolean
  previews: Record<string, Preview>
  visuals: Record<string, MediaVisuals>
  /** Hazırlanan sesler, anahtar: medya|işlem */
  voices: Record<string, VoiceState>
  importing: number
  toasts: Toast[]
  exportOpen: boolean
  tab: Tab
  panel: 'media' | 'text'
  /** Altyazı çıkarma sürüyorsa ilerlemesi */
  captioning: number | null
}

const emptyTimeline = (): Timeline => ({
  tracks: [
    { id: T.uid(), kind: 'video', muted: false },
    { id: T.uid(), kind: 'audio', muted: false }
  ],
  clips: []
})

export const useEditor = create<State>(() => ({
  tl: emptyTimeline(), media: [], canvas: null, path: null, dirty: false, past: [], future: [], base: null,
  selection: [], magnet: true, previews: {}, visuals: {}, voices: {}, importing: 0, toasts: [], exportOpen: false, tab: 'clip', panel: 'media', captioning: null
}))

const get = useEditor.getState
const set = useEditor.setState

export const toProject = (s: State = get()): Project => ({ version: 1, canvas: s.canvas, media: s.media, tracks: s.tl.tracks, clips: s.tl.clips })
export const mediaOf = (id: string) => get().media.find((m) => m.id === id)

export function toast(text: string, tone: Toast['tone'] = 'info') {
  const id = T.uid()
  set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, tone }] }))
  setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), tone === 'error' ? 7000 : 3500)
}

// --- Düzenleme ve geçmiş

/** Boş kalan ek izleri kaldırır; ana video izi ve ilk ses izi hep kalır */
function prune(tl: Timeline): Timeline {
  const main = T.mainTrack(tl.tracks)
  const firstAudio = tl.tracks.find((t) => t.kind === 'audio')
  const tracks = tl.tracks.filter((t) => t === main || t === firstAudio || tl.clips.some((c) => c.trackId === t.id))
  return tracks.length === tl.tracks.length ? tl : { ...tl, tracks }
}

export function beginEdit() {
  if (!get().base) set({ base: get().tl })
}
/** Değişikliği her seferinde başlangıç halinden hesaplar */
export function previewEdit(fn: (tl: Timeline) => Timeline) {
  const base = get().base
  if (base) set({ tl: fn(base) })
}
export function commitEdit() {
  const { base, tl, past, selection } = get()
  if (!base) return
  if (tl === base) return set({ base: null })
  const next = prune(T.followMain(base, tl))
  set({ base: null, tl: next, past: [...past.slice(-199), base], future: [], dirty: true, selection: selection.filter((id) => next.clips.some((c) => c.id === id)) })
}
export function cancelEdit() {
  const { base } = get()
  if (base) set({ tl: base, base: null })
}
export function edit(fn: (tl: Timeline) => Timeline) {
  commitEdit()
  beginEdit()
  previewEdit(fn)
  commitEdit()
}
const surviving = (tl: Timeline) => get().selection.filter((id) => tl.clips.some((c) => c.id === id))

export function undo() {
  const { past, tl, future, base } = get()
  if (base) return cancelEdit()
  if (past.length) set({ tl: past[past.length - 1], past: past.slice(0, -1), future: [tl, ...future], selection: surviving(past[past.length - 1]), dirty: true })
}
export function redo() {
  const { past, tl, future, base } = get()
  if (!base && future.length) set({ tl: future[0], future: future.slice(1), past: [...past, tl], selection: surviving(future[0]), dirty: true })
}
export const select = (ids: string[]) => set({ selection: ids })

// --- Komutlar

/** Seçim varsa ve imleç üzerindeyse yalnız seçilenleri, yoksa imlecin altındaki her şeyi böler */
export function split(t: number) {
  const { selection, tl } = get()
  const under = tl.clips.filter((c) => t > c.start && t < T.clipEnd(c))
  const chosen = under.filter((c) => selection.includes(c.id))
  const targets = chosen.length ? chosen : under
  if (!targets.length) return toast('Bölmek için oynatma çizgisini bir klibin üzerine getir.')
  edit((x) => {
    const r = T.splitAt(x, t, targets.map((c) => c.id))
    return r.clips.length === x.clips.length ? x : r
  })
}
export function trimToPlayhead(edge: 'in' | 'out', t: number) {
  const { selection, tl, magnet } = get()
  const under = tl.clips.filter((c) => t > c.start && t < T.clipEnd(c))
  const targets = under.filter((c) => selection.includes(c.id))
  const list = targets.length ? targets : under.filter((c) => c.trackId === T.mainTrack(tl.tracks).id)
  if (!list.length) return toast('Kırpmak için oynatma çizgisini bir klibin üzerine getir.')
  edit((x) => list.reduce((acc, c) => T.trimClip(acc, c.id, edge, t, T.sourceLength(c, mediaOf(c.mediaId)), magnet), x))
}
export function removeSelected() {
  const { selection, magnet } = get()
  if (selection.length) edit((x) => T.removeClips(x, selection, magnet))
}
export function joinSelected() {
  const { selection, magnet, tl } = get()
  const chosen = tl.clips.filter((c) => selection.includes(c.id))
  if (!tl.tracks.some((t) => chosen.filter((c) => c.trackId === t.id).length > 1)) return toast('Birleştirmek için aynı izde en az iki klip seç (Ctrl + tık).')
  edit((x) => T.joinClips(x, selection, magnet))
}
export function detachSelected() {
  const { selection, tl } = get()
  const videoTracks = new Set(tl.tracks.filter((t) => t.kind === 'video').map((t) => t.id))
  const list = tl.clips.filter((c) => selection.includes(c.id) && videoTracks.has(c.trackId) && !c.muted && mediaOf(c.mediaId)?.hasAudio)
  if (!list.length) return toast('Sesi ayırmak için sesli bir video klibi seç.')
  edit((x) => list.reduce((acc, c) => T.detachAudio(acc, c.id), x))
}
export function splitStemsSelected() {
  const { selection, tl } = get()
  const list = tl.clips.filter((c) => selection.includes(c.id) && mediaOf(c.mediaId)?.hasAudio)
  if (!list.length) return
  edit((x) => list.reduce((acc, c) => T.splitStems(acc, c.id), x))
  // Sesi kapanan video yerine çıkan vokaller seçili gelsin
  const added = get().tl.clips.filter((c) => c.voice?.stem === 'vocals' && list.some((l) => l.mediaId === c.mediaId && l.start === c.start))
  select(added.map((c) => c.id))
}
export function setMagnet(on: boolean) {
  set({ magnet: on })
  if (on) edit((x) => {
    const r = T.settle(x, T.mainTrack(x.tracks).id, true)
    return r.clips.every((c, i) => c === x.clips[i]) ? x : r
  })
}
export const toggleTrackMute = (id: string) =>
  edit((x) => ({ ...x, tracks: x.tracks.map((t) => (t.id === id ? { ...t, muted: !t.muted } : t)) }))

const span = (m: MediaItem) => (m.still ? { in: T.FREE_LENGTH / 2, out: T.FREE_LENGTH / 2 + T.defaultLength(m) } : { in: 0, out: m.duration })
export const newClip = (m: MediaItem): Clip => ({ id: T.uid(), trackId: '', mediaId: m.id, start: 0, ...span(m), speed: 1, volume: 1, muted: false })

function ensureCanvas(m: MediaItem) {
  if (get().canvas || m.kind !== 'video') return
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2)
  const fps = m.fps > 0 ? Math.min(60, m.fps) : 30
  // Fotoğrafların boyutu video için çok büyük olabilir
  if (m.still) set({ canvas: m.height > m.width ? { width: 1080, height: 1920, fps } : { width: 1920, height: 1080, fps } })
  else set({ canvas: { width: even(m.width), height: even(m.height), fps } })
}

export const RATIOS: [string, number][] = [['16:9', 16 / 9], ['9:16', 9 / 16], ['1:1', 1], ['4:5', 4 / 5]]
/** ratio null: çizelgedeki ilk videonun boyutu */
export function setCanvasRatio(ratio: number | null) {
  const { canvas, tl, media } = get()
  if (!canvas) return
  const even = (v: number) => Math.round(v / 2) * 2
  if (ratio === null) {
    const main = T.mainTrack(tl.tracks).id
    const m = [...T.onTrack(tl.clips, main), ...tl.clips].map((c) => media.find((x) => x.id === c.mediaId)).find((x) => x?.kind === 'video' && !x.still)
    if (m) set({ canvas: { ...canvas, width: even(m.width), height: even(m.height) }, dirty: true })
    return
  }
  const short = Math.min(canvas.width, canvas.height)
  set({ canvas: { ...canvas, width: even(ratio >= 1 ? short * ratio : short), height: even(ratio >= 1 ? short : short / ratio) }, dirty: true })
}

/** Medyayı çizelgeye koyar. Hedef verilmezse video sona, ses imlece eklenir. */
export function addToTimeline(m: MediaItem, playhead: number, target?: { trackId: string | 'new'; start: number }) {
  if (m.missing) return toast(`${m.name} bulunamadı.`, 'error')
  ensureCanvas(m)
  const clip = newClip(m)
  const { magnet } = get()
  edit((x) => {
    if (target && target.trackId !== 'new') return T.placeClip(x, clip, target.trackId, target.start, magnet)
    if (!target && m.kind === 'video') {
      const main = T.mainTrack(x.tracks).id
      return T.placeClip(x, clip, main, T.timelineDuration(T.onTrack(x.clips, main)), magnet)
    }
    const start = target?.start ?? playhead
    const free = !target && x.tracks.find((t) => t.kind === m.kind && !x.clips.some((c) => c.trackId === t.id && c.start < start + T.defaultLength(m) && T.clipEnd(c) > start))
    if (free) return T.placeClip(x, clip, free.id, start, magnet)
    const added = T.addTrack(x, m.kind)
    return T.placeClip(added.tl, clip, added.track.id, start, magnet)
  })
  select([clip.id])
}

// --- Pano

let clipboard: Clip[] = []
export function copySelected() {
  const { selection, tl } = get()
  clipboard = tl.clips.filter((c) => selection.includes(c.id))
  if (clipboard.length) toast(clipboard.length > 1 ? `${clipboard.length} klip kopyalandı.` : 'Klip kopyalandı.')
}
/** Kopyaları imlece koyar, izleri ve aralarındaki mesafe korunur */
export function paste(t: number) {
  const usable = clipboard.filter((c) => c.text || mediaOf(c.mediaId))
  if (!usable.length) return
  const first = Math.min(...usable.map((c) => c.start))
  const copies = usable.map((c) => ({ ...c, id: T.uid(), start: t + c.start - first, transition: undefined, caption: undefined }))
  edit((x) => copies.reduce((acc, c, i) => {
    const kind = c.text ? 'text' : (acc.tracks.find((k) => k.id === usable[i].trackId)?.kind ?? mediaOf(c.mediaId)!.kind)
    const track = acc.tracks.find((k) => k.id === c.trackId) ?? acc.tracks.find((k) => k.kind === kind)
    const added = track ? { tl: acc, track } : T.addTrack(acc, kind)
    return T.placeClip(added.tl, c, added.track.id, c.start, get().magnet)
  }, x))
  select(copies.map((c) => c.id))
}

// --- Yazı ve altyazı

export const CAPTION_TEXT: Omit<TextProps, 'value'> = { font: 'Geist Variable', size: 0.055, color: '#ffffff', style: 'box', x: 0.5, y: 0.86 }
export const PRESETS: { name: string; text: TextProps }[] = [
  { name: 'Başlık', text: { value: 'Başlık yaz', font: 'Geist Variable', size: 0.13, color: '#ffffff', style: 'plain', x: 0.5, y: 0.5 } },
  { name: 'Alt yazı', text: { value: 'Alt yazı yaz', ...CAPTION_TEXT } },
  { name: 'Vurgu', text: { value: 'VURGU', font: 'Impact', size: 0.16, color: '#ffd23f', style: 'outline', x: 0.5, y: 0.3 } },
  { name: 'Etiket', text: { value: 'İsim ya da yer', font: 'Geist Variable', size: 0.05, color: '#16181a', style: 'box', x: 0.2, y: 0.8 } }
]
const textClip = (text: TextProps, start: number, length: number): Clip => ({
  id: T.uid(), trackId: '', mediaId: '', start, in: T.FREE_LENGTH / 2, out: T.FREE_LENGTH / 2 + length, speed: 1, volume: 1, muted: true, text
})

export function addText(text: TextProps, t: number) {
  const clip = textClip({ ...text }, t, 3)
  edit((x) => {
    const free = x.tracks.find((k) => k.kind === 'text' && !x.clips.some((c) => c.trackId === k.id && c.start < t + 3 && T.clipEnd(c) > t))
    const added = free ? { tl: x, track: free } : T.addTrack(x, 'text')
    return T.placeClip(added.tl, clip, added.track.id, t, false)
  })
  select([clip.id])
}

export async function makeCaptions(language: string) {
  commitEdit()
  const { tl, selection, media, canvas } = get()
  const sounding = (c: Clip) => !c.text && !c.muted && !!mediaOf(c.mediaId)?.hasAudio && !tl.tracks.find((t) => t.id === c.trackId)?.muted
  const chosen = tl.clips.filter((c) => selection.includes(c.id) && sounding(c))
  const source = chosen.length ? chosen : tl.clips.filter((c) => sounding(c) && !c.duck)
  if (!source.length) return toast('Altyazı için sesi açık bir klip gerekli.')
  if (source.some((c) => voiceKey(c.voice) && get().voices[voiceId(c)]?.status !== 'ready')) return toast('Ses hazırlanıyor. Bitince yeniden dene.')
  set({ captioning: 0 })
  const r = await window.api.makeCaptions({ version: 1, canvas, media, tracks: tl.tracks, clips: source }, language)
  const cancelled = get().captioning === null
  set({ captioning: null })
  if (cancelled) return
  if (!r.ok) return toast(`Altyazı çıkarılamadı. ${r.error}`, 'error')
  const tall = canvas && canvas.width < canvas.height
  const lines = toLines(r.value, tall ? 24 : 42)
  if (!lines.length) return toast('Bu seste konuşma bulunamadı.')
  const covers = (c: Clip) => source.some((s) => s.start < T.clipEnd(c) - 0.01 && T.clipEnd(s) > c.start + 0.01)
  // Elle ayarlanmış altyazı görünümü yeniden çıkarınca korunur
  const old = get().tl.clips.find((c) => c.caption)?.text
  edit((x) => {
    const home = x.clips.find((c) => c.caption)?.trackId
    const kept = { ...x, clips: x.clips.filter((c) => !(c.caption && covers(c))) }
    const track = kept.tracks.find((t) => t.id === home)
    const added = track ? { tl: kept, track } : T.addTrack(kept, 'text')
    const clips = lines.map((l): Clip => ({ ...textClip({ ...CAPTION_TEXT, size: tall ? 0.065 : CAPTION_TEXT.size, ...old, value: l.text }, l.start, l.end - l.start), trackId: added.track.id, caption: true }))
    return T.settle({ ...added.tl, clips: [...added.tl.clips, ...clips] }, added.track.id, false)
  })
  toast(`${lines.length} satır altyazı eklendi.`)
}
export function cancelCaptions() {
  set({ captioning: null })
  void window.api.cancelVoice('altyazi')
}
export const captionsOf = (tl: Timeline) => tl.clips.filter((c) => c.caption).sort((a, b) => a.start - b.start)

export async function saveSrt() {
  const lines = captionsOf(get().tl).map((c) => ({ start: c.start, end: T.clipEnd(c), text: c.text!.value }))
  const r = await window.api.saveText(get().path?.split(/[\\/]/).pop()?.replace(/\.vedit$/i, '') ?? 'Altyazı', toSrt(lines))
  if (!r.ok) toast(`Kaydedilemedi. ${r.error}`, 'error')
  else if (r.value) toast('Altyazı dosyası kaydedildi.')
}

// --- Ses araçları

/** Klibin duyulan sesinin tepe değerleri (mikserde özgün sesinki) */
export const peaksOf = (c: Clip, s: Pick<State, 'voices' | 'visuals'> = get()) =>
  (voiceKey(c.voice) ? s.voices[voiceId(c)]?.peaks : null) ?? s.visuals[c.mediaId]?.peaks

export function cutQuiet(opt: QuietOptions) {
  const { selection, tl, magnet } = get()
  const list = tl.clips.filter((c) => selection.includes(c.id) && peaksOf(c))
  let keep: string[] = []
  edit((x) => list.reduce((acc, c) => {
    const ranges = quietRanges(peaksOf(c)!, c, opt)
    const next = T.cutRanges(acc, c.id, ranges, magnet)
    keep = [...keep, c.id, ...next.clips.filter((n) => !acc.clips.some((o) => o.id === n.id)).map((n) => n.id)]
    return next
  }, x))
  select(keep)
}

/** Sosyal medya platformlarının hedeflediği yükseklik */
const TARGET = -14
export async function evenLoudness() {
  commitEdit()
  const { selection, tl } = get()
  const list = tl.clips.filter((c) => selection.includes(c.id) && mediaOf(c.mediaId)?.hasAudio)
  const levels = new Map<string, number>()
  let capped = false
  for (const c of list) {
    const r = await window.api.loudness(mediaOf(c.mediaId)!, c.voice, c.in, c.out - c.in)
    if (!r.ok) return toast(`Ses ölçülemedi. ${r.error}`, 'error')
    if (r.value === null) continue
    const wanted = 10 ** ((TARGET - r.value) / 20)
    capped ||= wanted > 2
    levels.set(c.id, Math.round(T.clamp(wanted, 0.05, 2) * 100) / 100)
  }
  if (!levels.size) return toast('Seçimde ölçülecek ses yok.')
  edit((x) => ({ ...x, clips: x.clips.map((c) => (levels.has(c.id) ? { ...c, volume: levels.get(c.id)!, muted: false } : c)) }))
  toast(capped ? 'Ses en yüksek seviyeye (%200) getirildi, kayıt yine de kısık.' : 'Ses seviyesi eşitlendi.')
}

// --- Medya

const setPreview = (id: string, p: Preview) => set((s) => ({ previews: { ...s.previews, [id]: p } }))

export async function requestProxy(m: MediaItem) {
  const current = get().previews[m.id]
  if (current?.proxying) return
  setPreview(m.id, { status: 'loading', url: null, proxying: true })
  const r = await window.api.proxy(m)
  setPreview(m.id, { status: r.ok ? 'ready' : 'error', url: r.ok ? r.value : null, proxying: true })
  if (!r.ok) toast(`${m.name} için önizleme hazırlanamadı.`, 'error')
}

function loadMedia(m: MediaItem) {
  if (m.missing) return
  if (m.needsProxy) void requestProxy(m)
  else void window.api.mediaUrl(m).then((url) => setPreview(m.id, { status: 'ready', url, proxying: false }))
  void window.api.visuals(m).then((r) => r.ok && set((s) => ({ visuals: { ...s.visuals, [m.id]: r.value } })))
}

// --- İşlenmiş sesler

export const voiceId = (c: Clip) => `${c.mediaId}|${voiceKey(c.voice)}`

/** Çizelgenin ihtiyaç duyduğu sesleri hazırlatır, artık gerekmeyenleri durdurur */
function syncVoices() {
  const { tl, voices, base } = get()
  if (base) return
  const wanted = new Map<string, Clip>()
  for (const c of tl.clips) if (voiceKey(c.voice)) wanted.set(voiceId(c), c)
  for (const key of Object.keys(voices))
    if (voices[key].status !== 'ready' && !wanted.has(key)) {
      if (voices[key].status === 'running') void window.api.cancelVoice(key)
      set((s) => ({ voices: Object.fromEntries(Object.entries(s.voices).filter(([k]) => k !== key)) }))
    }
  for (const [key, c] of wanted) {
    const m = mediaOf(c.mediaId)
    if (get().voices[key] || !m?.hasAudio || m.missing) continue
    const mine: VoiceState = { status: 'running', ratio: 0, url: null, peaks: null }
    set((s) => ({ voices: { ...s.voices, [key]: mine } }))
    void window.api.prepareVoice(key, m, { ...c.voice! }).then((r) => {
      // Bu arada iptal edildiyse veya proje değiştiyse sonucu yok say
      if (get().voices[key]?.status !== 'running' || runs.get(key) !== mine) return
      set((s) => ({ voices: { ...s.voices, [key]: { status: r.ok ? 'ready' : 'error', ratio: 1, url: r.ok ? r.value.url : null, peaks: r.ok ? r.value.peaks : null } } }))
      if (!r.ok) toast(`Ses işlenemedi. ${r.error}`, 'error')
    })
    runs.set(key, mine)
  }
}
const runs = new Map<string, VoiceState>()
export function retryVoice(key: string) {
  set((s) => ({ voices: Object.fromEntries(Object.entries(s.voices).filter(([k]) => k !== key)) }))
  syncVoices()
}

export async function importPaths(paths: string[]): Promise<MediaItem[]> {
  const added: MediaItem[] = []
  set((s) => ({ importing: s.importing + paths.length }))
  for (const path of paths) {
    const existing = get().media.find((m) => m.path === path && !m.missing)
    if (existing) added.push(existing)
    else {
      const r = await window.api.probe(path)
      if (r.ok) {
        added.push(r.value)
        set((s) => ({ media: [...s.media, r.value], dirty: true }))
        loadMedia(r.value)
      } else toast(`${path.split(/[\\/]/).pop()} eklenemedi. ${r.error}`, 'error')
    }
    set((s) => ({ importing: s.importing - 1 }))
  }
  return added
}

export const pickAndImport = async () => importPaths(await window.api.pickMedia())

export async function removeMedia(m: MediaItem) {
  const uses = get().tl.clips.filter((c) => c.mediaId === m.id).length
  if (uses && !(await window.api.confirm(`${m.name} projeden kaldırılsın mı?`, `Çizelgedeki ${uses} klip de silinir. Bilgisayarındaki dosyaya dokunulmaz.`, 'Kaldır'))) return
  commitEdit()
  // Geri alınca olmayan bir medyaya dönülmesin
  const strip = (t: Timeline) => ({ ...t, clips: t.clips.filter((c) => c.mediaId !== m.id) })
  set((s) => ({
    media: s.media.filter((x) => x.id !== m.id), tl: prune(T.settle(strip(s.tl), T.mainTrack(s.tl.tracks).id, s.magnet)),
    past: s.past.map(strip), future: s.future.map(strip), selection: [], dirty: true
  }))
}

export async function relink(m: MediaItem) {
  const [path] = await window.api.pickMedia()
  if (!path) return
  const r = await window.api.probe(path)
  if (!r.ok) return toast(r.error, 'error')
  if (r.value.kind !== m.kind || r.value.duration < m.duration - 0.5) return toast('Bu dosya eskisiyle uyuşmuyor (türü farklı veya daha kısa).', 'error')
  const next = { ...r.value, id: m.id }
  set((s) => ({ media: s.media.map((x) => (x.id === m.id ? next : x)), dirty: true }))
  loadMedia(next)
}

// --- Proje

/** Süren ses işlerini durdurur */
function dropVoices() {
  runs.clear()
  for (const [k, v] of Object.entries(get().voices)) if (v.status === 'running') void window.api.cancelVoice(k)
  return {}
}

function loadProject(p: Project, path: string | null, dirty: boolean) {
  set({
    tl: { tracks: p.tracks, clips: p.clips }, media: p.media, canvas: p.canvas, path, dirty,
    past: [], future: [], base: null, selection: [], previews: {}, visuals: {}, voices: dropVoices()
  })
  p.media.forEach(loadMedia)
  const lost = p.media.filter((m) => m.missing).length
  if (lost) toast(`${lost} dosya yerinde bulunamadı. Medya panelinden yeniden göster.`, 'error')
}

const mayDiscard = async () =>
  !get().dirty || !get().tl.clips.length ||
  window.api.confirm('Kaydedilmemiş değişiklikler var', 'Devam edersen bu projedeki değişiklikler kaybolur.', 'Kaydetmeden devam et')

export async function newProject() {
  if (!(await mayDiscard())) return
  set({ tl: emptyTimeline(), media: [], canvas: null, path: null, dirty: false, past: [], future: [], base: null, selection: [], previews: {}, visuals: {}, voices: dropVoices() })
}
export async function openProject() {
  if (!(await mayDiscard())) return
  const r = await window.api.openProject()
  if (!r.ok) return toast(`Proje açılamadı. ${r.error}`, 'error')
  if (r.value) loadProject(r.value.project, r.value.path, false)
}
export async function saveProject(as = false) {
  commitEdit()
  const saved = get()
  const r = await window.api.saveProject(toProject(saved), as ? null : saved.path)
  if (!r.ok) return toast(`Kaydedilemedi. ${r.error}`, 'error')
  if (!r.value) return
  const now = get()
  set({ path: r.value, dirty: now.tl !== saved.tl || now.media !== saved.media })
  toast('Proje kaydedildi.')
}

export async function restoreSession() {
  window.api.onVoiceProgress(({ key, ratio }) =>
    set((s) => key === 'altyazi' ? (s.captioning === null ? s : { captioning: ratio }) : (s.voices[key]?.status === 'running' ? { voices: { ...s.voices, [key]: { ...s.voices[key], ratio } } } : s))
  )
  useEditor.subscribe((a, b) => (a.tl !== b.tl || a.base !== b.base || a.media !== b.media) && syncVoices())
  const s = await window.api.loadSession()
  if (s?.project.media.length) loadProject(s.project, s.path, s.dirty)
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    clearTimeout(timer)
    timer = undefined
    const now = get()
    window.api.saveSession({ project: toProject(now), path: now.path, dirty: now.dirty })
  }
  useEditor.subscribe((a, b) => {
    if (a.tl === b.tl && a.media === b.media && a.canvas === b.canvas && a.path === b.path && a.dirty === b.dirty) return
    clearTimeout(timer)
    timer = setTimeout(flush, 800)
  })
  window.addEventListener('beforeunload', () => timer && flush())
}
