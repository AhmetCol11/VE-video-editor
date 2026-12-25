import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeftToLine, ArrowRightToLine, AudioLines, Blend, Combine, Magnet, Maximize2, Scissors, Trash2, Volume2, VolumeX, ZoomIn, ZoomOut } from 'lucide-react'
import type { Clip, Track } from '../../shared/types'
import * as T from '../../shared/timeline'
import {
  addToTimeline, beginEdit, cancelEdit, commitEdit, detachSelected, importPaths, joinSelected, mediaOf, previewEdit,
  removeSelected, select, setMagnet, split, toggleTrackMute, trimToPlayhead, useEditor
} from '../store/editor'
import { engine } from '../lib/engine'
import { clock } from '../lib/format'
import { dragging, MAX_PPS, MIN_PPS, setPps, useView } from '../lib/view'
import ClipView from './ClipView'

const HEAD = 52
const RULER = 30
const GAP = 6
const SNAP = 9
const STEPS = [0.1, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800]

interface RowBox { track: Track; top: number; height: number }
interface Ghost { left: number; top: number; width: number; height: number; label?: string }
type Target = { trackId: string | 'new'; top: number; height: number }

function Toolbar() {
  const magnet = useEditor((s) => s.magnet)
  const count = useEditor((s) => s.selection.length)
  const empty = useEditor((s) => !s.tl.clips.length)
  const pps = useView((s) => s.pps)
  const zoom = Math.log(pps / MIN_PPS) / Math.log(MAX_PPS / MIN_PPS)
  return (
    <div className="flex h-12 shrink-0 items-center gap-1 px-3">
      <button className="btn tip-right" data-tip="Oynatma çizgisinden böl" data-key="S" disabled={empty} onClick={() => split(engine.time)}><Scissors size={15} /> Böl</button>
      <span className="mx-1.5 h-4 w-px bg-line" />
      <button className="icon-btn" data-tip="Baştan buraya kadar kırp" data-key="Q" aria-label="Baştan kırp" disabled={empty} onClick={() => trimToPlayhead('in', engine.time)}><ArrowRightToLine size={17} /></button>
      <button className="icon-btn" data-tip="Buradan sona kadar kırp" data-key="W" aria-label="Sondan kırp" disabled={empty} onClick={() => trimToPlayhead('out', engine.time)}><ArrowLeftToLine size={17} /></button>
      <button className="icon-btn" data-tip="Sil" data-key="Delete" aria-label="Sil" disabled={!count} onClick={removeSelected}><Trash2 size={17} /></button>
      <span className="mx-1.5 h-4 w-px bg-line" />
      <button className="icon-btn" data-tip="Seçili klipleri birleştir" data-key="Ctrl J" aria-label="Birleştir" disabled={count < 2} onClick={joinSelected}><Combine size={17} /></button>
      <button className="icon-btn" data-tip="Videodan sesi ayır" aria-label="Sesi ayır" disabled={!count} onClick={detachSelected}><AudioLines size={17} /></button>
      <div className="ml-auto flex items-center gap-1">
        <button className="icon-btn" data-tip="Mıknatıs: boşlukları kendiliğinden kapat" data-key="M" aria-label="Mıknatıs" aria-pressed={magnet} onClick={() => setMagnet(!magnet)}><Magnet size={17} /></button>
        <span className="mx-1.5 h-4 w-px bg-line" />
        <button className="icon-btn" data-tip="Uzaklaştır" data-key="-" aria-label="Uzaklaştır" onClick={() => setPps(pps / 1.4)}><ZoomOut size={17} /></button>
        <input type="range" className="range !w-28" aria-label="Yakınlaştırma" min={0} max={1} step={0.005} value={zoom} style={{ '--fill': `${zoom * 100}%` } as React.CSSProperties} onChange={(e) => setPps(MIN_PPS * (MAX_PPS / MIN_PPS) ** Number(e.target.value))} />
        <button className="icon-btn" data-tip="Yakınlaştır" data-key="+" aria-label="Yakınlaştır" onClick={() => setPps(pps * 1.4)}><ZoomIn size={17} /></button>
        <button className="icon-btn tip-left" data-tip="Tümünü sığdır" data-key="Shift Z" aria-label="Tümünü sığdır" disabled={empty} onClick={() => window.dispatchEvent(new Event('timeline:fit'))}><Maximize2 size={16} /></button>
      </div>
    </div>
  )
}

