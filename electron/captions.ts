import type { ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Project } from '../shared/types'
import { chunks, type Word } from '../shared/captions'
import { buildRenderPlan } from '../shared/render'
import { FfmpegError, prepareSound, run } from './ffmpeg'

const RATE = 16000
const SLOT = 30
const PEAKS = 50

/** Süzgeç içindeki yol: ters eğik çizgi, iki nokta ve tırnak iki kez kaçırılır */
const escapePath = (p: string) => p.replace(/\\/g, '/').replace(/[:']/g, '\\\\\\$&').replace(/[,;[\]]/g, '\\$&')

/** Projenin sesini yazıya çevirir. Zamanlar çizelge zamanıdır (sn). */
export async function transcribe(project: Project, language: string, root: string, cacheDir: string, onProgress: (r: number) => void, onChild: (c: ChildProcess) => void): Promise<Word[]> {
  const model = join(root, 'models/whisper.bin')
  if (!existsSync(model)) throw new FfmpegError('Altyazı modeli eksik: models/whisper.bin. Kurulum için README dosyasına bak.')
  const dir = await mkdtemp(join(tmpdir(), 'video-editor-yazi-'))
  try {
    const plan = buildRenderPlan(project, { width: 320, height: 180, fps: 30 }, await prepareSound(project, dir, cacheDir), true)
    const script = join(dir, 'ses.txt')
    const wav = join(dir, 'ses.raw')
    await writeFile(script, plan.filter, 'utf8')
    await run('ffmpeg', ['-v', 'error', '-y', ...plan.inputs, '-/filter_complex', script, '-map', '[outa]', '-ac', '1', '-ar', String(RATE), '-f', 's16le', wav], { onChild })
    const bytes = await readFile(wav)
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length >> 1)
    const size = RATE / PEAKS
    const peaks = new Float32Array(Math.ceil(pcm.length / size))
    pcm.forEach((v, i) => {
      const k = Math.floor(i / size)
      peaks[k] = Math.max(peaks[k], Math.abs(v) / 32768)
    })
    const audible = (from: number, to: number) => {
      for (let i = Math.max(0, from); i < Math.min(peaks.length, to); i++) if (peaks[i] > 0.006) return true
      return false
    }
    // Motor sesi 30 sn'lik dilimlerle işler. Kelime ortasından bölünmesin diye sessiz yerlerden
    // kesilen parçalar 30 sn'ye tamamlanıp art arda dizilir, zamanlar sonra geri çevrilir.
    const speech = Math.max(0.006, (Float32Array.from(peaks).sort()[Math.floor(peaks.length * 0.95)] ?? 0) * 0.08)
    /** Aralığın sesin duyulduğu kısmı */
    const tighten = (from: number, to: number) => {
      let [a, b] = [from, to]
      while (a < b && (peaks[a] ?? 0) < speech) a++
      while (b > a && (peaks[b - 1] ?? 0) < speech) b--
      return a < b ? { from: a, to: b } : { from, to }
    }
    const parts = chunks(peaks, PEAKS).filter((p) => audible(p.from, p.to)).map((p) => ({ from: Math.max(p.from, tighten(p.from, p.to).from - 5), to: p.to }))
    if (!parts.length) return []
    const joined = new Int16Array(parts.length * SLOT * RATE)
    parts.forEach((p, i) => joined.set(pcm.subarray(p.from * size, Math.min(pcm.length, p.to * size)), i * SLOT * RATE))
    await writeFile(wav, new Uint8Array(joined.buffer))
    onProgress(0.05)

    const out = join(dir, 'yazi.json')
    const total = parts.length * SLOT
    await run('ffmpeg', [
      '-v', 'error', '-nostats', '-progress', 'pipe:1', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', wav,
      '-af', `asetnsamples=n=${RATE}:p=0,whisper=model=whisper.bin:language=${language}:queue=${SLOT}:format=json:max_len=1:destination=${escapePath(out)}`, '-f', 'null', '-'
    ], {
      // whisper.cpp yolda "ı" gibi harfleri açamıyor; bu yüzden model klasöründe çalıştırılır
      cwd: join(root, 'models'),
      onChild,
      onStdout: (d) => {
        const us = d.toString().match(/out_time_us=(\d+)/)
        if (us) onProgress(Math.min(1, 0.05 + (0.95 * Number(us[1])) / 1e6 / total))
      }
    })
    const words: Word[] = []
    for (const line of (await readFile(out, 'utf8')).split('\n')) {
      if (!line.trim()) continue
      const w = JSON.parse(line) as { start: number; end: number; text: string }
      const k = Math.min(parts.length - 1, Math.floor(w.start / 1000 / SLOT))
      const shift = parts[k].from / PEAKS - k * SLOT
      const start = w.start / 1000 + shift
      const limit = parts[k].to / PEAKS
      const end = Math.min(w.end / 1000 + shift, limit)
      // Sessizlikte uydurulan yazıları at ("Altyazı M.K." gibi)
      if (start >= limit || !audible(Math.floor((start - 0.1) * PEAKS), Math.ceil((Math.max(end, start) + 0.1) * PEAKS))) continue
      // Motor duraklamayı komşu kelimeye katabiliyor; yazı ses duyulunca çıksın
      const t = tighten(Math.floor(start * PEAKS), Math.ceil(end * PEAKS))
      words.push({ start: Math.max(start, t.from / PEAKS), end: Math.max(start, Math.min(end, t.to / PEAKS)), text: w.text })
    }
    return words.filter((w) => !/^\s*[[(♪*]/.test(w.text))
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
