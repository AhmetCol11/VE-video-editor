# Video Editör

Tamamen yerel çalışan, sade video düzenleme uygulaması. Dosyaların bilgisayarından çıkmaz.

## Çalıştırma
`Baslat.bat` dosyasına çift tıkla. Gerekenler: Node.js ve PATH içinde FFmpeg (NVENC için NVIDIA sürücüsü).

Kodu değiştirdiysen önce `npm run build`, geliştirirken `npm run dev`.

## Neler var
- **Kurgu:** sürükle-bırak, çok izli çizelge, bölme, kırpma, sıralama, birleştirme, hız (0,25-4×), ses (%0-200), yumuşak giriş/çıkış, 200 adım geri alma
- **Mikser:** solist, arka vokal ve müzik için ayrı seviye (%0-200), tek tıkla karaoke
- **Yazı:** 4 hazır yazı, 6 yazı tipi, önizlemede sürükleme; otomatik altyazı (yerel Whisper), SRT kaydetme. Video kesilince altyazılar birlikte kayar
- **Hızlı araçlar:** sessiz boşlukları kesme, ses seviyesini eşitleme (-14 LUFS), konuşurken fon müziğini kısma
- **Ses:** vokal/müzik ayırma, gürültü ve oda yankısı temizleme, 10 ses efekti, 4 ses değiştirici
- **Görüntü:** fotoğraf, 5 geçiş (süreyi ve ses eşzamanını bozmaz), boyut ve konum (köşede video/logo), 8 renk filtresi, 16:9 / 9:16 / 1:1 / 4:5 oranları, kırparak doldurma
- **Dışa aktarma:** MP4/MKV, H.264/HEVC, 720p-4K, NVENC (yoksa işlemci)
- HEVC/HDR telefon videoları için önizleme kopyası, proje dosyası (`.vedit`), kaldığı yerden devam

## Ses motorunu yeniden kurma
Bu bilgisayarda kurulu. Başka bilgisayarda (Python 3.12 ve DirectX 12 destekli ekran kartı gerekir):
```powershell
python -m venv audio-engine/.venv
audio-engine/.venv/Scripts/python -m pip install onnxruntime-directml==1.24.4 numpy onnx
```
`models/` klasörüne indir:

| Dosya adı | Kaynak | Boyut |
|---|---|---|
| `vocals.onnx` | huggingface.co/smank/mel-band-roformer-vocals-onnx (MIT) | 909 MB |
| `dereverb.onnx` | github.com/TRvlvr/model_repo, `Reverb_HQ_By_FoxJoy.onnx` (lisansı belirtilmemiş) | 64 MB |
| `lead.onnx` | github.com/TRvlvr/model_repo, `UVR_MDXNET_KARA_2.onnx` | 50 MB |
| `whisper.bin` | huggingface.co/ggerganov/whisper.cpp, `ggml-large-v3-turbo-q5_0.bin` (MIT) | 547 MB |
| `deep-filter.exe` | github.com/Rikorose/DeepFilterNet v0.5.6 (MIT/Apache) | 26 MB |

```powershell
audio-engine/.venv/Scripts/python audio-engine/prepare_model.py models/vocals.onnx models/vocals
```
Bu adımdan sonra `vocals.onnx` kullanılmaz, silinebilir.

## Yapı
| Klasör | İçerik |
|---|---|
| `electron/` | Pencere, dosya erişimi, FFmpeg çağrıları |
| `shared/` | Kurgu hesapları ve dışa aktarma grafiği (arayüzden bağımsız, testli) |
| `audio-engine/` | Python ses motoru ve model hazırlığı |
| `src/` | Arayüz, durum yönetimi, önizleme motoru |
| `tests/` | Birim, FFmpeg ve uçtan uca testler |

## Testler
```
npm test
npm run test:e2e
npm run typecheck
```
`tests/konusma.mp3` (Türkçe konuşma kaydı) depoda yoktur. O dosya yoksa altyazı birim testi atlanır, `test:e2e` içindeki `e2e-advanced` adımı ise çalışmaz.

## Gizlilik ve güvenlik
- Düzenleme, altyazı ve ses ayırma bilgisayarda yapılır, medya hiçbir sunucuya gönderilmez.
- Arayüz sandbox içinde çalışır (`contextIsolation` açık) ve yalnızca içe aktarılmış dosyaları okuyabilir.
- Yeni pencere açma ve başka sayfaya gitme engellidir.
- Modeller, medya ve proje dosyaları (`.vedit`) `.gitignore` ile depo dışında tutulur.

## Sıradaki aşama
Kurulum dosyası (electron-builder)
