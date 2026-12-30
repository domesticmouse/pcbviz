import { test, expect } from '@playwright/test'

const APP_URL = '/pcbviz/'
const BG_RGB = [16, 19, 24] // #101318

function attachDiagnostics(page) {
  const pageErrors = []
  const consoleErrors = []
  const httpErrors = []

  page.on('pageerror', err => {
    pageErrors.push(err?.stack || err?.message || String(err))
  })
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text())
    }
  })
  page.on('response', res => {
    if (res.status() >= 400) {
      httpErrors.push(`${res.status()} ${res.url()}`)
    }
  })

  return {
    pageErrors,
    consoleErrors,
    httpErrors,
    assertClean() {
      expect(pageErrors, 'unexpected pageerror events').toEqual([])
      expect(consoleErrors, 'unexpected console.error messages').toEqual([])
      expect(httpErrors, 'unexpected HTTP 4xx/5xx responses').toEqual([])
    },
  }
}

async function installLabelSpy(page) {
  await page.addInitScript(() => {
    const texts = []
    window.__pcbvizLabels = texts
    const origClearRect = CanvasRenderingContext2D.prototype.clearRect
    const origFillText = CanvasRenderingContext2D.prototype.fillText
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas?.id === 'labels') {
        texts.length = 0
      }
      return origClearRect.apply(this, args)
    }
    CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
      if (this.canvas?.id === 'labels' && typeof text === 'string') {
        texts.push(text)
      }
      return origFillText.call(this, text, ...rest)
    }
  })
}

async function readPaintedLabels(page) {
  return page.evaluate(() => [...(window.__pcbvizLabels || [])])
}

async function sampleBoardCanvasPixels(page) {
  return page.evaluate(([bgR, bgG, bgB]) => {
    const back = document.getElementById('back')
    const labels = document.getElementById('labels')
    if (!back || !labels) return { ok: false, reason: 'missing #back or #labels canvas' }
    const backCtx = back.getContext('2d')
    const labelsCtx = labels.getContext('2d')
    if (!backCtx) return { ok: false, reason: '#back is not using Canvas 2D context' }
    if (!labelsCtx) return { ok: false, reason: '#labels is missing 2D context' }

    const dpr = window.devicePixelRatio || 1
    // Sidebar is 290 CSS px wide; inspect strictly inside the PCB board viewport (x > 295),
    // which contains only the #101318 background quad and the PCB TriInst mesh (no text).
    // When ui.web interleaves bands in Canvas 2D mode, render.js composites shapes onto
    // #labels and clears #back; check both canvases so either rendering path is verified.
    const countNonBg = (canvas, ctx) => {
      const startX = Math.min(canvas.width - 1, Math.ceil(295 * dpr))
      const width = canvas.width - startX
      const height = canvas.height
      if (width <= 0 || height <= 0) return 0
      const { data } = ctx.getImageData(startX, 0, width, height)
      let nonBg = 0
      for (let y = 0; y < height; y += 2) {
        for (let x = 0; x < width; x += 2) {
          const i = (y * width + x) * 4
          const r = data[i]
          const g = data[i + 1]
          const b = data[i + 2]
          const a = data[i + 3]
          if (
            a > 0 &&
            (Math.abs(r - bgR) > 12 || Math.abs(g - bgG) > 12 || Math.abs(b - bgB) > 12)
          ) {
            nonBg++
          }
        }
      }
      return nonBg
    }

    const backNonBg = countNonBg(back, backCtx)
    const labelsNonBg = countNonBg(labels, labelsCtx)
    return {
      ok: true,
      backNonBg,
      labelsNonBg,
      nonBg: Math.max(backNonBg, labelsNonBg),
    }
  }, BG_RGB)
}

function accessButton(page, name) {
  return page.locator('#access').getByRole('button', { name, exact: true })
}

async function clickAccessButton(page, name) {
  const btn = accessButton(page, name)
  await expect(btn).toBeAttached()
  // #access buttons use pointer-events: none and bind onclick -> A11Y_ACT.press.
  await btn.evaluate(el => el.click())
}

