import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Clip, ExportOptions, MediaItem, Project } from '../shared/types'
import { exportProject, makeProxy, makeVisuals, probe, run } from '../electron/ffmpeg'

// Proje yolu zaten "ı" içeriyor; dosya adlarına da Türkçe karakter, boşluk ve tırnak ekliyoruz.
const dir = join(import.meta.dirname, '.tmp', `İş ğüşöçı'${process.pid}`)
let red: MediaItem, blue: MediaItem, tone: MediaItem, hdr: MediaItem

const gen = (name: string, ...args: string[]) => run('ffmpeg', ['-v', 'error', '-y', ...args, join(dir, name)])
const clip = (id: string, m: MediaItem, trackId: string, start: number, a: number, b: number, more: Partial<Clip> = {}): Clip => ({
  id, mediaId: m.id, trackId, start, in: a, out: b, speed: 1, volume: 1, muted: false, ...more
})
const project = (...clips: Clip[]): Project => ({
  version: 1, canvas: { width: 320, height: 180, fps: 30 }, media: [red, blue, tone, hdr],
  tracks: [{ id: 'v2', kind: 'video', muted: false }, { id: 'v1', kind: 'video', muted: false }, { id: 'a1', kind: 'audio', muted: false }],
  clips
})
const options = (name: string, more: Partial<ExportOptions> = {}): ExportOptions => ({
  output: join(dir, name), format: 'mp4', codec: 'h264', quality: 'balanced', width: 320, height: 180, fps: 30, ...more
})
const render = async (p: Project, o: ExportOptions) => {
  let last = 0
  await exportProject(p, o, join(dir, 'gecici'), join(dir, 'önbellek'), (x) => (last = x.ratio)).done
  return { info: await probe(o.output), last }
}
/** Her karenin orta pikseli: r, b veya k (siyah) */
const colors = async (file: string, crop = '2:2:160:90') => {
  const raw = await run('ffmpeg', ['-v', 'error', '-i', file, '-vf', `crop=${crop},scale=1:1,format=rgb24`, '-f', 'rawvideo', '-'])
  let s = ''
  for (let i = 0; i < raw.length; i += 3) s += raw[i] > 120 ? 'r' : raw[i + 2] > 120 ? 'b' : 'k'
  return s
}
const loudness = async (file: string, from: number, len: number) => {
  const raw = await run('ffmpeg', ['-v', 'error', '-ss', `${from}`, '-t', `${len}`, '-i', file, '-ac', '1', '-f', 's16le', '-'])
  let max = 0
  for (let i = 0; i + 1 < raw.length; i += 2) max = Math.max(max, Math.abs(raw.readInt16LE(i)))
  return max / 32768
}

