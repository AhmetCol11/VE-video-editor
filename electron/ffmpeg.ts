import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import type { Clip, ExportOptions, ExportProgress, MediaItem, MediaVisuals, Project, TextLayer, Voice } from '../shared/types'
import { buildRenderPlan, encoderArgs, type RenderFiles } from '../shared/render'
import { FREE_LENGTH, uid } from '../shared/timeline'
import { curveAt, duckCurve, PEAKS_PER_SECOND } from '../shared/audio'
import { voiceKey, wavFile } from '../shared/effects'
import { voiceFile } from './voice'

// Dosya yolları her zaman kabuksuz, argüman dizisi olarak verilir: "ı", boşluk ve tırnak sorun çıkarmaz.

interface RunOptions {
  onChild?: (child: ChildProcess) => void
  onStdout?: (chunk: Buffer) => void
  cwd?: string
  /** Çıktı olarak stderr döner */
  stderr?: boolean
}

export class FfmpegError extends Error {}

export const run = (bin: 'ffmpeg' | 'ffprobe', args: string[], opt?: RunOptions) => runFile(bin, args, opt)

export function runFile(bin: string, args: string[], opt: RunOptions = {}): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const child = spawn(bin, args, { cwd: opt.cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    opt.onChild?.(child)
    const out: Buffer[] = []
    let err = ''
    child.stdout.on('data', (d: Buffer) => (opt.onStdout ? opt.onStdout(d) : out.push(d)))
    child.stderr.setEncoding('utf8').on('data', (d: string) => (err = (err + d).slice(-8000)))
    child.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') fail(new FfmpegError(`${basename(bin)} bulunamadı. Kurulu ve PATH içinde olduğundan emin ol.`))
      else if (e.code === 'ENAMETOOLONG') fail(new FfmpegError('Projede tek seferde işlenemeyecek kadar çok klip var.'))
      else fail(e)
    })
    child.on('close', (code) =>
      code === 0 ? ok(opt.stderr ? Buffer.from(err) : Buffer.concat(out)) : fail(new FfmpegError(err.trim().split(/\r?\n/).slice(-4).join('\n') || `Çıkış kodu ${code}`))
    )
  })
}

const rate = (s?: string) => {
  const [a, b] = (s ?? '').split('/').map(Number)
  return a && b ? a / b : 0
}

const DIRECT_VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1'])
const DIRECT_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_s24le', 'pcm_f32le'])
const DIRECT_EXT = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.mp3', '.m4a', '.aac', '.wav', '.ogg', '.opus', '.flac'])

export async function probe(path: string): Promise<MediaItem> {
  const raw = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path]).catch((e) => {
    // Teknik ayrıntı kullanıcıya bir şey söylemez
    console.error(e)
    throw /bulunamadı/.test(e.message) ? e : new FfmpegError('Dosya bozuk veya türü desteklenmiyor.')
  })
  const info = JSON.parse(raw.toString('utf8'))
  const streams: any[] = info.streams ?? []
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const audio = streams.find((s) => s.codec_type === 'audio')
  if (!video && !audio) throw new FfmpegError('Dosyada video veya ses yok.')
  const duration = Number(info.format?.duration ?? video?.duration ?? audio?.duration ?? 0)
  const ext = extname(path).toLowerCase()
  const still = !audio && !!video && (!(duration > 0.05) || STILL_EXT.has(ext))
  if (still) return picture(path, video, ext)
  if (!(duration > 0.05)) throw new FfmpegError('Dosyanın süresi okunamadı.')
  const rotation = Math.abs(Number(video?.side_data_list?.find((d: any) => d.rotation !== undefined)?.rotation ?? 0))
  const swap = rotation % 180 === 90
  const directVideo = !video || (DIRECT_VIDEO.has(video.codec_name) && /^yuvj?420p$/.test(video.pix_fmt ?? ''))
  const directAudio = !audio || DIRECT_AUDIO.has(audio.codec_name)
  return {
    id: uid(),
    path,
    name: basename(path),
    kind: video ? 'video' : 'audio',
    duration,
    width: (swap ? video?.height : video?.width) ?? 0,
    height: (swap ? video?.width : video?.height) ?? 0,
    fps: rate(video?.avg_frame_rate) || rate(video?.r_frame_rate),
    hasAudio: !!audio,
    hdr: ['arib-std-b67', 'smpte2084'].includes(video?.color_transfer),
    needsProxy: !(directVideo && directAudio && DIRECT_EXT.has(ext))
  }
}

const STILL_EXT = new Set(['.jpg', '.jpeg', '.png', '.bmp', '.heic', '.heif', '.avif', '.tif', '.tiff'])

