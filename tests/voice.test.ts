import { existsSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MediaItem, Voice } from '../shared/types'
import { PLAIN, voiceKey } from '../shared/effects'
import { probe, run } from '../electron/ffmpeg'
import { exportProject } from '../electron/ffmpeg'
import { transcribe } from '../electron/captions'
import { VoiceEngine } from '../electron/voice'

const root = join(import.meta.dirname, '..')
const dir = join(import.meta.dirname, '.tmp', `ses ışık ${process.pid}`)
const cache = join(dir, 'önbellek')
let click: MediaItem, song: MediaItem
const gen = (name: string, ...args: string[]) => run('ffmpeg', ['-v', 'error', '-y', ...args, join(dir, name)])
const samples = async (file: string, rate = 48000) => {
  const raw = await run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '2', '-ar', `${rate}`, '-f', 'f32le', '-'])
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))
}
const energy = (x: Float32Array, from: number, to: number) => {
  let s = 0
  for (let i = Math.floor(from * 96000); i < Math.min(x.length, to * 96000); i++) s += x[i] * x[i]
  return s
}

beforeAll(async () => {
  await mkdir(dir, { recursive: true })
  await Promise.all([
    gen('tık.wav', '-f', 'lavfi', '-i', "aevalsrc='0.5*eq(n,4800)|0.5*eq(n,4800)':s=48000:d=1", '-c:a', 'pcm_f32le'),
    gen('şarkı.wav', '-f', 'lavfi', '-i', "aevalsrc='0.2*sin(2*PI*220*t)*(1+sin(6*t))+0.1*(random(0)-0.5)|0.2*sin(2*PI*330*t)':s=44100:d=6")
  ])
  ;[click, song] = await Promise.all(['tık.wav', 'şarkı.wav'].map((f) => probe(join(dir, f))))
})
afterAll(() => rm(dir, { recursive: true, force: true }))

describe('ses motoru', () => {
  const engine = new VoiceEngine(cache, root)
  const make = (v: Partial<Voice>, m = song) => engine.prepare(voiceKey({ ...PLAIN, ...v }), m, { ...PLAIN, ...v }, () => {})
  it('vokal + müzik toplamı özgün sesi verir, süre değişmez', async () => {
    const vocals = await make({ stem: 'vocals' })
    const music = await make({ stem: 'music' })
    const [v, m, s] = await Promise.all([samples(vocals, 44100), samples(music, 44100), samples(song.path, 44100)])
    expect(v.length).toBe(s.length)
    let worst = 0
    for (let i = 0; i < s.length; i++) worst = Math.max(worst, Math.abs(v[i] + m[i] - s[i]))
    expect(worst).toBeLessThan(1e-4)
  })
  it('yankı temizleme süreyi korur', async () => {
    expect(Math.abs((await probe(await make({ dereverb: true }))).duration - song.duration)).toBeLessThan(0.02)
  })
  it('mikser: üç kanal eşitken özgün ses çıkar, solist kapanınca müzik kalır', async () => {
    const file = await make({ stem: 'mix' })
    expect((await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=channels', '-of', 'csv=p=0', file])).toString().trim()).toBe('6')
    const mixed = async (name: string, mix: { lead: number; backing: number; music: number }) => {
      const clip = { id: 'c', mediaId: song.id, trackId: 'a', start: 0, in: 0, out: 6, speed: 1, volume: 1, muted: false, voice: { ...PLAIN, stem: 'mix' as const }, mix }
      const output = join(dir, name)
      await exportProject({ version: 1, canvas: null, media: [song], clips: [clip], tracks: [{ id: 'v', kind: 'video', muted: false }, { id: 'a', kind: 'audio', muted: false }] }, { output, format: 'mkv', codec: 'h264', quality: 'high', width: 64, height: 36, fps: 30 }, dir, cache, () => {}).done
      return samples(output)
    }
    const [all, none, music, plain] = await Promise.all([mixed('esit.mkv', { lead: 1, backing: 1, music: 1 }), mixed('sifir.mkv', { lead: 0, backing: 0, music: 0 }), mixed('muzik.mkv', { lead: 0, backing: 0, music: 1 }), samples(song.path)])
    const stem = await samples(await make({ stem: 'music' }))
    const level = (x: Float32Array) => 10 * Math.log10(energy(x, 0.5, 5.5) + 1e-12)
    expect(level(all)).toBeCloseTo(level(plain), 0)
    expect(level(music)).toBeCloseTo(level(stem), 0)
    expect(level(none)).toBeLessThan(level(plain) - 60)
  })
  // Ses kaydı kişisel olabileceği için depoda yok; dosya yoksa bu test atlanır
  it.skipIf(!existsSync(join(import.meta.dirname, 'konusma.mp3')))('Türkçe konuşma doğru zamanlarla yazıya çevrilir, sessizliğe yazı uydurulmaz', async () => {
    const talk = await probe(join(import.meta.dirname, 'konusma.mp3'))
    const clip = (start: number) => ({ id: `k${start}`, mediaId: talk.id, trackId: 'v', start, in: 0, out: talk.duration, speed: 1, volume: 1, muted: false })
    // İkinci konuşma 30 sn'lik dilimin ötesinde: zaman çevirisi de sınanır
    const project = { version: 1 as const, canvas: null, media: [talk], clips: [clip(2), clip(40)], tracks: [{ id: 'v', kind: 'video' as const, muted: false }] }
    const words = await transcribe(project, 'tr', root, cache, () => {}, () => {})
    const text = words.map((w) => w.text).join(' ')
    expect(text.match(/Merhaba arkadaşlar/g)).toHaveLength(2)
    expect(text).toContain('istemediğimiz bölümleri kesip çıkarıyoruz')
    expect(text).not.toMatch(/M\.K\./)
    const hello = words.filter((w) => w.text.startsWith('Merhaba')).map((w) => w.start)
    expect(Math.abs(hello[0] - 2.1)).toBeLessThan(0.4)
    expect(Math.abs(hello[1] - 40.1)).toBeLessThan(0.4)
    expect(Math.max(...words.map((w) => w.end))).toBeLessThan(59)
  })
  it('iptal edilen iş durur ve sıradakini engellemez', async () => {
    const long = await gen('uzun.wav', '-f', 'lavfi', '-i', 'anoisesrc=a=0.2:d=60').then(() => probe(join(dir, 'uzun.wav')))
    const job = engine.prepare('x', long, { ...PLAIN, stem: 'vocals' }, () => {})
    setTimeout(() => engine.cancel('x'), 3000)
    await expect(job).rejects.toThrow()
    expect((await probe(await make({ change: 'robot' }, click))).duration).toBeGreaterThan(0.9)
  })
})
