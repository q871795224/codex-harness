// Opt-in native discovery probe. Temporary HOME, local rejecting API, no prompt/model call.
import { query } from '@anthropic-ai/claude-agent-sdk'
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
const root = await mkdtemp(join(tmpdir(), 'harness-claude-skill-probe-'))
const plugin = join(root, 'plugin')
await mkdir(join(plugin, '.claude-plugin'), { recursive: true })
await mkdir(join(plugin, 'skills/harness-runtime/references'), { recursive: true })
await writeFile(join(plugin, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'harness', version: '1.0.0' }))
for (const file of ['SKILL.md', 'harnessctl.py', 'references/management.md', 'references/async-waits.md', 'references/messages.md']) {
  await copyFile(new URL('../' + file, import.meta.url), join(plugin, 'skills/harness-runtime', file))
}
let requests = 0
const server = http.createServer((_request, response) => {
  requests++
  response.writeHead(400, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'Model calls forbidden in this probe' } }))
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const abortController = new AbortController()
let finish, task, timer
try {
  task = query({ prompt: (async function* () { await new Promise(resolve => { finish = resolve }) })(), options: {
    cwd: root, settingSources: [], plugins: [{ type: 'local', path: plugin }], tools: ['Skill', 'Read', 'Bash'],
    permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true, abortController,
    pathToClaudeCodeExecutable: process.env.CLAUDE_BIN || 'claude',
    env: { ...Object.fromEntries(Object.keys(process.env).map(key => [key, undefined])), PATH: process.env.PATH,
      HOME: root, CLAUDE_CONFIG_DIR: join(root, '.claude'), ANTHROPIC_API_KEY: 'fixture-not-a-secret',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CODEX_HARNESS_THREAD_ID: 'claude:fixture' },
  } })
  const commands = await Promise.race([task.supportedCommands(), new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Native initialization timed out')), 25000) })])
  const names = commands.map(command => command.name).filter(name => name.includes('harness'))
  if (!names.includes('harness:harness-runtime') || requests) throw new Error(`Unexpected discovery: ${JSON.stringify({ names, modelRequests: requests })}`)
  process.stdout.write(JSON.stringify({ nativeSkills: names, modelRequests: requests, temporaryHome: true }) + '\n')
} finally {
  clearTimeout(timer); finish?.(); abortController.abort(); task?.close()
  await task?.return?.().catch(() => {})
  await new Promise(resolve => server.close(resolve))
  await rm(root, { recursive: true, force: true })
}
