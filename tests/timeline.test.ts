import { describe, expect, it } from 'vitest'
import type { Clip, Timeline } from '../shared/types'
import * as T from '../shared/timeline'

const clip = (id: string, start: number, len: number, more: Partial<Clip> = {}): Clip => ({
  id, trackId: 'v', mediaId: 'm', start, in: 0, out: len, speed: 1, volume: 1, muted: false, ...more
})
const tl = (...clips: Clip[]): Timeline => ({
  tracks: [{ id: 'v', kind: 'video', muted: false }, { id: 'a', kind: 'audio', muted: false }], clips
})
const layout = (t: Timeline, track = 'v') => T.onTrack(t.clips, track).map((c) => [c.id, c.start, T.clipEnd(c)])

describe('çizelge', () => {
  it('böler ve kaynak aralığını hıza göre hesaplar', () => {
    const r = T.splitAt(tl(clip('x', 2, 8, { speed: 2 })), 4, null)
    const [a, b] = T.onTrack(r.clips, 'v')
    expect([a.in, a.out, b.in, b.out, b.start]).toEqual([0, 4, 4, 8, 4])
  })
  it('kenara çok yakın bölmeyi yok sayar', () => {
    expect(T.splitAt(tl(clip('x', 0, 5)), 0.01, null).clips).toHaveLength(1)
  })
  it('mıknatıs açıkken silince boşluğu kapatır, kapalıyken bırakır', () => {
    const t = tl(clip('a', 0, 2), clip('b', 2, 3), clip('c', 5, 1))
    expect(layout(T.removeClips(t, ['b'], true))).toEqual([['a', 0, 2], ['c', 2, 3]])
    expect(layout(T.removeClips(t, ['b'], false))).toEqual([['a', 0, 2], ['c', 5, 6]])
  })
  it('sürükleyerek sıra değiştirir', () => {
    const t = tl(clip('a', 0, 10), clip('b', 10, 10))
    expect(layout(T.placeClip(t, t.clips[0], 'v', 6, true)).map((x) => x[0])).toEqual(['b', 'a'])
    expect(layout(T.placeClip(t, t.clips[0], 'v', 3, true)).map((x) => x[0])).toEqual(['a', 'b'])
  })
  it('mıknatıs kapalıyken çakışmayı sağa iter', () => {
    const t = tl(clip('a', 0, 4), clip('b', 6, 4))
    expect(layout(T.placeClip(t, clip('n', 0, 5), 'v', 5, false))).toEqual([['a', 0, 4], ['n', 5, 10], ['b', 10, 14]])
  })
  it('ize taşınınca eski izi toplar', () => {
    const t = tl(clip('a', 0, 2), clip('b', 2, 2))
    const r = T.placeClip(t, t.clips[0], 'a', 7, true)
    expect(layout(r)).toEqual([['b', 0, 2]])
    expect(layout(r, 'a')).toEqual([['a', 7, 9]])
  })
  it('kırpma kaynağın ve komşunun dışına taşmaz', () => {
    const t = tl(clip('a', 0, 4), clip('b', 5, 4))
    expect(layout(T.trimClip(t, 'a', 'out', 99, 20, false))[0]).toEqual(['a', 0, 5])
    expect(layout(T.trimClip(t, 'b', 'out', 99, 6, false))[1]).toEqual(['b', 5, 11])
    expect(layout(T.trimClip(t, 'a', 'out', -5, 20, false))[0][2]).toBeCloseTo(T.MIN_CLIP)
  })
  it('mıknatıslı baştan kırpma klibi yerinde tutar', () => {
    const r = T.trimClip(tl(clip('a', 0, 4), clip('b', 4, 4)), 'b', 'in', 5, 20, true)
    expect(layout(r)).toEqual([['a', 0, 4], ['b', 4, 7]])
  })
  it('hız değişince sonrakiler kayar', () => {
    const r = T.updateClips(tl(clip('a', 0, 4), clip('b', 4, 4)), ['a'], { speed: 0.5 }, true)
    expect(layout(r)).toEqual([['a', 0, 8], ['b', 8, 12]])
  })
  it('bölüneni yeniden birleştirir', () => {
    const s = T.splitAt(tl(clip('x', 0, 10)), 4, null)
    const r = T.joinClips(s, s.clips.map((c) => c.id), true)
    expect(r.clips).toHaveLength(1)
    expect(r.clips[0]).toMatchObject({ in: 0, out: 10 })
  })
  it('sesi ayırınca dolu izi atlayıp yeni iz açar', () => {
    const t = tl(clip('x', 0, 5), clip('ses', 2, 5, { trackId: 'a' }))
    const r = T.detachAudio(t, 'x')
    expect(r.tracks).toHaveLength(3)
    expect(r.clips.find((c) => c.id === 'x')!.muted).toBe(true)
    expect(T.detachAudio(r, 'x')).toBe(r)
  })
  it('yakındaki kenara yapışır', () => {
    expect(T.snapStart(4.9, 2, [5, 20], 0.2)).toEqual({ start: 5, line: 5 })
    expect(T.snapStart(3.1, 2, [5], 0.2)).toEqual({ start: 3, line: 5 })
    expect(T.snapStart(1, 2, [9], 0.2).line).toBeNull()
  })
})
