import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Maximize, Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import { clamp, clipEnd } from '../../shared/timeline'
import { beginEdit, commitEdit, previewEdit, RATIOS, select, setCanvasRatio, useEditor } from '../store/editor'
import { engine } from '../lib/engine'
import { timecode } from '../lib/format'
import { layoutText } from '../lib/text'
import TextLayer, { textsAt } from './TextLayer'

/** İmlecin altındaki klibin önizlemesi hazır mı? */
function pendingState(): 'loading' | 'error' | null {
  const { tl, previews, media } = useEditor.getState()
  for (const c of tl.clips) {
    if (c.text || engine.time < c.start || engine.time >= clipEnd(c)) continue
    if (media.find((m) => m.id === c.mediaId)?.missing) return 'error'
    const p = previews[c.mediaId]
    if (p?.status !== 'ready') return p?.status ?? 'loading'
  }
  return null
}

const probe = document.createElement('canvas').getContext('2d')!

/** Yazıya veya seçili görüntüye basılırsa sürükler; hareketsiz bırakılırsa oynatır ya da duraklatır */
function onStageDown(e: React.PointerEvent<HTMLDivElement>) {
  if (e.button !== 0 || !useEditor.getState().tl.clips.length) return
  const el = e.currentTarget
  const r = el.getBoundingClientRect()
  const at = (ev: { clientX: number; clientY: number }) => ({ x: (ev.clientX - r.left) / r.width, y: (ev.clientY - r.top) / r.height })
  const p = at(e)
  const { selection, tl } = useEditor.getState()
  const hit = textsAt(engine.time).reverse().find((c) => {
    const b = layoutText(probe, c.text!, r.width, r.height).box
    return p.x * r.width >= b.x && p.x * r.width <= b.x + b.w && p.y * r.height >= b.y && p.y * r.height <= b.y + b.h
  })
  if (hit && !selection.includes(hit.id)) select([hit.id])
  const picture = tl.clips.find((c) => c.box && selection.includes(c.id) && engine.time >= c.start && engine.time < clipEnd(c))
  const target = hit ?? picture
  const from = hit ? hit.text! : picture?.box
  let moved = false
  const snap = (v: number) => (Math.abs(v - 0.5) < 0.012 ? 0.5 : clamp(v, 0, 1))
  const move = (ev: PointerEvent) => {
    if (!target || !from || (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4)) return
    if (!moved) {
      engine.pause()
      beginEdit()
    }
    moved = true
    const q = at(ev)
    const place = { x: snap(from.x + q.x - p.x), y: snap(from.y + q.y - p.y) }
    previewEdit((t) => ({ ...t, clips: t.clips.map((c) => (c.id !== target.id ? c : c.text ? { ...c, text: { ...c.text, ...place } } : { ...c, box: { ...c.box!, ...place } })) }))
  }
  const up = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    if (moved) commitEdit()
    else if (!hit) engine.toggle()
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
}

export default function Preview() {
  const stage = useRef<HTMLDivElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const now = useRef<HTMLSpanElement>(null)
  const [playing, setPlaying] = useState(false)
  const [pending, setPending] = useState<ReturnType<typeof pendingState>>(null)
  const canvas = useEditor((s) => s.canvas)
  const tl = useEditor((s) => s.tl)
  const previews = useEditor((s) => s.previews)
  const fps = canvas?.fps ?? 30
  const ratio = canvas ? canvas.width / canvas.height : 16 / 9

  useEffect(() => {
    engine.attach(stage.current)
    return () => engine.attach(null)
  }, [])
  useEffect(() => {
    const update = () => {
      if (now.current) now.current.textContent = timecode(engine.time, fps)
      setPlaying(engine.playing)
      setPending(pendingState())
    }
    update()
    return engine.subscribe(update)
  }, [fps, tl, previews])

  const empty = !tl.clips.length
  const chosen = RATIOS.find(([, r]) => Math.abs(r - ratio) < 0.01)?.[0] ?? 'ilk'
  return (
    <section className="flex min-w-0 flex-1 flex-col rounded-xl bg-panel">
      <div ref={wrap} className="stage-wrap m-3 mb-0 grid min-h-0 flex-1 place-items-center">
        <div
          ref={stage} className="stage relative overflow-hidden bg-black" onPointerDown={onStageDown}
          style={{ width: `min(100cqw, 100cqh * ${ratio})`, aspectRatio: ratio, borderRadius: 4 }}
        >
          <TextLayer />
          {empty && (
            <div className="absolute inset-0 grid place-content-center gap-1 text-center">
              <p className="text-[15px] font-medium">Henüz bir şey yok</p>
              <p className="text-faint">Bir videoyu aşağıdaki çizelgeye sürükle.</p>
            </div>
          )}
          {!empty && pending && (
            <div className="absolute inset-0 z-[200] grid place-content-center bg-black/60">
              {pending === 'loading'
                ? <span className="flex items-center gap-2"><LoaderCircle size={16} className="animate-spin" /> Önizleme hazırlanıyor</span>
                : <span className="text-danger">Bu klip önizlenemiyor</span>}
            </div>
          )}
        </div>
      </div>
      <div className="grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center px-4">
        <p className="font-mono text-[12.5px] tabular-nums"><span ref={now} data-testid="time" /> <span className="text-faint">/ {timecode(engine.duration, fps)}</span></p>
        <div className="flex items-center gap-1">
          <button className="icon-btn" data-tip="Başa git" data-key="Home" aria-label="Başa git" disabled={empty} onClick={() => engine.jump(0)}><SkipBack size={17} fill="currentColor" /></button>
          <button className="mx-1 grid size-10 place-items-center rounded-full bg-ink text-bg transition-colors hover:bg-white disabled:opacity-30" aria-label={playing ? 'Duraklat' : 'Oynat'} disabled={empty} onClick={engine.toggle}>
            {playing ? <Pause size={18} fill="currentColor" strokeWidth={0} /> : <Play size={18} fill="currentColor" strokeWidth={0} className="translate-x-px" />}
          </button>
          <button className="icon-btn" data-tip="Sona git" data-key="End" aria-label="Sona git" disabled={empty} onClick={() => engine.jump(engine.duration)}><SkipForward size={17} fill="currentColor" /></button>
        </div>
        <div className="flex items-center justify-end gap-2">
          {canvas && (
            <select
              className="h-8 rounded-md bg-raised px-2 text-soft hover:bg-hover hover:text-ink" aria-label="Görüntü oranı" title={`${canvas.width}×${canvas.height}`} value={chosen}
              onChange={(e) => { setCanvasRatio(RATIOS.find(([n]) => n === e.target.value)?.[1] ?? null); e.target.blur() }}
            >
              {RATIOS.map(([name]) => <option key={name} value={name}>{name}</option>)}
              <option value="ilk">İlk videonunki</option>
            </select>
          )}
          <button className="icon-btn tip-left" data-tip="Tam ekran" data-key="F" aria-label="Tam ekran" disabled={empty} onClick={() => wrap.current?.requestFullscreen()}><Maximize size={16} /></button>
        </div>
      </div>
    </section>
  )
}
