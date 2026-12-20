import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const directory = fileURLToPath(new URL('../artifacts/ledgerline-html-assessment/', import.meta.url))
const chrome = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const widthList = [1440, 768, 640, 430, 375, 320]
const profiles = await mkdtemp(join(tmpdir(), 'ledgerline-email-chrome-'))
const port = 9300 + Math.floor(Math.random() * 500)
const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', `--remote-debugging-port=${port}`, `--user-data-dir=${profiles}`, 'about:blank'], { stdio: 'ignore', windowsHide: true })

let version
for (let attempt = 0; attempt < 80; attempt++) {
  try {
    version = await fetch(`http://127.0.0.1:${port}/json/version`).then((response) => response.json())
    break
  } catch { await new Promise((resolve) => setTimeout(resolve, 100)) }
}
if (!version?.webSocketDebuggerUrl) throw new Error('Chrome DevTools did not start')

let sequence = 0
const pending = new Map()
const events = new Map()
let socket
try {
  const target = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' }).then((response) => response.json())
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id) {
      const request = pending.get(message.id)
      if (!request) return
      pending.delete(message.id)
      if (message.error) request.reject(new Error(message.error.message))
      else request.resolve(message.result)
    } else if (message.method) events.get(message.method)?.forEach((resolve) => resolve(message.params))
  })
  const navigateCall = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    pending.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const loadEvent = () => new Promise((resolve) => {
    const listeners = events.get('Page.loadEventFired') || []
    listeners.push(resolve)
    events.set('Page.loadEventFired', listeners)
  })
  const results = []
  await navigateCall('Page.enable')
  await navigateCall('Runtime.enable')
  for (const file of ['customer-assessment.html', 'arup-assessment.html']) {
    for (const width of widthList) {
      await navigateCall('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width <= 640 })
      const loaded = loadEvent()
      await navigateCall('Page.navigate', { url: pathToFileURL(join(directory, file)).href })
      await loaded
      const metrics = await navigateCall('Page.getLayoutMetrics')
      const size = metrics.cssContentSize || metrics.contentSize
      const measurement = await navigateCall('Runtime.evaluate', { expression: '({viewport:innerWidth,document:document.documentElement.scrollWidth,body:document.body.scrollWidth})', returnByValue: true })
      const { viewport, document, body } = measurement.result.value
      if (document > viewport + 1 || body > viewport + 1) throw new Error(`${file} overflows at ${width}px: viewport=${viewport}, document=${document}, body=${body}`)
      const screenshot = await navigateCall('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: Math.ceil(size.height), scale: 1 } })
      const stem = file.replace('.html', '')
      await writeFile(join(directory, `${stem}-${width}.png`), Buffer.from(screenshot.data, 'base64'))
      results.push({ file: stem, viewport: width, documentWidth: document, height: Math.ceil(size.height) })
    }
  }
  await mkdir(dirname(join(directory, 'screenshots.json')), { recursive: true })
  await writeFile(join(directory, 'screenshots.json'), `${JSON.stringify(results, null, 2)}\n`)
  process.stdout.write(`${JSON.stringify(results, null, 2)}\n`)
} finally {
  socket?.close()
  if (child.exitCode === null) {
    child.kill()
    await new Promise((resolve) => child.once('exit', resolve))
  }
  await rm(profiles, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
}
