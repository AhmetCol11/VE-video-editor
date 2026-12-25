import { useMemo, useState } from 'react'
import { AudioLines, Gauge, LoaderCircle, RotateCw, Scissors, Split, Volume2, VolumeX } from 'lucide-react'
import type { Clip, ClipChange, Mix, Voice } from '../../shared/types'
import { clipDuration, transitionFrom, updateClips } from '../../shared/timeline'
import { CHANGERS, EVEN, FILTERS, PLAIN, SOUNDS, TRANSITIONS, voiceKey } from '../../shared/effects'
import { quietRanges } from '../../shared/audio'
import { cutQuiet, detachSelected, edit, evenLoudness, peaksOf, retryVoice, splitStemsSelected, type Tab, useEditor, voiceId } from '../store/editor'
import { seconds, speedText } from '../lib/format'
import Slider from './Slider'
import TextTab from './TextTab'

const SPEEDS = [0.5, 1, 1.5, 2, 4]
const KEYS: [string, string][] = [['Oynat / duraklat', 'Boşluk'], ['Böl', 'S'], ['Baştan kırp', 'Q'], ['Sondan kırp', 'W'], ['Sil', 'Delete'], ['Kopyala / yapıştır', 'Ctrl C / V'], ['Kare kare ilerle', '← →'], ['Yakınlaştır', 'Ctrl + tekerlek']]
const percent = (v: number) => `%${Math.round(v * 100)}`

type Change = (change: ClipChange) => (t: Parameters<typeof updateClips>[0]) => ReturnType<typeof updateClips>

const Row = ({ k, v }: { k: string; v: string }) => (
  <div className="flex justify-between gap-4 py-1"><dt className="shrink-0 text-faint">{k}</dt><dd className="truncate" title={v}>{v}</dd></div>
)
const Line = () => <div className="my-5 h-px bg-line" />
const Title = ({ children }: { children: string }) => <h3 className="mb-2 text-soft">{children}</h3>

function Toggle({ label, hint, on, onChange }: { label: string; hint: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} className="flex w-full items-center justify-between gap-3 rounded-lg py-1.5 text-left" onClick={() => onChange(!on)}>
      <span><span className="block">{label}</span><span className="block text-[12px] text-faint">{hint}</span></span>
      <span className={`flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${on ? 'bg-accent' : 'bg-[#34383d]'}`}><span className={`size-4 rounded-full bg-ink transition-transform ${on ? 'translate-x-4' : ''}`} /></span>
    </button>
  )
}

const SENSITIVITY: [number, string][] = [[0.05, 'Az'], [0.1, 'Orta'], [0.18, 'Çok']]

/** Konuşmadaki boşlukları bulur, kaç saniye kazandıracağını kesmeden önce gösterir */
function QuietCutter({ clips }: { clips: Clip[] }) {
  const voices = useEditor((s) => s.voices)
  const visuals = useEditor((s) => s.visuals)
  const [min, setMin] = useState(0.6)
  const [threshold, setThreshold] = useState(0.1)
  const found = useMemo(() => clips.flatMap((c) => {
    const peaks = peaksOf(c, { voices, visuals })
    return peaks ? quietRanges(peaks, c, { min, threshold }).map((r) => (r.to - r.from) / c.speed) : []
  }), [clips, voices, visuals, min, threshold])
  return (
    <>
      <Title>Sessiz boşluklar</Title>
      <label className="flex items-center justify-between py-1"><span>En kısa boşluk</span>
        <select className="h-7 rounded-md bg-raised px-2 text-soft hover:bg-hover" value={min} onChange={(e) => setMin(Number(e.target.value))}>
          {[0.3, 0.6, 1, 2].map((v) => <option key={v} value={v}>{seconds(v)}</option>)}
        </select>
      </label>
      <div className="segment mt-1.5" role="group" aria-label="Kesme miktarı">{SENSITIVITY.map(([v, name]) => <button key={v} aria-pressed={threshold === v} onClick={() => setThreshold(v)}>{name}</button>)}</div>
      <button className="btn mt-2 w-full" disabled={!found.length} onClick={() => cutQuiet({ min, threshold })}><Scissors size={15} /> Boşlukları kes</button>
      <p className="mt-1.5 text-[12px] text-faint">{found.length ? `${found.length} boşluk, video ${seconds(found.reduce((a, b) => a + b, 0))} kısalır.` : 'Bu ayarla kesilecek boşluk yok.'}</p>
    </>
  )
}

