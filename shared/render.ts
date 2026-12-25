import type { Clip, ExportOptions, MediaItem, Project } from './types'
import { clipDuration, clipEnd, mainTrack, mergeRuns, onTrack, timelineDuration, transitionLength } from './timeline'
import { EVEN, fades, filterMatrix, impulse, RATE, TRANSITIONS, voiceKey } from './effects'

const n = (v: number) => Number(v.toFixed(6)).toString()

const panMix = (c: Clip) => {
  const { lead, backing, music } = c.mix ?? EVEN
  return `pan=stereo|${[0, 1].map((k) => `c${k}=${n(lead)}*c${k}+${n(backing)}*c${k + 2}+${n(music)}*c${k + 4}`).join('|')}`
}

/** atempo tek seferde en az 0.5 kabul eder */
export function atempoChain(speed: number): string[] {
  const parts: string[] = []
  while (speed < 0.5) {
    parts.push('atempo=0.5')
    speed /= 0.5
  }
  if (Math.abs(speed - 1) > 1e-6) parts.push(`atempo=${n(speed)}`)
  return parts
}

// HDR (iPhone HLG / HDR10) görüntüyü SDR'ye çevirir, yoksa renkler soluk çıkar
export const TONEMAP =
  'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p'

export interface RenderPlan {
  inputs: string[]
  filter: string
  duration: number
}

export interface RenderFiles {
  /** İşlenmiş sesin dosya yolu */
  voice: (c: Clip) => string
  /** Efekt yanıtını dosyaya yazar, yolunu döndürür */
  impulse: (c: Clip, ir: [Float32Array, Float32Array]) => string
  /** Müziği kısma eğrisinin dosyası */
  duck?: (c: Clip) => string | null
  /** Doğrudan okunamayan fotoğrafın çevrilmiş hali */
  picture?: (m: MediaItem) => string
  /** Çizilmiş yazı izleri, alttan üste */
  texts?: { list: string; x: number; y: number }[]
}

