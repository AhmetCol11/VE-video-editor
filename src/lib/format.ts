const two = (n: number) => String(n).padStart(2, '0')

/** 01:23 veya 1:02:03 */
export function clock(t: number): string {
  const s = Math.floor(t + 1e-6)
  const h = Math.floor(s / 3600)
  const rest = `${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`
  return h ? `${h}:${rest}` : rest
}
/** 01:23.12, son bölüm kare numarası */
export function timecode(t: number, fps: number): string {
  const f = Math.round(t * fps + 1e-6)
  const whole = Math.round(fps)
  return `${clock(Math.floor(f / whole))}.${two(f % whole)}`
}
export const seconds = (t: number) => (t < 60 ? `${t.toLocaleString('tr-TR', { maximumFractionDigits: 1 })} sn` : clock(t))
export const speedText = (s: number) => `${s.toLocaleString('tr-TR', { maximumFractionDigits: 2 })}×`