function ClipTab({ first, set, sound, still }: { first: Clip; set: Change; sound: boolean; still: boolean }) {
  const max = Math.min(5, Math.max(0.5, clipDuration(first) / 2))
  return (
    <>
      {!still && <>
      <Slider label="Hız" value={Math.log2(first.speed)} text={speedText(first.speed)} min={-2} max={2} step={0.05} toEdit={(v) => set({ speed: Number((2 ** v).toFixed(2)) })} />
      <div className="segment mt-1.5">
        {SPEEDS.map((s) => <button key={s} aria-pressed={first.speed === s} onClick={() => edit(set({ speed: s }))}>{speedText(s)}</button>)}
      </div>
      <Line />
      </>}
      {sound && <>
        <Slider label="Ses seviyesi" value={Math.round(first.volume * 100)} text={first.muted ? 'Kapalı' : percent(first.volume)} min={0} max={200} step={1} toEdit={(v) => set({ volume: v / 100, muted: false })} />
        <button className="btn mt-2 w-full" onClick={() => edit(set({ muted: !first.muted }))}>{first.muted ? <><Volume2 size={15} /> Sesi aç</> : <><VolumeX size={15} /> Sesi kapat</>}</button>
        <button className="btn mt-2 w-full" onClick={evenLoudness}><Gauge size={15} /> Ses seviyesini eşitle</button>
        <Line />
      </>}
      <Slider label="Yumuşak giriş" value={Math.min(max, first.fadeIn ?? 0)} text={first.fadeIn ? seconds(first.fadeIn) : 'Yok'} min={0} max={max} step={0.1} toEdit={(v) => set({ fadeIn: v })} />
      <div className="h-3" />
      <Slider label="Yumuşak çıkış" value={Math.min(max, first.fadeOut ?? 0)} text={first.fadeOut ? seconds(first.fadeOut) : 'Yok'} min={0} max={max} step={0.1} toEdit={(v) => set({ fadeOut: v })} />
    </>
  )
}

const CHANNELS: [keyof Mix, string][] = [['lead', 'Solist'], ['backing', 'Arka vokal'], ['music', 'Müzik']]

