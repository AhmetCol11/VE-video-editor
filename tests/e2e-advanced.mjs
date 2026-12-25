// Yazı, otomatik altyazı, boşluk kesme, geçiş, fotoğraf ve mikseri gerçek pencerede dener.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { _electron } from 'playwright-core'

const exec = promisify(execFile)
const root = join(import.meta.dirname, '..')
const dir = join(import.meta.dirname, '.tmp', `e2e ileri ışık ${process.pid}`)
const shots = process.env.SHOTS
const file = (n) => join(dir, n)
const ff = (...a) => exec('ffmpeg', ['-v', 'error', '-y', ...a])
await mkdir(dir, { recursive: true })
if (shots) await mkdir(shots, { recursive: true })
const tags = ['-vf', 'scale=out_color_matrix=bt709,format=yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709']
await Promise.all([
  ff('-f', 'lavfi', '-i', 'gradients=s=1280x720:r=30:d=19:c0=0x16324f:c1=0x3a6b7e:speed=0.0001', '-i', join(root, 'tests/konusma.mp3'), '-shortest', '-c:v', 'libx264', '-crf', '12', ...tags, '-c:a', 'aac', file('Anlatım.mp4')),
  ff('-f', 'lavfi', '-i', 'gradients=s=1280x720:r=30:d=4:c0=0xe07a5f:c1=0xf2cc8f:speed=0.0001', '-c:v', 'libx264', '-crf', '12', ...tags, file('Kapanış.mp4')),
  ff('-f', 'lavfi', '-i', 'color=0x2f9e6e:s=600x600', '-frames:v', '1', file('Fotoğraf.png')),
  ff('-f', 'lavfi', '-i', 'aevalsrc=0.2*sin(2*PI*220*t):d=20', file('Fon.wav'))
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
const button = (name) => page.getByRole('button', { name, exact: true })
const tab = (name) => page.getByRole('tab', { name, exact: true }).click()
const clip = (text) => page.locator('[data-clip]').filter({ hasText: text })
const pick = (loc) => loc.click({ position: { x: 14, y: 12 } })
const duration = async () => { const t = (await page.locator('p:has([data-testid=time])').textContent()).split('/')[1].trim(); const [a, f] = t.split('.'); const [m, s] = a.split(':'); return +m * 60 + +s + +f / 30 }
const add = async (name) => { await tab('Medya'); await page.locator(`[data-media="${name}"]`).dblclick() }
/** Önizleme ile dışa aktarılan karenin farkı (0-255) */
const compare = async (output, frame) => {
  await page.keyboard.press('Home')
  for (let i = 0; i < Math.floor(frame / 10); i++) await page.keyboard.press('Shift+ArrowRight')
  for (let i = 0; i < frame % 10; i++) await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(500)
  await page.locator('.stage').screenshot({ path: file('onizleme.png') })
  const rgb = async (...input) => [...(await exec('ffmpeg', ['-v', 'error', ...input, '-frames:v', '1', '-vf', 'scale=32:18:flags=area,format=rgb24', '-f', 'rawvideo', '-'], { encoding: 'buffer' })).stdout]
  const [a, b] = [await rgb('-i', file('onizleme.png')), await rgb('-i', output, '-vf', `select=eq(n\\,${frame})`).catch(() => [])]
  const c = await rgb('-ss', String(Math.max(0, frame - 0.5) / 30), '-i', output)
  const against = c.length ? c : b
  return { worst: Math.max(...a.map((v, i) => Math.abs(v - against[i]))), mean: a.reduce((s, v, i) => s + Math.abs(v - against[i]), 0) / a.length }
}
const near = async (output, frame) => {
  const rgb = async (...input) => [...(await exec('ffmpeg', ['-v', 'error', ...input, '-frames:v', '1', '-vf', 'scale=32:18:flags=area,format=rgb24', '-f', 'rawvideo', '-'], { encoding: 'buffer' })).stdout]
  const [a, b] = [await rgb('-i', file('onizleme.png')), await rgb('-ss', String(Math.max(0, frame - 0.5) / 30), '-i', output)]
  return a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length
}
const exportTo = async (name) => {
  await stub('showSaveDialog', { canceled: false, filePath: file(name) })
  await button('Dışa aktar').click()
  await button('Konum seç ve aktar').click()
  await page.getByText('Videon hazır').waitFor({ timeout: 40000 })
  await button('Tamam').click()
}

await step('video, fotoğraf ve ses eklenir', async () => {
  await stub('showOpenDialog', { canceled: false, filePaths: ['Anlatım.mp4', 'Kapanış.mp4', 'Fotoğraf.png', 'Fon.wav'].map(file) })
  await button('Ekle').click()
  await page.locator('[data-media="Fon.wav"]').waitFor()
  await add('Anlatım.mp4')
  await clip('Anlatım').waitFor()
  await page.waitForTimeout(800)
})
await step('otomatik altyazı çıkar, metin doğru', async () => {
  await tab('Metin')
  await shot('10-metin')
  await button('Seçili klipten çıkar').click()
  await page.getByText('satır altyazı eklendi').waitFor({ timeout: 40000 })
  const lines = await page.getByRole('textbox', { name: /^Altyazı/ }).evaluateAll((e) => e.map((x) => x.value))
  assert.match(lines.join(' '), /Merhaba arkadaşlar.*istemediğimiz bölümleri/)
  assert.doesNotMatch(lines.join(' '), /M\.K\./)
  await page.getByRole('textbox', { name: /^Altyazı/ }).nth(1).click()
  await page.waitForTimeout(500)
  await shot('11-altyazi')
})
await step('altyazı metni düzeltilir, kısayollar yazıya karışmaz, SRT kaydedilir', async () => {
  const before = await page.locator('[data-clip]').count()
  const first = page.getByRole('textbox', { name: /^Altyazı/ }).first()
  await first.fill('Selam ş s q w dostlar')
  await first.press('Enter')
  assert.equal(await page.locator('[data-clip]').count(), before)
  await stub('showSaveDialog', { canceled: false, filePath: file('Yazı.srt') })
  await button('SRT olarak kaydet').click()
  await page.getByText('Altyazı dosyası kaydedildi').waitFor()
  assert.match(await readFile(file('Yazı.srt'), 'utf8'), /^\ufeff1\r\n00:00:0[\d,]+ --> .*\r\nSelam ş s q w dostlar/)
})
await step('boşluklar kesilir, altyazılar videoyla kayar, tek adımda geri alınır', async () => {
  const lastCaption = () => page.locator('[data-clip]').filter({ hasText: 'teşekkür' }).evaluate((e) => e.offsetLeft)
  await pick(clip('Anlatım').first())
  await tab('Ses')
  const [d, x] = [await duration(), await lastCaption()]
  await button('Boşlukları kes').scrollIntoViewIfNeeded()
  await shot('12-bosluk')
  await button('Boşlukları kes').click()
  await page.waitForTimeout(300)
  const [d2, x2] = [await duration(), await lastCaption()]
  assert.ok(d - d2 > 1, `kısalma ${d - d2}`)
  assert.ok(x - x2 > 40, `altyazı kaymadı ${x} ${x2}`)
  assert.ok((await clip('Anlatım').count()) > 2)
  await shot('13-kesildi')
  await page.keyboard.press('Control+z')
  assert.equal(await duration(), d)
  assert.equal(await lastCaption(), x)
})
await step('mikser hazırlanır, solist kapatılır', async () => {
  await pick(clip('Anlatım').first())
  await tab('Ses')
  await button('Mikser').click()
  await page.locator('.clip .animate-spin').first().waitFor({ state: 'detached', timeout: 60000 })
  await page.keyboard.press('Home')
  await page.keyboard.press('Space')
  await page.waitForTimeout(1500)
  const audible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.isCurrentlyAudible())
  assert.ok(await audible(), 'mikser sesi çalmıyor')
  const s = await page.getByRole('slider', { name: 'Solist' }).boundingBox()
  await page.mouse.click(s.x + 2, s.y + s.height / 2)
  assert.equal(await page.getByRole('slider', { name: 'Solist' }).inputValue(), '0')
  await page.keyboard.press('Space')
  await shot('14-mikser')
  await button('Sıfırla').first().click()
})
await step('ses eşitlenir', async () => {
  await tab('Klip')
  await button('Ses seviyesini eşitle').click()
  await page.getByText(/Ses seviyesi eşitlendi|en yüksek seviyeye/).waitFor({ timeout: 8000 })
})
await step('geçiş, köşede fotoğraf ve sürüklenen yazı', async () => {
  await add('Kapanış.mp4')
  await button('Geçiş ekle').click()
  await button('Çözülme').click()
  await page.keyboard.press('Home')
  await add('Fotoğraf.png')
  const photo = clip('Fotoğraf')
  await button('Tümünü sığdır').click()
  await page.waitForTimeout(200)
  // Fotoğraf ana izin sonuna eklenir; üst ize taşınır
  const from = await photo.boundingBox()
  const top = await clip('Anlatım').first().boundingBox()
  await page.mouse.move(from.x + 20, from.y + 30)
  await page.mouse.down()
  await page.mouse.move(top.x + 40, top.y - 8, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(300)
  assert.ok((await photo.boundingBox()).y < (await clip('Anlatım').first().boundingBox()).y, 'fotoğraf üst ize çıkmadı')
  await pick(photo)
  await tab('Görüntü')
  await button('Köşeye küçült').click()
  await tab('Metin')
  await page.keyboard.press('Home')
  await button('Başlık').click()
  await page.getByRole('textbox', { name: 'Yazı', exact: true }).fill('Ğüzel İş')
  const stage = await page.locator('.stage').boundingBox()
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2)
  await page.mouse.down()
  await page.mouse.move(stage.x + stage.width * 0.35, stage.y + stage.height * 0.35, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(400)
  await shot('15-yazi')
})
await step('fon müziği konuşurken kısılır', async () => {
  await page.keyboard.press('Home')
  await add('Fon.wav')
  await tab('Ses')
  await page.getByRole('switch', { name: 'Konuşurken kıs' }).click()
  await page.waitForTimeout(200)
  await shot('16-fon')
})
await step('dışa aktarılan kareler önizlemeyle aynı', async () => {
  await exportTo('Son.mp4')
  await page.keyboard.press('Escape')
  const end = Math.round((await duration()) * 30)
  await button('Tümünü sığdır').click()
  // Başlık + fotoğraf + altyazı, düz altyazı, geçişin ortası
  const cut = end - 4 * 30
  for (const [name, f] of [['başlık', 45], ['altyazı', 200], ['geçiş', cut + 9], ['kapanış', cut + 60]]) {
    const r = await compare(file('Son.mp4'), f)
    if (process.env.OLC) console.log(name, f, r, await near(file('Son.mp4'), f - 1), await near(file('Son.mp4'), f + 1), await page.evaluate(() => innerWidth))
    if (name !== 'kapanış') await shot(`17-${name}`)
    assert.ok(r.mean < 3 && r.worst < 45, `${name}: ortalama ${r.mean.toFixed(1)}, en büyük ${r.worst}`)
  }
})
await step('kopyala yapıştır', async () => {
  const n = await page.locator('[data-clip]').count()
  await pick(clip('Fotoğraf'))
  await page.keyboard.press('Control+c')
  await page.keyboard.press('End')
  await page.keyboard.press('Control+v')
  assert.equal(await page.locator('[data-clip]').count(), n + 1)
})
await step('konsolda hata yok', async () => assert.deepEqual(errors, []))
await app.close()
await rm(dir, { recursive: true, force: true })
