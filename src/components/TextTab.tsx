import type { Clip, TextProps } from '../../shared/types'
import { clipDuration, updateClips } from '../../shared/timeline'
import { beginEdit, commitEdit, edit, previewEdit, toast, useEditor } from '../store/editor'
import { FONTS } from '../lib/text'
import { seconds } from '../lib/format'
import Slider from './Slider'

const COLORS = ['#ffffff', '#16181a', '#ffd23f', '#ff6a45', '#5fd3b8', '#6fb1ff']
const STYLES: [TextProps['style'], string][] = [['plain', 'Gölgeli'], ['outline', 'Çerçeveli'], ['box', 'Kutulu']]
const PLACES: [string, number][] = [['Üst', 0.14], ['Orta', 0.5], ['Alt', 0.86]]

export default function TextTab({ first, ids }: { first: Clip; ids: string[] }) {
  const captions = useEditor((s) => s.tl.clips.filter((c) => c.caption).length)
  const t = first.text!
  /** Her klip kendi yazısını korur, yalnız görünüm değişir */
  const change = (v: Partial<TextProps>) => (tl: Parameters<typeof updateClips>[0]) =>
    ({ ...tl, clips: tl.clips.map((c) => (ids.includes(c.id) && c.text ? { ...c, text: { ...c.text, ...v } } : c)) })
  const max = Math.min(3, clipDuration(first) / 2)
  return (
    <div className="grid gap-4">
      {ids.length === 1 && (
        <textarea
          className="min-h-20 w-full resize-y select-text rounded-lg bg-bg p-2.5 text-[14px]" aria-label="Yazı" value={t.value} spellCheck={false}
          onFocus={beginEdit} onBlur={commitEdit}
          onChange={(e) => { beginEdit(); previewEdit(change({ value: e.target.value })) }}
        />
      )}
      <div>
        <h3 className="mb-2 text-soft">Yazı tipi</h3>
        <div className="grid grid-cols-3 gap-1.5">
          {FONTS.map((f) => <button key={f.id} className="choice" style={{ fontFamily: `"${f.id}"`, fontWeight: f.weight }} aria-pressed={t.font === f.id} onClick={() => edit(change({ font: f.id }))}>{f.name}</button>)}
        </div>
      </div>
      <Slider label="Boyut" value={Math.round(t.size * 100)} text={String(Math.round(t.size * 100))} min={2} max={40} step={1} toEdit={(v) => change({ size: v / 100 })} />
      <div>
        <h3 className="mb-2 text-soft">Renk</h3>
        <div className="flex items-center gap-2">
          {COLORS.map((c) => <button key={c} aria-label={`Renk ${c}`} aria-pressed={t.color === c} className={`size-7 rounded-full border border-white/15 ${t.color === c ? 'outline-2 outline-offset-2 outline-accent' : ''}`} style={{ background: c }} onClick={() => edit(change({ color: c }))} />)}
          <input type="color" aria-label="Başka renk" title="Başka renk" className="h-7 w-8 cursor-pointer rounded bg-transparent" value={t.color} onChange={(e) => { beginEdit(); previewEdit(change({ color: e.target.value })) }} onBlur={commitEdit} />
        </div>
      </div>
      <div className="segment">{STYLES.map(([id, name]) => <button key={id} aria-pressed={t.style === id} onClick={() => edit(change({ style: id }))}>{name}</button>)}</div>
      <div>
        <h3 className="mb-2 text-soft">Yer</h3>
        <div className="segment">{PLACES.map(([name, y]) => <button key={name} aria-pressed={t.x === 0.5 && t.y === y} onClick={() => edit(change({ x: 0.5, y }))}>{name}</button>)}</div>
        <p className="mt-1.5 text-[12px] text-faint">Önizlemede sürükleyerek de taşıyabilirsin.</p>
      </div>
      <Slider label="Yumuşak giriş" value={Math.min(max, first.fadeIn ?? 0)} text={first.fadeIn ? seconds(first.fadeIn) : 'Yok'} min={0} max={max} step={0.1} toEdit={(v) => (x) => updateClips(x, ids, { fadeIn: v }, false)} />
      <Slider label="Yumuşak çıkış" value={Math.min(max, first.fadeOut ?? 0)} text={first.fadeOut ? seconds(first.fadeOut) : 'Yok'} min={0} max={max} step={0.1} toEdit={(v) => (x) => updateClips(x, ids, { fadeOut: v }, false)} />
      {first.caption && captions > ids.length && (
        <button className="btn" onClick={() => {
          const { value: _, ...look } = t
          edit((x) => ({ ...x, clips: x.clips.map((c) => (c.caption && c.text ? { ...c, text: { ...c.text, ...look }, fadeIn: first.fadeIn, fadeOut: first.fadeOut } : c)) }))
          toast('Görünüm bütün altyazılara uygulandı.')
        }}>Bütün altyazılara uygula</button>
      )}
    </div>
  )
}
