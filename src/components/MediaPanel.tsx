import { AudioLines, FileWarning, LoaderCircle, Plus, Trash2 } from 'lucide-react'
import type { MediaItem } from '../../shared/types'
import { addToTimeline, pickAndImport, relink, removeMedia, useEditor } from '../store/editor'
import TextPanel from './TextPanel'
import { clock } from '../lib/format'
import { engine } from '../lib/engine'
import { dragging } from '../lib/view'

function Card({ m }: { m: MediaItem }) {
  const strip = useEditor((s) => s.visuals[m.id]?.strip)
  const preparing = useEditor((s) => s.previews[m.id]?.status === 'loading')
  const used = useEditor((s) => s.tl.clips.some((c) => c.mediaId === m.id))
  return (
    <div
      className="group relative" data-media={m.name} draggable={!m.missing}
      onDragStart={(e) => { dragging.media = m; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', m.name) }}
      onDragEnd={() => (dragging.media = null)}
      onDoubleClick={() => addToTimeline(m, engine.time)}
    >
      <div className={`relative grid aspect-video place-items-center overflow-hidden rounded-lg ${m.kind === 'audio' ? 'bg-audio' : 'bg-black'}`}>
        {strip && (
          <div className="h-full" style={{ aspectRatio: `${strip.width}/${strip.height}`, maxWidth: '100%', backgroundImage: `url("${strip.url}")`, backgroundSize: `${strip.count * 100}% 100%` }} />
        )}
        {m.kind === 'audio' && <AudioLines className="text-wave" size={28} strokeWidth={1.6} />}
        {m.missing && (
          <button className="absolute inset-0 grid place-content-center justify-items-center gap-1 bg-raised text-danger" onClick={() => relink(m)}>
            <FileWarning size={20} /> Dosyayı göster
          </button>
        )}
        {preparing && <span className="absolute left-1.5 top-1.5 flex items-center gap-1 rounded bg-black/70 px-1.5 py-0.5 text-[11px]"><LoaderCircle size={11} className="animate-spin" /> Hazırlanıyor</span>}
        {!m.missing && !m.still && <span className="absolute bottom-1.5 left-1.5 rounded bg-black/70 px-1.5 font-mono text-[11px] leading-[18px]">{clock(m.duration)}</span>}
        {!m.missing && (
          <div className="absolute bottom-1.5 right-1.5 flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
            <button className="grid size-6 place-items-center rounded-md bg-black/70 hover:bg-black" aria-label={`${m.name} projeden kaldır`} title="Projeden kaldır" onClick={() => removeMedia(m)}><Trash2 size={13} /></button>
            <button className="grid size-6 place-items-center rounded-md bg-accent text-[#1d0a04] hover:bg-accent-hi" aria-label={`${m.name} çizelgeye ekle`} title="Çizelgeye ekle" onClick={() => addToTimeline(m, engine.time)}><Plus size={15} strokeWidth={2.6} /></button>
          </div>
        )}
      </div>
      <p className={`mt-1.5 truncate text-[12px] ${used ? 'text-faint' : 'text-soft'}`} title={m.path}>{m.name}</p>
    </div>
  )
}

export default function MediaPanel() {
  const media = useEditor((s) => s.media)
  const importing = useEditor((s) => s.importing)
  const panel = useEditor((s) => s.panel)
  return (
    <aside className="flex w-[292px] shrink-0 flex-col rounded-xl bg-panel">
      <div className="flex h-12 shrink-0 items-center justify-between pl-4 pr-2.5">
        <div role="tablist" className="flex h-full gap-4">
          {([['media', 'Medya'], ['text', 'Metin']] as const).map(([id, name]) => (
            <button key={id} role="tab" aria-selected={panel === id} className="tab" onClick={() => useEditor.setState({ panel: id })}>{name}</button>
          ))}
        </div>
        {panel === 'media' && <button className="btn" data-key="Ctrl I" onClick={pickAndImport}>
          {importing ? <LoaderCircle size={15} className="animate-spin" /> : <Plus size={15} />} Ekle
        </button>}
      </div>
      {panel === 'text' ? <TextPanel /> : media.length ? (
        <div className="grid flex-1 auto-rows-min grid-cols-2 gap-x-3 gap-y-4 overflow-y-auto px-4 pb-4 pt-1">
          {media.map((m) => <Card key={m.id} m={m} />)}
        </div>
      ) : (
        <button className="m-3 mt-0 grid flex-1 place-content-center justify-items-center gap-1 rounded-lg border border-dashed border-line px-6 text-center transition-colors hover:border-faint hover:bg-raised/40" onClick={pickAndImport}>
          <span className="font-medium">Dosyalarını buraya bırak</span>
          <span className="text-faint">Video, fotoğraf veya ses. Seçmek için tıkla.</span>
        </button>
      )}
    </aside>
  )
}
