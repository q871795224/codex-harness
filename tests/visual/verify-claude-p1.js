async (page) => {
 const results=[]
 const check=(condition,label)=>{if(!condition)throw Error(label);results.push(label)}
 const root='http://127.0.0.1:1469/tests/visual/claude-p1.html'
 await page.setViewportSize({width:1440,height:950})
 await page.goto(root)
 await page.getByRole('combobox',{name:'切换新会话工作区'}).waitFor()
 check(await page.getByRole('combobox',{name:'切换新会话工作区'}).inputValue()==='自动选择工作区','Claude starts with automatic workspace')
 await page.screenshot({path:'output/claude-p1/fresh-light.png'})
 await page.getByRole('combobox',{name:'切换新会话工作区'}).click()
 await page.getByRole('option',{name:/codex-harness/}).click()
 check(!await page.getByText('自动选择工作区',{exact:true}).isVisible(),'manual workspace selection replaces automatic state')
 await page.goto(root+'?scene=routed')
 await page.getByText('工作区路由',{exact:true}).waitFor()
 await page.getByRole('button',{name:'准',exact:true}).click()
 check(await page.getByRole('button',{name:'准',exact:true}).getAttribute('aria-pressed')==='true','shared feedback works in Claude conversation')
 await page.locator('.final-answer').hover()
 const fork=page.getByRole('button',{name:'从此处开始分叉'})
 check(await fork.isVisible(),'native Claude final answer exposes existing fork control')
 await fork.click()
 await page.getByRole('heading',{name:'补齐 Claude 会话能力 (fork)'}).waitFor()
 check(await page.getByTitle('打开分支来源会话').isVisible(),'fork displays source navigation')
 await page.screenshot({path:'output/claude-p1/fork-light.png'})
 await page.getByTitle('打开分支来源会话').click()
 check(await page.getByRole('heading',{name:'补齐 Claude 会话能力',exact:true}).isVisible(),'source navigation returns to parent')
 for(const theme of ['light','dark']){
  await page.setViewportSize({width:980,height:700})
  await page.goto(root+'?scene=wait&theme='+theme)
  await page.getByText('等待构建任务结束',{exact:true}).waitFor()
  check(await page.getByText('等待来源 Claude 会话空闲',{exact:false}).count()>0,'existing task list supports Claude source: '+theme)
  check(await page.getByRole('button',{name:'同意创建',exact:true}).isVisible(),'custom checker retains explicit approval: '+theme)
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal overflow: '+theme)
  await page.screenshot({path:'output/claude-p1/waits-'+theme+'.png'})
 }
 return {passed:results.length,results}
}
