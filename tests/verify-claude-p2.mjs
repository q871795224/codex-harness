// Opt-in end-to-end probe: installed Claude CLI + production Provider daemon.
// Temporary HOME; all model traffic terminates at a local rejecting API.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const home = await mkdtemp(join(tmpdir(), 'claude-p2-'))
const socket = join(home, 'daemon.sock')
const captures = [], messages = []
let child, client, exited
const server = http.createServer(async (request, response) => {
  let body = ''; for await (const chunk of request) body += chunk
  captures.push(JSON.parse(body))
  response.writeHead(400, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'Local fixture: model calls disabled' } }))
})
async function waitFor(read) {
  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    const result = await read(); if (result) return result
    if (child?.exitCode != null) throw new Error('Probe daemon exited')
    await delay(20)
  }
  throw new Error('Native probe timed out')
}
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  await mkdir(join(home, '.codex-harness'))
  await writeFile(join(home, '.codex-harness/secrets'), [
    'ANTHROPIC_API_KEY=fixture-not-a-secret', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.address().port}`,
    'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
  ].join('\n'))
  for (const [name, flags] of [['visible', ''], ['manual', 'disable-model-invocation: true'], ['hidden', 'user-invocable: false']]) {
    const dir = join(home, '.claude/skills', name); await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Fixture ${name}\n${flags}\n---\nSENTINEL_${name}`)
  }
  const plugin = join(home, 'plugin')
  await mkdir(join(plugin, '.claude-plugin'), { recursive: true })
  await writeFile(join(plugin, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'fixture', version: '1.0.0' }))
  await mkdir(join(plugin, 'skills/native'), { recursive: true })
  await writeFile(join(plugin, 'skills/native/SKILL.md'), '---\nname: native\ndescription: Native plugin fixture\n---\nSENTINEL_plugin')
  const image = join(home, '图 片.png')
  await writeFile(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=', 'base64'))
  child = spawn(process.execPath, [new URL('../src-tauri/claude-adapter/daemon.mjs', import.meta.url).pathname], {
    env: { HOME: home, PATH: process.env.PATH, CLAUDE_CONFIG_DIR: join(home, '.claude'),
      CODEX_HARNESS_CLAUDE_SOCKET: socket, CODEX_HARNESS_CLAUDE_PATH: process.env.CLAUDE_BIN || 'claude' },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  exited = once(child, 'exit')
  let stderr = ''; child.stderr.on('data', chunk => { stderr += chunk })
  await waitFor(async () => (await import('node:fs/promises')).stat(socket).catch(() => null))
  client = net.createConnection(socket); await once(client, 'connect')
  createInterface({ input: client }).on('line', line => messages.push(JSON.parse(line)))
  let next = 0
  async function request(method, params) {
    const id = ++next; client.write(JSON.stringify({ id, method, params }) + '\n')
    const response = await waitFor(() => messages.find(message => message.id === id))
    if (response.error) throw new Error(response.error.message)
    return response.result
  }
  const catalog = await request('provider/skills', { cwd: home, runtimePlugin: plugin })
  const names = catalog.data.map(skill => skill.name)
  assert.ok(names.includes('manual') && names.includes('visible') && names.includes('fixture:native'))
  assert.ok(!names.includes('hidden') && !names.includes('clear'))
  assert.equal(captures.length, 0, 'Discovery must not call the model')
  const files = await request('provider/files', { cwd: home, query: '图' })
  assert.equal(files.files[0].path, '图 片.png')
  await request('turn/start', { sessionId: 'probe', turnId: 'probe', cwd: home, runtimePlugin: plugin,
    permissionMode: 'bypassPermissions', input: [
      { type: 'text', text: '$manual $visible $fixture:native Do the fixture task' }, { type: 'localImage', path: image },
      ...['manual', 'visible', 'fixture:native'].map(name => ({ type: 'claudeSkill', name, cwd: home })),
    ] })
  const terminal = await waitFor(() => messages.find(message => ['turn/completed', 'turn/failed'].includes(message.method)))
  assert.ok(captures.length > 0)
  for (const capture of captures) {
    const body = JSON.stringify(capture.messages)
    for (const sentinel of ['SENTINEL_manual', 'SENTINEL_visible', 'SENTINEL_plugin', 'Do the fixture task']) assert.ok(body.includes(sentinel), sentinel)
    assert.ok(body.includes('"type":"image"'))
  }
  const status = await request('session/status', { sessionId: 'probe' })
  const history = await request('session/history', { cwd: home, providerSessionId: status.providerSessionId })
  const users = history.messages.filter(message => message.type === 'user')
  assert.equal(users.length, 1, 'Preparation appends should not create extra UI turns')
  assert.ok(JSON.stringify(users[0]).includes('Do the fixture task'))
  assert.equal(messages.filter(message => ['turn/completed', 'turn/failed'].includes(message.method)).length, 1)
  await rm(join(home, '.claude/skills/visible'), { recursive: true })
  const requestsBefore = captures.length
  await assert.rejects(request('turn/start', { sessionId: 'probe', turnId: 'removed', cwd: home, runtimePlugin: plugin,
    permissionMode: 'bypassPermissions', input: [{ type: 'text', text: '$visible' },
      { type: 'claudeSkill', name: 'visible', cwd: home }] }), /已不可用/)
  assert.equal(captures.length, requestsBefore, 'Removed skills must fail before model submission')
  await request('turn/start', { sessionId: 'probe', turnId: 'reuse', cwd: home, runtimePlugin: plugin,
    permissionMode: 'bypassPermissions', input: [{ type: 'text', text: '$manual second fixture task' },
      { type: 'claudeSkill', name: 'manual', cwd: home }] })
  await waitFor(() => messages.find(message => message.params?.turnId === 'reuse' && ['turn/completed', 'turn/failed'].includes(message.method)))
  const boundary = history.messages.findLast(message => message.type === 'assistant')
  assert.ok(boundary)
  const fork = await request('session/fork', { sessionId: 'probe', cwd: home,
    providerSessionId: status.providerSessionId, upToMessageId: boundary.uuid })
  assert.ok(typeof fork.sessionId === 'string' && fork.sessionId !== status.providerSessionId, 'Fork still works across later Skill appends')
  process.stdout.write(JSON.stringify({ discovery: 'native', manualSkill: true, multipleSkills: true, pluginSkill: true,
    images: true, reusedSkillTurn: true, forkAcrossSkillAppends: true, historyUserMessages: users.length, providerTerminal: terminal.method,
    modelRequests: captures.length, modelDestination: 'localhost rejecting fixture only', temporaryHome: true }) + '\n')
} finally {
  client?.destroy(); child?.kill('SIGTERM'); await exited
  await new Promise(resolve => server.close(resolve))
  await rm(home, { recursive: true, force: true })
}
