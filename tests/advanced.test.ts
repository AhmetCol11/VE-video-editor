import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Clip, ExportOptions, MediaItem, Project, TextLayer, Timeline } from '../shared/types'
import { curveAt, duckCurve, quietRanges } from '../shared/audio'
import { chunks, toLines, toSrt } from '../shared/captions'
import * as T from '../shared/timeline'
import { exportProject, loudness, makeVisuals, probe, run } from '../electron/ffmpeg'

const dir = join(import.meta.dirname, '.tmp', `ileri ışık ${process.pid}`)
const cache = join(dir, 'önbellek')
let red: MediaItem, blue: MediaItem, photo: MediaItem, turned: MediaItem, logo: MediaItem, talk: MediaItem, music: MediaItem
const gen = (name: string, ...args: string[]) => run('ffmpeg', ['-v', 'error', '-y', ...args, join(dir, name)])
const V = { id: 'v', kind: 'video' as const, muted: false }
const UP = { id: 'u', kind: 'video' as const, muted: false }
const A = { id: 'a', kind: 'audio' as const, muted: false }
const X = { id: 'x', kind: 'text' as const, muted: false }
const clip = (m: MediaItem, trackId: string, len: number, more: Partial<Clip> = {}): Clip => {
  const from = m.still ? 1800 : (more.in ?? 0)
  return { id: T.uid(), mediaId: m.id, trackId, start: 0, speed: 1, volume: 1, muted: false, ...more, in: from, out: from + len }
}
const render = async (name: string, clips: Clip[], texts: TextLayer[] = []) => {
  const p: Project = { version: 1, canvas: null, media: [red, blue, photo, turned, logo, talk, music], clips, tracks: [X, UP, V, A, { ...A, id: 'b' }] }
  const o: ExportOptions = { output: join(dir, name), format: 'mkv', codec: 'h264', quality: 'high', width: 320, height: 180, fps: 30 }
  await exportProject(p, o, join(dir, 'gecici'), cache, () => {}, texts).done
  return o.output
}
const pixels = async (file: string, x = 160, y = 90) => {
  const raw = await run('ffmpeg', ['-v', 'error', '-i', file, '-vf', `crop=2:2:${x}:${y},scale=1:1,format=rgb24`, '-f', 'rawvideo', '-'])
  return Array.from({ length: raw.length / 3 }, (_, i) => [...raw.subarray(i * 3, i * 3 + 3)])
}
const near = (a: number[], b: number[], tolerance = 14) => a.forEach((v, i) => expect(Math.abs(v - b[i]), `${a} ~ ${b}`).toBeLessThanOrEqual(tolerance))
const [RED, BLUE, GREEN] = [[200, 0, 0], [0, 0, 200], [0, 200, 0]]
const flat = (name: string, color: string, size: string, len: number) =>
  gen(name, '-f', 'lavfi', '-i', `color=${color}:s=${size}:r=30:d=${len}`, '-c:v', 'libx264', '-crf', '8', '-pix_fmt', 'yuv420p', '-vf', 'scale=out_color_matrix=bt709', '-colorspace', 'bt709')

beforeAll(async () => {
  await mkdir(dir, { recursive: true })
  await Promise.all([
    flat('kırmızı.mp4', '0xC80000', '320x180', 2), flat('mavi.mp4', '0x0000C8', '320x180', 2),
    gen('foto.png', '-f', 'lavfi', '-i', 'color=0x00C800:s=640x360', '-frames:v', '1'),
    gen('düz.jpg', '-f', 'lavfi', '-i', 'color=0x00C800:s=400x200', '-frames:v', '1'),
    gen('logo.png', '-f', 'lavfi', '-i', 'color=0x00C800:s=320x180,format=rgba,geq=r=0:g=200:b=0:a=if(lt(X\\,160)\\,255\\,0)', '-frames:v', '1'),
    gen('konuşma.wav', '-f', 'lavfi', '-i', "aevalsrc='0.5*sin(2*PI*300*t)*(between(t,1,2)+between(t,4,5))':s=48000:d=6"),
    gen('müzik.wav', '-f', 'lavfi', '-i', "aevalsrc='0.1*sin(2*PI*1000*t)':s=48000:d=6")
  ])
  // Telefonların yazdığı "90 derece çevir" bilgisi
  const jpg = await readFile(join(dir, 'düz.jpg'))
  const exif = Buffer.from('FFE1002245786966000049492A00080000000100120103000100000006000000000000000000'.slice(0, 72), 'hex')
  await writeFile(join(dir, 'dönük.jpg'), Buffer.concat([jpg.subarray(0, 2), exif, jpg.subarray(2)]))
  ;[red, blue, photo, turned, logo, talk, music] = await Promise.all(['kırmızı.mp4', 'mavi.mp4', 'foto.png', 'dönük.jpg', 'logo.png', 'konuşma.wav', 'müzik.wav'].map((f) => probe(join(dir, f))))
})
afterAll(() => rm(dir, { recursive: true, force: true }))

