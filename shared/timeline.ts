import type { Clip, ClipChange, MediaItem, Timeline, Track } from './types'
import { PLAIN } from './effects'

export const MIN_CLIP = 0.1
export const MIN_SPEED = 0.25
export const MAX_SPEED = 4
const EPS = 1e-4
/** Fotoğraf ve yazılar bu uzunluktaki hayali kaynağın ortasından başlar, iki yana da uzatılabilir */
export const FREE_LENGTH = 3600

export const uid = () => Math.random().toString(36).slice(2, 10)
export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

export const clipDuration = (c: Clip) => (c.out - c.in) / c.speed
export const clipEnd = (c: Clip) => c.start + clipDuration(c)
export const timelineDuration = (clips: Clip[]) => clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0)
export const sourceTime = (c: Clip, t: number) => c.in + (t - c.start) * c.speed

export const sourceLength = (c: Clip, m?: MediaItem) => (c.text ? FREE_LENGTH : (m?.duration ?? 0))
export const defaultLength = (m: MediaItem) => (m.still ? 4 : m.duration)

export const mainTrack = (tracks: Track[]) => tracks.findLast((t) => t.kind === 'video')!
export const onTrack = (clips: Clip[], trackId: string) =>
  clips.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start)

const patch = (clips: Clip[], changed: Clip[]) => {
  const map = new Map(changed.map((c) => [c.id, c]))
  return clips.map((c) => map.get(c.id) ?? c)
}

/** Boşluksuz art arda dizer */
function pack(sorted: Clip[], from = 0): Clip[] {
  let t = from
  return sorted.map((c) => {
    const next = Math.abs(c.start - t) < 1e-9 ? c : { ...c, start: t }
    t += clipDuration(c)
    return next
  })
}

/** Çakışmaları sağa iterek çözer, boşluklara dokunmaz */
function pushRight(sorted: Clip[]): Clip[] {
  let end = 0
  return sorted.map((c) => {
    const next = c.start < end - EPS ? { ...c, start: end } : c
    end = clipEnd(next)
    return next
  })
}

const isMagnetic = (tl: Timeline, trackId: string, magnet: boolean) => magnet && mainTrack(tl.tracks).id === trackId

/** Bir izi kurallara uygun hale getirir (mıknatıs: boşluksuz, değilse: çakışmasız) */
export function settle(tl: Timeline, trackId: string, magnet: boolean): Timeline {
  const list = onTrack(tl.clips, trackId)
  return { ...tl, clips: patch(tl.clips, isMagnetic(tl, trackId, magnet) ? pack(list) : pushRight(list)) }
}

/** Klibi ize yerleştirir; doluysa araya sokar. Klip yeni de olabilir. */
export function placeClip(tl: Timeline, clip: Clip, trackId: string, start: number, magnet: boolean): Timeline {
  const magnetic = isMagnetic(tl, trackId, magnet)
  const previous = tl.clips.find((c) => c.id === clip.id)
  const rest = tl.clips.filter((c) => c.id !== clip.id)
  let others = onTrack(rest, trackId)
  if (magnetic) others = pack(others)
  start = Math.max(0, start)
  const index = others.filter((o) => o.start + clipDuration(o) / 2 < start).length
  const before = others.slice(0, index)
  const prevEnd = before.length ? clipEnd(before[before.length - 1]) : 0
  const moved = { ...clip, trackId, start: Math.max(start, prevEnd) }
  const list = [...before, moved, ...others.slice(index)]
  const settled = magnetic ? pack(list) : pushRight(list)
  let next: Timeline = { ...tl, clips: patch([...rest, moved], settled) }
  if (previous && previous.trackId !== trackId) next = settle(next, previous.trackId, magnet)
  return next
}

export function splitAt(tl: Timeline, t: number, ids: string[] | null): Timeline {
  const clips = tl.clips.flatMap((c) => {
    if (ids && !ids.includes(c.id)) return [c]
    if (t < c.start + MIN_CLIP / 2 || t > clipEnd(c) - MIN_CLIP / 2) return [c]
    const cut = sourceTime(c, t)
    return [
      { ...c, out: cut, fadeOut: 0 },
      { ...c, id: uid(), in: cut, start: t, fadeIn: 0, transition: undefined }
    ]
  })
  return { ...tl, clips }
}

