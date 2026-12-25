// Derlenmiş uygulamayı gerçek pencerede kullanır. Kullanıcının oturumuna dokunmaz.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { _electron } from 'playwright-core'

const exec = promisify(execFile)
const root = join(import.meta.dirname, '..')
const dir = join(import.meta.dirname, '.tmp', `e2e ışık ${process.pid}`)
const shots = process.env.SHOTS
const file = (n) => join(dir, n)
const ff = (...a) => exec('ffmpeg', ['-v', 'error', '-y', ...a])

await mkdir(dir, { recursive: true })
if (shots) await mkdir(shots, { recursive: true })
await Promise.all([
  ff('-f', 'lavfi', '-i', 'gradients=s=1920x1080:r=30:d=12:c0=0x16324f:c1=0xe07a5f:c2=0xf2cc8f:speed=0.03', '-f', 'lavfi', '-i', 'aevalsrc=0.5*sin(2*PI*330*t)*abs(sin(2*t)):d=12', '-c:v', 'h264_nvenc', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file('Gün batımı.mp4')),
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:r=30:d=6', '-f', 'lavfi', '-i', 'sine=520:d=6', '-c:v', 'hevc_nvenc', '-pix_fmt', 'p010le', '-c:a', 'aac', file('Telefon çekimi.mov')),
  ff('-f', 'lavfi', '-i', 'aevalsrc=0.4*sin(2*PI*220*t)*(0.4+0.6*abs(sin(5*t))):d=15', file('Müzik.wav'))
])

const launch = () => _electron.launch({ executablePath: join(root, 'node_modules/electron/dist/electron.exe'), args: [root], env: { ...process.env, VIDEO_EDITOR_DATA: file('veri') } })
let app = await launch()
let page = await app.firstWindow()
const errors = []
const watch = (p) => {
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
}
watch(page)
const step = async (name, fn) => {
  try {
    await fn()
    console.log('✓', name)
  } catch (e) {
    console.log('×', name, '\n ', e.message.split('\n').slice(0, 12).join('\n  '))
    process.exitCode = 1
    if (shots) await page.screenshot({ path: join(shots, `HATA ${name}.png`) }).catch(() => {})
  }
}
const shot = (n) => shots && page.screenshot({ path: join(shots, `${n}.png`) })
const stub = (method, value) => app.evaluate(({ dialog }, [m, v]) => { dialog[m] = async () => v }, [method, value])
const clips = () => page.locator('[data-clip]').evaluateAll((els) => els.map((e) => ({ id: e.dataset.clip, top: e.offsetTop, left: Math.round(e.offsetLeft), width: Math.round(e.offsetWidth) })).sort((a, b) => a.top - b.top || a.left - b.left))
const time = async () => { const [a, f] = (await page.getByTestId('time').textContent()).split('.'); const [m, s] = a.split(':'); return +m * 60 + +s + +f / 30 }
const seek = async (sec) => { const b = await page.getByTestId('ruler').boundingBox(); await page.mouse.click(b.x + sec * 60, b.y + 10) }
const center = async (i) => { const c = (await clips())[i]; const b = await page.locator(`[data-clip="${c.id}"]`).boundingBox(); return { x: b.x + Math.min(b.width / 2, 200), y: b.y + b.height / 2, b } }
const drag = async (from, to, esc) => { await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 }); await page.mouse.move(to.x, to.y, { steps: 5 }); if (esc) await page.keyboard.press('Escape'); await page.mouse.up(); await page.waitForTimeout(250) }
const frame = () => page.evaluate(() => {
  const v = [...document.querySelectorAll('.stage video')].filter((x) => x.parentElement.style.visibility === 'visible')
  return v.map((x) => ({ w: x.videoWidth, t: x.currentTime, ready: x.readyState }))
})

