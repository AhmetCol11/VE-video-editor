// Efektleri, vokal ayırmayı ve Aşama 1 sonrası düzeltilen hataları gerçek pencerede dener.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { _electron } from 'playwright-core'

const exec = promisify(execFile)
const root = join(import.meta.dirname, '..')
const dir = join(import.meta.dirname, '.tmp', `e2e efekt ışık ${process.pid}`)
const shots = process.env.SHOTS
const file = (n) => join(dir, n)
const ff = (...a) => exec('ffmpeg', ['-v', 'error', '-y', ...a])
await mkdir(dir, { recursive: true })
if (shots) await mkdir(shots, { recursive: true })
await Promise.all([
  ff('-f', 'lavfi', '-i', 'gradients=s=1280x720:r=30:d=6:c0=0x16324f:c1=0xe07a5f:c2=0xf2cc8f:speed=0.0001', '-f', 'lavfi', '-i', 'aevalsrc=0.3*sin(2*PI*330*t)*abs(sin(3*t)):d=6', '-c:v', 'libx264', '-crf', '12', '-vf', 'scale=out_color_matrix=bt709,format=yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-c:a', 'aac', file('Manzara.mp4')),
  writeFile(file('bozuk.mp4'), 'x')
])
const app = await _electron.launch({ executablePath: join(root, 'node_modules/electron/dist/electron.exe'), args: [root], env: { ...process.env, VIDEO_EDITOR_DATA: file('veri') } })
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const step = async (name, fn) => {
  try {
    await fn()
    console.log('✓', name)
  } catch (e) {
    console.log('×', name, '\n ', e.message.split('\n').slice(0, 10).join('\n  '))
    process.exitCode = 1
    if (shots) await page.screenshot({ path: join(shots, `HATA ${name}.png`) }).catch(() => {})
  }
}
const shot = (n) => shots && page.screenshot({ path: join(shots, `${n}.png`) })
const stub = (method, value) => app.evaluate(({ dialog }, [m, v]) => { dialog[m] = async () => v }, [method, value])
const clips = () => page.locator('[data-clip]')
const button = (name) => page.getByRole('button', { name, exact: true })
const tab = (name) => page.getByRole('tab', { name }).click()

await step('bozuk dosyada anlaşılır mesaj', async () => {
  await stub('showOpenDialog', { canceled: false, filePaths: [file('bozuk.mp4'), file('Manzara.mp4')] })
  await button('Ekle').click()
  assert.equal(await page.locator('.toast').first().textContent(), 'bozuk.mp4 eklenemedi. Dosya bozuk veya türü desteklenmiyor.')
  await page.locator('[data-media="Manzara.mp4"]').dblclick()
  await clips().first().waitFor()
})
await step('klavyeyle hız değişikliği adım adım geri alınır, seçim korunur', async () => {
  const width = () => clips().first().evaluate((e) => e.offsetWidth)
  const before = await width()
  await page.getByRole('slider', { name: 'Hız' }).focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  assert.notEqual(await width(), before)
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  assert.equal(await width(), before)
  assert.equal(await page.locator('.clip.selected').count(), 1)
})
await step('filtre önizlemede uygulanır', async () => {
  await tab('Görüntü')
  await button('Siyah beyaz').click()
  await page.waitForTimeout(500)
  await shot('5-goruntu')
})
await step('ses efektleri ve geçişler', async () => {
  await tab('Klip')
  const s = await page.getByRole('slider', { name: 'Yumuşak giriş' }).boundingBox()
  await page.mouse.click(s.x + s.width * 0.33, s.y + s.height / 2)
  await tab('Ses')
  await button('Konser salonu').click()
  await page.keyboard.press('Home')
  await page.keyboard.press('Space')
  await page.waitForTimeout(1800)
  assert.ok(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.isCurrentlyAudible()), 'ses yok')
  await page.keyboard.press('Space')
  await shot('6-ses')
})
await step('vokal ve müzik ayrı izlere bölünür, çalar', async () => {
  await button('İkisini ayrı izlere böl').click()
  assert.equal(await clips().count(), 3)
  await page.waitForTimeout(2500)
  await page.getByText('Vokal: Manzara.mp4').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Vokal', exact: true }).getAttribute('aria-pressed'), 'true')
  await shot('7-vokal-isleniyor')
  await page.locator('.clip .animate-spin').first().waitFor({ state: 'detached', timeout: 45000 })
  await page.keyboard.press('Home')
  await page.keyboard.press('Space')
  await page.waitForTimeout(1500)
  assert.ok(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.isCurrentlyAudible()), 'işlenmiş ses çalmıyor')
  await page.keyboard.press('Space')
})
await step('işlem iptal edilir', async () => {
  await clips().nth(2).click({ position: { x: 100, y: 30 } })
  await page.getByRole('switch', { name: 'Gürültüyü sil' }).click()
  await button('İptal et').click({ timeout: 2000 })
  await page.waitForTimeout(300)
  assert.equal(await page.locator('.clip .animate-spin').count(), 0)
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
})
await step('oran 9:16 ve kırparak doldurma', async () => {
  await page.getByLabel('Görüntü oranı').selectOption('9:16')
  await clips().first().click({ position: { x: 100, y: 40 } })
  await tab('Görüntü')
  await button('Kırparak doldur').click()
  await page.keyboard.press('Home')
  for (let i = 0; i < 9; i++) await page.keyboard.press('Shift+ArrowRight')
  await page.waitForTimeout(600)
  await shot('8-dikey')
  const box = await page.locator('.stage').boundingBox()
  assert.ok(Math.abs(box.width / box.height - 9 / 16) < 0.01)
})
await step('dışa aktarılan kare önizlemeyle aynı', async () => {
  await page.locator('.stage').screenshot({ path: file('onizleme.png') })
  await button('Dışa aktar').click()
  await stub('showSaveDialog', { canceled: false, filePath: file('Son.mp4') })
  await button('Konum seç ve aktar').click()
  await page.getByText('Videon hazır').waitFor({ timeout: 30000 })
  const rgb = async (...input) => [...(await exec('ffmpeg', ['-v', 'error', ...input, '-frames:v', '1', '-vf', 'scale=4:6:flags=area,format=rgb24', '-f', 'rawvideo', '-'], { encoding: 'buffer' })).stdout]
  const [a, b] = [await rgb('-i', file('onizleme.png')), await rgb('-ss', '3', '-i', file('Son.mp4'))]
  const worst = Math.max(...a.map((v, i) => Math.abs(v - b[i])))
  assert.ok(worst <= 8, `en büyük renk farkı ${worst}\n${a}\n${b}`)
  await button('Tamam').click()
})
await step('sona gidince çizelge de kayar', async () => {
  for (let i = 0; i < 6; i++) await page.keyboard.press('+')
  await page.keyboard.press('End')
  await page.waitForTimeout(200)
  const p = await page.getByTestId('playhead').boundingBox()
  assert.ok(p.x > 60 && p.x < 1440, `çizgi ekran dışında: ${p.x}`)
})
await step('küçük pencerede paneller okunur', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1080, 660))
  await clips().nth(1).click({ position: { x: 1500, y: 30 } })
  await tab('Ses')
  await page.waitForTimeout(400)
  await shot('9-kucuk')
})
await step('konsolda hata yok', async () => assert.deepEqual(errors, []))
await app.close()
await rm(dir, { recursive: true, force: true })
