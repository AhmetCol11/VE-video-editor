import type { Clip } from '../../shared/types'
import { clipDuration, clipEnd, sourceTime, timelineDuration, transitionFrom, transitionLength } from '../../shared/timeline'
import { EVEN, fadeLevel, filterMatrix, impulse, RATE, TRANSITIONS, voiceKey } from '../../shared/effects'
import { curveAt, duckCurve } from '../../shared/audio'
import { peaksOf, requestProxy, useEditor, voiceId } from '../store/editor'

interface Slot {
  clip: Clip
  url: string
  /** Tuvali kaplayan çerçeve: geçiş, saydamlık ve sıra buna uygulanır */
  frame: HTMLDivElement
  view: HTMLVideoElement | HTMLImageElement
  /** Fotoğrafta yoktur */
  el: HTMLVideoElement | null
  /** Videonun kendi sesi; işlenmiş ses varsa kapatılır */
  own: GainNode
  gain: GainNode
  effect: { key: string; node: ConvolverNode | null }
  voice: { url: string; el: HTMLAudioElement; mix: GainNode[] | null; out: AudioNode } | null
  used: number
}

const LOOKAHEAD = 2
const MAX_IDLE = 6
const MAX_WAIT = 1500

/**
 * Önizleme motoru. Her klip kendi <video> öğesinde oynar; sıradaki klip önceden
 * hazırlanıp giriş noktasına sarıldığı için kesimlerde takılma olmaz.
 */
class Engine {
  time = 0
  playing = false
  private stage: HTMLElement | null = null
  private audio: AudioContext | null = null
  private slots = new Map<string, Slot>()
  private listeners = new Set<() => void>()
  private last = 0
  private waited = 0
  /** Müzik kısma eğrileri; çizelge veya sesler değişince yeniden hesaplanır */
  private ducks = new Map<string, Float32Array | null>()
  private duckInputs: unknown[] = []