export function removeClips(tl: Timeline, ids: string[], magnet: boolean): Timeline {
  const next = { ...tl, clips: tl.clips.filter((c) => !ids.includes(c.id)) }
  return settle(next, mainTrack(tl.tracks).id, magnet)
}

/** Kenardan kırpma. t: kenarın çizelgede istenen yeni konumu */
export function trimClip(tl: Timeline, id: string, edge: 'in' | 'out', t: number, sourceDuration: number, magnet: boolean): Timeline {
  const clip = tl.clips.find((c) => c.id === id)
  if (!clip) return tl
  const magnetic = isMagnetic(tl, clip.trackId, magnet)
  const list = onTrack(tl.clips, clip.trackId)
  const i = list.findIndex((c) => c.id === id)
  const minSource = MIN_CLIP * clip.speed
  let next: Clip
  if (edge === 'in') {
    const floor = magnetic || i === 0 ? 0 : clipEnd(list[i - 1])
    const wanted = magnetic ? t : Math.max(t, floor)
    const inPoint = clamp(sourceTime(clip, wanted), 0, clip.out - minSource)
    // Mıknatıslı izde klip yerinde kalır, sonrakiler kayar
    const start = magnetic ? clip.start : clip.start + (inPoint - clip.in) / clip.speed
    next = { ...clip, in: inPoint, start: Math.max(0, start) }
  } else {
    const ceil = magnetic || i === list.length - 1 ? Infinity : list[i + 1].start
    const out = clamp(sourceTime(clip, Math.min(t, ceil)), clip.in + minSource, sourceDuration)
    next = { ...clip, out }
  }
  return settle({ ...tl, clips: patch(tl.clips, [next]) }, clip.trackId, magnet)
}

export function updateClips(tl: Timeline, ids: string[], change: ClipChange, magnet: boolean): Timeline {
  // Değişmeyen ayar geçmişe boş adım yazmasın
  const same = (c: Clip) => (Object.keys(change) as (keyof ClipChange)[]).every((k) => JSON.stringify(c[k]) === JSON.stringify(change[k]))
  if (tl.clips.every((c) => !ids.includes(c.id) || same(c))) return tl
  const clips = tl.clips.map((c) => (ids.includes(c.id) ? { ...c, ...change } : c))
  if (change.speed === undefined) return { ...tl, clips }
  const touched = new Set(tl.clips.filter((c) => ids.includes(c.id)).map((c) => c.trackId))
  return [...touched].reduce((acc, id) => settle(acc, id, magnet), { ...tl, clips } as Timeline)
}

const look = ({ speed, volume, muted, voice, sound, filter, fit, mix, duck, box, text }: Clip) =>
  JSON.stringify([speed, volume, muted, voice, sound, filter, fit ?? 'contain', mix, duck ?? 0, box, text])

/** b, a'nın kesintisiz ve aynı ayarlı devamı mı? */
export const continues = (a: Clip, b: Clip) =>
  a.mediaId === b.mediaId && Math.abs(a.out - b.in) < 1e-3 && Math.abs(clipEnd(a) - b.start) < 1e-3 && !a.fadeOut && !b.fadeIn && !b.transition && look(a) === look(b)

/** Ayarı değişmemiş bölünmeleri tek klip sayar; dışa aktarmayı hafifletir */
export function mergeRuns(sorted: Clip[]): Clip[] {
  const out: Clip[] = []
  for (const c of sorted) {
    const p = out[out.length - 1]
    if (p && continues(p, c)) out[out.length - 1] = { ...p, out: c.out, fadeOut: c.fadeOut }
    else out.push(c)
  }
  return out
}

/**
 * Seçili klipleri birleştirir: aynı izdekiler boşluksuz yan yana gelir,
 * aynı kaynağın kesintisiz devamı olanlar tek klibe dönüşür.
 */
