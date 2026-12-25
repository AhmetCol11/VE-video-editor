import { memo, useEffect, useRef, useState } from 'react'
import { AudioLines, LoaderCircle, Palette, VolumeX } from 'lucide-react'
import type { Clip } from '../../shared/types'
import { clipDuration } from '../../shared/timeline'
import { voiceKey } from '../../shared/effects'
import { useEditor, voiceId } from '../store/editor'
import { speedText } from '../lib/format'

const images = new Map<string, HTMLImageElement>()
function useImage(url?: string) {
  const [, refresh] = useState(0)
  if (!url) return null
  let img = images.get(url)
  if (!img) {
    img = new Image()
    img.src = url
    images.set(url, img)
  }
  if (!img.complete) img.addEventListener('load', () => refresh((n) => n + 1), { once: true })
  return img.complete && img.naturalWidth ? img : null
}

interface Props {
  clip: Clip
  isVideo: boolean
  selected: boolean
  pps: number
  top: number
  height: number
  viewLeft: number
  viewWidth: number
  crossing: number
  onDown: (e: React.PointerEvent, clip: Clip, mode: 'move' | 'in' | 'out') => void
}

const LABEL = 18
const STEM = { original: '', vocals: 'Vokal: ', music: 'Müzik: ', mix: '' }

export default memo(function ClipView({ clip, isVideo, selected, pps, top, height, viewLeft, viewWidth, crossing, onDown }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const media = useEditor((s) => s.media.find((m) => m.id === clip.mediaId))
  const visuals = useEditor((s) => s.visuals[clip.mediaId])
  const working = useEditor((s) => (voiceKey(clip.voice) ? s.voices[voiceId(clip)] : undefined))
  const strip = isVideo ? visuals?.strip : null
  const image = useImage(strip?.url)
  const left = clip.start * pps
  const width = Math.max(4, clipDuration(clip) * pps)
  // Uzun kliplerde yalnız görünen bölüm çizilir
  const from = Math.max(0, Math.floor(viewLeft - left - 200))
  const drawn = Math.max(0, Math.ceil(Math.min(width, viewLeft + viewWidth - left + 200) - from))

  useEffect(() => {
    const el = canvas.current
    if (!el || drawn <= 0) return
    const dpr = window.devicePixelRatio || 1
    el.width = Math.ceil(drawn * dpr)
    el.height = Math.ceil(height * dpr)
    const g = el.getContext('2d')!
    g.scale(dpr, dpr)
    const source = (x: number) => clip.in + ((x + from) / pps) * clip.speed

    if (image && strip) {
      const h = height - LABEL
      const w = (strip.width / strip.height) * h
      for (let x = Math.floor(from / w) * w - from; x < drawn; x += w) {
        const i = Math.min(strip.count - 1, Math.max(0, Math.floor(source(x + w / 2) / strip.interval)))
        g.drawImage(image, i * strip.width, 0, strip.width, strip.height, x, LABEL, w + 0.5, h)
      }
    }
    const peaks = working?.peaks ?? visuals?.peaks
    if (peaks && visuals && media?.hasAudio) {
      const bottom = isVideo ? height - 1 : height - 5
      const max = isVideo ? 16 : height - LABEL - 8
      const gain = clip.muted ? 0 : clip.volume
      if (isVideo) {
        g.fillStyle = 'rgb(10 12 14 / .55)'
        g.fillRect(0, height - 18, drawn, 18)
      }
      g.fillStyle = isVideo ? 'rgb(237 238 240 / .8)' : '#5fd3b8'
      for (let x = 0; x < drawn; x += 3) {
        const a = Math.floor(source(x) * visuals.peaksPerSecond)
        const b = Math.max(a + 1, Math.ceil(source(x + 3) * visuals.peaksPerSecond))
        let v = 0
        for (let i = a; i < b && i < peaks.length; i++) v = Math.max(v, peaks[i])
        const h = Math.max(1, Math.min(1, (v / 255) * gain) * max)
        g.fillRect(x, bottom - h, 2, h)
      }
    }
  }, [clip, pps, height, from, drawn, image, strip, visuals, working?.peaks, media, isVideo])

  return (
    <div
      className={`clip ${clip.text ? 'bg-text' : isVideo ? 'bg-video' : 'bg-audio'} ${selected ? 'selected' : ''} ${media?.missing ? 'opacity-50' : ''}`}
      data-clip={clip.id} style={{ left, top, width, height }} onPointerDown={(e) => onDown(e, clip, 'move')}
    >
      {crossing > 0 && <div className="pointer-events-none absolute inset-y-0 left-0 z-[1] bg-gradient-to-r from-white/45 to-transparent" style={{ width: crossing * pps }} />}
      {(!!clip.fadeIn || !!clip.fadeOut) && (
        <svg className="pointer-events-none absolute inset-0 z-[1] size-full" preserveAspectRatio="none" viewBox={`0 0 ${clipDuration(clip)} 1`} aria-hidden>
          {!!clip.fadeIn && <path d={`M0 0H${clip.fadeIn}L0 1Z`} fill="rgb(0 0 0 / .55)" />}
          {!!clip.fadeOut && <path d={`M${clipDuration(clip)} 0h${-clip.fadeOut}l${clip.fadeOut} 1Z`} fill="rgb(0 0 0 / .55)" />}
        </svg>
      )}
      {!clip.text && <canvas ref={canvas} className="pointer-events-none absolute top-0" style={{ left: from, width: drawn, height }} />}
      <div className={`pointer-events-none sticky left-0 z-[1] flex ${clip.text ? 'h-full' : 'h-[18px]'} w-fit max-w-full items-center gap-1.5 pl-3 pr-2 text-[11px] font-medium`}>
        <span className="truncate">{clip.text ? clip.text.value || 'Boş yazı' : <>{STEM[clip.voice?.stem ?? 'original']}{media?.name ?? 'Eksik dosya'}</>}</span>
        {clip.speed !== 1 && <span className="shrink-0 rounded bg-black/35 px-1">{speedText(clip.speed)}</span>}
        {clip.muted && !clip.text && !media?.still && <VolumeX size={12} className="shrink-0" />}
        {isVideo && clip.filter && <Palette size={12} className="shrink-0" />}
        {working?.status === 'running'
          ? <span className="flex shrink-0 items-center gap-1 rounded bg-black/50 px-1"><LoaderCircle size={11} className="animate-spin" /> %{Math.floor(working.ratio * 100)}</span>
          : (voiceKey(clip.voice) || clip.sound) && <AudioLines size={12} className="shrink-0" />}
      </div>
      {width > 24 && <>
        <div className="handle left-0" onPointerDown={(e) => onDown(e, clip, 'in')} />
        <div className="handle right-0" onPointerDown={(e) => onDown(e, clip, 'out')} />
      </>}
    </div>
  )
})
