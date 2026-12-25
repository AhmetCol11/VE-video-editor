import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MediaItem, Voice } from '../shared/types'
import { CHANGERS, PLAIN, voiceKey } from '../shared/effects'
import { probe, run } from '../electron/ffmpeg'
import { VoiceEngine } from '../electron/voice'

const root = join(import.meta.dirname, '..')
const dir = join(import.meta.dirname, '.tmp', `işlemci ışık ${process.pid}`)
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

describe('işlemcide çalışan ses işlemleri', () => {
  const engine = new VoiceEngine(cache, root)
  const make = (v: Partial<Voice>, m = song) => engine.prepare(voiceKey({ ...PLAIN, ...v }), m, { ...PLAIN, ...v }, () => {})
  it('gürültü silme ve ses değiştiriciler süreyi ve saati korur', async () => {
    for (const v of [{ denoise: true }, ...CHANGERS.slice(1).map((c) => ({ change: c.id }))]) {
      const info = await probe(await make(v))
      expect(Math.abs(info.duration - song.duration), JSON.stringify(v)).toBeLessThan(0.02)
    }
    const robot = await samples(await make({ change: 'megaphone' }, click))
    expect(energy(robot, 0.09, 0.13) / energy(robot, 0, 1)).toBeGreaterThan(0.9)
  })
})