  constructor() {
    const loop = (now: number) => {
      this.tick(now)
      requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  }

  attach(stage: HTMLElement | null) {
    this.stage = stage
    if (stage) for (const s of this.slots.values()) stage.append(s.frame)
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }
  private emit() {
    this.listeners.forEach((fn) => fn())
  }

  get duration() {
    return timelineDuration(useEditor.getState().tl.clips)
  }

  seek(t: number) {
    this.time = Math.max(0, Math.min(t, this.duration))
    this.waited = 0
    this.emit()
  }
  /** Zamana gider ve çizelgeyi de oraya kaydırır */
  jump(t: number) {
    this.seek(t)
    window.dispatchEvent(new Event('timeline:reveal'))
  }
  step(frames: number) {
    this.pause()
    const fps = useEditor.getState().canvas?.fps ?? 30
    this.jump((Math.round(this.time * fps) + frames) / fps)
  }
  play() {
    if (!this.duration) return
    if (this.time >= this.duration - 0.02) this.time = 0
    void this.context().resume()
    this.playing = true
    this.waited = 0
    this.emit()
  }
  pause() {
    if (!this.playing) return
    this.playing = false
    this.emit()
  }
  toggle = () => (this.playing ? this.pause() : this.play())

  private context() {
    return (this.audio ??= new AudioContext({ sampleRate: RATE }))
  }

  private open(clip: Clip, url: string, still: boolean): Slot {
    const el = still ? null : document.createElement('video')
    const view = el ?? new Image()
    view.crossOrigin = 'anonymous'
    if (el) {
      el.preload = 'auto'
      el.playsInline = true
      el.disablePictureInPicture = true
    }
    const frame = document.createElement('div')
    frame.className = 'frame'
    frame.style.visibility = 'hidden'
    frame.append(view)
    view.addEventListener('error', () => {
      const s = useEditor.getState()
      const media = s.media.find((m) => m.id === clip.mediaId)
      // Chromium açamadıysa gösterilebilir kopya hazırla
      if (media && view.src && !s.previews[media.id]?.proxying) void requestProxy(media)
    })
    view.src = url
    const gain = this.context().createGain()
    const own = this.context().createGain()
    if (el) this.context().createMediaElementSource(el).connect(own).connect(gain)
    gain.connect(this.context().destination)
    this.stage?.append(frame)
    const slot: Slot = { clip, url, frame, view, el, own, gain, effect: { key: '', node: null }, voice: null, used: 0 }
    this.slots.set(clip.id, slot)
    return slot
  }

  /** Kaynak ses yerine hazırlanmış dosyayı (vokal, temiz ses, mikser...) çalar */
  private setVoice(slot: Slot, url: string | null, mixed = false) {
    if ((slot.voice?.url ?? null) === url) return
    if (slot.voice) {
      slot.voice.el.pause()
      slot.voice.out.disconnect()
      slot.voice.el.removeAttribute('src')
      slot.voice.el.load()
      slot.voice = null
    }
    if (url) {
      const ctx = this.context()
      const el = new Audio()
      el.crossOrigin = 'anonymous'
      el.preload = 'auto'
      el.src = url
      const node = ctx.createMediaElementSource(el)
      let out: AudioNode = node
      let mix: GainNode[] | null = null
      if (mixed) {
        // Kanallar: solist sol/sağ, arka vokal sol/sağ, müzik sol/sağ
        const split = ctx.createChannelSplitter(6)
        const merge = ctx.createChannelMerger(2)
        node.connect(split)
        mix = [0, 1, 2].map(() => ctx.createGain())
        mix.forEach((g, i) => {
          const pair = ctx.createChannelMerger(2)
          split.connect(pair, i * 2, 0)
          split.connect(pair, i * 2 + 1, 1)
          const back = ctx.createChannelSplitter(2)
          pair.connect(g).connect(back)
          back.connect(merge, 0, 0)
          back.connect(merge, 1, 1)
        })
        out = merge
      }
      out.connect(slot.gain)
      slot.voice = { url, el, mix, out }
    }
    slot.own.gain.value = url ? 0 : 1
  }

  private setEffect(slot: Slot) {
    const key = slot.clip.sound ? JSON.stringify(slot.clip.sound) : ''
    if (slot.effect.key === key) return
    const ir = slot.clip.sound ? impulse(slot.clip.sound) : null
    slot.gain.disconnect()
    slot.effect.node?.disconnect()
    let node: ConvolverNode | null = null
    if (ir) {
      node = this.context().createConvolver()
      node.normalize = false
      const buffer = this.context().createBuffer(2, ir[0].length, RATE)
      ir.forEach((ch, i) => buffer.copyToChannel(ch as Float32Array<ArrayBuffer>, i))
      node.buffer = buffer
      slot.gain.connect(node).connect(this.context().destination)
    } else slot.gain.connect(this.context().destination)
    slot.effect = { key, node }
  }

  private close(id: string) {
    const s = this.slots.get(id)
    if (!s) return
    this.slots.delete(id)
    s.el?.pause()
    this.setVoice(s, null)
    s.effect.node?.disconnect()
    s.gain.disconnect()
    s.frame.remove()
    s.view.removeAttribute('src')
    s.el?.load()
  }

  private tick(now: number) {
    const dt = Math.min(0.25, (now - this.last) / 1000)
    this.last = now
    const { tl, previews, base, voices, visuals, media } = useEditor.getState()
    const total = timelineDuration(tl.clips)
    if (this.time > total && !base) {
      this.time = total
      this.emit()
    }

    if ([tl, voices, visuals].some((v, i) => v !== this.duckInputs[i])) {
      this.duckInputs = [tl, voices, visuals]
      this.ducks = new Map(tl.clips.filter((c) => c.duck).map((c) => [c.id, duckCurve(tl, c, (o) => peaksOf(o))]))
    }

    const active: Slot[] = []
    const needed = new Set<string>()
    const ids = new Set(tl.clips.map((c) => c.id))
    // Sonda dururken son kare görünsün
    const t = !this.playing && total > 0 ? Math.min(this.time, total - 0.001) : this.time

    // Geçiş sürerken önceki klip de görünür
    const crossings = new Map<string, { role: 'from' | 'to'; p: number; id: string }>()
    for (const c of tl.clips) {
      if (!c.transition || t < c.start || t >= c.start + transitionLength(c)) continue
      const from = transitionFrom(tl, c)
      if (!from) continue
      const p = (t - c.start) / transitionLength(c)
      crossings.set(c.id, { role: 'to', p, id: c.transition.id })
      crossings.set(from.id, { role: 'from', p, id: c.transition.id })
    }

    for (const clip of tl.clips) {
      if (clip.text) continue
      const isActive = (t >= clip.start && t < clipEnd(clip)) || crossings.get(clip.id)?.role === 'from'
      const soon = clip.start > t && clip.start - t < LOOKAHEAD
      if (!isActive && !soon) continue
      const preview = previews[clip.mediaId]
      if (preview?.status !== 'ready' || !preview.url) continue
      let slot = this.slots.get(clip.id)
      if (slot && slot.url !== preview.url) {
        this.close(clip.id)
        slot = undefined
      }
      slot ??= this.open(clip, preview.url, !!media.find((m) => m.id === clip.mediaId)?.still)
      slot.clip = clip
      this.setVoice(slot, voiceKey(clip.voice) ? (voices[voiceId(clip)]?.url ?? null) : null, clip.voice?.stem === 'mix')
      this.setEffect(slot)
      slot.used = now
      needed.add(clip.id)
      if (isActive) active.push(slot)
      else this.park(slot)
    }

    for (const s of active) this.sync(s, t, tl.tracks.findIndex((x) => x.id === s.clip.trackId), tl.tracks, crossings.get(s.clip.id))
    const idle = [...this.slots.values()].filter((s) => !needed.has(s.clip.id)).sort((a, b) => b.used - a.used)
    idle.forEach((s, i) => {
      if (i >= MAX_IDLE || !ids.has(s.clip.id)) this.close(s.clip.id)
      else {
        s.el?.pause()
        s.voice?.el.pause()
        s.frame.style.visibility = 'hidden'
      }
    })

    if (!this.playing) return
    // Görüntü hazır değilken saat beklesin; bozuk dosyada sonsuza dek beklemesin
    const stalled = active.some((s) => (!s.el && !(s.view as HTMLImageElement).complete) || [s.el, s.voice?.el].some((el) => el && !el.ended && !el.error && (el.readyState < 3 || el.seeking)))
    if (stalled && this.waited < MAX_WAIT) {
      this.waited += dt * 1000
      return
    }
    if (!stalled) this.waited = 0
    this.time += dt
    if (this.time >= total) {
      this.time = total
      this.playing = false
    }
    this.emit()
  }

  /** Sıradaki klibi giriş noktasında hazır bekletir */
  private park({ frame, el, voice, clip }: Slot) {
    frame.style.visibility = 'hidden'
    for (const m of [el, voice?.el]) {
      if (!m) continue
      if (!m.paused) m.pause()
      if (m.readyState >= 1 && !m.seeking && Math.abs(m.currentTime - clip.in) > 0.02) m.currentTime = clip.in
    }
  }

  private sync({ frame, view, el, gain, clip, voice }: Slot, t: number, order: number, tracks: { id: string; kind: string; muted: boolean }[], crossing?: { role: 'from' | 'to'; p: number; id: string }) {
    const track = tracks[order]
    const tail = crossing?.role === 'from'
    const level = tail ? 1 : fadeLevel(clip, clipDuration(clip), t - clip.start)
    const look = crossing && TRANSITIONS.find((x) => x.id === crossing.id)?.look(crossing.p)[crossing.role]
    const { style } = frame
    style.visibility = track?.kind === 'video' ? 'visible' : 'hidden'
    style.zIndex = String((tracks.length - order) * 2 + (tail ? 0 : 1))
    style.opacity = String(level * (look?.opacity ?? 1))
    style.transform = look?.transform ?? ''
    style.clipPath = look?.clip ?? ''
    // Dışa aktarmada ana izin kareleri siyah zeminlidir
    style.background = crossing ? '#000' : ''
    view.style.objectFit = clip.fit ?? 'contain'
    view.style.transform = clip.box ? `translate(${(clip.box.x - 0.5) * 100}%, ${(clip.box.y - 0.5) * 100}%) scale(${clip.box.scale})` : ''
    view.style.filter = filterMatrix(clip.filter) ? `url("#fx-${clip.id}")` : ''
    const curve = this.ducks.get(clip.id)
    const volume = clip.muted || track?.muted || tail ? 0 : clip.volume * level * (curve ? curveAt(curve, t - clip.start) : 1)
    if (gain.gain.value !== volume) gain.gain.value = volume
    if (voice?.mix) {
      const { lead, backing, music } = clip.mix ?? EVEN
      ;[lead, backing, music].forEach((v, i) => (voice.mix![i].gain.value = v))
    }
    if (el) this.follow(el, clip, t)
    if (voice && !tail) this.follow(voice.el, clip, t)
    else voice?.el.pause()
  }

  private follow(el: HTMLMediaElement, clip: Clip, t: number) {
    if (el.playbackRate !== clip.speed) el.playbackRate = clip.speed
    if (el.readyState < 1) return
    const want = Math.min(sourceTime(clip, t), Math.max(0, el.duration - 0.01))
    const drift = Math.abs(el.currentTime - want)
    if (this.playing) {
      if (el.seeking) return
      if (drift > 0.2 * Math.max(1, clip.speed)) el.currentTime = want
      if (el.paused && !el.ended && clipDuration(clip) > 0) void el.play().catch(() => {})
    } else {
      if (!el.paused) el.pause()
      if (!el.seeking && drift > 0.004) el.currentTime = want
    }
  }

  /** Testler için: görünen öğelerin durumu */
  debug() {
    return [...this.slots.values()].filter((s) => s.frame.style.visibility === 'visible').map((s) => ({
      clip: s.clip.id, time: s.el?.currentTime ?? 0, ready: s.el?.readyState ?? 4, paused: s.el?.paused ?? true, width: s.el?.videoWidth ?? (s.view as HTMLImageElement).naturalWidth
    }))
  }
}

export const engine = new Engine()
