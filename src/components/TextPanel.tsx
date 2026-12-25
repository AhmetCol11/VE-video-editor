import { useEffect, useRef, useState } from 'react'
import { Captions, Download, LoaderCircle } from 'lucide-react'
import { addText, cancelCaptions, captionsOf, edit, makeCaptions, PRESETS, saveSrt, select, useEditor } from '../store/editor'
import { updateClips } from '../../shared/timeline'
import type { Clip } from '../../shared/types'
import { engine } from '../lib/engine'
import { clock } from '../lib/format'

const LANGUAGES = [['tr', 'Türkçe'], ['en', 'İngilizce'], ['de', 'Almanca'], ['auto', 'Kendisi bulsun']]

function Line({ clip, on }: { clip: Clip; on: boolean }) {
  const [draft, setDraft] = useState<string | null>(null)
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => { if (on) row.current?.scrollIntoView({ block: 'nearest' }) }, [on])
  const save = () => {
    if (draft !== null && draft.trim() && draft !== clip.text!.value) edit((t) => updateClips(t, [clip.id], { text: { ...clip.text!, value: draft.trim() } }, false))
    setDraft(null)
  }
  return (
    <div ref={row} className={`flex items-baseline gap-2 rounded-md px-2 py-1 ${on ? 'bg-hover' : 'hover:bg-raised'}`}>
      <span className="shrink-0 font-mono text-[11px] text-faint">{clock(clip.start)}</span>
      <input
        className="min-w-0 flex-1 select-text bg-transparent outline-none" aria-label={`Altyazı ${clock(clip.start)}`} value={draft ?? clip.text!.value} spellCheck={false}
        onFocus={() => { select([clip.id]); engine.pause(); engine.jump(clip.start + 0.01) }}
        onChange={(e) => setDraft(e.target.value)} onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
      />
    </div>
  )
}

export default function TextPanel() {
  const tl = useEditor((s) => s.tl)
  const selection = useEditor((s) => s.selection)
  const running = useEditor((s) => s.captioning)
  const [language, setLanguage] = useState('tr')
  const lines = captionsOf(tl)
  const picked = tl.clips.some((c) => selection.includes(c.id) && !c.text)
  return (
    <div className="flex min-h-0 flex-1 flex-col px-4 pb-4">
      <h3 className="mb-2 text-soft">Yazı ekle</h3>
      <div className="grid grid-cols-2 gap-1.5">
        {PRESETS.map((p) => <button key={p.name} className="choice" onClick={() => addText(p.text, Math.min(engine.time, engine.duration))}>{p.name}</button>)}
      </div>
      <div className="my-4 h-px shrink-0 bg-line" />
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-soft">Otomatik altyazı</h3>
        <select className="h-7 rounded-md bg-raised px-2 text-soft hover:bg-hover" aria-label="Konuşma dili" value={language} onChange={(e) => setLanguage(e.target.value)}>
          {LANGUAGES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>
      {running === null
        ? <button className="btn" disabled={!tl.clips.some((c) => !c.text)} onClick={() => makeCaptions(language)}><Captions size={16} /> {picked ? 'Seçili klipten çıkar' : lines.length ? 'Yeniden çıkar' : 'Altyazı çıkar'}</button>
        : (
          <div className="rounded-lg bg-raised p-3" role="status">
            <div className="flex items-center justify-between"><span className="flex items-center gap-2"><LoaderCircle size={14} className="animate-spin" /> Konuşma yazıya çevriliyor</span><span className="font-mono text-[12.5px]">%{Math.floor(running * 100)}</span></div>
            <button className="btn mt-2 w-full !bg-hover" onClick={cancelCaptions}>İptal et</button>
          </div>
        )}
      {lines.length ? <>
        <div className="-mx-2 mt-3 min-h-0 flex-1 select-text overflow-y-auto">
          {lines.map((c) => <Line key={c.id} clip={c} on={selection.length === 1 && selection[0] === c.id} />)}
        </div>
        <button className="btn mt-3 shrink-0" onClick={saveSrt}><Download size={15} /> SRT olarak kaydet</button>
      </> : running === null && <p className="mt-3 text-faint">Konuşmalar bilgisayarında yazıya çevrilir, internete gönderilmez. Videoyu sonradan kesersen altyazılar da birlikte kayar.</p>}
    </div>
  )
}
