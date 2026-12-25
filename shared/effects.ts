import type { Clip, Mix, Voice } from './types'

export const RATE = 48000

// --- Ses efektleri
// Her efekt tek bir dürtü yanıtıdır (IR). Önizleme (ConvolverNode) ve dışa aktarma (afir)
// aynı IR'yi kullandığı için duyulan sesle dosyadaki ses aynıdır.

type Stereo = [Float32Array, Float32Array]
interface SoundPreset { id: string; name: string; mix: 'add' | 'replace'; amount: number; make: () => Stereo }

const silence = (sec: number): Stereo => [new Float32Array(Math.ceil(sec * RATE)), new Float32Array(Math.ceil(sec * RATE))]

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type FilterKind = 'low' | 'high' | 'peak' | 'lowshelf' | 'highshelf'
/** RBJ ikinci derece filtre, yerinde uygular */
function biquad(x: Float32Array, kind: FilterKind, freq: number, q = 0.707, db = 0) {
  const w = (2 * Math.PI * freq) / RATE
  const cos = Math.cos(w)
  const alpha = Math.sin(w) / (2 * q)
  const A = 10 ** (db / 40)
  const s = 2 * Math.sqrt(A) * alpha
  const c: Record<FilterKind, number[]> = {
    low: [(1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha],
    high: [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha],
    peak: [1 + alpha * A, -2 * cos, 1 - alpha * A, 1 + alpha / A, -2 * cos, 1 - alpha / A],
    lowshelf: [A * (A + 1 - (A - 1) * cos + s), 2 * A * (A - 1 - (A + 1) * cos), A * (A + 1 - (A - 1) * cos - s), A + 1 + (A - 1) * cos + s, -2 * (A - 1 + (A + 1) * cos), A + 1 + (A - 1) * cos - s],
    highshelf: [A * (A + 1 + (A - 1) * cos + s), -2 * A * (A - 1 + (A + 1) * cos), A * (A + 1 + (A - 1) * cos - s), A + 1 - (A - 1) * cos + s, 2 * (A - 1 - (A + 1) * cos), A + 1 - (A - 1) * cos - s]
  }
  const [b0, b1, b2, a0, a1, a2] = c[kind]
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0
  for (let i = 0; i < x.length; i++) {
    const y = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0
    x2 = x1
    x1 = x[i]
    y2 = y1
    y1 = y
    x[i] = y
  }
}

function tone(...filters: [FilterKind, number, number?, number?][]): Stereo {
  const ir = silence(0.12)
  for (const ch of ir) {
    ch[0] = 1
    for (const f of filters) biquad(ch, ...f)
  }
  return ir
}

function reverb(decay: number, predelay: number, dark: number): Stereo {
  const ir = silence(predelay + decay)
  ir.forEach((ch, c) => {
    const rnd = random(101 + c * 977)
    const from = Math.round(predelay * RATE)
    let low = 0
    for (let i = from; i < ch.length; i++) {
      const t = (i - from) / RATE
      // Gerçek odalarda tizler daha çabuk söner
      const k = Math.min(1, (2 * Math.PI * (dark + (12000 - dark) * Math.exp((-6 * t) / decay))) / RATE)
      low += k * (rnd() * 2 - 1 - low)
      ch[i] = low * 10 ** ((-3 * t) / decay) * Math.min(1, t / 0.004)
    }
    biquad(ch, 'high', 140)
    const energy = Math.sqrt(ch.reduce((s, v) => s + v * v, 0))
    for (let i = 0; i < ch.length; i++) ch[i] /= energy
  })
  return ir
}

function echo(delay: number, feedback: number, pingpong = false): Stereo {
  const count = Math.ceil(Math.log(0.02) / Math.log(feedback))
  const ir = silence(delay * count + 0.05)
  for (let n = 1; n <= count; n++) {
    const at = Math.round(n * delay * RATE)
    const g = 0.7 * feedback ** (n - 1)
    ir[0][at] += g * (!pingpong || n % 2 ? 1 : 0.15)
    ir[1][at] += g * (!pingpong || n % 2 === 0 ? 1 : 0.15)
  }
  for (const ch of ir) biquad(ch, 'low', 5500)
  return ir
}

export const SOUNDS: SoundPreset[] = [
  { id: 'echo', name: 'Yankı', mix: 'add', amount: 0.5, make: () => echo(0.32, 0.45) },
  { id: 'pingpong', name: 'Sağ-sol yankı', mix: 'add', amount: 0.55, make: () => echo(0.26, 0.55, true) },
  { id: 'studio', name: 'Stüdyo', mix: 'add', amount: 0.3, make: () => reverb(0.6, 0.008, 5000) },
  { id: 'hall', name: 'Konser salonu', mix: 'add', amount: 0.4, make: () => reverb(2.4, 0.025, 3000) },
  { id: 'cathedral', name: 'Katedral', mix: 'add', amount: 0.5, make: () => reverb(5, 0.045, 2000) },
  { id: 'phone', name: 'Telefon', mix: 'replace', amount: 1, make: () => tone(['high', 420], ['high', 420], ['low', 3100], ['low', 3100], ['peak', 1500, 1, 5]) },
  { id: 'radio', name: 'Eski radyo', mix: 'replace', amount: 1, make: () => tone(['high', 250], ['low', 4500], ['peak', 900, 0.8, 6]) },
  { id: 'water', name: 'Su altı', mix: 'replace', amount: 1, make: () => tone(['low', 420], ['low', 420], ['peak', 260, 2, 4]) },
  { id: 'bass', name: 'Güçlü bas', mix: 'replace', amount: 0.7, make: () => tone(['lowshelf', 130, 0.707, 9]) },
  { id: 'bright', name: 'Parlak', mix: 'replace', amount: 0.7, make: () => tone(['highshelf', 4500, 0.707, 7]) }
]

const irCache = new Map<string, Stereo>()

/** Kuru sesi ve efekti istenen oranda içeren tek yanıt */
export function impulse(effect: { id: string; amount: number }): Stereo | null {
  const preset = SOUNDS.find((s) => s.id === effect.id)
  if (!preset || effect.amount <= 0) return null
  if (!irCache.has(preset.id)) irCache.set(preset.id, preset.make())
  const a = Math.min(1, effect.amount)
  const dry = preset.mix === 'add' ? 1 - 0.25 * a : 1 - a
  return irCache.get(preset.id)!.map((ch) => {
    const out = ch.map((v) => v * a)
    out[0] += dry
    return out
  }) as Stereo
}

/** Float WAV; kanallar eşit uzunlukta */
export function wavFile(channels: Float32Array[], rate = RATE): Uint8Array {
  const n = channels.length
  const size = channels[0].length * n * 4
  const buf = new ArrayBuffer(44 + size)
  const v = new DataView(buf)
  const text = (at: number, s: string) => [...s].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)))
  text(0, 'RIFF')
  v.setUint32(4, 36 + size, true)
  text(8, 'WAVEfmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 3, true)
  v.setUint16(22, n, true)
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * n * 4, true)
  v.setUint16(32, n * 4, true)
  v.setUint16(34, 32, true)
  text(36, 'data')
  v.setUint32(40, size, true)
  channels.forEach((ch, c) => ch.forEach((x, i) => v.setFloat32(44 + (i * n + c) * 4, x, true)))
  return new Uint8Array(buf)
}

