async (page) => {
  const base = 'http://127.0.0.1:1451/tests/visual/relay-dock.html'
  const assert = (condition, message) => { if (!condition) throw new Error(message) }
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  for (const theme of ['dark', 'light']) {
    for (const width of [1440, 980]) {
      await page.setViewportSize({ width, height: width === 980 ? 640 : 800 })
      const contentBounds = () => page.evaluate(() => Object.fromEntries(
        ['.thread-header', '.tab-bar', '.message-column', '.input-column'].map(selector => {
          const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect()
          return [selector, [x, y, width, height]]
        })
      ))
      await page.goto(`${base}?theme=${theme}&scene=plain`)
      await page.locator('.input-column').waitFor()
      const baseline = await contentBounds()
      const checkContent = async () => {
        const current = await contentBounds()
        for (const selector of Object.keys(baseline)) {
          assert(current[selector].every((value, i) => value === baseline[selector][i]), `${selector} moved at ${width}px: ${current[selector]} vs ${baseline[selector]}`)
        }
      }
      await page.goto(`${base}?theme=${theme}`)
      await page.getByRole('navigation', { name: '子会话', exact: true }).waitFor()
      const checkBounds = async () => {
        const bounds = await page.evaluate(() => {
          const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON()
          return { dock: rect('.relay-dock'), input: rect('.input-column'), tabs: rect('.tab-bar'), scrollWidth: document.documentElement.scrollWidth, width: innerWidth }
        })
        assert(bounds.dock.right <= bounds.width, 'Dock outside window')
        await checkContent()
        assert(bounds.tabs.right >= bounds.dock.right, 'Tabs lost their full width')
        assert(bounds.scrollWidth <= bounds.width, 'Horizontal overflow')
        assert(await page.getByRole('combobox', { name: '审批模式' }).evaluate(field => field.getBoundingClientRect().width) >= 30, 'Composer controls collapsed')
        const send = await page.getByRole('button', { name: '发送消息', exact: true }).boundingBox()
        assert(send.x + send.width <= bounds.input.right, 'Send button escaped composer')
      }
      await checkBounds()
      const summary = page.locator('.relay-dock summary')
      await summary.focus()
      await page.keyboard.press('Enter')
      assert(!(await page.locator('.relay-dock-entries').isVisible()), 'List did not collapse')
      await checkContent()
      await page.keyboard.press('Enter')
      await page.locator('.relay-dock-entries').waitFor()
      const styles = await page.locator('.relay-dock-entries > button').evaluateAll(buttons => buttons.map(button => {
        const style = getComputedStyle(button)
        return { border: style.borderTopStyle, shadow: style.boxShadow, background: style.backgroundColor, text: button.querySelector('.relay-dock-title').getBoundingClientRect().toJSON(), row: button.getBoundingClientRect().toJSON() }
      }))
      assert(styles[0].border === 'none' && styles.slice(1).every(style => style.border === 'dashed'), 'Dashed separators must only appear between children')
      assert(styles.every(style => style.shadow === 'none' && style.background === 'rgba(0, 0, 0, 0)'), 'Rows have card surfaces')
      assert(styles.every(style => style.text.right <= style.row.right), 'Long title escaped its row')
      await page.mouse.move(0, 0)
      await page.screenshot({ path: `output/playwright/relay-dock-${theme}-${width}-parent.png` })
      await page.getByTitle('检查兼容性与回归结果', { exact: true }).click()
      await page.getByRole('navigation', { name: '所属路由会话', exact: true }).waitFor()
      assert(await page.getByLabel('运行中').count() === 1, 'Parent running status missing')
      await checkBounds()
      await page.mouse.move(0, 0)
      await page.screenshot({ path: `output/playwright/relay-dock-${theme}-${width}-child.png` })
      await page.getByTitle('返回路由会话：发布协调与进展汇总').click()
      assert(await page.getByRole('navigation', { name: '子会话', exact: true }).count() === 1, 'Return did not navigate to parent')
      for (const [attribute, value] of [['data-tab-focused', 'true'], ['data-interface-mode', 'team']]) {
        const original = await page.locator('.app-shell').getAttribute(attribute)
        await page.locator('.app-shell').evaluate((shell, { attribute, value }) => shell.setAttribute(attribute, value), { attribute, value })
        assert(!(await page.locator('.relay-dock').isVisible()), 'Dock visible in a hidden mode')
        await page.locator('.app-shell').evaluate((shell, { attribute, original }) => original === null ? shell.removeAttribute(attribute) : shell.setAttribute(attribute, original), { attribute, original })
      }
    }
  }
  assert(errors.length === 0, errors.join('\n'))
  console.log('Verified both themes at 1440px and 980px: separators, long titles, parent/child navigation, status, content bounds, hidden modes.')
}