/** Projeyi FFmpeg girdileri ve filtre grafiğine çevirir */
export function buildRenderPlan(project: Project, opt: Pick<ExportOptions, 'width' | 'height' | 'fps'>, files?: RenderFiles, audioOnly = false): RenderPlan {
  const { width: W, height: H, fps } = opt
  const media = new Map(project.media.map((m) => [m.id, m]))
  const total = timelineDuration(project.clips)
  if (total <= 0) throw new Error('Çizelge boş.')
  const totalFrames = Math.max(1, Math.round(total * fps))
  const duration = totalFrames / fps

  const inputs: string[] = []
  const graph: string[] = []
  const inputIndex = new Map<string, number>()
  const addFile = (key: string, ...args: string[]) => {
    if (!inputIndex.has(key)) {
      inputIndex.set(key, inputIndex.size)
      inputs.push(...args)
    }
    return inputIndex.get(key)!
  }
  // Çok klipte her çözücü onlarca iş parçacığı açmasın
  const threads = project.clips.length > 12 ? ['-threads', '2'] : []
  const addInput = (c: Clip, m: MediaItem) =>
    m.still ? addFile(m.id, '-i', (m.needsProxy && files?.picture?.(m)) || m.path) : addFile(c.id, ...threads, '-ss', n(c.in), '-t', n(c.out - c.in), '-i', m.path)

  // --- Görüntü: her iz kare hassasiyetinde birleştirilir, sonra üst üste bindirilir
  const videoTracks = audioOnly ? [] : project.tracks.filter((t) => t.kind === 'video').reverse()
  const main = mainTrack(project.tracks).id
  const layers: string[] = []
  // Aynı fotoğraf birden çok klipte kullanılınca girdi bir kez açılır, akış çoğaltılır
  const stills = new Map<number, number>()
  videoTracks.forEach((track, ti) => {
    const clips = mergeRuns(onTrack(project.clips, track.id))
    if (!clips.length) return
    const base = layers.length === 0
    const pix = base ? 'yuv420p' : 'yuva420p'
    const fill = base ? 'black' : 'black@0'
    const segments: string[] = []
    let cursor = 0
    const gap = (frames: number) => {
      const label = `g${ti}_${segments.length}`
      graph.push(`color=c=${fill}:s=${W}x${H}:r=${n(fps)},format=${pix},trim=end_frame=${frames},setpts=PTS-STARTPTS,setsar=1[${label}]`)
      segments.push(`[${label}]`)
    }
    for (const c of clips) {
      const m = media.get(c.mediaId)
      if (!m) throw new Error('Kullanılan bir dosya medya listesinde yok.')
      const from = Math.max(cursor, Math.round(c.start * fps))
      const frames = Math.round(clipEnd(c) * fps) - from
      if (frames <= 0) continue
      if (from > cursor) gap(from - cursor)
      let label = `v${ti}_${segments.length}`
      const previous = clips[clips.indexOf(c) - 1]
      const kind = track.id === main && previous && Math.abs(clipEnd(previous) - c.start) < 1e-3 ? TRANSITIONS.find((x) => x.id === c.transition?.id) : undefined
      const overlap = kind ? Math.min(frames, Math.round(transitionLength(c) * fps)) : 0

      /** Klibin görüntüsünü tuvale oturtur; tail: kesimden sonra süren kısım, kaynak biterse son kare donar */
      const draw = (x: Clip, count: number, out: string, tail: boolean) => {
        const m = media.get(x.mediaId)!
        const matrix = filterMatrix(x.filter)
        const length = count / fps
        const fade = tail ? { in: 0, out: 0 } : fades(x, length)
        const alpha = base ? '' : ':alpha=1'
        const scale = x.box?.scale ?? 1
        const [w, h] = [W, H].map((v) => Math.max(2, Math.round((v * scale) / 2) * 2))
        const chain = [
          ...(m.hdr ? [TONEMAP] : []),
          `setpts=PTS/${n(x.speed)}`,
          `fps=${n(fps)}:start_time=0`,
          `scale=${w}:${h}:force_original_aspect_ratio=${x.fit === 'cover' ? 'increase' : 'decrease'}:force_divisible_by=2:out_color_matrix=bt709:out_range=tv`,
          'setsar=1',
          ...(x.fit === 'cover' ? [`crop=${w}:${h}`] : []),
          ...(matrix ? ['format=rgba', `colorchannelmixer=${['r', 'g', 'b'].flatMap((o, r) => ['r', 'g', 'b', 'a'].map((i, k) => `${o}${i}=${n(matrix[r * 4 + k])}`)).join(':')}`, 'scale=out_color_matrix=bt709:out_range=tv'] : []),
          `format=${pix}`,
          ...(x.box
            ? [`pad=iw+${2 * W}:ih+${2 * H}:${W}:${H}:color=${fill}`, `crop=${W}:${H}:iw/2-${n(x.box.x * W)}:ih/2-${n(x.box.y * H)}`]
            : [`pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=${fill}`]),
          `tpad=stop_mode=clone:stop=${count}`,
          `trim=end_frame=${count}`,
          'setpts=PTS-STARTPTS',
          ...(fade.in ? [`fade=t=in:st=0:d=${n(fade.in)}${alpha}`] : []),
          ...(fade.out ? [`fade=t=out:st=${n(length - fade.out)}:d=${n(fade.out)}${alpha}`] : [])
        ]
        const input = !tail || m.still
          ? addInput(x, m)
          : addFile(`${x.id}/kuyruk`, ...threads, '-ss', n(Math.max(0, Math.min(x.out, m.duration - 0.1))), '-t', n(Math.max(0.1, length * x.speed)), '-i', m.path)
        let from = `[${input}:v:0]`
        if (m.still) {
          const k = stills.get(input) ?? 0
          stills.set(input, k + 1)
          from = `[still${input}_${k}]`
        }
        graph.push(`${from}${chain.join(',')}[${out}]`)
      }
      draw(c, frames, label, false)
      if (kind && overlap > 0) {
        draw(previous, overlap, `${label}k`, true)
        graph.push(`[${label}k][${label}]xfade=transition=${kind.xfade}:duration=${n(overlap / fps)}:offset=0[${label}x]`)
        label += 'x'
      }
      segments.push(`[${label}]`)
      cursor = from + frames
    }
    if (!segments.length) return
    if (cursor < totalFrames) gap(totalFrames - cursor)
    const label = `layer${ti}`
    graph.push(`${segments.join('')}concat=n=${segments.length}:v=1:a=0[${label}]`)
    layers.push(`[${label}]`)
  })
  if (!layers.length && !audioOnly) {
    graph.push(`color=c=black:s=${W}x${H}:r=${n(fps)},format=yuv420p,trim=end_frame=${totalFrames}[layer]`)
    layers.push('[layer]')
  }
  for (const [input, count] of stills) graph.unshift(`[${input}:v:0]${count > 1 ? `split=${count}` : 'null'}${Array.from({ length: count }, (_, k) => `[still${input}_${k}]`).join('')}`)
  let top = layers[0]
  layers.slice(1).forEach((layer, i) => {
    graph.push(`${top}${layer}overlay=format=yuv420:eof_action=pass[mix${i}]`)
    top = `[mix${i}]`
  })
  if (!audioOnly) {
    files?.texts?.forEach((t, i) => {
      const input = addFile(`yazi/${i}`, '-f', 'concat', '-safe', '0', '-i', t.list)
      graph.push(`[${input}:v:0]scale=out_color_matrix=bt709:out_range=tv,format=yuva420p,fps=${n(fps)}:start_time=0[yazi${i}]`, `${top}[yazi${i}]overlay=${t.x}:${t.y}:format=yuv420:eof_action=pass[ust${i}]`)
      top = `[ust${i}]`
    })
    graph.push(`${top}format=yuv420p[outv]`)
  }

  // --- Ses
  const muted = new Set(project.tracks.filter((t) => t.muted).map((t) => t.id))
  const voices: string[] = []
  for (const c of project.tracks.flatMap((t) => mergeRuns(onTrack(project.clips, t.id)))) {
    const m = media.get(c.mediaId)
    if (!m?.hasAudio || c.muted || c.volume <= 0 || muted.has(c.trackId)) continue
    const label = `a${voices.length}`
    const length = clipDuration(c)
    const fade = fades(c, length)
    const ir = c.sound ? impulse(c.sound) : null
    if ((ir || voiceKey(c.voice)) && !files) throw new Error('Efekt dosyaları hazırlanmadı.')
    const source = voiceKey(c.voice) ? addFile(`${c.id}/ses`, '-ss', n(c.in), '-t', n(c.out - c.in), '-i', files!.voice(c)) : addInput(c, m)
    const chain = [
      'aresample=48000:async=1:first_pts=0',
      ...(c.voice?.stem === 'mix' ? [panMix(c)] : []),
      'aformat=sample_fmts=fltp:channel_layouts=stereo',
      ...atempoChain(c.speed),
      ...(c.volume === 1 ? [] : [`volume=${n(c.volume)}`]),
      `atrim=duration=${n(length)}`,
      ...(fade.in ? [`afade=t=in:st=0:d=${n(fade.in)}`] : []),
      ...(fade.out ? [`afade=t=out:st=${n(length - fade.out)}:d=${n(fade.out)}`] : [])
    ]
    const delay = `adelay=${Math.round(c.start * 48000)}S:all=1`
    let head = `[${source}:a:0]`
    const duck = c.duck ? files?.duck?.(c) : null
    if (duck) {
      const k = addFile(`${c.id}/kisma`, '-i', duck)
      graph.push(`${head}${chain.splice(0).join(',')}[${label}m]`, `[${k}:a:0]aresample=48000,aformat=sample_fmts=fltp,pan=stereo|c0=c0|c1=c0[${label}g]`, `[${label}m][${label}g]amultiply[${label}n]`)
      head = `[${label}n]`
      chain.push('anull')
    }
    if (ir) {
      // Yankının kuyruğu klip bitince kesilmesin
      chain.push(`apad=pad_dur=${n(ir[0].length / RATE)}`)
      const k = addFile(`${c.id}/efekt`, '-i', files!.impulse(c, ir))
      graph.push(`${head}${chain.join(',')}[${label}d]`, `[${label}d][${k}:a:0]afir=irnorm=-1,${delay}[${label}]`)
    } else graph.push(`${head}${chain.join(',')},${delay}[${label}]`)
    voices.push(`[${label}]`)
  }
  const tail = `apad,atrim=duration=${n(duration)}`
  if (!voices.length) graph.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${n(duration)}[outa]`)
  else if (voices.length === 1) graph.push(`${voices[0]}alimiter=limit=0.97:level=0,${tail}[outa]`)
  else graph.push(`${voices.join('')}amix=inputs=${voices.length}:normalize=0:dropout_transition=0,alimiter=limit=0.97:level=0,${tail}[outa]`)

  return { inputs, filter: graph.join(';\n'), duration }
}

export function encoderArgs(opt: ExportOptions, nvenc: boolean): string[] {
  const level = { high: 0, balanced: 1, small: 2 }[opt.quality]
  const hevc = opt.codec === 'hevc'
  const args = nvenc
    ? ['-c:v', hevc ? 'hevc_nvenc' : 'h264_nvenc', '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', String((hevc ? [21, 26, 31] : [18, 23, 28])[level]), '-b:v', '0']
    : ['-c:v', hevc ? 'libx265' : 'libx264', '-preset', 'medium', '-crf', String((hevc ? [20, 24, 28] : [17, 21, 26])[level])]
  if (hevc && opt.format === 'mp4') args.push('-tag:v', 'hvc1')
  args.push('-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709')
  args.push('-c:a', 'aac', '-b:a', ['256k', '192k', '128k'][level])
  if (opt.format === 'mp4') args.push('-movflags', '+faststart')
  return args
}
