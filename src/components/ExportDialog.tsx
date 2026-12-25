import { useEffect, useMemo, useRef, useState } from 'react'
import { CircleCheck, Zap } from 'lucide-react'
import type { ExportCodec, ExportFormat, ExportProgress, ExportQuality } from '../../shared/types'
import { timelineDuration } from '../../shared/timeline'
import { commitEdit, toProject, useEditor } from '../store/editor'
import { clock, seconds } from '../lib/format'
import { renderTexts } from '../lib/text'
import { projectName } from './TitleBar'

const even = (v: number) => Math.round(v / 2) * 2

function Choice<V extends string | number>({ label, value, options, onChange }: { label: string; value: V; options: [V, string][]; onChange: (v: V) => void }) {
  return (
    <div role="group" aria-label={label}>
      <p className="mb-1.5 text-soft">{label}</p>
      <div className="segment">{options.map(([v, text]) => <button key={v} aria-pressed={v === value} onClick={() => onChange(v)}>{text}</button>)}</div>
    </div>
  )
}

type Phase = { name: 'form' } | { name: 'running' } | { name: 'done'; path: string } | { name: 'failed'; error: string }

export default function ExportDialog() {
  const { canvas, path, tl } = useEditor()
  const size = canvas ?? { width: 1920, height: 1080, fps: 30 }
  const short = Math.min(size.width, size.height)
  const [format, setFormat] = useState<ExportFormat>('mp4')
  const [codec, setCodec] = useState<ExportCodec>('h264')
  const [quality, setQuality] = useState<ExportQuality>('balanced')
  const [side, setSide] = useState(short)
  const [fps, setFps] = useState(size.fps)
  const [gpu, setGpu] = useState(false)
  const [phase, setPhase] = useState<Phase>({ name: 'form' })
  const [progress, setProgress] = useState<ExportProgress | null>(null)
  const cancelled = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    dialog.current?.showModal()
    void window.api.hasNvenc().then(setGpu)
    return window.api.onExportProgress(setProgress)
  }, [])

  const sides = useMemo(() => {
    const list = [720, 1080, 1440, 2160].filter((s) => s !== short).slice(0, 4)
    const near = list.sort((a, b) => Math.abs(a - short) - Math.abs(b - short)).slice(0, 3)
    return [...near, short].sort((a, b) => a - b).map((s): [number, string] => [s, s === 2160 ? '4K' : `${s}p`])
  }, [short])
  const rates = useMemo(() => {
    const list = [24, 30, 60].filter((r) => Math.abs(r - size.fps) > 0.5)
    return [...list, size.fps].sort((a, b) => a - b).map((r): [number, string] => [r, String(Number(r.toFixed(2))).replace('.', ',')])
  }, [size.fps])

  const scale = side / short
  const width = even(size.width * scale)
  const height = even(size.height * scale)
  const close = () => useEditor.setState({ exportOpen: false })

  const start = async () => {
    commitEdit()
    const output = await window.api.pickOutput(projectName(path), format)
    if (!output) return
    cancelled.current = false
    setProgress(null)
    setPhase({ name: 'running' })
    const project = toProject()
    const texts = await renderTexts(project, width, height, fps)
    if (cancelled.current) return setPhase({ name: 'form' })
    const r = await window.api.startExport(project, { output, format, codec, quality, width, height, fps }, texts)
    if (cancelled.current) setPhase({ name: 'form' })
    else setPhase(r.ok ? { name: 'done', path: output } : { name: 'failed', error: r.error })
  }
  const percent = Math.floor((progress?.ratio ?? 0) * 100)

  return (
    <dialog
      ref={dialog} aria-label="Dışa aktar" onCancel={(e) => { e.preventDefault(); if (phase.name !== 'running') close() }}
      className="dialog m-auto w-[440px] rounded-2xl bg-panel p-6 text-ink shadow-[0_24px_80px_rgb(0_0_0/.6)] backdrop:bg-black/60"
    >
      {phase.name === 'form' && (
        <div className="grid gap-4">
          <h2 className="text-[17px] font-semibold">Dışa aktar</h2>
          <Choice label="Çözünürlük" value={side} options={sides} onChange={setSide} />
          <Choice label="Kare hızı" value={fps} options={rates} onChange={setFps} />
          <Choice label="Kalite" value={quality} options={[['small', 'Küçük dosya'], ['balanced', 'Dengeli'], ['high', 'Yüksek']]} onChange={setQuality} />
          <div className="grid grid-cols-2 gap-3">
            <Choice label="Dosya türü" value={format} options={[['mp4', 'MP4'], ['mkv', 'MKV']]} onChange={setFormat} />
            <Choice label="Sıkıştırma" value={codec} options={[['h264', 'H.264'], ['hevc', 'HEVC']]} onChange={setCodec} />
          </div>
          <p className="text-faint">
            {width}×{height}, {seconds(timelineDuration(tl.clips))}. {codec === 'h264' ? 'Her cihazda açılır.' : 'Daha küçük dosya; eski cihazlarda açılmayabilir.'}
            {gpu && <span className="mt-1 flex items-center gap-1.5"><Zap size={13} /> Ekran kartıyla hızlandırılacak</span>}
          </p>
          <div className="mt-1 flex justify-end gap-2">
            <button className="btn" onClick={close}>Vazgeç</button>
            <button className="btn btn-primary" onClick={start}>Konum seç ve aktar</button>
          </div>
        </div>
      )}
      {phase.name === 'running' && (
        <div>
          <h2 className="text-[17px] font-semibold">Video hazırlanıyor</h2>
          <p className="mt-6 font-mono text-[40px] font-medium leading-none tabular-nums">%{percent}</p>
          <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-hover" role="progressbar" aria-valuenow={percent}><div className="h-full rounded-full bg-accent transition-[width] duration-150" style={{ width: `${(progress?.ratio ?? 0) * 100}%` }} /></div>
          <div className="mt-5 flex items-center justify-between">
            <p className="text-faint">{progress?.eta != null ? `Yaklaşık ${clock(Math.ceil(progress.eta))} kaldı` : 'Başlatılıyor'}</p>
            <button className="btn" onClick={() => { cancelled.current = true; void window.api.cancelExport() }}>İptal et</button>
          </div>
        </div>
      )}
      {phase.name === 'done' && (
        <div>
          <h2 className="flex items-center gap-2 text-[17px] font-semibold"><CircleCheck size={20} className="text-wave" /> Videon hazır</h2>
          <p className="mt-2 break-all text-soft">{phase.path}</p>
          <div className="mt-6 flex justify-end gap-2">
            <button className="btn" onClick={() => window.api.reveal(phase.path)}>Klasörde göster</button>
            <button className="btn btn-primary" onClick={close}>Tamam</button>
          </div>
        </div>
      )}
      {phase.name === 'failed' && (
        <div>
          <h2 className="text-[17px] font-semibold">Dışa aktarılamadı</h2>
          <p className="mt-2 max-h-40 select-text overflow-auto whitespace-pre-wrap break-words text-soft">{phase.error}</p>
          <div className="mt-6 flex justify-end gap-2">
            <button className="btn" onClick={close}>Kapat</button>
            <button className="btn btn-primary" onClick={() => setPhase({ name: 'form' })}>Ayarlara dön</button>
          </div>
        </div>
      )}
    </dialog>
  )
}