beforeAll(async () => {
  await mkdir(dir, { recursive: true })
  await Promise.all([
    gen('kırmızı video.mp4', '-f', 'lavfi', '-i', 'color=red:s=320x180:r=30:d=4', '-f', 'lavfi', '-i', 'sine=440:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'),
    gen('mavi dikey.mp4', '-f', 'lavfi', '-i', 'color=blue:s=180x320:r=25:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'),
    gen('şarkı.wav', '-f', 'lavfi', '-i', 'sine=880:d=6'),
    gen('iphone.mov', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=2,format=yuv420p10le,setparams=color_trc=arib-std-b67:color_primaries=bt2020:colorspace=bt2020nc', '-c:v', 'libx265', '-x265-params', 'log-level=error')
  ])
  ;[red, blue, tone, hdr] = await Promise.all(['kırmızı video.mp4', 'mavi dikey.mp4', 'şarkı.wav', 'iphone.mov'].map((f) => probe(join(dir, f))))
})
afterAll(() => rm(dir, { recursive: true, force: true }))

describe.concurrent('medya okuma', () => {
  it('bilgileri doğru okur', () => {
    expect(red).toMatchObject({ kind: 'video', width: 320, height: 180, fps: 30, hasAudio: true, needsProxy: false })
    expect(blue).toMatchObject({ hasAudio: false, height: 320 })
    expect(tone).toMatchObject({ kind: 'audio', needsProxy: false })
    expect(hdr).toMatchObject({ hdr: true, needsProxy: true })
  })
  it('HEVC/HDR için oynatılabilir kopya, dalga formu ve film şeridi üretir', async () => {
    const cache = join(dir, 'önbellek')
    const copy = await probe(await makeProxy(hdr, cache))
    expect(copy.needsProxy).toBe(false)
    expect(copy.duration).toBeCloseTo(2, 1)
    const v = await makeVisuals(red, cache, (p) => p)
    expect(Math.max(...v.peaks!)).toBeGreaterThan(10)
    expect(v.strip!.count).toBe(4)
    expect(existsSync(v.strip!.url)).toBe(true)
  })
})

describe.concurrent('dışa aktarma', () => {
  it('kesimlerde siyah kare bırakmaz, kare sayısı tam tutar', async () => {
    const o = options('çıktı.mp4')
    const { info, last } = await render(project(clip('a', red, 'v1', 0, 1, 2), clip('b', blue, 'v1', 1, 0.5, 2.5, { speed: 2 }), clip('c', red, 'v1', 2, 3, 4)), o)
    expect(await colors(o.output)).toBe('r'.repeat(30) + 'b'.repeat(30) + 'r'.repeat(30))
    expect(info.duration).toBeCloseTo(3, 1)
    expect(last).toBeGreaterThan(0.9)
    expect(await loudness(o.output, 0.2, 0.5)).toBeGreaterThan(0.05)
    expect(await loudness(o.output, 1.2, 0.5)).toBeLessThan(0.01)
  })
  it('üst iz altını kapatmadan bindirilir, boşluklar siyah kalır (MKV + HEVC)', async () => {
    const o = options('katman.mkv', { format: 'mkv', codec: 'hevc' })
    await render(project(clip('a', red, 'v1', 0, 0, 2), clip('b', blue, 'v2', 1, 0, 2)), o)
    expect(await colors(o.output)).toBe('r'.repeat(30) + 'b'.repeat(60))
    // Dikey videonun yanlarında alttaki kırmızı görünmeli, alt klip bitince siyah
    expect(await colors(o.output, '2:2:10:90')).toBe('r'.repeat(60) + 'k'.repeat(30))
  })
  it('yalnızca ses ve HDR kaynakla da çalışır', async () => {
    const o = options('ses.mp4')
    const r = await render(project(clip('s', tone, 'a1', 1, 0, 2, { speed: 0.25, volume: 2 })), o)
    expect(r.info.duration).toBeCloseTo(9, 1)
    expect(await loudness(o.output, 0.1, 0.7)).toBeLessThan(0.01)
    expect(await loudness(o.output, 8, 0.7)).toBeGreaterThan(0.1)
    expect((await render(project(clip('h', hdr, 'v1', 0, 0, 2)), options('hdr.mp4'))).info.hdr).toBe(false)
  })
  it('150 kliplik projeyi kaldırır', async () => {
    const clips = Array.from({ length: 150 }, (_, i) => clip(`k${i}`, i % 2 ? blue : red, 'v1', i * 0.2, 1, 1.2))
    const { info } = await render(project(...clips), options('çok.mp4'))
    expect(info.duration).toBeCloseTo(30, 1)
  })
  it('kaynağın üzerine yazmayı reddeder', async () => {
    const before = (await readFile(red.path)).length
    await expect(render(project(clip('a', red, 'v1', 0, 0, 1)), { ...options('x'), output: red.path.replace('.mp4', '.MP4') })).rejects.toThrow(/üzerine/)
    expect((await readFile(red.path)).length).toBe(before)
  })
  it('iptal edilince yarım dosya bırakmaz', async () => {
    const o = options('iptal/iptal.mp4', { width: 3840, height: 2160 })
    await mkdir(join(dir, 'iptal'))
    const job = exportProject(project(clip('a', red, 'v1', 0, 0, 4), clip('b', red, 'v2', 0, 0, 4)), o, join(dir, 'gecici'), join(dir, 'önbellek'), () => {})
    setTimeout(job.cancel, 400)
    await job.done
    expect(await readdir(join(dir, 'iptal'))).toEqual([])
  })
})