await step('boş ekran açılır', async () => {
  await page.getByText('Henüz bir şey yok').waitFor()
  await page.waitForTimeout(400)
  await shot('1-bos')
})
await step('dosyalar içe aktarılır', async () => {
  await stub('showOpenDialog', { canceled: false, filePaths: ['Gün batımı.mp4', 'Telefon çekimi.mov', 'Müzik.wav'].map(file) })
  await page.getByRole('button', { name: 'Ekle', exact: true }).click()
  await page.locator('[data-media]').nth(2).waitFor()
  await page.getByText('Hazırlanıyor').waitFor({ state: 'hidden', timeout: 20000 })
})
await step('medya çizelgeye eklenir ve panelden sürüklenir', async () => {
  await page.locator('[data-media="Gün batımı.mp4"]').dblclick()
  await page.locator('[data-media="Telefon çekimi.mov"]').dblclick()
  const tl = await page.getByTestId('timeline').boundingBox()
  const audioRow = page.getByText('Müzik ve sesler buraya')
  assert.equal(await audioRow.count(), 0)
  await page.locator('[data-media="Müzik.wav"]').dragTo(page.getByTestId('timeline'), { targetPosition: { x: 52 + 120, y: tl.height / 2 + 45 } })
  const c = await clips()
  assert.equal(c.length, 3)
  assert.deepEqual([c[0].width, c[1].left, c[1].width], [720, 720, 360])
  assert.equal(c[2].left, 120)
})
await step('oynatma gerçek kareleri gösterir ve klipler arası geçer', async () => {
  await seek(11)
  await page.keyboard.press('Space')
  await page.waitForTimeout(2200)
  const [v] = await frame()
  const t = await time()
  const audible = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.isCurrentlyAudible())
  await page.keyboard.press('Space')
  assert.ok(audible, 'ses çıkmıyor')
  assert.ok(t > 12.3 && t < 13.6, `zaman ${t}`)
  assert.ok(v.w > 0 && v.w < 1000 && Math.abs(v.t - (t - 12)) < 0.35, JSON.stringify({ v, t }))
})
await step('bölme, silme, geri alma', async () => {
  await seek(4)
  await page.keyboard.press('Escape')
  await page.keyboard.press('s')
  assert.equal((await clips()).length, 5)
  await page.keyboard.press('Control+z')
  assert.equal((await clips()).length, 3)
  const c = await center(0)
  await page.mouse.click(c.x, c.y)
  await seek(4)
  await page.keyboard.press('s')
  assert.deepEqual((await clips()).slice(0, 2).map((x) => x.width), [240, 480])
  await page.mouse.click(c.b.x + 60, c.y)
  await page.keyboard.press('Delete')
  const left = await clips()
  assert.deepEqual([left[0].left, left[0].width, left[1].left], [0, 480, 480])
  await page.keyboard.press('Control+z')
})
await step('sürükleyerek sıralama ve üst ize taşıma', async () => {
  await page.keyboard.press('Shift+Z')
  await page.waitForTimeout(300)
  assert.equal(await page.getByTestId('timeline').evaluate((e) => e.scrollLeft), 0)
  const before = await clips()
  await drag(await center(2), { x: (await center(0)).b.x + 20, y: (await center(0)).y }, true)
  assert.deepEqual(await clips(), before)
  await drag(await center(2), { x: (await center(0)).b.x + 20, y: (await center(0)).y })
  const after = await clips()
  assert.equal(after[0].id, before[2].id)
  await page.keyboard.press('Control+z')
  const main = await center(2)
  await drag(main, { x: main.x - 300, y: main.y - 75 })
  const up = await clips()
  assert.equal(up[0].id, before[2].id)
  assert.ok(up[0].top < up[1].top, 'üst iz açılmadı')
})
await step('kenardan kırpma tek adımda geri alınır', async () => {
  const before = await clips()
  const { b } = await center(2)
  await drag({ x: b.x + b.width - 3, y: b.y + 40 }, { x: b.x + b.width - 90, y: b.y + 40 })
  const after = await clips()
  assert.ok(after[2].width < before[2].width - 60, `${before[2].width} -> ${after[2].width}`)
  await page.keyboard.press('Control+z')
  assert.deepEqual(await clips(), before)
})
await step('hız ve ses ayarı', async () => {
  const c = await center(2)
  await page.mouse.click(c.x, c.y)
  const before = (await clips())[2].width
  await page.getByRole('button', { name: '2×', exact: true }).click()
  assert.ok(Math.abs((await clips())[2].width - before / 2) <= 1)
  const s = await page.getByRole('slider', { name: 'Ses seviyesi' }).boundingBox()
  await page.mouse.click(s.x + s.width * 0.25, s.y + s.height / 2)
  await page.getByText(/^%(4\d|5\d)$/).waitFor({ timeout: 2000 })
  await page.getByRole('tab', { name: 'Ses' }).click()
  await page.getByRole('button', { name: 'Sesi videodan ayır' }).click()
  assert.equal((await clips()).length, 6 - 1)
  await page.waitForTimeout(500)
  await shot('2-kurgu')
})
await step('proje kaydedilir, dışa aktarılır', async () => {
  await stub('showSaveDialog', { canceled: false, filePath: file('Deneme projesi.vedit') })
  await page.keyboard.press('Control+s')
  await page.getByText('Proje kaydedildi.').waitFor()
  assert.ok(existsSync(file('Deneme projesi.vedit')))
  await page.getByRole('button', { name: 'Dışa aktar' }).click()
  await page.waitForTimeout(400)
  await shot('3-disa-aktar')
  await stub('showSaveDialog', { canceled: false, filePath: file('Bitmiş iş.mp4') })
  await page.getByRole('button', { name: 'Konum seç ve aktar' }).click()
  await page.getByText('Videon hazır').waitFor({ timeout: 45000 })
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,width', '-of', 'csv=p=0', file('Bitmiş iş.mp4')])
  assert.match(stdout, /h264,1920/)
  await page.getByRole('button', { name: 'Tamam' }).click()
})
await step('kapatıp açınca kaldığı yerden devam eder', async () => {
  const before = (await clips()).length
  await page.waitForTimeout(1000)
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  watch(page)
  await page.locator('[data-clip]').first().waitFor()
  assert.equal((await clips()).length, before)
  await page.getByText('Deneme projesi').waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1080, 660))
  await seek(3)
  await page.waitForTimeout(700)
  await shot('4-kucuk-pencere')
})
await step('Windows\'tan bırakılan dosya çizelgeye eklenir', async () => {
  const before = (await clips()).length
  await page.evaluate(() => document.body.append(Object.assign(document.createElement('input'), { type: 'file', id: 'x-file' })))
  await page.setInputFiles('#x-file', file('Gün batımı.mp4'))
  await page.evaluate(() => {
    const input = document.getElementById('x-file')
    const data = new DataTransfer()
    data.items.add(input.files[0])
    input.remove()
    document.querySelector('[data-testid=timeline]').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }))
  })
  await page.waitForTimeout(500)
  assert.equal((await clips()).length, before + 1)
})
await step('konsolda hata yok', async () => assert.deepEqual(errors, []))

await app.close()
await rm(dir, { recursive: true, force: true })
