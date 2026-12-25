import type { Clip, Timeline } from './types'
import { clipDuration, clipEnd, sourceTime } from './timeline'

export const PEAKS_PER_SECOND = 50

export interface Range { from: number; to: number }
export interface QuietOptions {
  /** Klibin yüksek sesine oranla sessiz sayılan seviye (0-1) */
  threshold: number
  /** Çizelgede bundan kısa boşluklara dokunulmaz (sn) */
  min: number
}
const PAD = 0.12

/** Klibin içindeki sessiz bölümler, kaynak zamanıyla. Kelime başı ve sonu yutulmasın diye pay bırakır. */
export function quietRanges(peaks: Uint8Array, c: Clip, opt: QuietOptions): Range[] {
  const a = Math.floor(c.in * PEAKS_PER_SECOND)
  const b = Math.min(peaks.length, Math.ceil(c.out * PEAKS_PER_SECOND))
  const loud = peaks.slice(a, b).sort()[Math.floor((b - a) * 0.95)] ?? 0
  const limit = Math.max(3, loud * opt.threshold)
  const pad = PAD * c.speed
  const out: Range[] = []
  let start = -1
  for (let i = a; i <= b; i++) {
    const quiet = i < b && peaks[i] < limit
    if (quiet && start < 0) start = i
    if (quiet || start < 0) continue
    const from = start === a ? c.in : start / PEAKS_PER_SECOND + pad
    const to = i === b ? c.out : i / PEAKS_PER_SECOND - pad
    if (i - start >= opt.min * c.speed * PEAKS_PER_SECOND && to - from > 0.05) out.push({ from, to })
    start = -1
  }
  // Tamamı sessiz klip silinmez
  return out.length === 1 && out[0].from <= c.in && out[0].to >= c.out ? [] : out
}

const DOWN = 0.2
const UP = 0.5
const LEAD = 0.15
const HOLD = 0.4

/**
 * Konuşma varken müziği kısan ses eğrisi: klibin başından itibaren saniyede 50 değer.
 * Önizleme ve dışa aktarma aynı eğriyi kullanır.
 */
export function duckCurve(tl: Timeline, c: Clip, peaksOf: (c: Clip) => Uint8Array | null | undefined): Float32Array | null {
  if (!c.duck) return null
  const n = Math.ceil(clipDuration(c) * PEAKS_PER_SECOND) + 1
  const speech = new Uint8Array(n)
  const mutedTracks = new Set(tl.tracks.filter((t) => t.muted).map((t) => t.id))
  for (const o of tl.clips) {
    if (o.id === c.id || o.duck || o.muted || o.text || o.volume <= 0 || mutedTracks.has(o.trackId)) continue
    const peaks = peaksOf(o)
    if (!peaks) continue
    const first = Math.max(0, Math.ceil((o.start - c.start) * PEAKS_PER_SECOND))
    const last = Math.min(n - 1, Math.floor((clipEnd(o) - c.start) * PEAKS_PER_SECOND))
    for (let i = first; i <= last; i++)
      if ((peaks[Math.floor(sourceTime(o, c.start + i / PEAKS_PER_SECOND) * PEAKS_PER_SECOND)] ?? 0) * o.volume > 12) {
        const to = Math.min(n - 1, i + Math.round(HOLD * PEAKS_PER_SECOND))
        for (let k = Math.max(0, i - Math.round((LEAD + DOWN) * PEAKS_PER_SECOND)); k <= to; k++) speech[k] = 1
      }
  }
  const out = new Float32Array(n)
  const low = 1 - c.duck
  let g = speech[0] ? low : 1
  for (let i = 0; i < n; i++) {
    g = speech[i] ? Math.max(low, g - c.duck / (DOWN * PEAKS_PER_SECOND)) : Math.min(1, g + c.duck / (UP * PEAKS_PER_SECOND))
    out[i] = g
  }
  return out
}

export function curveAt(curve: Float32Array, t: number): number {
  const x = Math.max(0, Math.min(curve.length - 1, t * PEAKS_PER_SECOND))
  const i = Math.floor(x)
  return curve[i] + ((curve[i + 1] ?? curve[i]) - curve[i]) * (x - i)
}
