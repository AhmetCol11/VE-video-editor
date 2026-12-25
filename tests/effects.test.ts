import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Clip, ExportOptions, MediaItem, Project } from '../shared/types'
import { fadeLevel, filterMatrix, FILTERS, impulse, SOUNDS } from '../shared/effects'
import * as T from '../shared/timeline'
import { exportProject, probe, run } from '../electron/ffmpeg'

const dir = join(import.meta.dirname, '.tmp', `efekt ışık ${process.pid}`)
const cache = join(dir, 'önbellek')
let color: MediaItem, wide: MediaItem, click: MediaItem, song: MediaItem
const gen = (name: string, ...args: string[]) => run('ffmpeg', ['-v', 'error', '-y', ...args, join(dir, name)])
const clip = (m: MediaItem, trackId: string, len: number, more: Partial<Clip> = {}): Clip => ({
  id: T.uid(), mediaId: m.id, trackId, start: 0, in: 0, out: len, speed: 1, volume: 1, muted: false, ...more
})
const render = async (name: string, ...clips: Clip[]) => {
  const p: Project = {
    version: 1, canvas: null, media: [color, wide, click, song], clips,
    tracks: [{ id: 'v', kind: 'video', muted: false }, { id: 'a', kind: 'audio', muted: false }]
  }
  const o: ExportOptions = { output: join(dir, name), format: 'mkv', codec: 'h264', quality: 'high', width: 320, height: 180, fps: 30 }
  await exportProject(p, o, join(dir, 'gecici'), cache, () => {}).done
  return o.output
}
const samples = async (file: string, rate = 48000) => {
  const raw = await run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '2', '-ar', `${rate}`, '-f', 'f32le', '-'])
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))
}
const pixels = async (file: string, x = 160, y = 90) => {
  const raw = await run('ffmpeg', ['-v', 'error', '-i', file, '-vf', `crop=2:2:${x}:${y},scale=1:1,format=rgb24`, '-f', 'rawvideo', '-'])
  return Array.from({ length: raw.length / 3 }, (_, i) => [...raw.subarray(i * 3, i * 3 + 3)])
}
beforeAll(async () => {
  await mkdir(dir, { recursive: true })
  await Promise.all([
    gen('renk.mkv', '-f', 'lavfi', '-i', 'color=0xb06040:s=320x180:r=30:d=2', '-c:v', 'libx264', '-crf', '10', '-pix_fmt', 'yuv420p', '-vf', 'scale=out_color_matrix=bt709', '-colorspace', 'bt709'),
    gen('geniş.mkv', '-f', 'lavfi', '-i', 'color=red:s=640x180:r=30:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'),
    gen('tık.wav', '-f', 'lavfi', '-i', "aevalsrc='0.5*eq(n,4800)|0.5*eq(n,4800)':s=48000:d=1", '-c:a', 'pcm_f32le'),
    gen('şarkı.wav', '-f', 'lavfi', '-i', "aevalsrc='0.2*sin(2*PI*220*t)*(1+sin(6*t))+0.1*(random(0)-0.5)|0.2*sin(2*PI*330*t)':s=44100:d=6")
  ])
  ;[color, wide, click, song] = await Promise.all(['renk.mkv', 'geniş.mkv', 'tık.wav', 'şarkı.wav'].map((f) => probe(join(dir, f))))
})
afterAll(() => rm(dir, { recursive: true, force: true }))

