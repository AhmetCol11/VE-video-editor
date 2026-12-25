import type { ReactNode } from 'react'
import type { Timeline } from '../../shared/types'
import { beginEdit, commitEdit, edit, previewEdit, useEditor } from '../store/editor'

interface Props {
  label: string
  value: number
  text: ReactNode
  min: number
  max: number
  step: number
  toEdit: (v: number) => (tl: Timeline) => Timeline
}

/** Sürükleme boyunca canlı değişir, bırakınca tek geri alma adımı olur */
export default function Slider({ label, value, text, min, max, step, toEdit }: Props) {
  return (
    <label className="block">
      <span className="flex justify-between"><span className="text-soft">{label}</span><span className="font-mono text-[12.5px] tabular-nums">{text}</span></span>
      <input
        type="range" className="range mt-1" min={min} max={max} step={step} value={value} aria-label={label}
        style={{ '--fill': `${((value - min) / (max - min)) * 100}%` } as React.CSSProperties}
        onPointerDown={beginEdit} onPointerUp={commitEdit} onPointerCancel={commitEdit} onBlur={commitEdit}
        onChange={(e) => {
          const fn = toEdit(Number(e.target.value))
          if (useEditor.getState().base) previewEdit(fn)
          else edit(fn)
        }}
      />
    </label>
  )
}