describe('kurallar', () => {
  const caption = (start: number, len: number): Clip => ({ id: T.uid(), mediaId: '', trackId: 'x', start, in: 1800, out: 1800 + len, speed: 1, volume: 1, muted: true, caption: true, text: { value: `${start}`, font: 'x', size: 0.1, color: '#ffffff', style: 'box', x: 0.5, y: 0.8 } })
  const base = (): Timeline => ({ tracks: [X, V, A], clips: [clip({ id: 'm' } as MediaItem, 'v', 10, { id: 'ana' }), caption(1, 1), caption(4, 1), caption(8, 1)] })
  const starts = (t: Timeline) => t.clips.filter((c) => c.caption).map((c) => c.start)

  it('ortadan bölüm silinince altyazılar videoyla kayar, silinen bölümünki gider', () => {
    const a = base()
    const cut = T.followMain(a, T.cutRanges(a, 'ana', [{ from: 3, to: 6 }], true))
    expect(starts(cut)).toEqual([1, 5])
  })
  it('hızlandırma, baştan kırpma ve öne klip ekleme altyazıyı doğru yere taşır', () => {
    const a = base()
    const fast = T.followMain(a, T.updateClips(a, ['ana'], { speed: 2 }, true))
    expect(starts(fast)).toEqual([0.5, 2, 4])
    expect(T.clipDuration(fast.clips[1])).toBeCloseTo(0.5)
    expect(starts(T.followMain(a, T.trimClip(a, 'ana', 'in', 3, 10, true)))).toEqual([1, 5])
    const extra = clip({ id: 'n' } as MediaItem, 'v', 2)
    expect(starts(T.followMain(a, T.placeClip(a, extra, 'v', 0, true)))).toEqual([3, 6, 10])
  })
  it('bölme ve filtre altyazıyı oynatmaz', () => {
    const a = base()
    expect(starts(T.followMain(a, T.splitAt(a, 4.5, ['ana'])))).toEqual([1, 4, 8])
    expect(starts(T.followMain(a, T.updateClips(a, ['ana'], { fit: 'cover' }, true)))).toEqual([1, 4, 8])
  })
  it('sessiz bölümler konuşmaya pay bırakılarak bulunur', () => {
    const peaks = new Uint8Array(500).fill(200)
    peaks.fill(1, 100, 200)
    peaks.fill(1, 300, 310)
    const c = clip({ id: 'm' } as MediaItem, 'v', 10)
    const r = quietRanges(peaks, c, { threshold: 0.1, min: 0.6 })
    expect(r).toHaveLength(1)
    expect(r[0].from).toBeCloseTo(2.12)
    expect(r[0].to).toBeCloseTo(3.88)
    expect(quietRanges(new Uint8Array(500), c, { threshold: 0.1, min: 0.6 })).toEqual([])
  })
  it('altyazı satırları okunur uzunlukta ve çakışmasız', () => {
    const words = 'Merhaba arkadaşlar, bugün yeni bir program göstereceğim. Önce videoyu sürüklüyoruz.'.split(' ').map((text, i) => ({ text, start: i * 0.4, end: i * 0.4 + 0.4 }))
    const lines = toLines(words, 30)
    expect(lines.every((l) => l.text.length <= 30)).toBe(true)
    expect(lines.map((l) => l.text).join(' ')).toBe(words.map((w) => w.text).join(' '))
    expect(Math.min(...lines.map((l) => l.text.length))).toBeGreaterThan(12)
    lines.slice(1).forEach((l, i) => expect(l.start).toBeGreaterThanOrEqual(lines[i].end))
    expect(toSrt([{ start: 3661.5, end: 3662, text: 'ığüş' }])).toBe('1\r\n01:01:01,500 --> 01:01:02,000\r\nığüş\r\n')
  })
  it('uzun ses sessiz yerlerinden bölünür', () => {
    const peaks = new Float32Array(50 * 70).fill(0.5)
    peaks.fill(0, 50 * 20, 50 * 21)
    const c = chunks(peaks, 50)
    expect(c[0].to / 50).toBeGreaterThan(20)
    expect(c[0].to / 50).toBeLessThan(21)
    expect(c.every((p) => p.to - p.from <= 29 * 50)).toBe(true)
    expect(c.at(-1)!.to).toBe(peaks.length)
  })
  it('yazı izi en üstte, yeni video izi yazıların altında açılır', () => {
    const t = T.addTrack(T.addTrack({ tracks: [V, A], clips: [] }, 'text').tl, 'video').tl
    expect(t.tracks.map((k) => k.kind)).toEqual(['text', 'video', 'video', 'audio'])
  })
})

