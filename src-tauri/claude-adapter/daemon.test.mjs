import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { setTimeout } from 'node:timers/promises'

// The copied daemon falls back to this SDK fixture, never the real SDK or a model.
const sdkFixture = `
import { execFileSync } from 'node:child_process'
const history = []
export async function getSessionMessages() { return history }
export function query({ prompt, options }) {
  const snapshot = execFileSync(process.execPath, ['-e',
    'console.log(JSON.stringify(Object.fromEntries(["DB_PASSWORD", "ENV", "UNCONFIGURED_SECRET", "LANG", "CLAUDE_AGENT_SDK_CLIENT_APP"].map(key => [key, process.env[key] ?? null]))))'
  ], { env: options.env, encoding: 'utf8' }).trim()
  return {
    async *[Symbol.asyncIterator]() {
      for await (const message of prompt) {
        history.push({ ...message, session_id: 'fixture-session' })
        yield { type: 'result', subtype: 'success', session_id: 'fixture-session', user_message_uuid: message.uuid, result: snapshot }
        yield { type: 'system', subtype: 'session_state_changed', state: 'idle' }
      }
    },
    async initializationResult() { return { models: [{ value: 'fixture', description: snapshot }] } },
    async reloadSkills() { return {skills:[{name:'fixture-skill'}]} },
    async supportedCommands() { return [{ name: 'fixture-skill', description: 'Fixture skill', argumentHint: 'file' }] },
    async getContextUsage() { return { model: snapshot } },
  }
}
`

async function waitFor(read) {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    const value = await read()
    if (value) return value
    await setTimeout(10)
  }
  throw new Error('Timed out waiting for fixture daemon')
}

