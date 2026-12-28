async (page) => {
  const results = []
  await page.setViewportSize({ width: 980, height: 700 })
  for (const theme of ['light', 'dark']) {
    for (const width of [208, 284, 420]) {
      for (const font of [13, 20]) {
        await page.goto(`http://127.0.0.1:1479/tests/visual/learning.html?sidebar=1&theme=${theme}&width=${width}&font=${font}`)
        await page.locator('.thread-row-title').first().waitFor()
        const layout = await page.evaluate(() => {
          const sidebar = document.querySelector('.sidebar')
          const scroll = sidebar.querySelector('.team-mode-sidebar-content')
          const rows = [...sidebar.querySelectorAll('.thread-row-shell')]
          return {
            overflow: scroll.scrollWidth - scroll.clientWidth,
            times: rows.map(row => row.querySelector('time').textContent),
            clipped: rows.some(row => {
              const bounds = row.getBoundingClientRect()
              const time = row.querySelector('time').getBoundingClientRect()
              const title = row.querySelector('.thread-row-title').getBoundingClientRect()
              return time.right > bounds.right + 1 || time.left < title.right - 1 || bounds.right > sidebar.getBoundingClientRect().right + 1
            }),
          }
        })
        if (layout.overflow > 1 || layout.clipped || layout.times[0] !== '1 小时') {
          throw new Error(JSON.stringify({ theme, width, font, ...layout }))
        }
        const first = page.locator('.thread-row-shell').first()
        await first.hover()
        if (await first.locator('time').evaluate(el => getComputedStyle(el).opacity) !== '1') {
          throw new Error('Learning timestamps disappear on hover without a row action')
        }
        if (width === 284 && font === 13) {
          await page.screenshot({ path: `output/playwright/learning-sidebar-${theme}.png` })
        }
        results.push({ theme, width, font, overflow: layout.overflow })
      }
    }
  }
  for (const theme of ['light', 'dark']) {
    await page.goto(`http://127.0.0.1:1479/tests/visual/sidebar-family-colors.html?theme=${theme}`)
    const first = page.locator('.thread-row-shell').first()
    await first.waitFor()
    await first.locator('.thread-row').click()
    if (!await first.locator('.thread-row').evaluate(el => el.classList.contains('selected'))) {
      throw new Error('Shared row lost the main sidebar selection')
    }
    await first.hover()
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.thread-row-shell time')).opacity === '0')
    await first.getByRole('button', { name: '置顶会话', exact: true }).click()
    results.push({ theme, view: 'work', selectionAndPin: true })
  }
  console.log(JSON.stringify(results))
}
