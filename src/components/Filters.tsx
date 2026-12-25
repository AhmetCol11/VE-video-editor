import { filterMatrix, FILTERS, type Matrix } from '../../shared/effects'
import { useEditor } from '../store/editor'

const Def = ({ id, m }: { id: string; m: Matrix }) => (
  <filter id={id} colorInterpolationFilters="sRGB">
    <feColorMatrix type="matrix" values={[0, 4, 8].map((r) => `${m[r]} ${m[r + 1]} ${m[r + 2]} 0 ${m[r + 3]}`).join(' ') + ' 0 0 0 1 0'} />
  </filter>
)

/** Önizlemenin ve küçük resimlerin kullandığı renk filtreleri */
export default function Filters() {
  const clips = useEditor((s) => s.tl.clips)
  return (
    <svg width="0" height="0" className="absolute" aria-hidden>
      {FILTERS.map((f) => <Def key={f.id} id={`preset-${f.id}`} m={f.matrix} />)}
      {clips.map((c) => {
        const m = filterMatrix(c.filter)
        return m && <Def key={c.id} id={`fx-${c.id}`} m={m} />
      })}
    </svg>
  )
}