async function fixture(t, sdkSource = sdkFixture, cliSource) {
  const home = await mkdtemp(join(tmpdir(), 'claude-env-'))
  const secrets = join(home, '.codex-harness', 'secrets')
  const socketPath = join(home, 'daemon.sock')
  await mkdir(join(home, '.codex-harness'))
  await mkdir(join(home, 'node_modules'))
  await symlink(new URL('../../node_modules/zod', import.meta.url), join(home, 'node_modules/zod'))
  await copyFile(new URL('./daemon.mjs', import.meta.url), join(home, 'daemon.mjs'))
  await writeFile(join(home, 'sdk.mjs'), sdkSource)
  if (cliSource) {
    await writeFile(join(home, 'cli.mjs'), cliSource)
    await chmod(join(home, 'cli.mjs'), 0o700)
  }
  const child = spawn(process.execPath, [join(home, 'daemon.mjs')], {
    env: {
      HOME: home,
      PATH: process.env.PATH,
      LANG: 'fixture-lang',
      DB_PASSWORD: 'discard-this-inherited-value',
      UNCONFIGURED_SECRET: 'discard-this-too',
      CODEX_HARNESS_CLAUDE_SOCKET: socketPath,
      ...(cliSource ? { CODEX_HARNESS_CLAUDE_PATH: join(home, 'cli.mjs') } : {}),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  const exited = once(child, 'exit')
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  let client
  t.after(async () => {
    client?.destroy()
    child.kill('SIGTERM')
    await exited
    await rm(home, { recursive: true, force: true })
  })
  await waitFor(async () => {
    if (child.exitCode !== null) throw new Error(`Fixture daemon exited: ${stderr}`)
    return stat(socketPath).catch(() => null)
  })
  client = net.createConnection(socketPath)
  await once(client, 'connect')
  const messages = []
  const lines = createInterface({ input: client })
  lines.on('line', (line) => messages.push(JSON.parse(line)))
  let nextId = 0
  async function request(method, params = {}) {
    const id = ++nextId
    client.write(`${JSON.stringify({ id, method, params })}\n`)
    const response = await waitFor(() => messages.find((message) => message.id === id))
    if (response.error) throw new Error(response.error.message)
    return response.result
  }
  return {
    home,
    socketPath,
    disconnect() { client.destroy() },
    secrets,
    exited,
    request,
    messages,
    reply(id, result) { client.write(`${JSON.stringify({id, result})}\n`) },
    async turn() {
      const turnId = `turn-${nextId}`
      await request('turn/start', { sessionId: 'session', turnId, cwd: home, input: [{ type: 'text', text: 'fixture' }] })
      const event = await waitFor(() => messages.find((message) =>
        message.params?.turnId === turnId && ['turn/completed', 'turn/failed'].includes(message.method)))
      assert.equal(event.method, 'turn/completed', event.params.message)
      return JSON.parse(event.params.result)
    },
    async models(cwd = home) {
      const result = await request('provider/models', { cwd })
      return JSON.parse(result.models[0].description)
    },
  }
}

test('passes explicitly configured values to Claude subprocesses after startup filtering', async (t) => {
  const daemon = await fixture(t)
  await writeFile(daemon.secrets, '\n # comment\r\ninvalid\n = ignored\n DB_PASSWORD = first \r\nDB_PASSWORD = local=p@ss$(literal)#text\nENV=dev\nLANG=file-lang\nCLAUDE_AGENT_SDK_CLIENT_APP=file-client\n')
  assert.deepEqual(await daemon.turn(), {
    DB_PASSWORD: 'local=p@ss$(literal)#text',
    ENV: 'dev',
    UNCONFIGURED_SECRET: null,
    LANG: 'fixture-lang',
    CLAUDE_AGENT_SDK_CLIENT_APP: 'codex-harness',
  })
})

test('lists native activity timestamps and stamps live turns', async (t) => {
  const daemon = await fixture(t, sdkFixture + `
history.push({ type: 'assistant', timestamp: '1970-01-01T00:00:00.100Z' })
export async function listSessions({ dir, includeWorktrees }) {
  if (dir !== process.env.HOME || includeWorktrees !== false) throw new Error('unexpected activity scope')
  return [{ sessionId: 'fixture-session', lastModified: 123 }, { sessionId: 'external', lastModified: 456 }]
}
`)
  const params = { cwd: daemon.home, registered: { 'fixture-session': 1 } }
  assert.deepEqual(await daemon.request('sessions/activity', params), { 'fixture-session': 100 })
  assert.deepEqual(await daemon.request('sessions/activity', { ...params, registered: { 'fixture-session': 124 } }), {})
  const before = Date.now()
  await daemon.turn()
  const start = daemon.messages.find(event => event.method === 'turn/started')
  const end = daemon.messages.find(event => event.method === 'turn/completed')
  assert.ok(Number.isSafeInteger(start.params.updatedAt) && start.params.updatedAt >= before)
  assert.ok(Number.isSafeInteger(end.params.updatedAt) && end.params.updatedAt >= start.params.updatedAt)
})

test('project tools use provider identity and return native results without rewriting input, including resume', async t => {
  const sdkUrl = new URL('../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs', import.meta.url).href
  const daemon = await fixture(t, `
import { createSdkMcpServer } from ${JSON.stringify(sdkUrl)}
export { createSdkMcpServer }
let queries = 0
export function query({prompt, options}) {
  const queryNumber = ++queries
  return { async *[Symbol.asyncIterator]() {
    const responses = new Map()
    const transport = { start:async()=>{}, close:async()=>{}, send:async msg => { responses.set(msg.id, msg) } }
    await options.mcpServers.harness.instance.connect(transport)
    let id = 0
    async function call(method, params) {
      const current = ++id
      transport.onmessage({jsonrpc:'2.0',id:current,method,params})
      while (!responses.has(current)) await new Promise(resolve => setTimeout(resolve, 1))
      const response = responses.get(current)
      if(response.error) throw new Error(JSON.stringify(response.error))
      return response.result
    }
    const listed = await call('tools/list', {})
    for await (const message of prompt) {
      const result = await call('tools/call', {name:'harness_project_read',arguments:{}})
      const invalid = await call('tools/call', {name:'harness_project_read',arguments:{threadId:'other'}})
      yield {type:'result',subtype:'success',session_id:'native-session',user_message_uuid:message.uuid,
        result:JSON.stringify({result,invalid,tools:listed.tools,allowed:options.allowedTools,plugins:options.plugins ?? [],
          resume:options.resume ?? null,content:message.message.content,queryNumber})}
      yield {type:'system',subtype:'session_state_changed',state:'idle'}
    }
  } }
}`)
  const definitions = [{name:'harness_project_read',description:'Read current project',
    inputSchema:{type:'object',properties:{},additionalProperties:false}}]
  let number = 0
  async function turn(sessionId, extra = {}) {
    const turnId = `project-${++number}`
    await daemon.request('turn/start', {sessionId,turnId,cwd:daemon.home,
      input:[{type:'text',text:'original request'}],projectTools:definitions,...extra})
    const rpc = await waitFor(() => daemon.messages.find(message =>
      message.method === 'project/toolCall' && message.params.turnId === turnId))
    assert.equal(rpc.params.threadId, sessionId)
    assert.equal(rpc.params.callId, rpc.id)
    assert.equal(rpc.params.tool, 'harness_project_read')
    assert.deepEqual(rpc.params.arguments, {})
    daemon.reply(rpc.id, {success:true,contentItems:[{type:'inputText',text:`document for ${sessionId}`}]})
    const event = await waitFor(() => daemon.messages.find(message =>
      message.method === 'turn/completed' && message.params.turnId === turnId))
    const result = JSON.parse(event.params.result)
    assert.equal(result.result.content[0].text, `document for ${sessionId}`)
    assert.equal(result.result.isError, false)
    assert.equal(result.invalid.isError, true, 'identity arguments must not reach the native host')
    assert.deepEqual(result.plugins, [])
    assert.deepEqual(result.allowed, ['mcp__harness__harness_project_read'])
    assert.equal(daemon.messages.filter(message => message.method === 'project/toolCall' && message.params.turnId === turnId).length, 1)
    return result
  }
  const first = await turn('claude:alpha')
  assert.equal(first.content, 'original request')
  assert.deepEqual(first.tools.map(tool => tool.name), ['harness_project_read'])
  const next = await turn('claude:alpha')
  assert.equal(next.queryNumber, first.queryNumber)
  const resumed = await turn('claude:alpha', {providerSessionId:'native-session',effort:'high'})
  assert.notEqual(resumed.queryNumber, first.queryNumber)
  assert.equal(resumed.resume, 'native-session')
  await turn('claude:beta')
  const events = daemon.messages.filter(message => message.method === 'message/user')
  assert.ok(events.every(event => JSON.stringify(event.params.content) === JSON.stringify([{type:'text',text:'original request'}])))
})

test('Claude relays expose only the configured routing tools and use the current turn for callbacks', async t => {
  const sdkUrl = new URL('../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs', import.meta.url).href
  const daemon = await fixture(t, `
export { createSdkMcpServer } from ${JSON.stringify(sdkUrl)}
export function query({prompt, options}) {
  return { async *[Symbol.asyncIterator]() {
    const responses = new Map()
    const transport = { start:async()=>{}, close:async()=>{}, send:async msg => { responses.set(msg.id, msg) } }
    await options.mcpServers.harness.instance.connect(transport)
    let id = 0
    for await (const message of prompt) {
      const current = ++id
      const text = message.message.content
      const call = text === 'wait' ? {name:'harness_session_wait',arguments:{}} : text.startsWith('harness-message://')
        ? {name:'harness_session_read_reference',arguments:{reference:text,history:true}}
        : {name:'harness_session_spawn',arguments:{task:text}}
      transport.onmessage({jsonrpc:'2.0',id:current,method:'tools/call',params:call})
      while (!responses.has(current)) await new Promise(resolve => setTimeout(resolve, 1))
      yield {type:'result',subtype:'success',session_id:'native-relay',user_message_uuid:message.uuid,
        result:JSON.stringify({toolResult:responses.get(current).result, tools:options.tools,
          allowed:options.allowedTools, snapshot:options.extraArgs?.['system-prompt-snapshot'], instructions:options.systemPrompt, resume:options.resume ?? null,
          settingSources:options.settingSources, gateway:options.env.ANTHROPIC_BASE_URL,
          token:options.env.ANTHROPIC_AUTH_TOKEN, path:options.env.PATH})}
      yield {type:'system',subtype:'session_state_changed',state:'idle'}
    }
  } }
}`, '#!/bin/sh\necho "--system-prompt-snapshot <on|off>"')
  assert.equal((await daemon.request('initialize')).relayWait, true)
  await mkdir(join(daemon.home, '.claude'))
  await writeFile(join(daemon.home, '.claude', 'settings.json'), JSON.stringify({
    env: {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:15721',
      ANTHROPIC_AUTH_TOKEN: 'fixture-token',
      PATH: '/settings-path',
    },
  }))
  const projectTools = [
    {name:'harness_session_spawn',description:'Delegate',inputSchema:{type:'object',
      properties:{task:{type:'string'}},required:['task'],additionalProperties:false}},
    {name:'harness_session_wait',description:'Wait',inputSchema:{type:'object',properties:{},additionalProperties:false}},
    {name:'harness_session_read_reference',description:'Read a copied message',inputSchema:{type:'object',
      properties:{reference:{type:'string'},history:{type:'boolean'}},required:['reference'],additionalProperties:false}},
  ]
  const instructions = 'Use harness_session_spawn or harness_session_read_reference.'
  const reference = 'harness-message://codex/other/turn/item'
  for (const [turnId, text, extra] of [
    ['turn-1', 'Original user request', {}],
    ['turn-2', 'Harness 路由回调：子会话已完成', {providerSessionId:'native-relay',effort:'high'}],
    ['turn-wait', 'wait', {providerSessionId:'native-relay',effort:'high'}],
    ['turn-3', reference, {providerSessionId:'native-relay',effort:'high'}],
  ]) {
    await daemon.request('turn/start', {sessionId:'claude:relay',turnId,cwd:daemon.home,
      input:[{type:'text',text}],projectTools,relayInstructions:turnId === 'turn-1' ? instructions : instructions + ' Updated.',...extra})
    const rpc = await waitFor(() => daemon.messages.find(event => event.method === 'relay/toolCall' && event.params.turnId === turnId))
    const isReference = text === reference
    assert.deepEqual(rpc.params, {threadId:'claude:relay',turnId,callId:rpc.id,
      tool:text === 'wait' ? 'harness_session_wait' : isReference ? 'harness_session_read_reference' : 'harness_session_spawn',
      arguments:text === 'wait' ? {} : isReference ? {reference,history:true} : {task:text},
    })
    if (turnId === 'turn-1') {
      assert.deepEqual(await daemon.request('turn/start', {sessionId:'claude:relay',turnId:'busy-callback',cwd:daemon.home,
        input:[{type:'text',text:'defer'}],projectTools,relayInstructions:instructions,relayContinuation:true}),
      {accepted:false,reason:'busy'})
      assert.ok(!daemon.messages.some(event => event.params?.turnId === 'busy-callback'))
    }
    const toolText = isReference ? '{"message":{"text":"Referenced Codex answer"}}' : 'Codex child dispatched'
    daemon.reply(rpc.id, {success:true,contentItems:[{type:'inputText',text:toolText}]})
    const event = await waitFor(() => daemon.messages.find(event => event.method === 'turn/completed' && event.params.turnId === turnId))
    const result = JSON.parse(event.params.result)
    assert.deepEqual(result.settingSources, [])
    assert.equal(result.gateway, turnId === 'turn-1' ? 'http://127.0.0.1:15721' : 'https://explicit.example')
    assert.equal(result.token, turnId === 'turn-1' ? 'fixture-token' : undefined)
    assert.equal(result.path, process.env.PATH)
    assert.deepEqual(result.tools, [])
    assert.deepEqual(result.allowed, ['mcp__harness__harness_session_spawn', 'mcp__harness__harness_session_wait', 'mcp__harness__harness_session_read_reference'])
    assert.equal(result.snapshot, 'off')
    assert.equal(result.instructions, instructions.replaceAll('harness_session_', 'mcp__harness__harness_session_') + (turnId === 'turn-1' ? '' : ' Updated.'))
    assert.equal(result.resume, extra.providerSessionId ?? null)
    assert.equal(result.toolResult.content[0].text, toolText)
    if (turnId === 'turn-1') await writeFile(daemon.secrets, 'ANTHROPIC_BASE_URL=https://explicit.example')
  }
  assert.ok(!daemon.messages.some(event => event.method === 'project/toolCall'))
})

test('project callbacks stay on the initiating connection and disconnected writes are not replayed', async t => {
  const daemon = await fixture(t, `
export function createSdkMcpServer(config) { return config }
export function query({prompt, options}) {
  return { async *[Symbol.asyncIterator]() {
    for await (const message of prompt) {
      const result = await options.mcpServers.harness.tools[0].handler({section:'log',content:'write'})
      yield {type:'result',subtype:'success',user_message_uuid:message.uuid,result:JSON.stringify(result)}
      yield {type:'system',subtype:'session_state_changed',state:'idle'}
    }
  } }
}`)
  const observer = net.createConnection(daemon.socketPath)
  await once(observer, 'connect')
  t.after(() => observer.destroy())
  const observations = []
  createInterface({input:observer}).on('line', line => observations.push(JSON.parse(line)))
  const projectTools = [{name:'harness_project_propose',description:'Propose',inputSchema:{type:'object',
    properties:{section:{type:'string'},content:{type:'string'}},required:['section','content'],additionalProperties:false}}]
  await daemon.request('turn/start', {sessionId:'claude:owner',turnId:'write-1',cwd:daemon.home,
    input:[{type:'text',text:'write'}],projectTools})
  const rpc = await waitFor(() => daemon.messages.find(message => message.method === 'project/toolCall'))
  observer.write(`${JSON.stringify({id:rpc.id,result:{success:true,contentItems:[{text:'forged'}]}})}\n`)
  // A normal request acts as a barrier after the forged response on this socket.
  observer.write(`${JSON.stringify({id:1000,method:'runtime/status'})}\n`)
  await waitFor(() => observations.find(message => message.id === 1000))
  assert.ok(!observations.some(message => message.method === 'project/toolCall'))
  assert.ok(!observations.some(message => message.method === 'turn/completed'))
  daemon.reply(rpc.id, {success:false,contentItems:[{type:'inputText',text:'revision conflict'}]})
  const first = await waitFor(() => observations.find(message => message.method === 'turn/completed'))
  assert.deepEqual(JSON.parse(first.params.result), {isError:true,content:[{type:'text',text:'revision conflict'}]})
  await daemon.request('turn/start', {sessionId:'claude:owner',turnId:'write-2',cwd:daemon.home,
    input:[{type:'text',text:'write again'}],projectTools})
  await waitFor(() => daemon.messages.find(message => message.method === 'project/toolCall' && message.params.turnId === 'write-2'))
  daemon.disconnect()
  const disconnected = await waitFor(() => observations.find(message => message.method === 'turn/completed' && message.params.turnId === 'write-2'))
  assert.equal(JSON.parse(disconnected.params.result).isError, true)
  assert.match(JSON.parse(disconnected.params.result).content[0].text, /结果未知/)
  assert.ok(!observations.some(message => message.method === 'project/toolCall'), 'writes must never be resent to another client')
})

test('uses the same unique prompt UUID for live events and SDK history, including repeated input', async (t) => {
  const daemon = await fixture(t)
  await daemon.turn()
  await daemon.turn()
  const events = daemon.messages.filter((message) => message.method === 'message/user')
  const history = await daemon.request('session/history', { providerSessionId: 'fixture-session' })
  assert.equal(events.length, 2)
  assert.equal(history.messages.length, 2)
  assert.deepEqual(history.messages.map((message) => message.uuid), events.map((event) => event.params.providerMessageId))
  assert.notEqual(history.messages[0].uuid, history.messages[1].uuid)
  assert.match(history.messages[0].uuid, /^[0-9a-f-]{36}$/)
})

test('lists the SDK command surface without submitting a model prompt', async (t) => {
  const daemon = await fixture(t)
  const result = await daemon.request('provider/skills', { cwd: '/fixture' })
  assert.equal(result.complete, false)
  assert.deepEqual(result.data, [{ name: 'fixture-skill', description: 'Fixture skill', argumentHint: 'file' }])
})

test('exposes the native assistant UUID for durable message references', async t => {
  const daemon = await fixture(t, `
export function query({prompt}) {
  return { async *[Symbol.asyncIterator]() {
    for await (const message of prompt) {
      yield {type:'assistant', uuid:'native-answer', message:{content:[{type:'text',text:'answer'}]}}
      yield {type:'result', subtype:'success', user_message_uuid:message.uuid, result:'{}'}
      yield {type:'system', subtype:'session_state_changed', state:'idle'}
    }
  } }
}`)
  await daemon.turn()
  const answer = daemon.messages.find(message => message.method === 'message/completed')
  assert.equal(answer.params.providerMessageId, 'native-answer')
  assert.equal(answer.params.text, 'answer')
})

test('reloads edits, empty values, and removals without restarting the daemon', async (t) => {
  const daemon = await fixture(t)
  await writeFile(daemon.secrets, 'DB_PASSWORD=first\nENV=dev')
  assert.equal((await daemon.turn()).DB_PASSWORD, 'first')
  await writeFile(daemon.secrets, 'DB_PASSWORD=second')
  assert.equal((await daemon.turn()).DB_PASSWORD, 'second')
  assert.equal((await daemon.turn()).ENV, null)
  await writeFile(daemon.secrets, 'DB_PASSWORD=')
  assert.equal((await daemon.turn()).DB_PASSWORD, '')
  await rm(daemon.secrets)
  assert.equal((await daemon.turn()).DB_PASSWORD, null)
})

test('works without a secrets file and keeps unconfigured inherited values filtered', async (t) => {
  const daemon = await fixture(t)
  const environment = await daemon.turn()
  assert.equal(environment.DB_PASSWORD, null)
  assert.equal(environment.UNCONFIGURED_SECRET, null)
})

test('also injects file values for model discovery and context queries', async (t) => {
  const daemon = await fixture(t)
  await writeFile(daemon.secrets, 'DB_PASSWORD=models-value')
  assert.equal((await daemon.models()).DB_PASSWORD, 'models-value')
  await writeFile(daemon.secrets, 'DB_PASSWORD=context-value')
  const context = await daemon.request('session/context', { sessionId: 'session', providerSessionId: 'fixture-session' })
  assert.equal(JSON.parse(context.model).DB_PASSWORD, 'context-value')
})

test('reports unreadable configuration instead of silently dropping configured values', async (t) => {
  const daemon = await fixture(t)
  await mkdir(daemon.secrets)
  await assert.rejects(daemon.turn(), /无法读取 ~\/.codex-harness\/secrets/)
})

// Results deliberately do not end the output stream. This models a live SDK
// session and catches the old assumption that result and iterator EOF coincide.
const liveSdkFixture = `
import { existsSync } from 'node:fs'
import { setTimeout } from 'node:timers/promises'
let queries = 0
export async function getSessionMessages() { return [] }
export function query({ prompt, options }) {
  const queryId = ++queries
  let stopped = false
  let interrupted = false
  const output = []
  let wake
  const push = value => { output.push(value); wake?.(); wake = undefined }
  options.abortController.signal.addEventListener('abort', () => { stopped = true; wake?.() })
  return {
    async *[Symbol.asyncIterator]() {
      void (async () => {
        try {
          for await (const message of prompt) {
            if (stopped) break
            const text = message.message.content
            push({ type: 'system', subtype: 'session_state_changed', state: 'running' })
            if (text === 'crash') { stopped = true; wake?.(); break }
            if (text === 'approval') await options.canUseTool('Bash', { command: 'fixture' }, { signal: options.abortController.signal })
            if (text === 'wait') {
              while (!interrupted && !stopped) await setTimeout(5)
            }
            if (text === 'background') push({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'task' }] })
            if (text !== 'wait') push({ type: 'result', subtype: text === 'error' ? 'error_during_execution' : 'success', errors: ['fixture error'], user_message_uuid: message.uuid,
              session_id: 'provider-session', result: JSON.stringify({ queryId }), total_cost_usd: queryId === 1 ? 2 : 3 })
            if (text === 'hold-idle') {
              while (!existsSync(options.cwd + '/release-idle') && !stopped) await setTimeout(5)
            }
            push({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
            // A late duplicate result must never finish the next user turn.
            if (text === 'late-result') {
              await setTimeout(80)
              if (text === 'background') push({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'task' }] })
            if (text !== 'wait') push({ type: 'result', subtype: text === 'error' ? 'error_during_execution' : 'success', errors: ['fixture error'], user_message_uuid: message.uuid, result: 'old' })
              push({ type: 'result', subtype: 'success', result: 'synthetic old result' })
              push({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
            }
            interrupted = false
          }
        } catch { stopped = true; wake?.() }
      })()
      while (!stopped) {
        if (output.length) yield output.shift()
        else await new Promise(resolve => { wake = resolve })
      }
    },
    async interrupt() { interrupted = true },
    async initializationResult() { return {} },
    async getContextUsage() { return { totalTokens: 17, maxTokens: 100, model: 'fixture' } },
    close() { stopped = true; wake?.() },
  }
}
`

async function startLiveTurn(daemon, turnId, text = 'normal', extra = {}) {
  return daemon.request('turn/start', {
    sessionId: 'session', turnId, cwd: daemon.home,
    input: [{ type: 'text', text }], ...extra,
  })
}

async function terminalEvent(daemon, turnId) {
  return waitFor(() => daemon.messages.find(message => message.params?.turnId === turnId
    && ['turn/completed', 'turn/failed', 'turn/interrupted'].includes(message.method)))
}

test('waits for SDK idle, then accepts the next turn on the same live query', async t => {
  const daemon = await fixture(t, liveSdkFixture)
  await startLiveTurn(daemon, 'first', 'hold-idle')
  await waitFor(async () => (await daemon.request('session/status', { sessionId: 'session' })).lastResult)
  assert.equal(daemon.messages.some(message => message.method === 'turn/completed'), false)
  assert.equal((await daemon.request('session/status', { sessionId: 'session' })).active, true)
  await writeFile(join(daemon.home, 'release-idle'), '')
  assert.equal((await terminalEvent(daemon, 'first')).method, 'turn/completed')
  assert.deepEqual((await daemon.request('runtime/status')).activeTurns, [])
  await startLiveTurn(daemon, 'second')
  const second = await terminalEvent(daemon, 'second')
  assert.equal(second.method, 'turn/completed')
  assert.equal(JSON.parse(second.params.result).queryId, 1)
  assert.equal(second.params.totalCostUsd, 2, 'SDK query cost is cumulative, not additive per result')
})

test('interrupts an active turn without making the live query unusable', async t => {
  const daemon = await fixture(t, liveSdkFixture)
  await startLiveTurn(daemon, 'first', 'wait')
  await daemon.request('turn/interrupt', { sessionId: 'session' })
  assert.equal((await terminalEvent(daemon, 'first')).method, 'turn/interrupted')
  await startLiveTurn(daemon, 'second')
  assert.equal((await terminalEvent(daemon, 'second')).method, 'turn/completed')
})

test('stream exit without a result fails the active turn and allows a fresh query', async t => {
  const daemon = await fixture(t, liveSdkFixture)
  await startLiveTurn(daemon, 'first', 'crash')
  assert.equal((await terminalEvent(daemon, 'first')).method, 'turn/failed')
  assert.deepEqual((await daemon.request('runtime/status')).activeTurns, [])
  await startLiveTurn(daemon, 'second')
  assert.equal(JSON.parse((await terminalEvent(daemon, 'second')).params.result).queryId, 2)
})

test('a late result for an older input cannot complete the next active turn', async t => {
  const daemon = await fixture(t, liveSdkFixture)
  await startLiveTurn(daemon, 'first', 'late-result')
  await terminalEvent(daemon, 'first')
  await startLiveTurn(daemon, 'second', 'hold-idle')
  await setTimeout(150)
  assert.equal(daemon.messages.filter(message => message.method === 'turn/completed').length, 1)
  assert.equal((await daemon.request('session/status', { sessionId: 'session' })).turnId, 'second')
  await writeFile(join(daemon.home, 'release-idle'), '')
  await terminalEvent(daemon, 'second')
})


test('uses the resumed session cost without adding the previous query again', async t => {
  const daemon = await fixture(t, liveSdkFixture)
  await startLiveTurn(daemon, 'first', 'normal', { model: 'one' })
  await terminalEvent(daemon, 'first')
  await startLiveTurn(daemon, 'second', 'normal', { model: 'two' })
  const second = await terminalEvent(daemon, 'second')
  assert.equal(JSON.parse(second.params.result).queryId, 2)
  assert.equal(second.params.totalCostUsd, 3)
})

test('preserves background work and refuses configuration changes until it finishes', async t => {
  const daemon = await fixture(t, liveSdkFixture)
  await startLiveTurn(daemon, 'first', 'background', { model: 'one' })
  await terminalEvent(daemon, 'first')
  await assert.rejects(startLiveTurn(daemon, 'rejected', 'normal', { model: 'two' }), /后台任务仍在运行/)
  assert.deepEqual((await daemon.request('runtime/status')).activeTurns, [])
  await startLiveTurn(daemon, 'second', 'normal', { model: 'one' })
  assert.equal(JSON.parse((await terminalEvent(daemon, 'second')).params.result).queryId, 1)
})

test('reports background activity after turn completion, including reconnect snapshots', async t => {
  const daemon = await fixture(t, liveSdkFixture)
  await startLiveTurn(daemon, 'first', 'background')
  await terminalEvent(daemon, 'first')
  const activity = { sessionId: 'session', state: 'idle', backgroundTaskCount: 1 }
  assert.deepEqual((await daemon.request('runtime/status')).sessionActivities, [activity])
  assert.deepEqual((await daemon.request('initialize')).sessionActivities, [activity])
  assert.ok(daemon.messages.some(message => message.method === 'session/activity'
    && message.params.backgroundTaskCount === 1))
})

test('reports a runtime id derived from the loaded daemon and SDK files', async t => {
  const daemon = await fixture(t, liveSdkFixture)
  const digest = async name => createHash('sha256').update(await readFile(join(daemon.home, name))).digest('hex')
  const { runtimeId } = await daemon.request('initialize')
  assert.equal(runtimeId, `${await digest('daemon.mjs')}:${await digest('sdk.mjs')}`)
})

test('restart-when-idle keeps a running turn alive and exits only after it finishes', async t => {
  const daemon = await fixture(t, liveSdkFixture)
  await startLiveTurn(daemon, 'first', 'hold-idle')
  assert.deepEqual(await daemon.request('daemon/restartWhenIdle'), { restarting: false })
  await setTimeout(1_200)
  assert.equal((await daemon.request('session/status', { sessionId: 'session' })).active, true)
  await writeFile(join(daemon.home, 'release-idle'), '')
  assert.equal((await terminalEvent(daemon, 'first')).method, 'turn/completed')
  const [code] = await daemon.exited
  assert.equal(code, 0)
})

test('restart-when-idle exits right away when nothing is running', async t => {
  const daemon = await fixture(t, liveSdkFixture)
  assert.deepEqual(await daemon.request('daemon/restartWhenIdle'), { restarting: true })
  const [code] = await daemon.exited
  assert.equal(code, 0)
})

test('excludes ambient tasks from user activity and replaces the background task list', async t => {
  const source = liveSdkFixture.replace("tasks: [{ task_id: 'task' }]", "tasks: [{ task_id: 'watcher', ambient: true }]")
  const daemon = await fixture(t, source)
  await startLiveTurn(daemon, 'first', 'background')
  await terminalEvent(daemon, 'first')
  assert.deepEqual((await daemon.request('runtime/status')).sessionActivities,
    [{ sessionId: 'session', state: 'idle', backgroundTaskCount: 0 }])
})

test('stops background work without an active turn and leaves another session running', async t => {
  const source = liveSdkFixture.replace('    async interrupt()', `
    async stopTask(taskId) {
      if (taskId !== 'task') throw new Error('wrong task')
      push({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
    },
    async interrupt()`)
  const daemon = await fixture(t, source)
  await startLiveTurn(daemon, 'first', 'background')
  await terminalEvent(daemon, 'first')
  await startLiveTurn(daemon, 'other', 'wait', { sessionId: 'other-session' })
  await daemon.request('session/stop', { sessionId: 'session' })
  await waitFor(() => daemon.messages.find(message => message.method === 'session/activity'
    && message.params.sessionId === 'session' && message.params.backgroundTaskCount === 0
    && message.params.state === 'idle'))
  const snapshot = await daemon.request('runtime/status')
  assert.deepEqual(snapshot.activeTurns, [{ sessionId: 'other-session', turnId: 'other' }])
  assert.deepEqual(snapshot.sessionActivities.find(activity => activity.sessionId === 'session'),
    { sessionId: 'session', state: 'idle', backgroundTaskCount: 0 })
  await startLiveTurn(daemon, 'second')
  assert.equal(JSON.parse((await terminalEvent(daemon, 'second')).params.result).queryId, 1)
})

test('session stop recovers when a background task stop never responds', async t => {
  const source = liveSdkFixture.replace('    async interrupt()', '    async stopTask() { await new Promise(() => {}) },\n    async interrupt()')
  const daemon = await fixture(t, source)
  await startLiveTurn(daemon, 'first', 'background')
  await terminalEvent(daemon, 'first')
  await daemon.request('session/stop', { sessionId: 'session' })
  assert.deepEqual((await daemon.request('runtime/status')).sessionActivities, [])
  await startLiveTurn(daemon, 'second')
  assert.equal(JSON.parse((await terminalEvent(daemon, 'second')).params.result).queryId, 2)
})

test('reports SDK work resuming after a completed turn and clears activity on stream exit', async t => {
  const source = liveSdkFixture.replace('            interrupted = false', `
            if (text === 'background') {
              push({ type: 'system', subtype: 'session_state_changed', state: 'running' })
            }
            interrupted = false`)
  const daemon = await fixture(t, source)
  await startLiveTurn(daemon, 'first', 'background')
  await terminalEvent(daemon, 'first')
  assert.deepEqual((await daemon.request('runtime/status')).sessionActivities,
    [{ sessionId: 'session', state: 'running', backgroundTaskCount: 1 }])
  await daemon.request('session/stop', { sessionId: 'session' })
  await waitFor(async () => (await daemon.request('runtime/status')).sessionActivities?.length === 0)
})

test('an SDK error result ends once at idle and the next turn can still run', async t => {
  const daemon = await fixture(t, liveSdkFixture)
  await startLiveTurn(daemon, 'first', 'error')
  const failed = await terminalEvent(daemon, 'first')
  assert.equal(failed.method, 'turn/failed')
  assert.equal(failed.params.message, 'fixture error')
  await startLiveTurn(daemon, 'second')
  await terminalEvent(daemon, 'second')
  assert.equal(daemon.messages.filter(message => message.params?.turnId === 'first'
    && ['turn/completed', 'turn/failed', 'turn/interrupted'].includes(message.method)).length, 1)
})


test('approvals on a reused query belong to the current turn', async t => {
  const daemon = await fixture(t, liveSdkFixture)
  for (const turnId of ['first', 'second']) {
    await startLiveTurn(daemon, turnId, 'approval')
    const approval = await waitFor(() => daemon.messages.find(message => message.method === 'approval/requested'
      && message.params.turnId === turnId))
    assert.equal((await daemon.request('runtime/status')).pendingApprovals.length, 1)
    await daemon.request('approval/respond', { requestId: approval.params.requestId, allow: true })
    assert.equal((await terminalEvent(daemon, turnId)).method, 'turn/completed')
    assert.deepEqual((await daemon.request('runtime/status')).pendingApprovals, [])
  }
})

// Exercise the actual pinned SDK transport against a fake CLI executable. No
// real Claude executable, model endpoint, credentials or user state are used.
test('official SDK keeps one CLI process across completed turns and supports interruption', async t => {
  const sdkSource = `export * from ${JSON.stringify(import.meta.resolve('@anthropic-ai/claude-agent-sdk'))}`
  const cliSource = String.raw`#!/usr/bin/env node
import { createInterface } from 'node:readline'
const send = message => process.stdout.write(JSON.stringify(message) + '\n')
const idle = () => send({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: 'fixture-session' })
const lines = createInterface({ input: process.stdin })
lines.on('close', () => process.exit(0))
lines.on('line', line => {
  const message = JSON.parse(line)
  if (message.type === 'control_request') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id,
      response: { models: [], commands: [], account: {} } } })
    if (message.request.subtype === 'interrupt') idle()
  } else if (message.type === 'user') {
    send({ type: 'system', subtype: 'session_state_changed', state: 'running', session_id: 'fixture-session' })
    if (message.message.content === 'wait') return
    send({ type: 'result', subtype: 'success', session_id: 'fixture-session', user_message_uuid: message.uuid,
      result: JSON.stringify({ pid: process.pid }), usage: {}, modelUsage: {}, total_cost_usd: 1 })
    idle()
  }
})
`
  const daemon = await fixture(t, sdkSource, cliSource)
  await startLiveTurn(daemon, 'first')
  const first = await terminalEvent(daemon, 'first')
  assert.equal(first.method, 'turn/completed', first.params.message)
  await startLiveTurn(daemon, 'second')
  const second = await terminalEvent(daemon, 'second')
  assert.equal(second.method, 'turn/completed', second.params.message)
  assert.equal(JSON.parse(first.params.result).pid, JSON.parse(second.params.result).pid)
  await startLiveTurn(daemon, 'third', 'wait')
  await daemon.request('turn/interrupt', { sessionId: 'session' })
  assert.equal((await terminalEvent(daemon, 'third')).method, 'turn/interrupted')
  await startLiveTurn(daemon, 'fourth')
  const fourth = await terminalEvent(daemon, 'fourth')
  assert.equal(fourth.method, 'turn/completed', fourth.params.message)
  assert.equal(JSON.parse(fourth.params.result).pid, JSON.parse(first.params.result).pid)
})


test('rejects a concurrent start without enqueueing a second input', async t => {
  const daemon = await fixture(t, liveSdkFixture)
  const starts = await Promise.allSettled([
    startLiveTurn(daemon, 'first', 'hold-idle'),
    startLiveTurn(daemon, 'rejected'),
  ])
  assert.equal(starts[0].status, 'fulfilled')
  assert.equal(starts[1].status, 'rejected')
  assert.match(starts[1].reason.message, /已有运行中的 turn/)
  assert.equal(daemon.messages.filter(message => message.method === 'message/user').length, 1)
  await writeFile(join(daemon.home, 'release-idle'), '')
  await terminalEvent(daemon, 'first')
})

// Some CLI versions keep the stream open without session lifecycle notifications.
test('result without lifecycle notifications releases the turn and retains the query', async t => {
  const source = liveSdkFixture.replaceAll("push({ type: 'system', subtype: 'session_state_changed'", "false && push({ type: 'system', subtype: 'session_state_changed'")
  const daemon = await fixture(t, source)
  await startLiveTurn(daemon, 'first')
  assert.equal((await terminalEvent(daemon, 'first')).method, 'turn/completed')
  await startLiveTurn(daemon, 'second')
  assert.equal(JSON.parse((await terminalEvent(daemon, 'second')).params.result).queryId, 1)
})

test('stop closes only the stuck query when interrupt acknowledges without ending the turn', async t => {
  const source = liveSdkFixture.replace('async interrupt() { interrupted = true }', 'async interrupt() {}')
  const daemon = await fixture(t, source)
  await startLiveTurn(daemon, 'first', 'wait')
  await daemon.request('turn/interrupt', { sessionId: 'session' })
  assert.equal((await terminalEvent(daemon, 'first')).method, 'turn/interrupted')
  assert.deepEqual((await daemon.request('runtime/status')).activeTurns, [])
  await startLiveTurn(daemon, 'second')
  assert.equal(JSON.parse((await terminalEvent(daemon, 'second')).params.result).queryId, 2)
})

test('forced stop leaves another session running', async t => {
  const source = liveSdkFixture.replace('async interrupt() { interrupted = true }', 'async interrupt() {}')
  const daemon = await fixture(t, source)
  await startLiveTurn(daemon, 'first', 'wait')
  await startLiveTurn(daemon, 'other-turn', 'wait', { sessionId: 'other-session' })
  await daemon.request('turn/interrupt', { sessionId: 'session' })
  await terminalEvent(daemon, 'first')
  assert.deepEqual((await daemon.request('runtime/status')).activeTurns,
    [{ sessionId: 'other-session', turnId: 'other-turn' }])
})

test('stop also recovers when the SDK interrupt control request never responds', async t => {
  const source = liveSdkFixture.replace('async interrupt() { interrupted = true }', 'async interrupt() { await new Promise(() => {}) }')
  const daemon = await fixture(t, source)
  await startLiveTurn(daemon, 'first', 'wait')
  await daemon.request('turn/interrupt', { sessionId: 'session' })
  assert.equal((await terminalEvent(daemon, 'first')).method, 'turn/interrupted')
})

test('idle arriving before result still completes the owned turn', async t => {
  const source = liveSdkFixture.replace("if (text !== 'wait') push({ type: 'result'", "push({ type: 'system', subtype: 'session_state_changed', state: 'idle' }); if (text !== 'wait') push({ type: 'result'")
  const daemon = await fixture(t, source)
  await startLiveTurn(daemon, 'first')
  assert.equal((await terminalEvent(daemon, 'first')).method, 'turn/completed')
})

test('official SDK closes a stuck CLI even when interrupt has no control response', async t => {
  const sdkSource = `export * from ${JSON.stringify(import.meta.resolve('@anthropic-ai/claude-agent-sdk'))}`
  const cliSource = String.raw`#!/usr/bin/env node
import { createInterface } from 'node:readline'
const send = message => process.stdout.write(JSON.stringify(message) + '\n')
const lines = createInterface({ input: process.stdin })
lines.on('close', () => process.exit(0))
lines.on('line', line => {
  const message = JSON.parse(line)
  if (message.type === 'control_request' && message.request.subtype !== 'interrupt') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id,
      response: { models: [], commands: [], account: {} } } })
  } else if (message.type === 'user' && message.message.content !== 'wait') {
    send({ type: 'result', subtype: 'success', session_id: 'fixture-session', user_message_uuid: message.uuid,
      result: 'ok', usage: {}, modelUsage: {}, total_cost_usd: 1 })
  }
})
`
  const daemon = await fixture(t, sdkSource, cliSource)
  await startLiveTurn(daemon, 'first', 'wait')
  await daemon.request('turn/interrupt', { sessionId: 'session' })
  assert.equal((await terminalEvent(daemon, 'first')).method, 'turn/interrupted')
  await startLiveTurn(daemon, 'second')
  assert.equal((await terminalEvent(daemon, 'second')).method, 'turn/completed')
})

test('live relay dispatch keeps a receipt and suppresses completion alerts only for a pure acknowledgement', async t => {
  const daemon = await fixture(t, `
export function query({prompt}) {
  return { async *[Symbol.asyncIterator]() {
    for await (const message of prompt) {
      const text = message.message.content
      const name = 'mcp__harness__harness_session_spawn'
      const receipt = {threadId:'child-1', turnId:'child-turn', title:'联调', status:'running',
        callbackWarning:text === 'warning' ? '回调失败' : null}
      yield {type:'assistant',message:{content:[{type:'tool_use',id:'call',name,input:{}}]}}
      yield {type:'user',message:{content:[{type:'tool_result',tool_use_id:'call',content:[{type:'text',text:JSON.stringify(receipt)}]}]}}
      const answer = text === 'link' ? '工单 https://example.com/t/1' : '已派发。'
      yield {type:'assistant',message:{content:[{type:'text',text:answer}]}}
      yield {type:'result',subtype:'success',user_message_uuid:message.uuid,result:answer}
      yield {type:'system',subtype:'session_state_changed',state:'idle'}
    }
  }}
}`)
  for (const turnId of ['pure', 'link', 'warning']) {
    await daemon.request('turn/start', {sessionId:'claude:dispatch',turnId,cwd:daemon.home,
      relayInstructions:'fixture',input:[{type:'text',text:turnId}]})
    const done = await waitFor(() => daemon.messages.find(event => event.method === 'turn/completed' && event.params.turnId === turnId))
    const tool = daemon.messages.find(event => event.method === 'tool/completed' && event.params.turnId === turnId)
    assert.equal(JSON.parse(tool.params.contentItems[0].text).threadId, 'child-1')
    assert.equal(done.params.relayDispatchOnly === true, turnId === 'pure')
  }
})

const nativeAgentSdkFixture = `
export async function getSessionMessages() { return [] }
export async function listSubagents() { return ['agent-one', 'agent-two'] }
export async function getSubagentMessages(sessionId, id) { return [{ type: 'user', uuid: id + '-user', parent_tool_use_id: id + '-tool', message: { content: 'child instructions' } }] }
export function query({prompt, options}) {
  let stopped = false
  const output = []
  let wake
  const push = message => { output.push(message); wake?.(); wake = undefined }
  options.abortController.signal.addEventListener('abort', () => { stopped = true; wake?.() })
  return {
    async initializationResult() { return {} },
    async *[Symbol.asyncIterator]() {
      for await (const user of prompt) {
        push({ type:'system', subtype:'session_state_changed', state:'running', session_id:'provider-session' })
        for (const id of ['agent-one','agent-two']) push({type:'system',subtype:'task_started',task_id:id,tool_use_id:id+'-tool',task_type:'local_agent',description:id,is_backgrounded:true})
        push({type:'system',subtype:'task_started',task_id:'bash',task_type:'local_bash',description:'shell'})
        push({type:'system',subtype:'task_started',task_id:'ambient',task_type:'local_agent',ambient:true})
        push({type:'assistant',uuid:'child-answer',session_id:'child-session',parent_tool_use_id:'agent-one-tool',message:{content:[{type:'text',text:'child text'},{type:'tool_use',id:'child-bash',name:'Bash',input:{command:'fixture'}}]}})
        push({type:'assistant',uuid:'parent-answer',message:{content:[{type:'text',text:'parent text'}]}})
        while (!stopped) {
          if (output.length) yield output.shift()
          else await new Promise(resolve => { wake=resolve })
        }
      }
    },
    async stopTask(id) { push({type:'system',subtype:'task_notification',task_id:id,status:'stopped',summary:'stopped one'}) },
    async interrupt() { throw new Error('parent must not be interrupted') },
    close() { stopped=true; wake?.() },
  }
}
`

test('native agents isolate transcripts and stop exactly one child without interrupting its parent', async t => {
  const daemon = await fixture(t, nativeAgentSdkFixture)
  await startLiveTurn(daemon, 'native-turn')
  await waitFor(() => daemon.messages.find(event => event.method === 'message/completed' && event.params.text === 'parent text'))
  const params = { sessionId: 'session', cwd: daemon.home, providerSessionId: 'provider-session' }
  const snapshot = await daemon.request('session/agents', params)
  assert.equal(snapshot.agents.length, 2)
  assert.ok(snapshot.agents.every(agent => agent.status === 'running'))
  assert.equal(daemon.messages.some(event => event.method === 'message/completed' && event.params.text === 'child text'), false)
  assert.equal((await daemon.request('session/status', params)).providerSessionId, 'provider-session')
  const child = await daemon.request('session/agentHistory', { ...params, agentId: 'agent-one' })
  assert.ok(child.messages.some(message => message.message.content[0]?.text === 'child text'))
  assert.ok(child.messages.every(message => message.parentToolUseId === null))
  await assert.rejects(daemon.request('session/stopAgent', { ...params, agentId: 'agent-other' }), /已结束|不可用/)
  await daemon.request('session/stopAgent', { ...params, agentId: 'agent-one' })
  await waitFor(() => daemon.messages.find(event => event.method === 'agent/updated' && event.params.agent.id === 'agent-one' && event.params.agent.status === 'stopped'))
  const after = await daemon.request('session/agents', params)
  assert.equal(after.agents.find(agent => agent.id === 'agent-two').status, 'running')
  assert.equal((await daemon.request('session/status', params)).active, true)
  assert.equal(daemon.messages.some(event => event.method === 'turn/interrupted'), false)
  await assert.rejects(daemon.request('session/agentHistory', { ...params, agentId: '../escape' }), /不属于/)
})

test('native history recovers attachment-linked messages and structured results without loading a query', async t => {
  const source = nativeAgentSdkFixture.replace('export function query({prompt, options}) {', "export function query({prompt, options}) { throw new Error('must not start model');")
  const daemon = await fixture(t, source)
  const directory = join(daemon.home, '.claude', 'projects', 'fixture', 'provider-session', 'subagents')
  await mkdir(directory, { recursive: true })
  const file = join(directory, 'agent-agent-one.jsonl')
  await writeFile(file, [
    {type:'user',uuid:'u',message:{content:'task'},parentUuid:null},
    {type:'attachment',uuid:'gap',parentUuid:'u'},
    {type:'assistant',uuid:'a',parentUuid:'gap',message:{content:[{type:'tool_use',id:'tool',name:'TaskCreate',input:{subject:'build'}}]}},
    {type:'user',uuid:'result',parentUuid:'a',message:{content:[{type:'tool_result',tool_use_id:'tool'}]},toolUseResult:{task:{id:'42',subject:'build'}}},
  ].map(value => JSON.stringify(value)).join('\n')+'\n{"partial":')
  const params = {sessionId:'archived',providerSessionId:'provider-session',cwd:daemon.home}
  const agents = await daemon.request('session/agents', params)
  assert.equal(agents.agents[0].status, 'unknown')
  assert.equal(agents.agents[0].toolUseId, 'agent-one-tool')
  const history = await daemon.request('session/agentHistory', {...params,agentId:'agent-one'})
  assert.equal(history.messages.length, 3)
  assert.deepEqual(history.messages[2].toolUseResult, {task:{id:'42',subject:'build'}})
  await assert.rejects(daemon.request('session/stopAgent',{...params,agentId:'agent-one'}), /已结束|不可用/)
  await rm(file)
  const outside = join(daemon.home,'outside.jsonl')
  await writeFile(outside,'{"private":true}')
  await symlink(outside,file)
  await assert.rejects(daemon.request('session/agentHistory',{...params,agentId:'agent-one'}), /超出项目目录/)
})

test('forks only at a main assistant boundary without starting a query', async t => {
  const daemon = await fixture(t, `
export async function getSessionMessages(){return [
 {type:'user',uuid:'u'}, {type:'assistant',uuid:'first'},
 {type:'assistant',uuid:'last'}, {type:'assistant',uuid:'child',parent_tool_use_id:'spawn'},
 {type:'user',uuid:'later'}, {type:'assistant',uuid:'later-answer'}]}
export async function forkSession(id,options){return {sessionId:'forked',source:id,...options}}
export function query(){throw new Error('fork must not invoke a model')}
`)
  const params = {sessionId:'parent',providerSessionId:'provider',cwd:daemon.home,upToMessageId:'last'}
  assert.deepEqual(await daemon.request('session/fork',params),{sessionId:'forked',source:'provider',dir:daemon.home,upToMessageId:'last'})
  for(const upToMessageId of ['u','child','missing']) await assert.rejects(daemon.request('session/fork',{...params,upToMessageId}),/边界/)
})

test('defers ordinary Claude wait continuation while busy and resumes the stored provider identity',async t=>{
  const source = liveSdkFixture.replace('export function query({ prompt, options }) {', `export function query({ prompt, options }) {
    if(options.cwd.endsWith('/bad')) throw new Error('wrong cwd')`)
  const daemon=await fixture(t,source+`
export async function forkSession(){ return {sessionId:'unused'} }
`)
  assert.equal((await daemon.request('initialize')).waitContinuations,true)
  await startLiveTurn(daemon,'first','background',{providerSessionId:'resume-provider',runtimePlugin:'/fixture/plugin'})
  await terminalEvent(daemon,'first')
  assert.deepEqual(await daemon.request('turn/start',{sessionId:'session',turnId:'auto',cwd:daemon.home,input:[{type:'text',text:'continue'}],waitContinuation:true}),{accepted:false,reason:'busy'})
  await assert.rejects(daemon.request('session/fork',{sessionId:'session',providerSessionId:'resume-provider',cwd:daemon.home,upToMessageId:'x'}),/SDK|后台任务/)
  const receipt = daemon.messages.find(value=>value.method==='message/user'&&value.params.turnId==='first')
  assert.ok(receipt.params.providerMessageId)
})

test('loads the native management plugin into ordinary Claude queries without affecting relay isolation', async t=>{
  const daemon=await fixture(t,`
export async function getSessionMessages(){return []}
export function query({prompt,options}){return {
 async initializationResult(){return {}},
 async *[Symbol.asyncIterator](){for await (const message of prompt){
  yield {type:'result',subtype:'success',session_id:'provider',user_message_uuid:message.uuid,result:JSON.stringify({plugins:options.plugins,resume:options.resume,thread:options.env.CODEX_HARNESS_THREAD_ID})}
  yield {type:'system',subtype:'session_state_changed',state:'idle'}
 }}
}}
`)
  const accepted=await startLiveTurn(daemon,'ordinary','normal',{providerSessionId:'saved-provider',runtimePlugin:'/fixture/managed-plugin'})
  assert.equal(accepted.accepted,true)
  assert.equal(typeof accepted.providerMessageId,'string')
  const result=JSON.parse((await terminalEvent(daemon,'ordinary')).params.result)
  assert.deepEqual(result,{plugins:[{type:'local',path:'/fixture/managed-plugin'}],resume:'saved-provider',thread:'session'})
})

test('official SDK fork truncates at the selected assistant UUID and leaves the source intact', async t => {
  const sdkUrl = new URL('../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs', import.meta.url).href
  const daemon = await fixture(t, `export { getSessionMessages, forkSession } from ${JSON.stringify(sdkUrl)}; export function query(){ throw new Error('must not start a model') }`)
  const id='11111111-1111-4111-8111-111111111111'
  const folder=join(daemon.home,'.claude','projects',(await realpath(daemon.home)).replace(/[^a-zA-Z0-9]/g,'-'))
  await mkdir(folder,{recursive:true})
  const ids=['22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444','55555555-5555-4555-8555-555555555555']
  const lines=ids.map((uuid,index)=>({type:index%2?'assistant':'user',uuid,parentUuid:index?ids[index-1]:null,sessionId:id,cwd:daemon.home,isSidechain:false,timestamp:new Date().toISOString(),message:{role:index%2?'assistant':'user',content:[{type:'text',text:'fixture-'+index}]}}))
  await writeFile(join(folder,id+'.jsonl'),lines.map(line=>JSON.stringify(line)).join('\n')+'\n')
  const before=await readFile(join(folder,id+'.jsonl'),'utf8')
  const otherCwd=join(daemon.home,'new-execution-cwd');await mkdir(otherCwd)
  const fork=await daemon.request('session/fork',{sessionId:'source',providerSessionId:id,cwd:otherCwd,upToMessageId:ids[1]})
  assert.notEqual(fork.sessionId,id)
  const history=await daemon.request('session/history',{sessionId:'fork',providerSessionId:fork.sessionId,cwd:otherCwd})
  assert.equal(history.messages.length,2)
  assert.equal(history.messages[1].message.content[0].text,'fixture-1')
  assert.equal(await readFile(join(folder,id+'.jsonl'),'utf8'),before)
})

test('Claude picker excludes terminal commands and hidden skills, retaining manual-only skills and plugins', async t => {
  const daemon = await fixture(t, `
export function query({options}) { return {
 async supportedCommands() { return [
  {name:'visible',description:'Visible',argumentHint:''},
  {name:'manual',description:'Manual',argumentHint:'args'},
  {name:'harness:runtime',description:options.plugins?.[0]?.path,argumentHint:''},
  {name:'init',description:'Native prompt skill',argumentHint:'',builtin:true},
  {name:'clear',description:'TUI action',argumentHint:'',builtin:true} ] },
 async reloadSkills() { return {skills:[{name:'visible'},{name:'hidden'},{name:'init'}]} },
 close() {}
} }
`)
  const result = await daemon.request('provider/skills', { cwd: daemon.home, runtimePlugin: '/fixture/plugin' })
  assert.deepEqual(result.data.map(skill => skill.name), ['visible', 'manual', 'harness:runtime', 'init'])
  assert.equal(result.data[2].description, '/fixture/plugin')
})

test('selected Claude skills append native no-query commands once before text and images', async t => {
  const daemon = await fixture(t, `
export function query({prompt}) { const inputs=[]; return {
 async supportedCommands() { return [{name:'manual'}, {name:'plugin:visible'}] },
 async reloadSkills() { return {skills:[{name:'plugin:visible'}]} },
 async *[Symbol.asyncIterator]() { for await(const message of prompt) {
  inputs.push(message)
  if(message.shouldQuery===false) continue
  yield {type:'result',subtype:'success',result:JSON.stringify(inputs),user_message_uuid:message.uuid}
  yield {type:'system',subtype:'session_state_changed',state:'idle'}
 } }
} }
`)
  const image = join(daemon.home, '图 片.png')
  await writeFile(image, 'fixture-image')
  await daemon.request('turn/start', { sessionId: 'selected', turnId: 'selected', cwd: daemon.home, input: [
    { type: 'text', text: '$manual $plugin:visible review this image' }, { type: 'localImage', path: image },
    { type: 'claudeSkill', name: 'manual', cwd: daemon.home },
    { type: 'claudeSkill', name: 'plugin:visible', cwd: daemon.home },
    { type: 'claudeSkill', name: 'manual', cwd: daemon.home },
  ] })
  const completed = await waitFor(() => daemon.messages.find(message => message.method === 'turn/completed'))
  const inputs = JSON.parse(completed.params.result)
  assert.equal(inputs.length, 3)
  assert.deepEqual(inputs.slice(0, 2).map(input => [input.message.content, input.shouldQuery]), [['/manual', false], ['/plugin:visible', false]])
  assert.ok(inputs.slice(0, 2).every(input => input.uuid.startsWith('c1a0de00-5c11-4a00-')))
  assert.equal(inputs[2].message.content[0].text, '$manual $plugin:visible review this image')
  assert.equal(inputs[2].message.content[1].type, 'image')
  assert.equal(daemon.messages.filter(message => message.method === 'message/user').length, 1)
})

test('rejects missing and stale Claude selections before any prompt is queued, keeping retry possible', async t => {
  const daemon = await fixture(t)
  const base = { sessionId: 'reject', cwd: daemon.home, input: [{ type: 'text', text: '$missing' }] }
  await assert.rejects(daemon.request('turn/start', { ...base, turnId: 'unknown', input: [...base.input,
    { type: 'claudeSkill', name: 'missing', cwd: daemon.home }] }), /已不可用/)
  const other = join(daemon.home, 'other'); await mkdir(other)
  await assert.rejects(daemon.request('turn/start', { ...base, turnId: 'stale', input: [...base.input,
    { type: 'claudeSkill', name: 'fixture-skill', cwd: other }] }), /工作区已变化/)
  await assert.rejects(daemon.request('turn/start', { ...base, turnId: 'codex', input: [...base.input,
    { type: 'skill', name: 'fixture-skill', path: '/codex/SKILL.md' }] }), /Claude 原生 Skill/)
  assert.equal(daemon.messages.filter(message => message.method === 'message/user').length, 0)
  await daemon.request('turn/start', { ...base, turnId: 'retry' })
  await waitFor(() => daemon.messages.find(message => message.method === 'turn/completed'))
})

test('native Skill preparation stays out of projected history without hiding ordinary Claude commands', async t => {
  const daemon = await fixture(t, `
export async function getSessionMessages() { return [
 {type:'user',uuid:'c1a0de00-5c11-4a00-8111-000000000001',message:{role:'user',content:'<command-name>/manual</command-name>'}},
 {type:'user',uuid:'ordinary-command',message:{role:'user',content:'/ordinary'}},
 {type:'user',uuid:'real-user',message:{role:'user',content:'$manual task'}},
 {type:'assistant',uuid:'answer',message:{role:'assistant',content:'answer'}}
] }
export function query() {}
`)
  const history = await daemon.request('session/history', { providerSessionId: 'fixture' })
  assert.deepEqual(history.messages.map(message => message.uuid), ['ordinary-command', 'real-user', 'answer'])
})

test('file search respects Git ignores and nested cwd, matches Unicode/spaces and drops deleted paths', async t => {
  const daemon = await fixture(t)
  const { execFileSync } = await import('node:child_process')
  execFileSync('git', ['init', '-q', daemon.home])
  await mkdir(join(daemon.home, 'src'))
  await writeFile(join(daemon.home, '.gitignore'), 'ignored/\n')
  await mkdir(join(daemon.home, 'ignored'))
  await writeFile(join(daemon.home, 'ignored', 'secret.ts'), 'ignored')
  await writeFile(join(daemon.home, 'src', '文件 search.ts'), 'file')
  await writeFile(join(daemon.home, 'src', 'gone.ts'), 'file')
  execFileSync('git', ['-C', daemon.home, 'add', '.'])
  await rm(join(daemon.home, 'src', 'gone.ts'))
  const result = await daemon.request('provider/files', { cwd: join(daemon.home, 'src'), query: '文件' })
  assert.equal(result.files.length, 1)
  assert.equal(result.files[0].path, '文件 search.ts')
  assert.equal(result.files[0].match_type, 'file')
  assert.deepEqual((await daemon.request('provider/files', { cwd: daemon.home, query: 'secret' })).files, [])
  assert.deepEqual((await daemon.request('provider/files', { cwd: daemon.home, query: 'gone' })).files, [])
})

test('non-Git file search bounds traversal, skips symlink directories and isolates workspace caches', async t => {
  const daemon = await fixture(t)
  const first = join(daemon.home, 'first'), second = join(daemon.home, 'second')
  await mkdir(first); await mkdir(second)
  await mkdir(join(first, 'node_modules'))
  await writeFile(join(first, 'node_modules', 'skip.ts'), '')
  await writeFile(join(first, 'Composer.tsx'), '')
  await writeFile(join(second, 'Other.tsx'), '')
  await symlink(second, join(first, 'linked'), 'dir')
  const matches = await daemon.request('provider/files', { cwd: first, query: 'cmpsr' })
  assert.deepEqual(matches.files.map(file => file.path), ['Composer.tsx'])
  assert.deepEqual((await daemon.request('provider/files', { cwd: first, query: 'skip' })).files, [])
  assert.deepEqual((await daemon.request('provider/files', { cwd: first, query: 'other' })).files, [])
  assert.deepEqual((await daemon.request('provider/files', { cwd: second, query: 'other' })).files.map(file => file.path), ['Other.tsx'])
  await assert.rejects(daemon.request('provider/files', { cwd: '.', query: '' }), /绝对路径/)
})

test('reads the current command catalog after native reload instead of retaining removed manual skills', async t => {
  const daemon = await fixture(t, `
export function query() { let reloaded=false; return {
 async supportedCommands() { return reloaded ? [] : [{name:'removed',description:'Old',argumentHint:''}] },
 async reloadSkills() { reloaded=true; return {skills:[]} }, close() {}
} }
`)
  assert.deepEqual((await daemon.request('provider/skills', { cwd: daemon.home })).data, [])
})

const questionSdk = `
export function query({prompt,options}) { let permissionAbort; return {
 async interrupt() { permissionAbort?.abort() },
 async *[Symbol.asyncIterator]() { for await(const message of prompt) {
  permissionAbort=new AbortController()
  let decision
  try {
   if(options.permissionMode==='bypassPermissions') {
    const result=await options.canUseTool('Bash',{command:'fixture'},{signal:permissionAbort.signal})
    if(result.behavior!=='allow') throw Error('Bypass must still allow ordinary tools')
   }
   decision=await options.canUseTool('AskUserQuestion',{questions:[
    {question:'Choose fixture?',header:'Fixture',options:[{label:'A'},{label:'B'}],multiSelect:true}
   ]},{signal:permissionAbort.signal})
  } catch { decision={cancelled:true} }
  yield {type:'result',subtype:'success',user_message_uuid:message.uuid,result:JSON.stringify(decision)}
  yield {type:'system',subtype:'session_state_changed',state:'idle'}
 } }
} }
`
for (const mode of ['default', 'bypassPermissions']) test(`native questions wait for answers in ${mode} and preserve canonical input`, async t => {
  const daemon = await fixture(t, questionSdk)
  await daemon.request('turn/start', { sessionId: 'question-session', turnId: 'question-turn', cwd: daemon.home, permissionMode: mode, input: [{ type: 'text', text: 'fixture' }] })
  const event = await waitFor(() => daemon.messages.find(message => message.method === 'approval/requested'))
  assert.equal(event.params.toolName, 'AskUserQuestion')
  assert.equal(daemon.messages.filter(message => message.method === 'turn/completed').length, 0)
  const locator = { sessionId: 'question-session', turnId: 'question-turn', requestId: event.params.requestId }
  assert.equal((await daemon.request('question/pending', locator)).toolName, 'AskUserQuestion')
  assert.equal(await daemon.request('question/pending', { ...locator, turnId: 'wrong-turn' }), null)
  assert.equal(await daemon.request('question/pending', { ...locator, sessionId: 'other-session' }), null)
  assert.equal((await daemon.request('initialize')).pendingApprovals.length, 1)
  await assert.rejects(daemon.request('approval/respond', { requestId: locator.requestId, allow: true, updatedInput: { answers: {} } }), /请回答所有/)
  assert.notEqual(await daemon.request('question/pending', locator), null)
  await daemon.request('approval/respond', { requestId: locator.requestId, allow: true, updatedInput: { questions: ['tampered'], answers: { 'Choose fixture?': 'A, B' } } })
  const done = await waitFor(() => daemon.messages.find(message => message.method === 'turn/completed'))
  const result = JSON.parse(done.params.result)
  assert.equal(result.behavior, 'allow')
  assert.equal(result.updatedInput.questions[0].question, 'Choose fixture?')
  assert.deepEqual(result.updatedInput.answers, { 'Choose fixture?': 'A, B' })
  assert.equal(await daemon.request('question/pending', locator), null)
  await assert.rejects(daemon.request('approval/respond', { requestId: locator.requestId, allow: true }), /已不存在/)
  assert.equal(daemon.messages.filter(message => message.method === 'approval/requested' && !message.replayed).length, 1)
})

test('skipping a question returns a denial allowing the model to continue', async t => {
  const daemon = await fixture(t, questionSdk)
  await daemon.request('turn/start', { sessionId: 'skip', turnId: 'skip', cwd: daemon.home, permissionMode: 'bypassPermissions', input: [{ type: 'text', text: 'fixture' }] })
  const event = await waitFor(() => daemon.messages.find(message => message.method === 'approval/requested'))
  await daemon.request('approval/respond', { requestId: event.params.requestId, allow: false })
  const done = await waitFor(() => daemon.messages.find(message => message.method === 'turn/completed'))
  const result = JSON.parse(done.params.result)
  assert.equal(result.behavior, 'deny')
  assert.match(result.message, /用户跳过/)
  assert.equal(result.interrupt, undefined)
})

test('stopping a pending question expires the request and rejects a late answer', async t => {
  const daemon = await fixture(t, questionSdk)
  await daemon.request('turn/start', { sessionId: 'stop-question', turnId: 'stop-question', cwd: daemon.home, input: [{ type: 'text', text: 'fixture' }] })
  const event = await waitFor(() => daemon.messages.find(message => message.method === 'approval/requested'))
  await daemon.request('turn/interrupt', { sessionId: 'stop-question' })
  await waitFor(() => daemon.messages.find(message => message.method === 'approval/expired'))
  await assert.rejects(daemon.request('approval/respond', { requestId: event.params.requestId, allow: true }), /已不存在/)
  assert.equal(await daemon.request('question/pending', { sessionId: 'stop-question', turnId: 'stop-question', requestId: event.params.requestId }), null)
})
