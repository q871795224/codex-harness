async (page) => {
  const assert = (value, message) => { if (!value) throw new Error(message) }
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const base = 'http://127.0.0.1:1473/tests/visual/sidebar-family-colors.html'
  const row = id => page.locator(`[data-thread-sort-id="${id}"]`)
  const style = id => row(id).evaluate(el => {
    const css = getComputedStyle(el)
    return { background: css.backgroundColor, color: css.color, opacity: css.opacity, alpha: css.getPropertyValue('--thread-family-alpha'), shadow: css.boxShadow, outline: css.outlineStyle }
  })
  for (const theme of ['light', 'dark']) {
    for (const width of [1280, 980]) {
      await page.setViewportSize({width, height: 900})
      await page.goto(`${base}?theme=${theme}`)
      await row('release').waitFor()
      await page.mouse.move(1100, 700)
      const childStyle = await style('release-check')
      assert(Number(childStyle.alpha) === .10 && childStyle.opacity === '1', 'Tint must stay subtle without fading text')
      assert(childStyle.background === (await style('release-docs')).background, 'Siblings differ')
      assert(childStyle.background === (await style('claude:review-ui')).background, 'Provider palettes do not restart')
      assert(childStyle.background !== (await style('router')).background, 'Adjacent relay families must differ')
      assert(childStyle.background !== (await style('claude:research')).background, 'Claude relay groups must differ')
      for (const id of ['sidebar','pet','api','cost','skills','claude:notes']) {
        assert(await row(id).evaluate(el => !el.classList.contains('thread-family') && !el.style.getPropertyValue('--thread-family-hue')), 'Ordinary session received a tint')
        assert((await style(id)).background === 'rgba(0, 0, 0, 0)', 'Ordinary session base background changed')
      }
      await row('sidebar').hover()
      const plainHover = (await style('sidebar')).background
      await row('sidebar').click()
      assert(await row('sidebar').evaluate(el => el.classList.contains('selected') && !el.classList.contains('thread-family')), 'Ordinary selection must retain default styles')
      assert((await style('sidebar')).background !== plainHover, 'Ordinary selection lost its distinction')
      await row('release').click()
      await page.mouse.move(1100, 700)
      const selected = await style('release')
      assert(selected.background !== childStyle.background && selected.shadow !== 'none', 'Selection is unclear')
      await row('release-check').hover()
      assert((await style('release-check')).background !== childStyle.background, 'Hover missing')
      await row('release-check').click()
      await page.mouse.move(1100, 700)
      assert((await style('release')).background === childStyle.background, 'Parent and child base tints differ')
      assert((await style('release-check')).background === selected.background, 'Child selection loses family color')
      await row('router').focus()
      await page.keyboard.press('Tab')
      await page.keyboard.press('Shift+Tab')
      assert((await style('router')).outline === 'solid', 'Keyboard focus missing')
      await row('release').click()
      await row('release').evaluate(el => el.blur())
      await page.mouse.move(1100, 700)
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Horizontal overflow')
      await page.screenshot({path:`output/playwright/sidebar-family-colors/${theme}-${width}-relay-only.png`})
    }
    await page.goto(`${base}?theme=${theme}&layout=workspace`)
    await row('release').waitFor()
    assert((await style('release-check')).background === (await style('release-docs')).background, 'Workspace child tint differs')
  }
  assert(errors.length === 0, errors.join('\n'))
  console.log('Verified relay-only tints, ordinary base/hover/selection, parent/child inheritance, provider palette reuse, hover, selection, keyboard focus, workspace layout, and light/dark rendering at 1280px/980px.')
}
