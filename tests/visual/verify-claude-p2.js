async (page) => {
  const results = []
  const check = (value, label) => { if (!value) throw Error(label); results.push(label) }
  const root = 'http://127.0.0.1:1469/tests/visual/claude-p2.html'
  await page.setViewportSize({ width: 1440, height: 950 })
  await page.goto(root)
  let input = page.getByPlaceholder('给 Claude 发送消息')
  await input.fill('@claude')
  await page.getByRole('option', { name: /types.ts/ }).waitFor()
  check(await page.getByRole('listbox').getByRole('option').count() === 5, 'Claude @ uses the shared file menu')
  await page.screenshot({ path: 'output/claude-p2/files-light.png' })
  await input.press('ArrowDown'); await input.press('Enter')
  check((await input.inputValue()).includes('[history.ts]'), 'keyboard selection creates a file chip')
  await input.press('End'); await input.pressSequentially('$')
  await page.getByRole('option', { name: /harness:harness-runtime/ }).waitFor()
  await page.screenshot({ path: 'output/claude-p2/skills-light.png' })
  await page.getByRole('option', { name: /^review/ }).click()
  await page.waitForFunction(() => document.querySelector('textarea').value.includes('$review'))
  check((await input.inputValue()).includes('$review'), 'native Skill selection creates a shared Skill chip')
  await input.press('End'); await input.pressSequentially('检查这份实现')
  check(await page.locator('.composer-reference-label').count() === 2, 'file and Skill retain separate selected occurrences')
  await page.screenshot({ path: 'output/claude-p2/selected-light.png' })
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  check(await input.inputValue() === '', 'accepted submission clears the draft')
  check(await page.getByText('/workspace/codex-harness/src/core/claude/history.ts $review 检查这份实现', { exact: true }).isVisible(), 'file path and Skill marker survive sending')
  for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width: 980, height: 700 })
    await page.goto(root + '?theme=' + theme)
    input = page.getByPlaceholder('给 Claude 发送消息')
    await input.fill('$')
    await page.getByRole('option', { name: /harness:harness-runtime/ }).waitFor()
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow: ' + theme)
    const menu = await page.getByRole('listbox').boundingBox()
    const composer = await input.boundingBox()
    check(menu && composer && menu.y >= composer.y + composer.height - 1 && menu.y + menu.height <= 700, 'shared menu stays below text within viewport: ' + theme)
    await page.screenshot({ path: 'output/claude-p2/skills-' + theme + '-compact.png' })
  }
  return { passed: results.length, results }
}
