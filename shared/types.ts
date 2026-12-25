export type MediaKind = 'video' | 'audio'
export type TrackKind = MediaKind | 'text'

export interface MediaItem {
  id: string
  path: string
  name: string
  kind: MediaKind
  /** Fotoğraf: süresi serbesttir */
  still?: boolean
  duration: number
  width: number
  height: number
  fps: number
  hasAudio: boolean
  hdr: boolean
  /** Chromium bu dosyayı doğrudan oynatamıyorsa önizleme kopyası gerekir */
  needsProxy: boolean
  missing?: boolean
}

export interface Track {
  id: string
  kind: TrackKind
  muted: boolean
}

/** Kaynağın tamamına uygulanıp önbelleğe yazılan ses işlemleri */
export interface Voice {
  /** mix: solist, arka vokal ve müzik tek dosyada, ayrı kanallarda */
  stem: 'original' | 'vocals' | 'music' | 'mix'
  denoise: boolean
  dereverb: boolean
  change: 'none' | 'deep' | 'high' | 'robot' | 'megaphone'
}

export interface Mix {
  lead: number
  backing: number
  music: number
}

export interface TextProps {
  value: string
  font: string
  /** Görüntünün kısa kenarına oranı */
  size: number
  color: string
  style: 'plain' | 'outline' | 'box'
  /** Merkez, 0-1 */
  x: number
  y: number
}

export interface Clip {
  id: string
  trackId: string
  mediaId: string
  /** Çizelgedeki başlangıç (sn) */
  start: number
  /** Kaynak içindeki aralık (sn) */
  in: number
  out: number
  speed: number
  volume: number
  muted: boolean
  voice?: Voice
  /** amount: 0-1 */
  sound?: { id: string; amount: number }
  filter?: { id: string; amount: number }
  fit?: 'contain' | 'cover'
  fadeIn?: number
  fadeOut?: number
  /** voice.stem 'mix' iken kanal seviyeleri, 0-2 */
  mix?: Mix
  /** Konuşma varken ne kadar kısılacağı, 0-1 */
  duck?: number
  /** Önceki klipten bu klibe geçiş; klibin ilk saniyelerinde oynar, süreyi değiştirmez */
  transition?: { id: string; duration: number }
  /** Görüntünün boyutu ve merkezi (0-1) */
  box?: { x: number; y: number; scale: number }
  /** Doluysa klip bir yazıdır, mediaId boştur */
  text?: TextProps
  /** Otomatik altyazı: altındaki video kesilince onunla birlikte kayar */
  caption?: boolean
}

export type ClipChange = Partial<Omit<Clip, 'id' | 'trackId' | 'mediaId' | 'start' | 'in' | 'out'>>

/** tracks: önce yazı izleri, sonra video izleri (üstteki önce), sonra ses izleri. Son video izi ana izdir. */
export interface Timeline {
  tracks: Track[]
  clips: Clip[]
}

export interface Project extends Timeline {
  version: 1
  canvas: { width: number; height: number; fps: number } | null
  media: MediaItem[]
}

export type ExportFormat = 'mp4' | 'mkv'
export type ExportCodec = 'h264' | 'hevc'
export type ExportQuality = 'high' | 'balanced' | 'small'

export interface ExportOptions {
  output: string
  format: ExportFormat
  codec: ExportCodec
  quality: ExportQuality
  width: number
  height: number
  fps: number
}

/** Bir yazı izinin dışa aktarma çözünürlüğünde çizilmiş hali */
export interface TextLayer {
  x: number
  y: number
  images: Uint8Array[]
  /** [görsel sırası, kare sayısı] */
  runs: [number, number][]
}

export interface MediaVisuals {
  /** 0-255 tepe değerleri */
  peaks: Uint8Array | null
  peaksPerSecond: number
  strip: { url: string; count: number; interval: number; width: number; height: number } | null
}

export interface ExportProgress {
  ratio: number
  speed: number
  eta: number | null
}

export interface VoiceProgress {
  key: string
  ratio: number
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string }