async function picture(path: string, video: any, ext: string): Promise<MediaItem> {
  // Gerçek boyut, telefonun yazdığı döndürme bilgisi uygulandıktan sonra belli olur
  const shown = await run('ffmpeg', ['-v', 'info', '-i', path, '-frames:v', '1', '-vf', 'showinfo=checksum=0', '-f', 'null', '-'], { stderr: true }).catch(() => Buffer.alloc(0))
  const size = shown.toString('utf8').match(/ s:(\d+)x(\d+)/)
  return {
    id: uid(), path, name: basename(path), kind: 'video', still: true, duration: FREE_LENGTH,
    width: Number(size?.[1] ?? video.width), height: Number(size?.[2] ?? video.height), fps: 0, hasAudio: false, hdr: false,
    needsProxy: !['.jpg', '.jpeg', '.png', '.bmp', '.webp', '.avif'].includes(ext)
  }
}

let nvenc: Promise<boolean> | null = null
export const hasNvenc = () =>
  (nvenc ??= run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=256x256:d=0.2', '-c:v', 'h264_nvenc', '-f', 'null', '-']).then(
    () => true,
    () => false
  ))

/** Kaynak dosya değişirse önbellek adı da değişir */
export async function cacheKey(path: string): Promise<string> {
  const s = await stat(path)
  return createHash('sha1').update(`${path}|${s.size}|${s.mtimeMs}`).digest('hex').slice(0, 20)
}

/** Yarım kalan dosya önbelleğe girmesin diye önce geçici ada yazar */
export async function cached(target: string, make: (tmp: string) => Promise<unknown>): Promise<string> {
  if (existsSync(target)) return target
  await mkdir(dirname(target), { recursive: true })
  const tmp = join(dirname(target), `tmp-${uid()}-${basename(target)}`)
  try {
    await make(tmp)
    await rename(tmp, target)
  } catch (e) {
    await rm(tmp, { force: true })
    throw e
  }
  return target
}

export async function makeProxy(m: MediaItem, cacheDir: string): Promise<string> {
  const target = join(cacheDir, `${await cacheKey(m.path)}.proxy.${m.still ? 'png' : m.kind === 'video' ? 'mp4' : 'm4a'}`)
  if (m.still) return cached(target, (tmp) => run('ffmpeg', ['-v', 'error', '-y', '-i', m.path, '-frames:v', '1', tmp]))
  const gpu = await hasNvenc()
  return cached(target, (tmp) => {
    const audio = m.hasAudio ? ['-map', '0:a:0', '-c:a', 'aac', '-b:a', '160k', '-ac', '2'] : []
    if (m.kind === 'audio') return run('ffmpeg', ['-v', 'error', '-y', '-i', m.path, '-vn', ...audio, tmp])
    const size = `scale='if(gt(iw,ih),-2,min(720,iw))':'if(gt(iw,ih),min(720,ih),-2)'`
    const tone = 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,'
    const codec = gpu ? ['-c:v', 'h264_nvenc', '-preset', 'p3', '-cq', '26', '-b:v', '0'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '25']
    return run('ffmpeg', [
      '-v', 'error', '-y', '-hwaccel', 'auto', '-i', m.path, '-map', '0:v:0',
      '-vf', `${size},${m.hdr ? tone : ''}format=yuv420p`, ...codec, '-g', '30', ...audio, '-movflags', '+faststart', tmp
    ])
  })
}

export async function makePeaks(m: Pick<MediaItem, 'path' | 'duration'>, cacheDir: string, key: string): Promise<Uint8Array> {
  const file = await cached(join(cacheDir, `${key}.peaks`), async (tmp) => {
    const size = 8000 / PEAKS_PER_SECOND
    const peaks = new Uint8Array(Math.ceil(m.duration * PEAKS_PER_SECOND) + PEAKS_PER_SECOND)
    let i = 0
    let rest: Buffer = Buffer.alloc(0)
    await run('ffmpeg', ['-v', 'error', '-i', m.path, '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], {
      onStdout: (d) => {
        const buf = rest.length ? Buffer.concat([rest, d]) : d
        const even = buf.length & ~1
        for (let p = 0; p < even; p += 2, i++) {
          const k = Math.floor(i / size)
          const v = Math.min(255, Math.abs(buf.readInt16LE(p)) >> 7)
          if (k < peaks.length && v > peaks[k]) peaks[k] = v
        }
        rest = buf.subarray(even)
      }
    })
    await writeFile(tmp, peaks)
  })
  return new Uint8Array(await readFile(file))
}