async function waitForBoardPixels(page, minNonBg = 200) {
  await expect
    .poll(async () => {
      const sample = await sampleBoardCanvasPixels(page)
      return sample.ok ? sample.nonBg : -1
    })
    .toBeGreaterThanOrEqual(minNonBg)
}

test('startup splash, full-viewport layout, Canvas 2D backend, auto-route & TriInst pixels', async ({ page }) => {
  const diag = attachDiagnostics(page)

  // Hold the initial board request briefly so we deterministically verify the splash overlay
  // is visible during startup before hiding once kick_drum.kicad_pcb.gz loads.
  let releaseBoardFetch
  const boardFetchRequested = new Promise(resolve => {
    page.route('**/fixtures/kicad/kick_drum.kicad_pcb.gz', async route => {
      resolve()
      await new Promise(r => {
        releaseBoardFetch = r
      })
      await route.continue()
    })
  })

  let kickDrumResponse = null
  let kickDrumProResponse = null
  page.on('response', res => {
    if (res.url().includes('/fixtures/kicad/kick_drum.kicad_pcb.gz')) {
      kickDrumResponse = res
    }
    if (res.url().includes('/fixtures/kicad/kick_drum.kicad_pro.gz')) {
      kickDrumProResponse = res
    }
  })

  await page.goto(APP_URL)
  await boardFetchRequested

  // Splash overlay is visible while kick_drum.kicad_pcb.gz is in flight.
  await expect(page.locator('#splash')).toBeVisible()
  await expect(page.locator('#splash-msg')).toBeVisible()
  await expect(page.locator('#splash-error')).toBeHidden()
  await expect(page.locator('#splash-retry')).toBeHidden()

  releaseBoardFetch()

  // Splash hides once kick_drum loads and startup auto-route starts.
  await expect(page.locator('#splash')).toBeHidden()
  await expect(accessButton(page, 'Pause')).toBeAttached()

  // Verify kick_drum.kicad_pcb.gz and kick_drum.kicad_pro.gz were served as raw gzip bytes (no Content-Encoding: gzip).
  expect(kickDrumResponse).not.toBeNull()
  expect(kickDrumResponse.status()).toBe(200)
  expect(kickDrumResponse.headers()['content-encoding']).toBeUndefined()
  expect(kickDrumProResponse).not.toBeNull()
  expect(kickDrumProResponse.status()).toBe(200)
  expect(kickDrumProResponse.headers()['content-encoding']).toBeUndefined()

  // Verify Canvas 2D backend is active (WebGPU canvas returns null from getContext('2d')).
  const isCanvas2d = await page.evaluate(() => {
    const back = document.getElementById('back')
    return Boolean(back && back.getContext('2d'))
  })
  expect(isCanvas2d).toBe(true)

  // Verify #surface fills 1280x800 with no horizontal or vertical scrollbars.
  const layout = await page.evaluate(() => {
    const surface = document.getElementById('surface')
    const rect = surface.getBoundingClientRect()
    return {
      width: rect.width,
      height: rect.height,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
    }
  })
  expect(layout.width).toBe(1280)
  expect(layout.height).toBe(800)
  expect(layout.scrollWidth).toBeLessThanOrEqual(1280)
  expect(layout.scrollHeight).toBeLessThanOrEqual(800)

  // Verify PCB TriInst pixels render inside the board viewport.
  await waitForBoardPixels(page, 200)

  diag.assertClean()
})