function SoundTab({ first, clips, set, isVideo }: { first: Clip; clips: Clip[]; set: Change; isVideo: boolean }) {
  const voice = first.voice ?? PLAIN
  const key = voiceId(first)
  const state = useEditor((s) => (voiceKey(first.voice) ? s.voices[key] : undefined))
  const change = (v: Partial<Voice>) => edit(set({ voice: { ...voice, ...v } }))
  const mixing = voice.stem === 'mix'
  const mix = first.mix ?? EVEN
  const active = first.sound && SOUNDS.find((s) => s.id === first.sound!.id)

  if (first.muted) return (
    <div className="grid gap-3">
      <p className="text-faint">Bu klibin sesi kapalı.</p>
      <button className="btn" onClick={() => edit(set({ muted: false }))}><Volume2 size={15} /> Sesi aç</button>
    </div>
  )
  return (
    <>
      {state && state.status !== 'ready' && (
        <div className="sticky top-0 z-10 mb-4 rounded-lg bg-raised p-3" role="status">
          {state.status === 'running' ? <>
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2"><LoaderCircle size={14} className="animate-spin" /> Ses hazırlanıyor</span>
              <span className="font-mono text-[12.5px]">{percent(state.ratio)}</span>
            </div>
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-hover"><div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${state.ratio * 100}%` }} /></div>
            <p className="mt-2 text-[12px] text-faint">Bitene kadar özgün ses çalar.</p>
            <button className="btn mt-2 w-full !bg-hover" onClick={() => edit(set({ voice: undefined }))}>İptal et</button>
          </> : <>
            <p className="text-danger">Ses işlenemedi.</p>
            <button className="btn mt-2 w-full !bg-hover" onClick={() => retryVoice(key)}><RotateCw size={14} /> Yeniden dene</button>
          </>}
        </div>
      )}

      <Title>Vokal ve müzik</Title>
      <div className="segment">
        {([['original', 'Özgün'], ['vocals', 'Vokal'], ['music', 'Müzik'], ['mix', 'Mikser']] as const).map(([id, name]) => (
          <button key={id} aria-pressed={voice.stem === id} onClick={() => (id === 'mix' ? edit(set({ voice: { ...PLAIN, stem: 'mix' } })) : change({ stem: id }))}>{name}</button>
        ))}
      </div>
      {mixing && <div className="mt-3 grid gap-3">
        {CHANNELS.map(([k, name]) => <Slider key={k} label={name} value={Math.round(mix[k] * 100)} text={mix[k] ? percent(mix[k]) : 'Kapalı'} min={0} max={200} step={1} toEdit={(v) => set({ mix: { ...mix, [k]: v / 100 } })} />)}
        <div className="grid grid-cols-2 gap-1.5">
          <button className="choice" onClick={() => edit(set({ mix: { lead: 0, backing: 1, music: 1 } }))}>Karaoke</button>
          <button className="choice" onClick={() => edit(set({ mix: EVEN }))}>Sıfırla</button>
        </div>
      </div>}
      <button className="btn mt-2 w-full" onClick={splitStemsSelected}><Split size={15} /> İkisini ayrı izlere böl</button>
      {isVideo && <button className="btn mt-2 w-full" onClick={detachSelected}><AudioLines size={15} /> Sesi videodan ayır</button>}

      <Line />
      <Toggle label="Konuşurken kıs" hint="Fon müziği için: başka klipte konuşma varken kısılır." on={!!first.duck} onChange={(v) => edit(set({ duck: v ? 0.7 : undefined }))} />
      {!!first.duck && <div className="mt-2"><Slider label="Kısma miktarı" value={first.duck} text={percent(first.duck)} min={0.1} max={1} step={0.05} toEdit={(v) => set({ duck: v })} /></div>}
      <Line />
      <QuietCutter clips={clips} />

      {!mixing && <>
      <Line />
      <Title>Temizleme</Title>
      <Toggle label="Gürültüyü sil" hint="Fan, uğultu, sokak sesi. Konuşma için." on={voice.denoise} onChange={(v) => change({ denoise: v })} />
      <Toggle label="Oda yankısını azalt" hint="Boş odada çekilmiş sesler için." on={voice.dereverb} onChange={(v) => change({ dereverb: v })} />
      </>}

      <Line />
      <Title>Ses efekti</Title>
      <div className="grid grid-cols-2 gap-1.5">
        <button className="choice" aria-pressed={!active} onClick={() => edit(set({ sound: undefined }))}>Yok</button>
        {SOUNDS.map((s) => <button key={s.id} className="choice" aria-pressed={active?.id === s.id} onClick={() => edit(set({ sound: { id: s.id, amount: s.amount } }))}>{s.name}</button>)}
      </div>
      {active && <div className="mt-3"><Slider label="Efekt miktarı" value={first.sound!.amount} text={percent(first.sound!.amount)} min={0.05} max={1} step={0.05} toEdit={(v) => set({ sound: { id: active.id, amount: v } })} /></div>}

      {!mixing && <>
      <Line />
      <Title>Ses değiştirici</Title>
      <div className="grid grid-cols-2 gap-1.5">
        {CHANGERS.map((c) => <button key={c.id} className="choice" aria-pressed={voice.change === c.id} onClick={() => change({ change: c.id })}>{c.name}</button>)}
      </div>
      </>}
    </>
  )
}

