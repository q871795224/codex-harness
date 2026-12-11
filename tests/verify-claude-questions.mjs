// Opt-in real CLI/SDK + production daemon probe. No remote model: a localhost
// scripted Messages API emits AskUserQuestion and captures its native result.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, writeFile, stat, rm } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
const home = await mkdtemp(join(tmpdir(), 'claude-question-'))
const socket = join(home, 'daemon.sock'), messages = [], results = []
const questions = [
  { question: 'Choose fixture scope?', header: 'Scope', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }], multiSelect: true },
  { question: 'Choose fixture mode?', header: 'Mode', options: [{ label: 'X', description: 'x' }, { label: 'Y', description: 'y' }], multiSelect: false },
]
let child, client, exited, current, stderr = ''
const server = http.createServer(async (request, response) => {
  let raw = ''; for await (const chunk of request) raw += chunk
  const body = JSON.parse(raw); current.push(body)
  const ask = current.length === 1
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  const event = (name, data) => response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
  event('message_start', { type: 'message_start', message: { id: `fixture-${current.length}`, type: 'message', role: 'assistant', model: 'claude-sonnet-4-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } })
  event('content_block_start', { type: 'content_block_start', index: 0, content_block: ask ? { type: 'tool_use', id: 'question_fixture', name: 'AskUserQuestion', input: {} } : { type: 'text', text: '' } })
  event('content_block_delta', { type: 'content_block_delta', index: 0, delta: ask ? { type: 'input_json_delta', partial_json: JSON.stringify({ questions }) } : { type: 'text_delta', text: 'Fixture complete' } })
  event('content_block_stop', { type: 'content_block_stop', index: 0 })
  event('message_delta', { type: 'message_delta', delta: { stop_reason: ask ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })
  event('message_stop', { type: 'message_stop' }); response.end()
})
async function waitFor(read) {
  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    const result = await read(); if (result) return result
    if (child?.exitCode != null) throw Error('Probe daemon exited: ' + stderr.slice(-400))
    await delay(20)
  }
  throw Error('Native question probe timed out: ' + stderr.slice(-400))
}
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  await mkdir(join(home, '.codex-harness'))
  await writeFile(join(home, '.codex-harness/secrets'), [
    'ANTHROPIC_API_KEY=fixture', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.address().port}`, 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
  ].join('\n'))
  child = spawn(process.execPath, [new URL('../src-tauri/claude-adapter/daemon.mjs', import.meta.url).pathname], {
    env: { HOME: home, PATH: process.env.PATH, CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HARNESS_CLAUDE_SOCKET: socket, CODEX_HARNESS_CLAUDE_PATH: process.env.CLAUDE_BIN || 'claude' },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  exited = once(child, 'exit'); child.stderr.on('data', chunk => { stderr += chunk })
  await waitFor(() => stat(socket).catch(() => null))
  client = net.createConnection(socket); await once(client, 'connect')
  createInterface({ input: client }).on('line', line => messages.push(JSON.parse(line)))
  let next = 0
  async function request(method, params = {}) {
    const id = ++next; client.write(JSON.stringify({ id, method, params }) + '\n')
    const response = await waitFor(() => messages.find(message => message.id === id))
    if (response.error) throw Error(response.error.message)
    return response.result
  }
  for (const [mode, action] of [['default', 'answer'], ['bypassPermissions', 'answer'], ['bypassPermissions', 'skip'], ['bypassPermissions', 'stop']]) {
    current = []
    const sessionId = `probe-${mode}-${action}`, turnId = sessionId
    await request('turn/start', { sessionId, turnId, cwd: home, permissionMode: mode, input: [{ type: 'text', text: 'Ask the fixture questions' }] })
    const event = await waitFor(() => messages.find(message => message.method === 'approval/requested' && message.params.sessionId === sessionId))
    assert.equal(event.params.toolName, 'AskUserQuestion')
    assert.equal(current.length, 1, 'The model must wait for the user')
    assert.ok(current[0].tools.some(tool => tool.name === 'AskUserQuestion'), 'Tool must be visible even in bypass mode')
    const locator = { sessionId, turnId, requestId: event.params.requestId }
    assert.ok(await request('question/pending', locator))
    assert.equal((await request('initialize')).pendingApprovals.length, 1)
    assert.equal(await request('question/pending', { ...locator, sessionId: 'wrong-session' }), null)
    if (action === 'answer') {
      await assert.rejects(request('approval/respond', { requestId: locator.requestId, allow: true, updatedInput: { answers: {} } }), /请回答所有/)
      await request('approval/respond', { requestId: locator.requestId, allow: true, updatedInput: { answers: { 'Choose fixture scope?': 'A, B, custom', 'Choose fixture mode?': 'X' } } })
    } else if (action === 'skip') await request('approval/respond', { requestId: locator.requestId, allow: false })
    else await request('turn/interrupt', { sessionId })
    const terminal = await waitFor(() => messages.find(message => message.params?.turnId === turnId && ['turn/completed', 'turn/failed', 'turn/interrupted'].includes(message.method)))
    assert.equal(terminal.method, action === 'stop' ? 'turn/interrupted' : 'turn/completed')
    assert.equal(await request('question/pending', locator), null)
    if (action !== 'stop') {
      const output = current[1].messages.flatMap(message => Array.isArray(message.content) ? message.content : []).find(block => block.type === 'tool_result')
      assert.ok(output)
      assert.ok(JSON.stringify(output).includes(action === 'skip' ? '用户跳过' : 'A, B, custom'))
    }
    await assert.rejects(request('approval/respond', { requestId: locator.requestId, allow: true }), /已不存在/)
    results.push({ mode, action, nativeToolVisible: true, modelRequests: current.length, terminal: terminal.method })
  }
  current = []
  await request('turn/start', { sessionId: 'probe-relay', turnId: 'probe-relay', cwd: home,
    permissionMode: 'bypassPermissions', relayInstructions: 'Use only the available relay tools.',
    input: [{ type: 'text', text: 'Fixture relay isolation' }] })
  await waitFor(() => messages.find(message => message.params?.turnId === 'probe-relay' && ['turn/completed', 'turn/failed'].includes(message.method)))
  assert.ok(!current[0].tools?.some(tool => tool.name === 'AskUserQuestion'), 'Relay must retain its restricted tool catalog')
  assert.ok(!messages.some(message => message.method === 'approval/requested' && message.params.sessionId === 'probe-relay'))
  results.push({ mode: 'relay', nativeToolVisible: false })
  console.log(JSON.stringify({ temporaryHome: true, modelDestination: 'localhost scripted fixture only', results }))
} finally {
  client?.destroy(); child?.kill('SIGTERM'); await exited
  await new Promise(resolve => server.close(resolve))
  await rm(home, { recursive: true, force: true })
}