describe('kurallar', () => {
  it('bölünen klipte giriş ve çıkış doğru parçada kalır, birleşince geri gelir', () => {
    const c = clip(click, 'v', 1, { fadeIn: 0.2, fadeOut: 0.3 })
    const tl = { tracks: [{ id: 'v', kind: 'video' as const, muted: false }, { id: 'a', kind: 'audio' as const, muted: false }], clips: [c] }
    const s = T.splitAt(tl, 0.5, null)
    expect(s.clips.map((x) => [x.fadeIn, x.fadeOut])).toEqual([[0.2, 0], [0, 0.3]])
    expect(T.mergeRuns(s.clips)).toHaveLength(1)
    expect(T.mergeRuns(s.clips)[0]).toMatchObject({ in: 0, out: 1, fadeIn: 0.2, fadeOut: 0.3 })
    expect(T.mergeRuns([s.clips[0], { ...s.clips[1], filter: { id: 'mono', amount: 1 } }])).toHaveLength(2)
  })
  it('vokal ve müzik ayrı izlere bölünür', () => {
    const c = clip(song, 'v', 5)
    const r = T.splitStems({ tracks: [{ id: 'v', kind: 'video', muted: false }, { id: 'a', kind: 'audio', muted: false }], clips: [c] }, c.id)
    expect(r.clips.map((x) => [x.muted, x.voice?.stem])).toEqual([[true, undefined], [false, 'vocals'], [false, 'music']])
    expect(new Set(r.clips.map((x) => x.trackId)).size).toBe(3)
  })
  it('geçişler kısa klipte üst üste binmez', () => {
    const c = clip(click, 'v', 1, { fadeIn: 2, fadeOut: 2 })
    expect(fadeLevel(c, 1, 0.5)).toBeCloseTo(1)
    expect(fadeLevel(c, 1, 0)).toBe(0)
  })
  it('hiçbir ses efekti sesi patlatmaz veya bozuk değer üretmez', () => {
    // En güçlüsü +7 dB'lik tiz rafı (2,24 kat)
    for (const s of SOUNDS) for (const ch of impulse({ id: s.id, amount: 1 })!) {
      expect(ch.every(Number.isFinite), s.id).toBe(true)
      expect(Math.sqrt(ch.reduce((a, v) => a + v * v, 0)), s.id).toBeLessThan(2.4)
    }
  })
})

describe.concurrent('dışa aktarma önizlemeyle aynı', () => {
  it.each(['echo', 'hall', 'phone'])('ses efekti: %s', async (id) => {
    // Tek tıklamanın çıktısı, önizlemenin kullandığı yanıtın kendisi olmalı
    const len = 4
    const out = await render(`efekt-${id}.mkv`, clip(click, 'a', 1, { sound: { id, amount: 0.6 } }), clip(color, 'v', 2), clip(color, 'v', 2, { start: 2 }))
    const x = await samples(out)
    const [l] = impulse({ id, amount: 0.6 })!
    let err = 0, ref = 0
    // AAC kodlaması kayıplı ve ~21 ms'lik bloklar halinde: 10 ms'lik enerjiler karşılaştırılır
    for (let t = 0; t < 1.5; t += 0.05) {
      let want = 0
      for (let i = Math.floor(t * 48000); i < Math.min(l.length, (t + 0.05) * 48000); i++) want += (0.5 * l[i]) ** 2
      let got = 0
      for (let i = Math.floor((0.1 + t) * 48000); i < (0.1 + t + 0.05) * 48000; i++) got += (x[i * 2] ?? 0) ** 2
      err += Math.abs(Math.sqrt(want) - Math.sqrt(got))
      ref += Math.sqrt(want)
    }
    expect(err / ref).toBeLessThan(0.25)
    expect(x.length / 96000).toBeCloseTo(len, 1)
  })
  it.each(FILTERS.map((f) => f.id))('görüntü filtresi: %s', async (id) => {
    const [plain] = await pixels(color.path)
    const m = filterMatrix({ id, amount: 0.8 })!
    const want = [0, 4, 8].map((r) => Math.min(255, Math.max(0, m[r] * plain[0] + m[r + 1] * plain[1] + m[r + 2] * plain[2] + m[r + 3] * 255)))
    const got = (await pixels(await render(`filtre-${id}.mkv`, clip(color, 'v', 0.2, { filter: { id, amount: 0.8 } }))))[2]
    got.forEach((v, i) => expect(Math.abs(v - want[i]), `${got} ~ ${want.map(Math.round)}`).toBeLessThan(5))
  })
  it('yumuşak giriş/çıkış ve kırparak doldurma', async () => {
    const px = await pixels(await render('gecis.mkv', clip(color, 'v', 2, { fadeIn: 0.5, fadeOut: 0.5 })))
    expect(px[0][0]).toBeLessThan(20)
    expect(px[30][0]).toBeGreaterThan(150)
    expect(px[59][0]).toBeLessThan(25)
    const [fit, fill] = await Promise.all([render('sigdir.mkv', clip(wide, 'v', 1)), render('doldur.mkv', clip(wide, 'v', 1, { fit: 'cover' }))])
    expect((await pixels(fit, 160, 10))[5][0]).toBeLessThan(20)
    expect((await pixels(fill, 160, 10))[5][0]).toBeGreaterThan(200)
  })
})