describe.concurrent('dışa aktarma', () => {
  const pair = (id: string) => [clip(red, 'v', 1), clip(blue, 'v', 1, { start: 1, transition: { id, duration: 1 } })]
  it('çözülme geçişi süreyi ve kesim yerini bozmaz', async () => {
    const px = await pixels(await render('cozulme.mkv', pair('fade')))
    expect(px).toHaveLength(60)
    near(px[28], RED)
    near(px[45], [100, 0, 100])
    near(px[59], BLUE, 20)
  })
  it('kaynak bitince geçişte son kare donar', async () => {
    const px = await pixels(await render('donma.mkv', [clip(red, 'v', 1, { in: 1 }), clip(blue, 'v', 1, { start: 1, transition: { id: 'fade', duration: 1 } })]))
    expect(px).toHaveLength(60)
    near(px[45], [100, 0, 100])
  })
  it('kaydırma ve perde yönü önizlemeyle aynı', async () => {
    for (const id of ['slide', 'wipe']) {
      const file = await render(`${id}.mkv`, pair(id))
      near((await pixels(file, 40))[45], RED)
      near((await pixels(file, 280))[45], BLUE)
    }
  })
  it('bitişik olmayan klipte geçiş yok sayılır', async () => {
    const px = await pixels(await render('bosluk.mkv', [clip(red, 'v', 1), clip(blue, 'v', 1, { start: 1.5, transition: { id: 'fade', duration: 0.5 } })]))
    near(px[40], [0, 0, 0])
    near(px[47], BLUE)
  })
  it('fotoğraf istenen sürede durur, aynı fotoğraf iki kez kullanılabilir', async () => {
    expect(photo).toMatchObject({ still: true, width: 640, height: 360, hasAudio: false })
    const px = await pixels(await render('foto.mkv', [clip(photo, 'v', 1), clip(red, 'v', 0.5, { start: 1 }), clip(photo, 'v', 0.5, { start: 1.5 })]))
    expect(px).toHaveLength(60)
    near(px[29], GREEN)
    near(px[35], RED)
    near(px[59], GREEN)
  })
  it('telefonun döndürme bilgisi uygulanır', async () => {
    expect([turned.width, turned.height]).toEqual([200, 400])
    const file = await render('donuk.mkv', [clip(turned, 'v', 0.5)])
    near((await pixels(file, 160, 10))[5], GREEN)
    near((await pixels(file, 60, 90))[5], [0, 0, 0])
    const v = await makeVisuals(turned, cache, (p) => p)
    expect(v.strip).toMatchObject({ count: 1, width: 36 })
  })
  it('saydam logo köşeye küçülür, altındaki video görünür', async () => {
    const file = await render('logo.mkv', [clip(red, 'v', 1), clip(logo, 'u', 1, { box: { x: 0.75, y: 0.25, scale: 0.5 } })])
    near((await pixels(file, 180, 45))[10], GREEN)
    near((await pixels(file, 300, 45))[10], RED)
    near((await pixels(file, 100, 140))[10], RED)
  })
  it('yazı katmanı tam karesinde girer ve çıkar', async () => {
    const png = async (color: string) => new Uint8Array(await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=${color}:s=80x40,format=rgba`, '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', '-']))
    const layer: TextLayer = { x: 120, y: 70, images: [await png('black@0'), await png('0x00C800')], runs: [[0, 7], [1, 13], [0, 20], [1, 1], [0, 19]] }
    const file = await render('yazi.mkv', [clip(red, 'v', 2)], [layer])
    const px = await pixels(file)
    const shown = px.map((p, i) => (p[1] > 100 ? i : -1)).filter((i) => i >= 0)
    expect(shown).toEqual([...Array.from({ length: 13 }, (_, i) => i + 7), 40])
    near((await pixels(file, 60))[10], RED)
  })
  it('konuşurken müzik kısılır, susunca geri gelir', async () => {
    const clips = [clip(talk, 'a', 6), clip(music, 'b', 6, { duck: 0.8 })]
    const file = await render('kisma.mkv', clips)
    const raw = await run('ffmpeg', ['-v', 'error', '-i', file, '-af', 'bandpass=f=1000:width_type=h:w=100,bandpass=f=1000:width_type=h:w=100,bandpass=f=1000:width_type=h:w=100', '-ac', '1', '-ar', '8000', '-f', 'f32le', '-'])
    const x = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))
    const level = (t: number) => Math.max(...x.slice((t - 0.1) * 8000, (t + 0.1) * 8000).map(Math.abs))
    expect(level(1.5) / level(0.3)).toBeCloseTo(0.2, 1)
    expect(level(3.3) / level(0.3)).toBeCloseTo(1, 1)
    const { peaks } = await makeVisuals(talk, cache, (p) => p)
    const curve = duckCurve({ tracks: [V, A, { ...A, id: 'b' }], clips }, clips[1], () => peaks)!
    expect(curveAt(curve, 1.5)).toBeCloseTo(0.2)
    expect(curveAt(curve, 3.3)).toBeCloseTo(1)
  })
  it('ses yüksekliği ölçülür', async () => {
    // 1 kHz sinüste LUFS tanım gereği tepe - 3 dB civarıdır; iki kanala açılmadığı için tek kanal
    expect(await loudness(music.path, 0, 6)).toBeCloseTo(-23, 0)
    expect(await loudness(talk.path, 2.2, 1.5)).toBeNull()
  })
})
