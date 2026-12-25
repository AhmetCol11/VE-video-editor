import { useEffect, useRef } from 'react'
import type { Clip } from '../../shared/types'
import { clipDuration, clipEnd } from '../../shared/timeline'
import { fadeLevel } from '../../shared/effects'
import { useEditor } from '../store/editor'
import { engine } from '../lib/engine'
import { drawText, loadFont } from '../lib/text'

export const textsAt = (t: number): Clip[] => {
  const { tl } = useEditor.getState()
  const order = new Map(tl.tracks.map((k, i) => [k.id, i]))
  return tl.clips.filter((c) => c.text && t >= c.start && t < clipEnd(c)).sort((a, b) => order.get(b.trackId)! - order.get(a.trackId)!)
}

/** Yazıları videonun üzerine, dışa aktarmadakiyle aynı çizimle koyar */
export default function TextLayer() {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const el = canvas.current!
    let last = ''
    const draw = () => {
      const { selection, tl } = useEditor.getState()
      const dpr = window.devicePixelRatio || 1
      const [w, h] = [Math.round(el.clientWidth * dpr), Math.round(el.clientHeight * dpr)]
      const total = engine.duration
      const list = textsAt(!engine.playing && total ? Math.min(engine.time, total - 0.001) : engine.time).map((c) => ({ c, alpha: fadeLevel(c, clipDuration(c), engine.time - c.start) }))
      const picked = (c: Clip) => !engine.playing && selection.includes(c.id)
      const key = JSON.stringify([w, h, tl.clips.length > 0, list.map(({ c, alpha }) => [c.text, picked(c), alpha.toFixed(2)])])
      if (key === last || !w || !h) return
      last = key
      el.width = w
      el.height = h
      const g = el.getContext('2d')!
      for (const { c, alpha } of list) {
        const b = drawText(g, c.text!, w, h, alpha)
        if (!picked(c)) continue
        g.strokeStyle = '#ff6a45'
        g.lineWidth = 1.5 * dpr
        g.strokeRect(b.x, b.y, b.w, b.h)
      }
      // Yazı tipi yeni yüklendiyse bir kez daha çizilir
      for (const { c } of list) void loadFont(c.text!).then((f) => { if (f.some((x) => x.status !== 'loaded')) last = '' })
    }
    const redraw = () => { last = ''; draw() }
    const ro = new ResizeObserver(draw)
    ro.observe(el)
    document.fonts.addEventListener('loadingdone', redraw)
    const stop = [engine.subscribe(draw), useEditor.subscribe(draw)]
    draw()
    return () => {
      ro.disconnect()
      document.fonts.removeEventListener('loadingdone', redraw)
      stop.forEach((f) => f())
    }
  }, [])
  return <canvas ref={canvas} className="pointer-events-none absolute inset-0 z-[150] size-full" data-testid="texts" />
}