// --- Dosya olarak hazırlanan ses işlemleri

export const PLAIN: Voice = { stem: 'original', denoise: false, dereverb: false, change: 'none' }
export const EVEN: Mix = { lead: 1, backing: 1, music: 1 }
export const CHANGERS: { id: Voice['change']; name: string; filter: string }[] = [
  { id: 'none', name: 'Kapalı', filter: '' },
  { id: 'deep', name: 'Kalın', filter: 'rubberband=pitch=0.79:pitchq=quality' },
  { id: 'high', name: 'İnce', filter: 'rubberband=pitch=1.38:pitchq=quality' },
  { id: 'robot', name: 'Robot', filter: "afftfilt=real='hypot(re,im)':imag='0':win_size=1024:overlap=0.75" },
  { id: 'megaphone', name: 'Megafon', filter: 'highpass=f=500,highpass=f=500,lowpass=f=3500,volume=9dB,asoftclip=type=tanh:threshold=0.6,equalizer=f=1800:t=q:w=1.2:g=5,volume=-5dB' }
]

/** Boş metin: kaynak ses olduğu gibi kullanılır */
export function voiceKey(v?: Voice): string {
  if (!v) return ''
  if (v.stem === 'mix') return 'mix'
  return [v.stem !== 'original' && v.stem, v.dereverb && 'dr', v.denoise && 'dn', v.change !== 'none' && v.change].filter(Boolean).join('-')
}

// --- Görüntü filtreleri
// 3x4 renk matrisi: önizlemede feColorMatrix, dışa aktarmada colorchannelmixer (alfa sütunu = sabit ek)