test('controls, board switching, in-memory JS cache, and Solve All', async ({ page }) => {
  await installLabelSpy(page)
  const diag = attachDiagnostics(page)

  const boardRequests = new Map()
  const proRequests = new Map()
  page.on('request', req => {
    const match = req.url().match(/\/fixtures\/kicad\/([^/?#]+\.kicad_pcb\.gz)$/)
    if (match) {
      const file = match[1]
      boardRequests.set(file, (boardRequests.get(file) || 0) + 1)
    }
    const proMatch = req.url().match(/\/fixtures\/kicad\/([^/?#]+\.kicad_pro\.gz)$/)
    if (proMatch) {
      const file = proMatch[1]
      proRequests.set(file, (proRequests.get(file) || 0) + 1)
    }
  })

  await page.goto(APP_URL)
  await expect(page.locator('#splash')).toBeHidden()
  await expect(accessButton(page, 'Pause')).toBeAttached()
  await waitForBoardPixels(page, 200)
  expect(boardRequests.get('kick_drum.kicad_pcb.gz')).toBe(1)
  expect(proRequests.get('kick_drum.kicad_pro.gz')).toBe(1)

  // Verify Rules: .kicad_pro (...) is painted in the sidebar
  await page.mouse.move(140, 400)
  await page.mouse.wheel(0, 320)
  await expect
    .poll(async () =>
      (await readPaintedLabels(page)).some(t => t === 'Rules: .kicad_pro (0.25/0.20 mm, 3 classes)'),
    )
    .toBe(true)
  await page.mouse.wheel(0, -320)

  // Pause -> Play -> Pause
  await clickAccessButton(page, 'Pause')
  await expect(accessButton(page, 'Play')).toBeAttached()

  await clickAccessButton(page, 'Play')
  await expect(accessButton(page, 'Pause')).toBeAttached()

  await clickAccessButton(page, 'Pause')
  await expect(accessButton(page, 'Play')).toBeAttached()

  // Step advances cleanly while paused.
  await clickAccessButton(page, 'Step')
  await expect(accessButton(page, 'Play')).toBeAttached()
  await waitForBoardPixels(page, 200)

  // Switch to drum_sequencer_riser: fetches its .kicad_pcb.gz and .kicad_pro.gz in parallel and lands paused (Play).
  const riserResponsePromise = page.waitForResponse(
    res => res.url().endsWith('/fixtures/kicad/drum_sequencer_riser.kicad_pcb.gz') && res.status() === 200,
  )
  const riserProPromise = page.waitForResponse(
    res => res.url().endsWith('/fixtures/kicad/drum_sequencer_riser.kicad_pro.gz') && res.status() === 200,
  )
  await clickAccessButton(page, 'drum_sequencer_riser')
  await Promise.all([riserResponsePromise, riserProPromise])
  expect(boardRequests.get('drum_sequencer_riser.kicad_pcb.gz')).toBe(1)
  expect(proRequests.get('drum_sequencer_riser.kicad_pro.gz')).toBe(1)
  await expect
    .poll(async () => (await readPaintedLabels(page)).some(t => t === 'Nets: 0 / 14'))
    .toBe(true)
  await expect(accessButton(page, 'Play')).toBeAttached()
  await waitForBoardPixels(page, 100)
  // Confirm it remains paused (does not auto-route on board switch).
  await page.waitForTimeout(150)
  await expect(accessButton(page, 'Play')).toBeAttached()

  // Switch back to kick_drum: must trigger ZERO extra network requests (in-memory JS cache).
  await clickAccessButton(page, 'kick_drum')
  await expect
    .poll(async () => (await readPaintedLabels(page)).some(t => t.endsWith('/ 130')))
    .toBe(true)
  expect(boardRequests.get('kick_drum.kicad_pcb.gz')).toBe(1)
  expect(proRequests.get('kick_drum.kicad_pro.gz')).toBe(1)
  await expect(accessButton(page, 'Play')).toBeAttached()
  await waitForBoardPixels(page, 200)

  // Switch back to drum_sequencer_riser (also cached: zero extra request) and run Solve All.
  await clickAccessButton(page, 'drum_sequencer_riser')
  await expect
    .poll(async () => (await readPaintedLabels(page)).some(t => t === 'Nets: 0 / 14'))
    .toBe(true)
  expect(boardRequests.get('drum_sequencer_riser.kicad_pcb.gz')).toBe(1)
  expect(proRequests.get('drum_sequencer_riser.kicad_pro.gz')).toBe(1)

  await clickAccessButton(page, 'Solve All')
  await expect
    .poll(async () => (await readPaintedLabels(page)).some(t => t === 'State: Routed (0 conflicts)'), {
      timeout: 30_000,
    })
    .toBe(true)
  await expect
    .poll(async () => (await readPaintedLabels(page)).some(t => t === 'Nets: 14 / 14'))
    .toBe(true)
  await expect(accessButton(page, 'Solve All')).toBeAttached()
  await expect(accessButton(page, 'Play')).toBeAttached()
  await expect(accessButton(page, 'Planes')).toBeAttached()
  await waitForBoardPixels(page, 100)

  // Toggling Planes hides and restores the poured copper plane mesh cleanly.
  await clickAccessButton(page, 'Planes')
  await waitForBoardPixels(page, 100)
  await clickAccessButton(page, 'Planes')
  await waitForBoardPixels(page, 100)

  // Re-clicking the currently active board is a no-op (does not reset routing progress or refetch).
  await clickAccessButton(page, 'drum_sequencer_riser')
  await page.waitForTimeout(150)
  expect(boardRequests.get('drum_sequencer_riser.kicad_pcb.gz')).toBe(1)
  await expect
    .poll(async () => (await readPaintedLabels(page)).some(t => t === 'State: Routed (0 conflicts)'))
    .toBe(true)
  await expect
    .poll(async () => (await readPaintedLabels(page)).some(t => t === 'Nets: 14 / 14'))
    .toBe(true)

  // Reset clears routed tracks and transitions telemetry to State: Idle.
  await clickAccessButton(page, 'Reset')
  await expect
    .poll(async () => (await readPaintedLabels(page)).some(t => t === 'State: Idle'))
    .toBe(true)
  await expect
    .poll(async () => (await readPaintedLabels(page)).some(t => t === 'Nets: 0 / 14'))
    .toBe(true)

  diag.assertClean()
})

test('startup HTTP 500 shows splash error and Retry recovers cleanly', async ({ page }) => {
  const pageErrors = []
  const unexpectedConsoleErrors = []
  page.on('pageerror', err => pageErrors.push(err?.stack || err?.message || String(err)))
  page.on('console', msg => {
    if (msg.type() === 'error') {
      const text = msg.text()
      if (!text.includes('500')) unexpectedConsoleErrors.push(text)
    }
  })

  let failFirst = true
  await page.route('**/fixtures/kicad/kick_drum.kicad_pcb.gz', async route => {
    if (failFirst) {
      failFirst = false
      await route.fulfill({
        status: 500,
        contentType: 'text/plain; charset=utf-8',
        body: 'Simulated upstream error',
      })
      return
    }
    await route.continue()
  })

  await page.goto(APP_URL)

  // Startup failure keeps splash visible with error text and Retry button.
  await expect(page.locator('#splash')).toBeVisible()
  await expect(page.locator('#splash-error')).toBeVisible()
  await expect(page.locator('#splash-error')).toContainText(/kick_drum/i)
  await expect(page.locator('#splash-error')).toContainText(/500/)
  await expect(page.locator('#splash-retry')).toBeVisible()

  // Clicking Retry reloads kick_drum cleanly and hides the splash overlay.
  await page.locator('#splash-retry').click()
  await expect(page.locator('#splash')).toBeHidden()
  await expect(accessButton(page, 'Pause')).toBeAttached()
  await waitForBoardPixels(page, 200)

  expect(pageErrors).toEqual([])
  expect(unexpectedConsoleErrors).toEqual([])
})

test('mid-session board-switch HTTP 500 preserves current board without trapping', async ({ page }) => {
  await installLabelSpy(page)
  const pageErrors = []
  const unexpectedConsoleErrors = []
  page.on('pageerror', err => pageErrors.push(err?.stack || err?.message || String(err)))
  page.on('console', msg => {
    if (msg.type() === 'error') {
      const text = msg.text()
      if (!text.includes('500')) unexpectedConsoleErrors.push(text)
    }
  })

  await page.goto(APP_URL)
  await expect(page.locator('#splash')).toBeHidden()
  await expect(accessButton(page, 'Pause')).toBeAttached()
  await waitForBoardPixels(page, 200)

  await clickAccessButton(page, 'Pause')
  await expect(accessButton(page, 'Play')).toBeAttached()

  await page.route('**/fixtures/kicad/envelope_follower.kicad_pcb.gz', async route => {
    await route.fulfill({
      status: 500,
      contentType: 'text/plain; charset=utf-8',
      body: 'Simulated board switch failure',
    })
  })

  const failedResponse = page.waitForResponse(
    res => res.url().endsWith('/fixtures/kicad/envelope_follower.kicad_pcb.gz') && res.status() === 500,
  )
  await clickAccessButton(page, 'envelope_follower')
  await failedResponse

  // Splash remains hidden, app does not trap, and kick_drum stays rendered (130 signal connections).
  await expect(page.locator('#splash')).toBeHidden()
  await waitForBoardPixels(page, 200)
  await expect
    .poll(async () => (await readPaintedLabels(page)).some(t => t.endsWith('/ 130')))
    .toBe(true)

  // Scroll the sidebar down to reveal Live Telemetry status line and verify the error surfaced,
  // then scroll back up so the board picker buttons are visible again.
  await page.mouse.move(140, 400)
  await page.mouse.wheel(0, 320)
  await expect
    .poll(async () =>
      (await readPaintedLabels(page)).some(t => t.includes('Failed to load envelope_follower: HTTP 500')),
    )
    .toBe(true)
  await page.mouse.wheel(0, -320)

  // Subsequent controls remain responsive (Step and switching to a healthy board still work).
  await clickAccessButton(page, 'Step')
  await expect(accessButton(page, 'Play')).toBeAttached()

  const riserOk = page.waitForResponse(
    res => res.url().endsWith('/fixtures/kicad/drum_sequencer_riser.kicad_pcb.gz') && res.status() === 200,
  )
  await clickAccessButton(page, 'drum_sequencer_riser')
  await riserOk
  await expect
    .poll(async () => (await readPaintedLabels(page)).some(t => t === 'Nets: 0 / 14'))
    .toBe(true)
  await waitForBoardPixels(page, 100)

  expect(pageErrors).toEqual([])
  expect(unexpectedConsoleErrors).toEqual([])
})

test('viewport floor (500x400) keeps #surface >= 640x480 with clean scrolling and zero errors', async ({ page }) => {
  const diag = attachDiagnostics(page)

  await page.goto(APP_URL)
  await expect(page.locator('#splash')).toBeHidden()
  await waitForBoardPixels(page, 200)

  await page.setViewportSize({ width: 500, height: 400 })
  await page.waitForTimeout(150)

  const metrics = await page.evaluate(() => {
    const surface = document.getElementById('surface')
    const rect = surface.getBoundingClientRect()
    return {
      surfaceWidth: rect.width,
      surfaceHeight: rect.height,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
    }
  })
  expect(metrics.surfaceWidth).toBeGreaterThanOrEqual(640)
  expect(metrics.surfaceHeight).toBeGreaterThanOrEqual(480)
  expect(metrics.scrollWidth).toBeGreaterThanOrEqual(640)
  expect(metrics.scrollHeight).toBeGreaterThanOrEqual(480)

  // Verify scrolling works cleanly without errors.
  const scrolled = await page.evaluate(() => {
    window.scrollTo(120, 60)
    return { x: window.scrollX, y: window.scrollY }
  })
  expect(scrolled.x).toBeGreaterThan(0)
  expect(scrolled.y).toBeGreaterThan(0)

  await waitForBoardPixels(page, 100)
  diag.assertClean()
})

test('post-startup runtime trap shows modal Runtime error overlay and Reload recovers', async ({ page }) => {
  await page.goto(APP_URL)
  await expect(page.locator('#splash')).toBeHidden()
  await expect(accessButton(page, 'Pause')).toBeAttached()
  await waitForBoardPixels(page, 200)

  // Pause so we trigger the trap deterministically on the next Step.
  await clickAccessButton(page, 'Pause')
  await expect(accessButton(page, 'Play')).toBeAttached()

  // Inject a post-startup paint error and click Step in the same JS turn so a
  // pending rAF/timer cannot trigger teardown between monkey-patching and clicking.
  const stepBtn = accessButton(page, 'Step')
  await expect(stepBtn).toBeAttached()
  await stepBtn.evaluate(el => {
    const orig = CanvasRenderingContext2D.prototype.clearRect
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas?.id === 'labels') {
        throw new Error('simulated post-startup trap')
      }
      return orig.apply(this, args)
    }
    el.click()
  })

  // #splash reappears as a modal overlay with "Runtime error: ..." and a Reload button.
  await expect(page.locator('#splash')).toBeVisible()
  await expect(page.locator('#splash-error')).toBeVisible()
  await expect(page.locator('#splash-error')).toContainText('Runtime error: simulated post-startup trap')
  await expect(page.locator('#splash-retry')).toBeVisible()
  await expect(page.locator('#splash-retry')).toHaveText('Reload')

  // Clean teardown removed #access controls so nothing continues running behind the overlay.
  await expect(page.locator('#access button')).toHaveCount(0)

  // Clicking Reload calls window.location.reload() and recovers cleanly.
  await Promise.all([
    page.waitForNavigation(),
    page.locator('#splash-retry').click(),
  ])
  await expect(page.locator('#splash')).toBeHidden()
  await expect(accessButton(page, 'Pause')).toBeAttached()
  await waitForBoardPixels(page, 200)
})

test('smoke server returns HTTP 400 on malformed %-encoding', async ({ request }) => {
  for (const badPath of ['/%E0%A4%A', '/pcbviz/%E0%A4%A']) {
    const res = await request.get(badPath)
    expect(res.status(), `status for ${badPath}`).toBe(400)
    const body = await res.text()
    expect(body).toBe('Bad Request')
  }
})

async function measureBoardPixelBounds(page) {
  return page.evaluate(([bgR, bgG, bgB]) => {
    const back = document.getElementById('back')
    const labels = document.getElementById('labels')
    if (!back || !labels) return null
    const dpr = window.devicePixelRatio || 1
    const startX = Math.min(back.width - 1, Math.ceil(295 * dpr))
    const width = back.width - startX
    const height = back.height
    if (width <= 0 || height <= 0) return null

    const scan = canvas => {
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      const { data } = ctx.getImageData(startX, 0, width, height)
      let minX = width, minY = height, maxX = -1, maxY = -1, count = 0
      for (let y = 0; y < height; y += 2) {
        for (let x = 0; x < width; x += 2) {
          const i = (y * width + x) * 4
          const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3]
          if (a > 0 && (Math.abs(r - bgR) > 12 || Math.abs(g - bgG) > 12 || Math.abs(b - bgB) > 12)) {
            count++
            if (x < minX) minX = x
            if (x > maxX) maxX = x
            if (y < minY) minY = y
            if (y > maxY) maxY = y
          }
        }
      }
      if (count === 0) return { count: 0 }
      return {
        count,
        minX: (startX + minX) / dpr,
        maxX: (startX + maxX) / dpr,
        minY: minY / dpr,
        maxY: maxY / dpr,
        w: (maxX - minX) / dpr,
        h: (maxY - minY) / dpr,
      }
    }

    const a = scan(back)
    const b = scan(labels)
    return (b?.count || 0) >= (a?.count || 0) ? b : a
  }, BG_RGB)
}

test('mouse drag pans the PCB 1:1 and scroll wheel zooms anchored on the canvas', async ({ page }) => {
  const diag = attachDiagnostics(page)

  await page.goto(APP_URL)
  await expect(page.locator('#splash')).toBeHidden()
  await expect(accessButton(page, 'Pause')).toBeAttached()
  await clickAccessButton(page, 'Pause')
  await expect(accessButton(page, 'Play')).toBeAttached()
  await waitForBoardPixels(page, 200)

  // Zoom out slightly first so the entire board stays strictly inside the viewport
  // while we measure exact pan displacement and zoom-in growth.
  await clickAccessButton(page, 'Zoom -')
  await clickAccessButton(page, 'Zoom -')
  await page.waitForTimeout(100)

  const initial = await measureBoardPixelBounds(page)
  expect(initial).not.toBeNull()
  expect(initial.count).toBeGreaterThan(200)

  // Left-click drag on the PCB canvas by (+120, +60) CSS px in multiple steps.
  const dragStartX = 650
  const dragStartY = 380
  await page.mouse.move(dragStartX, dragStartY)
  await page.mouse.down()
  await page.mouse.move(dragStartX + 40, dragStartY + 20, { steps: 3 })
  await page.mouse.move(dragStartX + 120, dragStartY + 60, { steps: 4 })
  await page.mouse.up()

  await expect
    .poll(async () => {
      const b = await measureBoardPixelBounds(page)
      return b ? Math.round(b.minX - initial.minX) : 0
    })
    .toBeGreaterThanOrEqual(105)

  const afterDrag = await measureBoardPixelBounds(page)
  expect(Math.abs((afterDrag.minX - initial.minX) - 120)).toBeLessThanOrEqual(12)
  expect(Math.abs((afterDrag.minY - initial.minY) - 60)).toBeLessThanOrEqual(12)

  // Mouse wheel up over the PCB canvas zooms in (rendered board bounds grow significantly).
  const centerX = (afterDrag.minX + afterDrag.maxX) / 2
  const centerY = (afterDrag.minY + afterDrag.maxY) / 2
  await page.mouse.move(centerX, centerY)
  await page.mouse.wheel(0, -160)

  await expect
    .poll(async () => {
      const b = await measureBoardPixelBounds(page)
      return b ? b.w : 0
    })
    .toBeGreaterThan(afterDrag.w * 1.25)

  const afterZoomIn = await measureBoardPixelBounds(page)
  expect(afterZoomIn.h).toBeGreaterThan(afterDrag.h * 1.25)

  // Mouse wheel down over the PCB canvas zooms back out.
  await page.mouse.wheel(0, 160)
  await expect
    .poll(async () => {
      const b = await measureBoardPixelBounds(page)
      return b ? Math.abs(b.w - afterDrag.w) : 9999
    })
    .toBeLessThanOrEqual(16)

  const beforeShiftPan = await measureBoardPixelBounds(page)

  // Shift + two-finger scroll over the PCB canvas pans X and Y without zooming.
  await page.keyboard.down('Shift')
  await page.mouse.wheel(-60, 40)
  await page.keyboard.up('Shift')

  await expect
    .poll(async () => {
      const b = await measureBoardPixelBounds(page)
      return b ? Math.round(b.minX - beforeShiftPan.minX) : 0
    })
    .toBeGreaterThanOrEqual(45)

  const afterShiftPan = await measureBoardPixelBounds(page)
  expect(Math.abs((afterShiftPan.minX - beforeShiftPan.minX) - 60)).toBeLessThanOrEqual(12)
  expect(Math.abs((afterShiftPan.minY - beforeShiftPan.minY) - (-40))).toBeLessThanOrEqual(12)
  expect(Math.abs(afterShiftPan.w - beforeShiftPan.w)).toBeLessThanOrEqual(12)

  // Fit resets pan and zoom cleanly.
  await clickAccessButton(page, 'Fit')
  await expect
    .poll(async () => {
      const b = await measureBoardPixelBounds(page)
      return b ? b.w : 0
    })
    .toBeGreaterThan(initial.w * 1.3)

  // Scroll the sidebar down to reveal the Layers card and verify Front/Back exist without Flip
  // and Inner is absent on 2-layer kick_drum.
  await page.mouse.move(140, 400)
  await page.mouse.wheel(0, 600)
  await expect(accessButton(page, 'Front')).toBeAttached()
  await expect(accessButton(page, 'Back')).toBeAttached()
  await expect(accessButton(page, 'Flip')).toHaveCount(0)
  await expect(accessButton(page, 'Inner')).toHaveCount(0)

  // Switch to 4-layer combined_unit and verify Inner preset button is visible and interactive.
  await page.mouse.wheel(0, -600)
  const combinedOk = page.waitForResponse(
    res => res.url().endsWith('/fixtures/kicad/combined_unit.kicad_pcb.gz') && res.status() === 200,
  )
  await clickAccessButton(page, 'combined_unit')
  await combinedOk
  await waitForBoardPixels(page, 100)
  await page.mouse.wheel(0, 600)
  await expect(accessButton(page, 'Inner')).toBeAttached()
  await clickAccessButton(page, 'Inner')
  await waitForBoardPixels(page, 50)

  diag.assertClean()
})

test('missing .kicad_pro.gz (HTTP 404) falls back to Rules: defaults with zero console/page errors', async ({ page }) => {
  await installLabelSpy(page)
  const pageErrors = []
  const unexpectedConsoleErrors = []
  page.on('pageerror', err => pageErrors.push(err?.stack || err?.message || String(err)))
  page.on('console', msg => {
    if (msg.type() === 'error') {
      const text = msg.text()
      if (!text.includes('404')) unexpectedConsoleErrors.push(text)
    }
  })

  await page.route('**/fixtures/kicad/kick_drum.kicad_pro.gz', async route => {
    await route.fulfill({
      status: 404,
      contentType: 'text/plain; charset=utf-8',
      body: 'Not Found',
    })
  })

  await page.goto(APP_URL)
  await expect(page.locator('#splash')).toBeHidden()
  await expect(accessButton(page, 'Pause')).toBeAttached()
  await waitForBoardPixels(page, 200)

  await page.mouse.move(140, 400)
  await page.mouse.wheel(0, 320)
  await expect
    .poll(async () => (await readPaintedLabels(page)).some(t => t === 'Rules: defaults (0.22/0.127 mm)'))
    .toBe(true)

  expect(pageErrors).toEqual([])
  expect(unexpectedConsoleErrors).toEqual([])
})

test('malformed .kicad_pro.gz surfaces a clean error without trapping while preserving active board', async ({ page }) => {
  await installLabelSpy(page)
  const diag = attachDiagnostics(page)

  await page.goto(APP_URL)
  await expect(page.locator('#splash')).toBeHidden()
  await expect(accessButton(page, 'Pause')).toBeAttached()
  await waitForBoardPixels(page, 200)
  await clickAccessButton(page, 'Pause')
  await expect(accessButton(page, 'Play')).toBeAttached()

  await page.route('**/fixtures/kicad/envelope_follower.kicad_pro.gz', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/octet-stream',
      body: '{ malformed kicad_pro json',
    })
  })

  const badProRes = page.waitForResponse(
    res => res.url().endsWith('/fixtures/kicad/envelope_follower.kicad_pro.gz') && res.status() === 200,
  )
  await clickAccessButton(page, 'envelope_follower')
  await badProRes

  // Splash remains hidden, app does not trap, and kick_drum stays rendered (130 signal connections).
  await expect(page.locator('#splash')).toBeHidden()
  await waitForBoardPixels(page, 200)
  await expect
    .poll(async () => (await readPaintedLabels(page)).some(t => t.endsWith('/ 130')))
    .toBe(true)

  // Scroll sidebar to verify parse error surfaced cleanly in status line and Rules stays kick_drum's .kicad_pro
  await page.mouse.move(140, 400)
  await page.mouse.wheel(0, 320)
  await expect
    .poll(async () =>
      (await readPaintedLabels(page)).some(
        t => t.includes('Failed to load envelope_follower:') && t.includes('invalid .kicad_pro JSON'),
      ),
    )
    .toBe(true)
  await expect
    .poll(async () =>
      (await readPaintedLabels(page)).some(t => t === 'Rules: .kicad_pro (0.25/0.20 mm, 3 classes)'),
    )
    .toBe(true)

  diag.assertClean()
})