export async function makeVisuals(m: MediaItem, cacheDir: string, toUrl: (path: string) => string): Promise<MediaVisuals> {
  const key = await cacheKey(m.path)
  const peaks = m.hasAudio ? makePeaks(m, cacheDir, key).catch(() => null) : null
  let strip: Promise<MediaVisuals['strip']> | null = null
  if (m.kind === 'video') {
    const count = m.still ? 1 : Math.min(60, Math.max(1, Math.ceil(m.duration)))
    const interval = m.duration / count
    const height = 72
    const width = Math.max(2, Math.round((m.width / m.height) * height))
    strip = cached(join(cacheDir, `${key}.strip.jpg`), (tmp) =>
      run('ffmpeg', [
        '-v', 'error', '-y', ...(m.still ? [] : ['-skip_frame', 'nokey']), '-i', m.path, ...(m.still ? [] : ['-map', '0:v:0']),
        '-vf', m.still ? `scale=${width}:${height}` : `${m.hdr ? 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,' : ''}fps=1/${interval}:start_time=0:round=up,scale=${width}:${height},tpad=stop=${count}:stop_mode=clone,tile=${count}x1`,
        '-frames:v', '1', '-q:v', '4', tmp
      ])
    ).then(
      (path) => ({ url: toUrl(path), count, interval, width, height }),
      () => null
    )
  }
  return { peaks: await peaks, peaksPerSecond: PEAKS_PER_SECOND, strip: await strip }
}

export interface ExportJob {
  done: Promise<void>
  cancel: () => void
}

export const samePath = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase()

const exists = (c: Clip, m?: MediaItem) => m?.hasAudio && !c.muted && voiceKey(c.voice)
const voiceName = (c: Clip) => `${c.mediaId}|${voiceKey(c.voice)}`

/** Dışa aktarmanın ihtiyaç duyduğu hazır sesleri, efekt ve kısma dosyalarını toplar */
export async function prepareSound(project: Project, dir: string, cacheDir: string): Promise<RenderFiles> {
  const media = new Map(project.media.map((m) => [m.id, m]))
  const voices = new Map<string, string>()
  for (const c of project.clips) {
    const m = media.get(c.mediaId)
    if (!exists(c, m)) continue
    const file = await voiceFile(m!.path, c.voice!, cacheDir)
    if (!existsSync(file)) throw new FfmpegError('Ses işlemi henüz bitmedi. Bitince yeniden dene.')
    voices.set(voiceName(c), file)
  }
  const ducks = new Map<string, string>()
  if (project.clips.some((c) => c.duck)) {
    const peaks = new Map<string, Uint8Array | null>()
    for (const c of project.clips) {
      const m = media.get(c.mediaId)
      if (!m?.hasAudio || c.muted || c.duck || peaks.has(voiceName(c))) continue
      peaks.set(voiceName(c), await clipPeaks(m, c.voice, voices.get(voiceName(c)), cacheDir).catch(() => null))
    }
    for (const c of project.clips) {
      const curve = duckCurve(project, c, (o) => peaks.get(voiceName(o)))
      if (!curve) continue
      // Düşük örnek hızında yazılır; sona pay eklenir ki çarpma sesi erken bitirmesin
      const rate = 8000
      const wave = Float32Array.from({ length: Math.ceil((curve.length / PEAKS_PER_SECOND + 1) * rate) }, (_, i) => curveAt(curve, i / rate))
      const file = join(dir, `kisma-${uid()}.wav`)
      writeFileSync(file, wavFile([wave], rate))
      ducks.set(c.id, file)
    }
  }
  const impulses = new Map<string, string>()
  return {
    voice: (c) => voices.get(voiceName(c))!,
    impulse: (c, ir) => {
      const key = JSON.stringify(c.sound)
      if (!impulses.has(key)) {
        const file = join(dir, `efekt-${impulses.size}.wav`)
        writeFileSync(file, wavFile(ir))
        impulses.set(key, file)
      }
      return impulses.get(key)!
    },
    duck: (c) => ducks.get(c.id) ?? null
  }
}

/** Arayüzle aynı tepe değerleri: işlenmiş ses varsa ondan (mikser dosyası çok kanallı olduğundan hariç) */
export async function clipPeaks(m: MediaItem, voice: Voice | undefined, file: string | undefined, cacheDir: string) {
  const path = file && voice?.stem !== 'mix' ? file : m.path
  return makePeaks({ path, duration: m.duration }, cacheDir, await cacheKey(path))
}