export default function Timeline() {
  const { tl, selection } = useEditor()
  const pps = useView((s) => s.pps)
  const scroller = useRef<HTMLDivElement>(null)
  const playhead = useRef<HTMLDivElement>(null)
  const anchor = useRef<{ time: number; x: number } | null>(null)
  const oldPps = useRef(pps)
  const [view, setView] = useState({ left: 0, width: 1200, height: 260 })
  const [ghost, setGhost] = useState<Ghost | null>(null)
  const [line, setLine] = useState<number | null>(null)
  const [arranging, setArranging] = useState(false)

  const total = T.timelineDuration(tl.clips)
  const mainId = T.mainTrack(tl.tracks).id

  // İzleri dikeyde ortalar; üstte ve altta "yeni iz" için yer kalır
  const { rows, contentHeight } = useMemo(() => {
    const heights = tl.tracks.map((t) => (t.id === mainId ? 76 : t.kind === 'video' ? 60 : t.kind === 'text' ? 30 : 56))
    const sum = heights.reduce((a, h) => a + h + GAP, 0)
    let top = RULER + Math.max(34, (view.height - RULER - sum) / 2)
    const rows: RowBox[] = tl.tracks.map((track, i) => {
      const row = { track, top, height: heights[i] }
      top += heights[i] + GAP
      return row
    })
    return { rows, contentHeight: Math.max(view.height, top + 34) }
  }, [tl.tracks, mainId, view.height])

  const mainRow = rows.find((r) => r.track.id === mainId)
  // Geçiş konabilecek bitişik kesimler; klipler çok darsa düğme gösterilmez
  const joints = useMemo(() => new Map(T.onTrack(tl.clips, mainId).filter((c) => T.clipDuration(c) * pps > 34 && T.transitionFrom(tl, c)).map((c) => [c.id, c])), [tl, mainId, pps])

  const contentWidth = Math.max(view.width - HEAD, total * pps + view.width * 0.4)

  useEffect(() => {
    const el = scroller.current!
    const update = () => setView((v) => {
      const next = { left: el.scrollLeft, width: el.clientWidth, height: el.clientHeight }
      return next.left === v.left && next.width === v.width && next.height === v.height ? v : next
    })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    el.addEventListener('scroll', update, { passive: true })
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault()
        const x = e.clientX - el.getBoundingClientRect().left - HEAD
        const now = useView.getState().pps
        anchor.current = { time: (x + el.scrollLeft) / now, x }
        setPps(now * Math.exp(-e.deltaY * 0.0022))
      } else if (!e.shiftKey && el.scrollHeight <= el.clientHeight + 1) {
        e.preventDefault()
        el.scrollLeft += e.deltaY || e.deltaX
      }
    }
    el.addEventListener('wheel', wheel, { passive: false })
    const fit = () => {
      const d = engine.duration
      anchor.current = { time: 0, x: 0 }
      if (d) setPps(((el.clientWidth - HEAD) * 0.92) / d)
      el.scrollLeft = 0
    }
    const reveal = () => {
      const x = engine.time * useView.getState().pps
      const w = el.clientWidth - HEAD
      if (x < el.scrollLeft || x > el.scrollLeft + w - 20) el.scrollLeft = x - w / 2
    }
    window.addEventListener('timeline:reveal', reveal)
    window.addEventListener('timeline:fit', fit)
    return () => {
      ro.disconnect()
      el.removeEventListener('scroll', update)
      el.removeEventListener('wheel', wheel)
      window.removeEventListener('timeline:reveal', reveal)
      window.removeEventListener('timeline:fit', fit)
    }
  }, [])

  // Yakınlaştırırken fare veya oynatma çizgisi yerinde kalsın
  useLayoutEffect(() => {
    const el = scroller.current!
    if (oldPps.current !== pps) {
      const a = anchor.current ?? { time: engine.time, x: engine.time * oldPps.current - el.scrollLeft }
      el.scrollLeft = a.time * pps - a.x
      anchor.current = null
      oldPps.current = pps
    }
  }, [pps])

  useEffect(() => {
    const place = () => {
      if (playhead.current) playhead.current.style.transform = `translateX(${engine.time * pps}px)`
      const el = scroller.current
      if (!el || !engine.playing) return
      const x = engine.time * pps - el.scrollLeft
      const w = el.clientWidth - HEAD
      if (x > w - 60 || x < 0) el.scrollLeft = engine.time * pps - 80
    }
    place()
    return engine.subscribe(place)
  }, [pps])

  const locate = useCallback((e: { clientX: number; clientY: number }) => {
    const el = scroller.current!
    const box = el.getBoundingClientRect()
    return { x: e.clientX - box.left - HEAD + el.scrollLeft, y: e.clientY - box.top + el.scrollTop }
  }, [])

  const targetAt = (y: number, kind: Track['kind'], list: RowBox[]): Target => {
    const same = list.filter((r) => r.track.kind === kind)
    const first = same[0]
    const last = same[same.length - 1]
    if (kind !== 'audio' && y < first.top - 4) return { trackId: 'new', top: first.top - 30, height: 24 }
    if (kind === 'audio' && y > last.top + last.height + 4) return { trackId: 'new', top: last.top + last.height + GAP, height: 24 }
    const hit = same.reduce((best, r) => (Math.abs(r.top + r.height / 2 - y) < Math.abs(best.top + best.height / 2 - y) ? r : best), first)
    return { trackId: hit.track.id, top: hit.top, height: hit.height }
  }

  const snapTargets = (clips: Clip[], except: string | null) =>
    [0, engine.time, ...clips.filter((c) => c.id !== except).flatMap((c) => [c.start, T.clipEnd(c)])]

  /** Pencere genelinde sürükleme; Esc vazgeçer */
  const track = (e: React.PointerEvent, move: (e: PointerEvent) => void, end: (cancelled: boolean) => void) => {
    const x0 = e.clientX
    const y0 = e.clientY
    let started = false
    const onMove = (ev: PointerEvent) => {
      if (!started && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return
      started = true
      const el = scroller.current!
      const box = el.getBoundingClientRect()
      if (ev.clientX > box.right - 36) el.scrollLeft += 14
      else if (ev.clientX < box.left + HEAD + 24) el.scrollLeft -= 14
      move(ev)
    }
    const finish = (cancelled: boolean) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKey, true)
      // Hareket etmeden bırakılırsa açık düzenleme kalmasın
      if (started) end(cancelled)
      else commitEdit()
    }
    const onUp = () => finish(false)
    const onCancel = () => finish(true)
    const onKey = (ev: KeyboardEvent) => {
      ev.stopPropagation()
      if (ev.key === 'Escape') finish(true)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKey, true)
  }

  const rowsRef = useRef(rows)
  rowsRef.current = rows

  const onDown = useCallback((e: React.PointerEvent, clip: Clip, mode: 'move' | 'in' | 'out') => {
    if (e.button !== 0) return
    e.stopPropagation()
    const s = useEditor.getState()
    if (e.ctrlKey || e.shiftKey) return select(s.selection.includes(clip.id) ? s.selection.filter((x) => x !== clip.id) : [...s.selection, clip.id])
    if (!s.selection.includes(clip.id) || mode !== 'move') select([clip.id])
    const { magnet } = s
    const base = s.tl
    const list = rowsRef.current
    const zoom = useView.getState().pps
    const tolerance = SNAP / zoom

    if (mode !== 'move') {
      const limit = T.sourceLength(clip, mediaOf(clip.mediaId))
      if (!limit) return
      const edge0 = mode === 'in' ? clip.start : T.clipEnd(clip)
      const grab = locate(e).x / zoom - edge0
      const head = engine.time
      const targets = snapTargets(base.clips, clip.id)
      engine.pause()
      beginEdit()
      return track(e, (ev) => {
        const snapped = T.snapStart(Math.max(0, locate(ev).x / zoom - grab), 0, targets, tolerance)
        setLine(snapped.line)
        previewEdit((t) => T.trimClip(t, clip.id, mode, snapped.start, limit, magnet))
        // Kırpılan kenardaki kareyi göster
        const now = useEditor.getState().tl.clips.find((c) => c.id === clip.id)!
        engine.seek(mode === 'in' ? now.start : T.clipEnd(now) - 0.02)
      }, (cancelled) => {
        cancelled ? cancelEdit() : commitEdit()
        setLine(null)
        engine.seek(head)
      })
    }

    const kind = list.find((r) => r.track.id === clip.trackId)!.track.kind
    const grab = locate(e).x / zoom - clip.start
    const duration = T.clipDuration(clip)
    const targets = snapTargets(base.clips, clip.id)
    let drop: { target: Target; start: number } | null = null
    beginEdit()
    track(e, (ev) => {
      const p = locate(ev)
      const snapped = T.snapStart(Math.max(0, p.x / zoom - grab), duration, targets, tolerance)
      const target = targetAt(p.y, kind, list)
      drop = { target, start: snapped.start }
      setArranging(true)
      setLine(snapped.line)
      setGhost({ left: snapped.start * zoom, width: duration * zoom, top: target.top, height: target.height, label: target.trackId === 'new' ? 'Yeni iz' : undefined })
      previewEdit((t) => (target.trackId === 'new' ? t : T.placeClip(t, clip, target.trackId, snapped.start, magnet)))
    }, (cancelled) => {
      if (cancelled || !drop) cancelEdit()
      else {
        const { target, start } = drop
        if (target.trackId === 'new') previewEdit((t) => {
          const added = T.addTrack(t, kind)
          return T.placeClip(added.tl, clip, added.track.id, start, magnet)
        })
        commitEdit()
      }
      setGhost(null)
      setLine(null)
      setArranging(false)
    })
  }, [locate])

  const scrub = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    const go = (ev: { clientX: number; clientY: number }) => engine.seek(locate(ev).x / useView.getState().pps)
    engine.pause()
    go(e)
    track(e, go, () => {})
  }

  const dropAt = (e: React.DragEvent, duration: number, kind: Track['kind']) => {
    const p = locate(e)
    const s = T.snapStart(Math.max(0, p.x / pps), duration, snapTargets(tl.clips, null), SNAP / pps)
    return { ...targetAt(p.y, kind, rows), start: s.start }
  }

  const step = STEPS.find((s) => s * pps >= 76) ?? 3600
  const firstTick = Math.floor(view.left / pps / step)
  const ticks = Array.from({ length: Math.ceil(view.width / pps / step) + 2 }, (_, i) => (firstTick + i) * step)

  return (
    <section className="flex h-full flex-col rounded-xl bg-panel">
      <Toolbar />
      <div
        ref={scroller} data-testid="timeline" className="relative min-h-0 flex-1 overflow-auto rounded-b-xl"
        onDragOver={(e) => {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
          const m = dragging.media
          if (!m) return
          const d = dropAt(e, T.defaultLength(m), m.kind)
          setGhost({ left: d.start * pps, width: T.defaultLength(m) * pps, top: d.top, height: d.height, label: d.trackId === 'new' ? 'Yeni iz' : m.name })
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setGhost(null)}
        onDrop={async (e) => {
          e.preventDefault()
          e.stopPropagation()
          setGhost(null)
          const m = dragging.media
          dragging.media = null
          if (m) {
            const d = dropAt(e, T.defaultLength(m), m.kind)
            return addToTimeline(m, engine.time, { trackId: d.trackId, start: d.start })
          }
          const files = [...e.dataTransfer.files].map(window.api.pathForFile)
          for (const item of await importPaths(files)) addToTimeline(item, engine.time)
        }}
      >
        <div className="relative" style={{ width: HEAD + contentWidth, height: contentHeight }}>
          <div className="sticky top-0 z-30 flex bg-panel" style={{ height: RULER }}>
            <div className="sticky left-0 z-10 shrink-0 bg-panel" style={{ width: HEAD }} />
            <div className="relative flex-1 cursor-pointer" data-testid="ruler" onPointerDown={scrub}>
              {ticks.map((t) => (
                <span key={t} className="absolute bottom-1.5 h-2 border-l border-[#3a3e44] pl-1.5 font-mono text-[10.5px] leading-[1px] text-faint" style={{ left: t * pps }}>
                  {step < 1 ? `${clock(t)}.${Math.round((t % 1) * 10)}` : clock(t)}
                </span>
              ))}
            </div>
          </div>

          <div className="sticky left-0 z-20 h-0" style={{ width: HEAD }}>
            <div className="absolute bg-panel" style={{ top: 0, height: contentHeight - RULER, width: HEAD }}>
              {rows.map(({ track: t, top, height }) => (
                <div key={t.id} className="absolute grid place-items-center" style={{ top: top - RULER, height, width: HEAD }}>
                  {t.kind !== 'text' && <button className="icon-btn tip-right" data-tip={t.muted ? 'İzin sesini aç' : 'İzin sesini kapat'} aria-label={t.muted ? 'İzin sesini aç' : 'İzin sesini kapat'} aria-pressed={t.muted} onClick={() => toggleTrackMute(t.id)}>
                    {t.muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
                  </button>}
                </div>
              ))}
            </div>
          </div>

          <div className={`absolute top-0 ${arranging ? 'arranging' : ''}`} style={{ left: HEAD, width: contentWidth, height: contentHeight }} onPointerDown={(e) => { select([]); scrub(e) }}>
            {rows.map(({ track: t, top, height }) => (
              <div key={t.id} className="absolute inset-x-0 rounded-md bg-[#1a1c1f]" style={{ top, height }}>
                {!total && (
                  <span className="sticky left-3 grid h-full w-fit place-items-center px-4 text-faint">{t.kind === 'video' ? 'Videolar buraya' : 'Müzik ve sesler buraya'}</span>
                )}
              </div>
            ))}
            {rows.flatMap(({ track: t, top, height }) =>
              tl.clips.filter((c) => c.trackId === t.id).map((c) => (
                <ClipView key={c.id} clip={c} isVideo={t.kind === 'video'} selected={selection.includes(c.id)} pps={pps} top={top} height={height} viewLeft={view.left} viewWidth={view.width} crossing={joints.has(c.id) ? T.transitionLength(c) : 0} onDown={onDown} />
              ))
            )}
            {!arranging && mainRow && [...joints].map(([id, c]) => (
              <button
                key={id} aria-label="Geçiş ekle" title={c.transition ? 'Geçişi değiştir' : 'Geçiş ekle'}
                className={`absolute z-[5] grid size-[18px] place-items-center rounded-[5px] shadow transition-colors ${c.transition ? 'bg-accent text-[#1d0a04]' : 'bg-ink/85 text-bg hover:bg-white'}`}
                style={{ left: c.start * pps - 9, top: mainRow.top + mainRow.height / 2 - 9 }}
                onPointerDown={(e) => e.stopPropagation()} onClick={() => { select([id]); useEditor.setState({ tab: 'picture' }) }}
              ><Blend size={12} /></button>
            ))}
            {ghost && (
              <div className="pointer-events-none absolute z-10 truncate rounded-md border-2 border-accent bg-accent/20 px-2 text-[11px] font-medium leading-5" style={ghost}>{ghost.label}</div>
            )}
            {line !== null && <div className="pointer-events-none absolute z-10 w-px bg-accent" style={{ left: line * pps, top: RULER, height: contentHeight - RULER }} />}
          </div>

          <div className="pointer-events-none absolute top-0 z-[35] h-full" style={{ left: HEAD, width: contentWidth, clipPath: `inset(0 0 0 ${view.left - 7}px)` }}>
            <div ref={playhead} data-testid="playhead" className="absolute inset-y-0 w-0">
              <div className="sticky top-1.5 -ml-[5.5px] h-4 w-[11px] rounded-[3px] rounded-b-[6px] bg-ink" />
              <div className="absolute bottom-0 top-4 -ml-[0.75px] w-[1.5px] bg-ink" />
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