export function joinClips(tl: Timeline, ids: string[], magnet: boolean): Timeline {
  let clips = tl.clips
  for (const track of tl.tracks) {
    const list = onTrack(clips, track.id).filter((c) => ids.includes(c.id))
    if (list.length < 2) continue
    const merged = mergeRuns(pack(list, list[0].start))
    clips = [...clips.filter((c) => !list.some((l) => l.id === c.id)), ...merged]
    clips = settle({ ...tl, clips }, track.id, magnet).clips
  }
  return { ...tl, clips }
}

export function addTrack(tl: Timeline, kind: Track['kind']): { tl: Timeline; track: Track } {
  const track: Track = { id: uid(), kind, muted: false }
  const of = (k: Track['kind']) => tl.tracks.filter((t) => t.kind === k)
  const tracks = kind === 'text' ? [track, ...tl.tracks] : kind === 'video' ? [...of('text'), track, ...of('video'), ...of('audio')] : [...tl.tracks, track]
  return { track, tl: { ...tl, tracks } }
}

/** Videonun sesini ayrı bir ses klibine çıkarır */
export function detachAudio(tl: Timeline, id: string): Timeline {
  const clip = tl.clips.find((c) => c.id === id)
  if (!clip || clip.muted) return tl
  const next = addAudio(tl, clip)
  return { ...next, clips: next.clips.map((c) => (c.id === id ? silent(c) : c)) }
}

const silent = (c: Clip): Clip => ({ ...c, muted: true, voice: undefined, sound: undefined, mix: undefined, duck: undefined })

/** Klibin kopyasını o aralıkta boş olan ilk ses izine koyar, yoksa iz açar */
function addAudio(tl: Timeline, clip: Clip): Timeline {
  const end = clipEnd(clip)
  let next = tl
  let target = tl.tracks.find(
    (t) => t.kind === 'audio' && !tl.clips.some((c) => c.trackId === t.id && c.start < end - EPS && clipEnd(c) > clip.start + EPS)
  )
  if (!target) {
    const added = addTrack(tl, 'audio')
    next = added.tl
    target = added.track
  }
  const audio: Clip = { ...clip, id: uid(), trackId: target.id, filter: undefined, fit: undefined, box: undefined, transition: undefined }
  return { ...next, clips: [...next.clips, audio] }
}

/** Vokali ve müziği ayrı ses kliplerine ayırır */
export function splitStems(tl: Timeline, id: string): Timeline {
  const clip = tl.clips.find((c) => c.id === id)
  if (!clip) return tl
  const voice = clip.voice ?? PLAIN
  const vocals: Clip = { ...clip, muted: false, mix: undefined, voice: { ...voice, stem: 'vocals' } }
  const music: Clip = { ...clip, muted: false, sound: undefined, mix: undefined, voice: { ...PLAIN, stem: 'music' } }
  if (tl.tracks.find((t) => t.id === clip.trackId)?.kind === 'audio')
    return addAudio({ ...tl, clips: tl.clips.map((c) => (c.id === id ? vocals : c)) }, music)
  const next = addAudio(addAudio(tl, vocals), music)
  return { ...next, clips: next.clips.map((c) => (c.id === id ? silent(c) : c)) }
}

/** Klipten verilen kaynak aralıklarını çıkarır, kalanları yan yana dizer */
export function cutRanges(tl: Timeline, id: string, ranges: { from: number; to: number }[], magnet: boolean): Timeline {
  const clip = tl.clips.find((c) => c.id === id)
  if (!clip || !ranges.length) return tl
  const pieces: Clip[] = []
  let from = clip.in
  for (const r of [...ranges, { from: clip.out, to: clip.out }]) {
    if (r.from - from >= MIN_CLIP * clip.speed * 0.5) pieces.push({ ...clip, id: pieces.length ? uid() : clip.id, in: from, out: r.from, fadeIn: 0, fadeOut: 0, transition: undefined })
    from = r.to
  }
  if (!pieces.length) return tl
  pieces[0] = { ...pieces[0], fadeIn: clip.fadeIn, transition: clip.transition }
  pieces[pieces.length - 1] = { ...pieces[pieces.length - 1], fadeOut: clip.fadeOut }
  return settle({ ...tl, clips: tl.clips.flatMap((c) => (c.id === id ? pack(pieces, clip.start) : [c])) }, clip.trackId, magnet)
}

