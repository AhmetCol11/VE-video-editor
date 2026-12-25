export interface Word { start: number; end: number; text: string }

/** Kelimeleri okunur satırlara böler: önce cümle ve duraklamalara, uzunsa eşit parçalara */
export function toLines(words: Word[], maxChars: number): Word[] {
  const groups: Word[][] = []
  for (const w of words.map((w) => ({ ...w, text: w.text.trim() })).filter((w) => w.text)) {
    const group = groups[groups.length - 1]
    const last = group?.[group.length - 1]
    if (!last || w.start - last.end > 0.6 || /[.!?…]$/.test(last.text)) groups.push([w])
    else group.push(w)
  }
  const lines: Word[] = []
  for (const group of groups) {
    const total = group.reduce((n, w) => n + w.text.length + 1, -1)
    const count = Math.max(Math.ceil(total / maxChars), Math.ceil((group[group.length - 1].end - group[0].start) / 6))
    // Son satırda tek kelime kalmasın diye satırlar birbirine yakın uzunlukta tutulur
    const target = total / count
    let line: Word | null = null
    for (const w of group) {
      const length: number = line ? line.text.length + 1 + w.text.length : 0
      if (!line || length > maxChars || length - w.text.length / 2 > target) lines.push((line = { ...w }))
      else {
        line.text += ` ${w.text}`
        line.end = w.end
      }
    }
  }
  // Satır hemen kaybolmasın, sonrakinin üstüne de binmesin
  return lines.map((l, i) => ({ ...l, end: Math.min(Math.max(l.end + 0.2, l.start + 0.7), lines[i + 1]?.start ?? Infinity) })).filter((l) => l.end - l.start > 0.05)
}

const stamp = (t: number) => {
  const ms = Math.round(t * 1000)
  const p = (v: number, n = 2) => String(v).padStart(n, '0')
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`
}
export const toSrt = (lines: Word[]) => lines.map((l, i) => `${i + 1}\r\n${stamp(l.start)} --> ${stamp(l.end)}\r\n${l.text}\r\n`).join('\r\n')

const MAX = 29
/** Uzun sesi en sessiz yerlerinden en çok 29 sn'lik parçalara böler. peaks: saniyede `rate` tepe değeri */
export function chunks(peaks: ArrayLike<number>, rate: number): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = []
  let from = 0
  while (from < peaks.length) {
    let to = Math.min(peaks.length, from + MAX * rate)
    const end = to
    if (end < peaks.length) {
      let best = Infinity
      // Kısa bir çukur değil, çevresiyle birlikte sessiz bir an aranır
      for (let i = from + 12 * rate; i < end; i++) {
        let sum = 0
        for (let k = -5; k <= 5; k++) sum += peaks[Math.min(peaks.length - 1, i + k)]
        if (sum <= best) {
          best = sum
          to = i
        }
      }
    }
    out.push({ from, to })
    from = to
  }
  return out
}