export type Matrix = number[]
const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]
const compose = (...ms: Matrix[]): Matrix =>
  ms.reduce((a, b) => {
    const out: Matrix = []
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 4; c++) out.push(b[r * 4] * a[c] + b[r * 4 + 1] * a[4 + c] + b[r * 4 + 2] * a[8 + c] + (c === 3 ? b[r * 4 + 3] : 0))
    return out
  })
const saturate = (s: number): Matrix => {
  const [r, g, b] = [0.2126 * (1 - s), 0.7152 * (1 - s), 0.0722 * (1 - s)]
  return [r + s, g, b, 0, r, g + s, b, 0, r, g, b + s, 0]
}
const contrast = (c: number, lift = 0): Matrix => [c, 0, 0, (1 - c) / 2 + lift, 0, c, 0, (1 - c) / 2 + lift, 0, 0, c, (1 - c) / 2 + lift]
const gains = (r: number, g: number, b: number, or = 0, og = 0, ob = 0): Matrix => [r, 0, 0, or, 0, g, 0, og, 0, 0, b, ob]

export const FILTERS: { id: string; name: string; matrix: Matrix }[] = [
  { id: 'vivid', name: 'Canlı', matrix: compose(saturate(1.4), contrast(1.08)) },
  { id: 'cinema', name: 'Sinematik', matrix: compose(saturate(0.88), contrast(1.14), gains(1.07, 1, 0.86, -0.02, 0.005, 0.06)) },
  { id: 'warm', name: 'Sıcak', matrix: compose(gains(1.08, 1.01, 0.86), saturate(1.08)) },
  { id: 'cool', name: 'Soğuk', matrix: compose(gains(0.9, 1, 1.1), saturate(0.95)) },
  { id: 'mono', name: 'Siyah beyaz', matrix: compose(saturate(0), contrast(1.1)) },
  { id: 'retro', name: 'Nostalji', matrix: compose(saturate(0.55), contrast(0.88), gains(1.06, 0.99, 0.82, 0.04, 0.02, 0.02)) },
  { id: 'fade', name: 'Soluk', matrix: compose(saturate(0.75), contrast(0.8, 0.05)) },
  { id: 'drama', name: 'Dramatik', matrix: compose(saturate(0.7), contrast(1.35, -0.03)) }
]

export function filterMatrix(f?: { id: string; amount: number }): Matrix | null {
  const preset = f && FILTERS.find((x) => x.id === f.id)
  return preset && f.amount > 0 ? preset.matrix.map((v, i) => IDENTITY[i] + (v - IDENTITY[i]) * f.amount) : null
}

// --- Geçişler
// p: 0 -> 1. Değerler FFmpeg xfade'in formülleriyle aynıdır.

interface Look { opacity?: number; transform?: string; clip?: string }
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const pct = (v: number) => `${v * 100}%`
export const TRANSITIONS: { id: string; name: string; xfade: string; look: (p: number) => { from: Look; to: Look } }[] = [
  { id: 'fade', name: 'Çözülme', xfade: 'fade', look: (p) => ({ from: {}, to: { opacity: p } }) },
  {
    id: 'black', name: 'Siyahtan', xfade: 'fadeblack', look: (p) => {
      const a = (1 - p) * smooth(0.8, 1, 1 - p)
      const b = p * (1 - smooth(0.2, 1, 1 - p))
      return { from: { opacity: b < 1 ? Math.min(1, a / (1 - b)) : 0 }, to: { opacity: b } }
    }
  },
  { id: 'slide', name: 'Kaydır', xfade: 'slideleft', look: (p) => ({ from: { transform: `translateX(${pct(-p)})` }, to: { transform: `translateX(${pct(1 - p)})` } }) },
  { id: 'up', name: 'Yukarı', xfade: 'slideup', look: (p) => ({ from: { transform: `translateY(${pct(-p)})` }, to: { transform: `translateY(${pct(1 - p)})` } }) },
  { id: 'wipe', name: 'Perde', xfade: 'wipeleft', look: (p) => ({ from: {}, to: { clip: `inset(0 0 0 ${pct(1 - p)})` } }) }
]

// --- Açılma / kararma

/** Kısa kliplerde açılma ve kararma üst üste binmesin */
export function fades(c: Clip, duration: number): { in: number; out: number } {
  const a = c.fadeIn ?? 0
  const b = c.fadeOut ?? 0
  const k = a + b > duration ? duration / (a + b) : 1
  return { in: a * k, out: b * k }
}
export function fadeLevel(c: Clip, duration: number, t: number): number {
  const f = fades(c, duration)
  return Math.max(0, Math.min(1, f.in ? t / f.in : 1, f.out ? (duration - t) / f.out : 1))
}