/** Klibin algılanan ses yüksekliği (LUFS); sessizse null */
export async function loudness(path: string, from: number, length: number): Promise<number | null> {
  const out = await run('ffmpeg', ['-v', 'error', '-ss', String(from), '-t', String(length), '-i', path, '-map', '0:a:0', '-af', 'ebur128=metadata=1,ametadata=print:key=lavfi.r128.I:file=-', '-f', 'null', '-'])
  const values = out.toString('utf8').match(/lavfi\.r128\.I=(-?[\d.]+)/g)
  const v = Number(values?.at(-1)?.split('=')[1])
  return v > -60 ? v : null
}

/** Çizilmiş yazıları tek bir görüntü listesine çevirir */
async function writeTexts(texts: TextLayer[], fps: number, dir: string) {
  return Promise.all(texts.map(async (t, i) => {
    await Promise.all(t.images.map((png, k) => writeFile(join(dir, `yazi-${i}-${k}.png`), png)))
    const entry = ([k, frames]: [number, number]) => `file 'yazi-${i}-${k}.png'\noption framerate 1000\nduration ${(frames / fps).toFixed(6)}\n`
    const list = join(dir, `yazi-${i}.txt`)
    // Son görsel bir kez daha yazılmazsa süresi yok sayılır
    await writeFile(list, `ffconcat version 1.0\n${t.runs.map(entry).join('')}${entry([t.runs.at(-1)![0], 1])}`)
    return { list, x: t.x, y: t.y }
  }))
}

export function exportProject(project: Project, opt: ExportOptions, tempDir: string, cacheDir: string, onProgress: (p: ExportProgress) => void, texts: TextLayer[] = []): ExportJob {
  let child: ChildProcess | null = null
  let cancelled = false

  const work = async () => {
    if (project.media.some((m) => samePath(m.path, opt.output)))
      throw new FfmpegError('Kaynak dosyanın üzerine yazılamaz. Başka bir ad seç.')
    const used = new Set(project.clips.map((c) => c.mediaId))
    const lost = project.media.find((m) => used.has(m.id) && !existsSync(m.path))
    if (lost) throw new FfmpegError(`Kaynak dosya bulunamadı: ${lost.name}`)

    const id = uid()
    const dir = join(tempDir, `video-editor-${id}`)
    const partial = join(dirname(opt.output), `~${id}.partial.${opt.format}`)
    await mkdir(dir, { recursive: true })
    try {
      await render(dir, partial)
      if (!cancelled) await rename(partial, opt.output)
    } catch (e) {
      if (!cancelled) throw e
    } finally {
      await rm(partial, { force: true }).catch(() => {})
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }

  const render = async (dir: string, partial: string) => {
    const pictures = new Map<string, string>()
    for (const m of project.media) if (m.still && m.needsProxy && project.clips.some((c) => c.mediaId === m.id)) pictures.set(m.id, await makeProxy(m, cacheDir))
    const plan = buildRenderPlan(project, opt, {
      ...(await prepareSound(project, dir, cacheDir)),
      picture: (m) => pictures.get(m.id) ?? m.path,
      texts: await writeTexts(texts, opt.fps, dir)
    })
    const script = join(dir, 'render.txt')
    await writeFile(script, plan.filter, 'utf8')
    const started = Date.now()
    let tail = ''

    const encode = (gpu: boolean) =>
      run(
        'ffmpeg',
        [
          '-v', 'error', '-y', '-nostats', '-progress', 'pipe:1', ...plan.inputs,
          '-/filter_complex', script, '-map', '[outv]', '-map', '[outa]', ...encoderArgs(opt, gpu), partial
        ],
        {
          onChild: (c) => {
            child = c
            if (cancelled) c.kill()
          },
          onStdout: (d) => {
            tail = (tail + d.toString('utf8')).slice(-2000)
            const us = tail.match(/out_time_us=(\d+)(?![\s\S]*out_time_us=\d)/)
            if (!us) return
            const seconds = Number(us[1]) / 1e6
            const elapsed = (Date.now() - started) / 1000
            const ratio = Math.min(1, seconds / plan.duration)
            onProgress({ ratio, speed: seconds / elapsed, eta: ratio > 0.02 ? (elapsed / ratio) * (1 - ratio) : null })
          }
        }
      )

    const gpu = await hasNvenc()
    if (cancelled) return
    try {
      await encode(gpu)
    } catch (e) {
      // Ekran kartı reddederse (ör. desteklenmeyen boyut) işlemciyle tekrar dene
      if (cancelled || !gpu || !/nvenc/i.test(String(e))) throw e
      await encode(false)
    }
  }

  return {
    done: work(),
    cancel: () => {
      cancelled = true
      child?.kill()
    }
  }
}