/** Geçişin başladığı önceki klip; bitişik değilse geçiş oynamaz */
export function transitionFrom(tl: Timeline, c: Clip): Clip | null {
  if (c.trackId !== mainTrack(tl.tracks).id) return null
  return tl.clips.find((p) => p.id !== c.id && p.trackId === c.trackId && Math.abs(clipEnd(p) - c.start) < 1e-3) ?? null
}
export const transitionLength = (c: Clip) => Math.min(c.transition?.duration ?? 0, clipDuration(c))

/**
 * Ana izdeki kesme, kaydırma ve hız değişikliğinden sonra otomatik altyazıları
 * söylendikleri ana taşır. Söylendiği bölüm silindiyse altyazı da silinir.
 */
export function followMain(before: Timeline, after: Timeline): Timeline {
  const main = mainTrack(before.tracks).id
  const old = onTrack(before.clips, main)
  if (!after.clips.some((c) => c.caption) || old.every((c) => after.clips.includes(c))) return after
  const covers = (c: Clip | undefined, t: number) => !!c && t >= c.in && t < c.out
  const touched = new Set<string>()
  const clips = after.clips.flatMap((cap) => {
    if (!cap.caption || !before.clips.includes(cap)) return [cap]
    const middle = (cap.start + clipEnd(cap)) / 2
    const from = old.find((c) => middle >= c.start && middle < clipEnd(c))
    if (!from || after.clips.includes(from)) return [cap]
    const at = sourceTime(from, middle)
    // O anı şimdi hangi klip gösteriyor? Aynı dosyanın başka kopyasıyla karışmasın
    const holder = (at: number) => {
      const fits = after.clips.filter((c) => !c.text && c.mediaId === from.mediaId && covers(c, at))
      return fits.find((c) => c.id === from.id) ?? fits.find((c) => !covers(before.clips.find((b) => b.id === c.id), at))
    }
    const to = holder(at)
    if (!to) return []
    const now = (c: Clip, at: number) => c.start + (at - c.in) / c.speed
    const center = now(to, at)
    // Altyazı kesimin üzerindeyse ve iki parça hâlâ bitişikse uzunluğu korunur
    const place = (t: number) => {
      const edge = sourceTime(from, t)
      const other = holder(clamp(edge, from.in, from.out - 1e-6))
      const p = other && now(other, edge)
      return p !== undefined && Math.abs(Math.abs(p - center) - Math.abs(edge - at) / to.speed) < 1e-3 ? p : clamp(now(to, edge), to.start, clipEnd(to))
    }
    const start = place(cap.start)
    const length = Math.max(MIN_CLIP, place(clipEnd(cap)) - start)
    if (Math.abs(start - cap.start) < 1e-6 && Math.abs(length - clipDuration(cap)) < 1e-6) return [cap]
    touched.add(cap.trackId)
    return [{ ...cap, start, out: cap.in + length }]
  })
  return [...touched].reduce((acc, id) => settle(acc, id, false), { ...after, clips } as Timeline)
}

/** Kenarları yakındaki hedeflere yapıştırır; kaydırılmış başlangıcı döndürür */
export function snapStart(start: number, duration: number, targets: number[], tolerance: number): { start: number; line: number | null } {
  let best = tolerance
  let result: { start: number; line: number | null } = { start, line: null }
  for (const t of targets)
    for (const offset of [0, duration]) {
      const d = Math.abs(start + offset - t)
      if (d < best && t - offset >= -EPS) {
        best = d
        result = { start: Math.max(0, t - offset), line: t }
      }
    }
  return result
}
