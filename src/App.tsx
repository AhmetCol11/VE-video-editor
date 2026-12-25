import { useEffect, useState } from 'react'
import TitleBar from './components/TitleBar'
import MediaPanel from './components/MediaPanel'
import Preview from './components/Preview'
import Inspector from './components/Inspector'
import Timeline from './components/Timeline'
import Filters from './components/Filters'
import ExportDialog from './components/ExportDialog'
import {
  copySelected, importPaths, joinSelected, paste, newProject, openProject, pickAndImport, redo, removeSelected, saveProject, select, setMagnet, split, trimToPlayhead, undo, useEditor
} from './store/editor'
import { engine } from './lib/engine'
import { setPps, useView } from './lib/view'
import { clamp } from '../shared/timeline'

function onKey(e: KeyboardEvent) {
  const s = useEditor.getState()
  if (s.exportOpen) return
  const target = e.target as HTMLElement
  // Yazı yazarken kısayollar devreye girmesin
  if (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type === 'text')) {
    if (e.key === 'Escape') target.blur()
    return
  }
  const range = target instanceof HTMLInputElement && target.type === 'range'
  const key = e.key.toLocaleLowerCase('en')
  const run = (fn: () => unknown) => {
    e.preventDefault()
    fn()
  }
  if (e.ctrlKey || e.metaKey) {
    if (key === 'z') return run(e.shiftKey ? redo : undo)
    if (key === 'y') return run(redo)
    if (key === 's') return run(() => saveProject(e.shiftKey))
    if (key === 'o') return run(openProject)
    if (key === 'n') return run(newProject)
    if (key === 'i') return run(pickAndImport)
    if (key === 'j') return run(joinSelected)
    if (key === 'b') return run(() => split(engine.time))
    if (key === 'c') return run(copySelected)
    if (key === 'v') return run(() => paste(engine.time))
    if (key === 'a') return run(() => select(s.tl.clips.map((c) => c.id)))
    return
  }
  if (key === ' ') {
    // Odaktaki düğmeye ayrıca basılmasın
    if (target instanceof HTMLButtonElement) target.blur()
    return run(() => !e.repeat && engine.toggle())
  }
  if (range && key.startsWith('arrow')) return
  const pps = useView.getState().pps
  if (key === 's') run(() => split(engine.time))
  else if (key === 'q') run(() => trimToPlayhead('in', engine.time))
  else if (key === 'w') run(() => trimToPlayhead('out', engine.time))
  else if (key === 'delete' || key === 'backspace') run(removeSelected)
  else if (key === 'arrowleft') run(() => engine.step(e.shiftKey ? -10 : -1))
  else if (key === 'arrowright') run(() => engine.step(e.shiftKey ? 10 : 1))
  else if (key === 'home') run(() => engine.jump(0))
  else if (key === 'end') run(() => engine.jump(engine.duration))
  else if (key === 'm') run(() => setMagnet(!s.magnet))
  else if (key === 'z' && e.shiftKey) run(() => window.dispatchEvent(new Event('timeline:fit')))
  else if (key === '+' || key === '=') run(() => setPps(pps * 1.4))
  else if (key === '-') run(() => setPps(pps / 1.4))
  else if (key === 'f' && s.tl.clips.length) run(() => (document.fullscreenElement ? document.exitFullscreen() : document.querySelector('.stage-wrap')?.requestFullscreen()))
  else if (key === 'escape') select([])
}

export default function App() {
  const exportOpen = useEditor((s) => s.exportOpen)
  const toasts = useEditor((s) => s.toasts)
  const [height, setHeight] = useState(330)

  useEffect(() => {
    const over = (e: DragEvent) => e.preventDefault()
    const drop = (e: DragEvent) => {
      e.preventDefault()
      const files = [...(e.dataTransfer?.files ?? [])].map(window.api.pathForFile)
      if (files.length) void importPaths(files)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [])

  return (
    <div className="flex h-full flex-col">
      <Filters />
      <TitleBar />
      <main className="flex min-h-0 flex-1 gap-1.5 px-2">
        <MediaPanel />
        <Preview />
        <Inspector />
      </main>
      <div
        role="separator" aria-orientation="horizontal" aria-label="Çizelge yüksekliği" className="h-1.5 shrink-0 cursor-ns-resize"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId) }}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && setHeight(clamp(window.innerHeight - e.clientY - 8, 230, window.innerHeight - 330))}
      />
      <div className="shrink-0 px-2 pb-2" style={{ height }}><Timeline /></div>
      {exportOpen && <ExportDialog />}
      <div className="pointer-events-none fixed inset-x-0 top-16 z-[100] grid justify-items-center gap-2" role="status">
        {toasts.map((t) => (
          <p key={t.id} className={`toast max-w-[520px] rounded-lg bg-[#34383d] px-4 py-2 shadow-lg ${t.tone === 'error' ? 'text-danger' : ''}`}>{t.text}</p>
        ))}
      </div>
    </div>
  )
}