function PictureTab({ first, set }: { first: Clip; set: Change }) {
  const strip = useEditor((s) => s.visuals[first.mediaId]?.strip)
  const joined = useEditor((s) => !!transitionFrom(s.tl, first))
  const box = first.box ?? { x: 0.5, y: 0.5, scale: 1 }
  const i = strip ? Math.min(strip.count - 1, Math.floor((first.in + first.out) / 2 / strip.interval)) : 0
  // Film şeridinden tek kareyi kare kutuya ortalar (r: karenin en/boy oranı)
  const r = strip ? Math.max(1, strip.width / strip.height) : 1
  const tall = strip ? Math.max(1, strip.height / strip.width) : 1
  const wide = strip ? strip.count * r : 1
  const thumb = strip ? {
    backgroundImage: `url("${strip.url}")`,
    backgroundSize: `${wide * 100}% ${tall * 100}%`,
    backgroundPosition: `${wide > 1 ? ((i * r + (r - 1) / 2) / (wide - 1)) * 100 : 0}% 50%`
  } : {}
  return (
    <>
      {joined && <>
        <Title>Önceki klipten geçiş</Title>
        <div className="grid grid-cols-3 gap-1.5">
          <button className="choice" aria-pressed={!first.transition} onClick={() => edit(set({ transition: undefined }))}>Yok</button>
          {TRANSITIONS.map((t) => <button key={t.id} className="choice" aria-pressed={first.transition?.id === t.id} onClick={() => edit(set({ transition: { id: t.id, duration: first.transition?.duration ?? 0.6 }, fadeIn: 0 }))}>{t.name}</button>)}
        </div>
        {first.transition && <div className="mt-3"><Slider label="Geçiş süresi" value={first.transition.duration} text={seconds(first.transition.duration)} min={0.2} max={2} step={0.1} toEdit={(v) => set({ transition: { id: first.transition!.id, duration: v } })} /></div>}
        <Line />
      </>}
      <Title>Ekrana yerleşim</Title>
      <div className="segment">
        <button aria-pressed={first.fit !== 'cover'} onClick={() => edit(set({ fit: 'contain' }))}>Sığdır</button>
        <button aria-pressed={first.fit === 'cover'} onClick={() => edit(set({ fit: 'cover' }))}>Kırparak doldur</button>
      </div>
      <div className="mt-3"><Slider label="Boyut" value={Math.round(box.scale * 100)} text={percent(box.scale)} min={10} max={300} step={1} toEdit={(v) => set({ box: { ...box, scale: v / 100 } })} /></div>
      <div className="mt-2 grid grid-cols-2 gap-1.5">
        <button className="choice" onClick={() => edit(set({ box: { x: 0.8, y: 0.2, scale: 0.34 } }))}>Köşeye küçült</button>
        <button className="choice" disabled={!first.box} onClick={() => edit(set({ box: undefined }))}>Sıfırla</button>
      </div>
      {first.box && <p className="mt-1.5 text-[12px] text-faint">Önizlemede sürükleyerek taşıyabilirsin.</p>}
      <Line />
      <Title>Filtre</Title>
      <div className="grid grid-cols-3 gap-2">
        {[{ id: '', name: 'Yok' }, ...FILTERS].map((f) => {
          const on = (first.filter?.id ?? '') === f.id
          return (
            <button key={f.id} className="group rounded-lg text-center" aria-pressed={on} onClick={() => edit(set({ filter: f.id ? { id: f.id, amount: 1 } : undefined }))}>
              <span className={`block rounded-[10px] border-2 p-0.5 ${on ? 'border-accent' : 'border-transparent group-hover:border-[#4a4f56]'}`}>
                <span className="block aspect-square rounded-md bg-black" style={{ ...thumb, filter: f.id ? `url("#preset-${f.id}")` : undefined }} />
              </span>
              <span className={`mt-1 block truncate text-[12px] ${on ? '' : 'text-soft'}`}>{f.name}</span>
            </button>
          )
        })}
      </div>
      {first.filter && <div className="mt-4"><Slider label="Filtre miktarı" value={first.filter.amount} text={percent(first.filter.amount)} min={0.05} max={1} step={0.05} toEdit={(v) => set({ filter: { id: first.filter!.id, amount: v } })} /></div>}
    </>
  )
}

