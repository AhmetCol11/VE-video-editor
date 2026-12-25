import type { Clip, Project, TextLayer, TextProps } from '../../shared/types'
import { clipEnd, onTrack, timelineDuration } from '../../shared/timeline'
import { fadeLevel } from '../../shared/effects'

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
export interface Box { x: number; y: number; w: number; h: number }

export const FONTS: { id: string; name: string; weight: number }[] = [
  { id: 'Geist Variable', name: 'Sade', weight: 650 },
  { id: 'Arial Black', name: 'Kalın', weight: 400 },
  { id: 'Impact', name: 'Dar', weight: 400 },
  { id: 'Georgia', name: 'Klasik', weight: 700 },
  { id: 'Comic Sans MS', name: 'Neşeli', weight: 700 },
  { id: 'Consolas', name: 'Daktilo', weight: 700 }
]
const fontOf = (t: TextProps, px: number) => `${FONTS.find((f) => f.id === t.font)?.weight ?? 700} ${px}px "${t.font}", "Segoe UI", sans-serif`

export const loadFont = (t: TextProps) => document.fonts.load(fontOf(t, 40), t.value || 'a')

interface Layout { px: number; line: number; pad: number; lines: { text: string; w: number }[]; box: Box }

/** Yazıyı satırlara böler ve kapladığı alanı bulur. Önizleme ve dışa aktarma aynı hesabı kullanır. */
export function layoutText(g: Context, t: TextProps, W: number, H: number): Layout {
  const px = Math.max(4, t.size * Math.min(W, H))
  g.font = fontOf(t, px)
  g.letterSpacing = '0px'
  const max = W * 0.9
  const lines: { text: string; w: number }[] = []
  const add = (text: string) => lines.push({ text, w: g.measureText(text).width })
  for (const paragraph of t.value.split('\n')) {
    let line = ''
    for (const word of paragraph.split(' ')) {
      const next = line ? `${line} ${word}` : word
      if (line && g.measureText(next).width > max) {
        add(line)
        line = word
      } else line = next
    }
    add(line)
  }
  const line = px * 1.25
  const pad = t.style === 'box' ? px * 0.32 : px * 0.2
  const w = Math.max(...lines.map((l) => l.w)) + pad * 2
  const h = line * lines.length + pad
  return { px, line, pad, lines, box: { x: t.x * W - w / 2, y: t.y * H - h / 2, w, h } }
}

const dark = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return r * 0.299 + g * 0.587 + b * 0.114 < 110
}

export function drawText(g: Context, t: TextProps, W: number, H: number, alpha = 1): Box {
  const { px, line, pad, lines, box } = layoutText(g, t, W, H)
  g.save()
  g.globalAlpha = alpha
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  const cx = t.x * W
  const y = (i: number) => box.y + pad / 2 + line * (i + 0.5)
  if (t.style === 'box') {
    g.fillStyle = dark(t.color) ? '#ffffff' : '#101113'
    g.beginPath()
    g.roundRect(box.x, box.y, box.w, box.h, px * 0.22)
    g.fill()
  } else if (t.style === 'outline') {
    g.strokeStyle = dark(t.color) ? '#ffffff' : '#000000'
    g.lineWidth = px * 0.17
    g.lineJoin = 'round'
    lines.forEach((l, i) => g.strokeText(l.text, cx, y(i)))
  } else {
    g.shadowColor = 'rgb(0 0 0 / .65)'
    g.shadowBlur = px * 0.14
    g.shadowOffsetY = px * 0.04
  }
  g.fillStyle = t.color
  lines.forEach((l, i) => g.fillText(l.text, cx, y(i)))
  g.restore()
  return box
}

/** Yazı izlerini dışa aktarma boyutunda, yalnız kapladıkları alan kadar çizer. Alttaki iz önce gelir. */
export async function renderTexts(project: Project, W: number, H: number, fps: number): Promise<TextLayer[]> {
  const total = Math.max(1, Math.round(timelineDuration(project.clips) * fps))
  const layers: TextLayer[] = []
  const probe = new OffscreenCanvas(8, 8).getContext('2d')!
  for (const track of project.tracks.filter((t) => t.kind === 'text').reverse()) {
    const clips = onTrack(project.clips, track.id).filter((c): c is Clip & { text: TextProps } => !!c.text?.value.trim())
    if (!clips.length) continue
    await Promise.all(clips.map((c) => loadFont(c.text)))
    const boxes = clips.map((c) => ({ ...layoutText(probe, c.text, W, H).box, m: c.text.size * Math.min(W, H) * 0.25 }))
    const even = (v: number) => Math.round(v / 2) * 2
    const x = Math.max(0, even(Math.min(...boxes.map((b) => b.x - b.m)) - 1))
    const y = Math.max(0, even(Math.min(...boxes.map((b) => b.y - b.m)) - 1))
    const w = Math.max(2, Math.min(even(W - x), even(Math.max(...boxes.map((b) => b.x + b.w + b.m)) - x + 1)))
    const h = Math.max(2, Math.min(even(H - y), even(Math.max(...boxes.map((b) => b.y + b.h + b.m)) - y + 1)))
    const canvas = new OffscreenCanvas(w, h)
    const g = canvas.getContext('2d')!
    const layer: TextLayer = { x, y, images: [], runs: [] }
    const known = new Map<string, number>()
    const image = async (key: string, draw: () => void) => {
      if (!known.has(key)) {
        g.clearRect(0, 0, w, h)
        draw()
        known.set(key, layer.images.length)
        layer.images.push(new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()))
      }
      return known.get(key)!
    }
    const push = (k: number, frames: number) => {
      const last = layer.runs[layer.runs.length - 1]
      if (last?.[0] === k) last[1] += frames
      else if (frames > 0) layer.runs.push([k, frames])
    }
    let cursor = 0
    for (const c of clips) {
      const from = Math.max(cursor, Math.round(c.start * fps))
      const to = Math.min(total, Math.round(clipEnd(c) * fps))
      if (to <= from) continue
      if (from > cursor) push(await image('', () => {}), from - cursor)
      for (let f = from; f < to; f++) {
        const alpha = Math.round(fadeLevel(c, (to - from) / fps, (f - from) / fps) * 100) / 100
        push(await image(`${JSON.stringify(c.text)}${alpha}`, () => {
          g.save()
          g.translate(-x, -y)
          drawText(g, c.text, W, H, alpha)
          g.restore()
        }), 1)
      }
      cursor = to
    }
    if (cursor < total) push(await image('', () => {}), total - cursor)
    layers.push(layer)
  }
  return layers
}
