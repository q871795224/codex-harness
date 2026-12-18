async (page) => {
  const assert = (value, message) => { if (!value) throw new Error(message) }
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const base = 'http://127.0.0.1:1472/tests/visual/sidebar-family-colors.html'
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
      const parents = ['router','sidebar','pet','api','cost','skills']
      const surfaces = await Promise.all(parents.map(async id => (await style(id)).background))
      assert(new Set([childStyle.background,...surfaces]).size === 7, 'Seven families must have distinct colors')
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
      await page.screenshot({path:`output/playwright/sidebar-family-colors/${theme}-${width}-distinct.png`})
    }
    await page.goto(`${base}?theme=${theme}&layout=workspace`)
    await row('release').waitFor()
    assert((await style('release-check')).background === (await style('release-docs')).background, 'Workspace child tint differs')
  }
  assert(errors.length === 0, errors.join('\n'))
  console.log('Verified 7 colors, parent/child inheritance, provider palette reuse, hover, selection, keyboard focus, workspace layout, and light/dark rendering at 1280px/980px.')
}