export default function Inspector() {
  const { selection, tl, media, magnet, tab } = useEditor()
  const clips = useMemo(() => {
    const all = tl.clips.filter((c) => selection.includes(c.id))
    // Yazı ve video birlikte seçiliyse ayarlar videolara uygulanır
    return all.some((c) => !c.text) ? all.filter((c) => !c.text) : all
  }, [tl.clips, selection])
  const first = clips[0]

  if (!first)
    return (
      <aside className="w-[284px] shrink-0 overflow-y-auto rounded-xl bg-panel px-4">
        <h2 className="flex h-12 items-center font-semibold">Kısayollar</h2>
        <dl>{KEYS.map(([name, key]) => (
          <div key={name} className="flex items-center justify-between py-1.5"><dt className="text-soft">{name}</dt><dd className="rounded bg-raised px-1.5 py-0.5 text-[12px] text-soft">{key}</dd></div>
        ))}</dl>
        <p className="mt-4 text-faint">Hız, ses, efekt ve filtreler için çizelgeden bir klip seç.</p>
      </aside>
    )

  const ids = clips.map((c) => c.id)
  const m = media.find((x) => x.id === first.mediaId)
  if (first.text)
    return (
      <aside className="flex w-[284px] shrink-0 flex-col rounded-xl bg-panel">
        <h2 className="flex h-12 shrink-0 items-center justify-between px-4 font-semibold">Yazı {clips.length > 1 && <span className="text-[12px] font-normal text-faint">{clips.length} yazı</span>}</h2>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-1"><TextTab key={first.id} first={first} ids={ids} /></div>
      </aside>
    )
  const sound = !!m?.hasAudio
  const isVideo = tl.tracks.find((t) => t.id === first.trackId)?.kind === 'video'
  const set: Change = (change) => (t) => updateClips(t, ids, change, magnet)
  const tabs: [Tab, string][] = [['clip', 'Klip'], ...(sound ? [['sound', 'Ses'] as [Tab, string]] : []), ...(isVideo ? [['picture', 'Görüntü'] as [Tab, string]] : [])]
  const shown = tabs.some(([t]) => t === tab) ? tab : 'clip'

  return (
    <aside className="flex w-[284px] shrink-0 flex-col rounded-xl bg-panel">
      <div role="tablist" className="flex h-12 shrink-0 items-center gap-4 px-4">
        {tabs.map(([id, name]) => (
          <button key={id} role="tab" aria-selected={shown === id} className="tab" onClick={() => useEditor.setState({ tab: id })}>{name}</button>
        ))}
        {clips.length > 1 && <span className="ml-auto text-[12px] text-faint">{clips.length} klip</span>}
      </div>
      <div key={shown} className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-1">
        {shown === 'clip' && <>
          <ClipTab first={first} set={set} sound={sound} still={!!m?.still} />
          <Line />
          <dl>
            <Row k="Süre" v={seconds(clips.reduce((t, c) => t + clipDuration(c), 0))} />
            {clips.length === 1 && m && <>
              <Row k="Dosya" v={m.name} />
              {m.kind === 'video' && <Row k="Boyut" v={m.still ? `${m.width}×${m.height}` : `${m.width}×${m.height}, ${Math.round(m.fps)} fps`} />}
            </>}
          </dl>
        </>}
        {shown === 'sound' && <SoundTab first={first} clips={clips} set={set} isVideo={isVideo} />}
        {shown === 'picture' && <PictureTab first={first} set={set} />}
      </div>
    </aside>
  )
}
