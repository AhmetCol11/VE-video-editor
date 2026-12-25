import { create } from 'zustand'
import type { MediaItem } from '../../shared/types'
import { clamp } from '../../shared/timeline'

export const MIN_PPS = 2
export const MAX_PPS = 400

/** Çizelge yakınlaştırması (saniye başına piksel) */
export const useView = create<{ pps: number }>(() => ({ pps: 60 }))
export const setPps = (v: number) => useView.setState({ pps: clamp(v, MIN_PPS, MAX_PPS) })

/** Medya panelinden sürüklenen öğe (dragover sırasında dataTransfer okunamıyor) */
export const dragging: { media: MediaItem | null } = { media: null }
