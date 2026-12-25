import type { ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MediaItem, Voice } from '../shared/types'
import { CHANGERS, PLAIN, voiceKey } from '../shared/effects'
import { cached, cacheKey, FfmpegError, run, runFile } from './ffmpeg'

/** İşlenmiş sesin önbellekteki yolu */
export const voiceFile = async (media: string, voice: Voice, cacheDir: string) => join(cacheDir, `${await cacheKey(media)}.${voiceKey(voice)}.flac`)

const FLAC = ['-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24', '-f', 'flac']
// Sesin başı videoya göre kaymışsa boşluğu doldurur; işlenmiş dosya kaynakla aynı saatte kalır
const ALIGN = 'aresample=async=1:first_pts=0'

export class VoiceEngine {
  private queue: Promise<unknown> = Promise.resolve()
  private jobs = new Map<string, { cancelled: boolean; child: ChildProcess | null }>()

  constructor(private cacheDir: string, private root: string) {}

  /** Ekran kartı belleği için işler sırayla yürür */
  prepare(key: string, media: MediaItem, voice: Voice, onProgress: (ratio: number) => void): Promise<string> {
    return this.exclusive(key, (onChild) => this.process(media, voice, onProgress, onChild))
  }

  /** Ekran kartını kullanan başka işler de (altyazı) aynı sıraya girer */
  exclusive<T>(key: string, run: (onChild: (c: ChildProcess) => void) => Promise<T>): Promise<T> {
    const job = { cancelled: false, child: null as ChildProcess | null }
    this.jobs.set(key, job)
    const work = this.queue.then(async () => {
      if (job.cancelled) throw new FfmpegError('İptal edildi.')
      return run((c) => {
        job.child = c
        if (job.cancelled) c.kill()
      })
    })
    this.queue = work.catch(() => {})
    return work.finally(() => this.jobs.get(key) === job && this.jobs.delete(key))
  }

  cancel(key: string) {
    const job = this.jobs.get(key)
    if (!job) return
    job.cancelled = true
    job.child?.kill()
  }
  cancelAll() {
    for (const key of this.jobs.keys()) this.cancel(key)
  }

  private async process(media: MediaItem, voice: Voice, onProgress: (r: number) => void, onChild: (c: ChildProcess) => void): Promise<string> {
    const steps: Voice[] = []
    let v: Voice = PLAIN
    if (voice.stem === 'mix') {
      // Mikser özgün sesten hazırlanır, diğer işlemlerle birleşmez
      steps.push({ ...PLAIN, stem: 'vocals' }, { ...PLAIN, stem: 'mix' })
      voice = PLAIN
    } else if (voice.stem !== 'original') steps.push((v = { ...v, stem: voice.stem }))
    if (voice.dereverb) steps.push((v = { ...v, dereverb: true }))
    if (voice.denoise) steps.push((v = { ...v, denoise: true }))
    if (voice.change !== 'none') steps.push((v = { ...v, change: voice.change }))
    const weight = (s: Voice) => (s.change !== 'none' ? 1 : s.denoise ? 3 : s.dereverb || s.stem === 'mix' ? 2 : 12)
    const total = steps.reduce((t, s) => t + weight(s), 0)
    await mkdir(this.cacheDir, { recursive: true })

    let source = media.path
    let passed = 0
    for (const s of steps) {
      const target = await voiceFile(media.path, s, this.cacheDir)
      if (!existsSync(target)) {
        const dir = await mkdtemp(join(tmpdir(), 'video-editor-ses-'))
        try {
          await this.step(s, source, target, dir, media, onChild, (r) => onProgress((passed + r * weight(s)) / total))
        } finally {
          await rm(dir, { recursive: true, force: true }).catch(() => {})
        }
      }
      source = target
      passed += weight(s)
      onProgress(passed / total)
    }
    return source
  }

  private async step(s: Voice, source: string, target: string, dir: string, media: MediaItem, onChild: (c: ChildProcess) => void, onProgress: (r: number) => void) {
    const ff = (...args: string[]) => run('ffmpeg', ['-v', 'error', '-y', ...args], { onChild })
    const length = ['-t', String(media.duration)]
    if (s.change !== 'none') {
      const { filter } = CHANGERS.find((c) => c.id === s.change)!
      await cached(target, (tmp) => ff('-i', source, '-map', '0:a:0', '-af', `${ALIGN},aresample=48000,aformat=channel_layouts=stereo,${filter}`, ...length, ...FLAC, tmp))
      return
    }
    if (s.denoise) {
      const bin = this.need('models/deep-filter.exe')
      const wav = join(dir, 'ses.wav')
      await ff('-i', source, '-map', '0:a:0', '-af', `${ALIGN},apad=pad_dur=0.2`, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', wav)
      onProgress(0.15)
      await runFile(bin, ['-D', '-o', join(dir, 'temiz'), wav], { onChild })
      onProgress(0.9)
      await cached(target, (tmp) => ff('-i', join(dir, 'temiz', 'ses.wav'), ...length, ...FLAC, tmp))
      return
    }
    // Python motoru ham float ses okur ve yazar
    const python = this.need('audio-engine/.venv/Scripts/python.exe')
    const raw = ['-f', 'f32le', '-ar', '44100', '-ac', '2']
    if (s.stem === 'mix') {
      const [vocals, music] = [join(dir, 'vokal.raw'), join(dir, 'muzik.raw')]
      await ff('-i', source, ...raw, vocals)
      await ff('-i', await voiceFile(media.path, { ...PLAIN, stem: 'music' }, this.cacheDir), ...raw, music)
      const six = join(dir, 'alti.raw')
      await this.python(python, ['lead', this.need('models/lead.onnx'), vocals, music, six], onChild, onProgress)
      await cached(target, (tmp) => ff('-f', 'f32le', '-ar', '44100', '-ac', '6', '-channel_layout', '5.1', '-i', six, ...FLAC, tmp))
      return
    }
    const input = join(dir, 'girdi.raw')
    await ff('-i', source, '-map', '0:a:0', '-af', ALIGN, ...raw, input)
    const a = join(dir, 'a.raw')
    const b = join(dir, 'b.raw')
    const args = s.dereverb
      ? ['dereverb', this.need('models/dereverb.onnx'), input, a]
      : ['separate', this.need('models/vocals/parts.json').replace(/[\\/]parts\.json$/, ''), input, a, b]
    await this.python(python, args, onChild, onProgress)
    const save = (file: string, to: string) => cached(to, (tmp) => ff(...raw, '-i', file, ...FLAC, tmp))
    if (s.dereverb) await save(a, target)
    else {
      await save(a, await voiceFile(media.path, { ...s, stem: 'vocals' }, this.cacheDir))
      await save(b, await voiceFile(media.path, { ...s, stem: 'music' }, this.cacheDir))
    }
  }

  private python(bin: string, args: string[], onChild: (c: ChildProcess) => void, onProgress: (r: number) => void) {
    return runFile(bin, ['-X', 'utf8', join(this.root, 'audio-engine/engine.py'), ...args], {
      onChild,
      onStdout: (d) => {
        const last = Number(d.toString().trim().split(/\s+/).pop())
        if (last >= 0) onProgress(last * 0.97)
      }
    })
  }

  private need(file: string) {
    const path = join(this.root, file)
    if (!existsSync(path)) throw new FfmpegError(`Ses motoru eksik: ${file}. Kurulum için README dosyasına bak.`)
    return path
  }
}
