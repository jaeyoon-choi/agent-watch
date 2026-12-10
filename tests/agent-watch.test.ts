import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const USAGE = {
  input_tokens: 10, output_tokens: 5,
  cache_creation_input_tokens: 0, cache_read_input_tokens: 0,
}

// What the Agent tool hands agent.spawn; the engine fills these in a session.
function spawn(prompt: string, description: string, subagentType: string) {
  return {
    prompt, description, subagentType, tool_use_id: 'toolu_1',
    provider: { plugin: 'engine', tier: 'core' as const },
    parentModel: 'claude-opus-5-5', background: true, fork: false,
  }
}

type Agent = { id: string; description: string; type: string; status: 'running' | 'completed' }
type Status = {
  updatedAt: number
  agents: {
    status: string; description: string; summary: string | null; toolCount: number
    isWorkflow: boolean; progress: { pct: number; label: string } | null
  }[]
}

// Stands in for the engine beneath the mod. `listed` and `reply` are read on
// every call, so a test changes them as it goes.
function engine(
  on: On,
  world: { listed: Agent[]; reply: string; agentId: string; files?: Record<string, string> },
) {
  const writes: { path: string; text: string }[] = []
  const asked: string[] = []
  const prompts: string[] = []
  let taskIds = 0
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'S1' }))
  on('process.run', (_, e) => ({
    value: {
      exitCode: 0, stdout: e.argv.join(' ') === 'id -u' ? '501\n' : '', stderr: '',
      isStdoutTruncated: false, isStderrTruncated: false,
    },
  }))
  on('fs.write', (_, e) => {
    writes.push({ path: e.path, text: e.text })
    return { value: undefined }
  })
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: world.agentId }))
  on('tool.call', (_, e) => {
    if (e.tool === 'TaskCreate') {
      return { result: { task: { id: String(++taskIds), subject: e.subject } } } as never
    }
    if (e.tool === 'Bash' && e.run_in_background) {
      const id = `b${++taskIds}`
      return {
        result: {
          stdout: '', stderr: '', interrupted: false,
          backgroundTaskId: id, backgroundOutputPath: `/out/${id}.output`,
        },
      } as never
    }
    if (e.tool === 'Monitor') {
      return { result: { taskId: `m${++taskIds}`, timeoutMs: 300_000 } } as never
    }
    return { result: {} }
  })
  on('fs.stat', (_, e) => {
    const text = world.files?.[e.path]
    if (text === undefined) throw new Error(`no such file: ${e.path}`)
    return { value: { kind: 'file', size: new TextEncoder().encode(text).length, mtimeMs: 0, isLink: false } }
  })
  on('fs.read', (_, e) => {
    const bytes = new TextEncoder().encode(world.files?.[e.path] ?? '')
    const from = e.offset ?? 0
    return { value: new TextDecoder().decode(bytes.slice(from, from + (e.length ?? bytes.length))) } as never
  })
  on('ui.render', { component: 'AbovePrompt' }, () => h('engine', null) as never)
  // Only the fields the mod reads; the engine's AgentInfo has more.
  on('agent.list', () => ({ value: world.listed as never }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('model.complete', (_, e) => {
    asked.push(e.model)
    prompts.push(e.prompt)
    return { value: { isAnswered: true as const, text: world.reply, usage: USAGE } }
  })
  const status = (): Status => JSON.parse(writes[writes.length - 1]?.text ?? '{"agents":[]}')
  return { writes, asked, prompts, status }
}

test('a running agent is written with its Haiku phrase and estimate', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const world = {
    agentId: 'a1', reply: '40|statusline 필드를 찾는 중',
    listed: [{ id: 'a1', description: 'find fields', type: 'Explore', status: 'running' as const }],
  }
  const eng = engine(on, world)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.agent.spawn(spawn('Find the fields', 'find fields', 'Explore'))
  await $.tool.call({ tool: 'Bash', command: 'grep -rn statusline /opt', agentId: 'a1' })
  await clock.advance(5_000)

  expect(eng.asked).toEqual(['haiku'])
  // The tick writes before it asks Haiku, so the phrase lands on the next one.
  await clock.advance(5_000)
  expect(eng.writes[eng.writes.length - 1]?.path).toBe('/tmp/claude-501/agent-watch/S1.json')
  const [a] = eng.status().agents
  expect(a?.description).toBe('find fields')
  expect(a?.summary).toBe('statusline 필드를 찾는 중')
  expect(a?.progress).toEqual({ pct: 40, label: '~40%' })
  expect(a?.toolCount).toBe(1)
})

test('a reply without a percent keeps the whole phrase and no estimate', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const world = {
    agentId: 'a2', reply: '문서를 읽는 중',
    listed: [{ id: 'a2', description: 'read docs', type: 'general-purpose', status: 'running' as const }],
  }
  const eng = engine(on, world)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.agent.spawn(spawn('Read', 'read docs', 'general-purpose'))
  await $.tool.call({ tool: 'Read', file_path: '/tmp/a.md', agentId: 'a2' })
  await clock.advance(10_000)

  const [a] = eng.status().agents
  expect(a?.summary).toBe('문서를 읽는 중')
  expect(a?.progress).toBeNull()
})

test('no Haiku call without new tool calls; an ended agent leaves after 60 s', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const world = {
    agentId: 'a3', reply: '50|문서를 읽는 중',
    listed: [{ id: 'a3', description: 'read docs', type: 'general-purpose', status: 'running' as 'running' | 'completed' }],
  }
  const eng = engine(on, world)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.agent.spawn(spawn('Read', 'read docs', 'general-purpose'))
  await $.tool.call({ tool: 'Read', file_path: '/tmp/a.md', agentId: 'a3' })
  await clock.advance(60_000)
  expect(eng.asked.length).toBe(1)

  world.listed = [{ ...world.listed[0]!, status: 'completed' }]
  await clock.advance(5_000)
  expect(eng.status().agents[0]?.status).toBe('completed')
  expect(eng.status().agents[0]?.progress?.label).toBe('100%')

  // The list still names a3 for a while; it must not come back as new, and
  // the empty file is written once, not every tick.
  await clock.advance(70_000)
  expect(eng.status().agents).toEqual([])
  const count = eng.writes.length
  await clock.advance(70_000)
  expect(eng.writes.length).toBe(count)
})

test('a workflow agent ends with its turn, not with the idle fallback', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const eng = engine(on, { agentId: 'w1', reply: '로그를 읽는 중', listed: [] })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.agent.spawn({
    ...spawn('Review', 'review:bugs', 'general-purpose'),
    workflow: { runId: 'wf_abc123', agentIndex: 1 },
  })
  await $.tool.call({ tool: 'Read', file_path: '/tmp/log.txt', agentId: 'w1' })
  // A minute with no tool call: thinking, not ended.
  await clock.advance(60_000)
  expect(eng.status().agents[0]?.status).toBe('running')
  expect(eng.status().agents[0]?.isWorkflow).toBe(true)

  await $.turn.complete({
    answer: 'done', durationMs: 60_000, isAborted: false, turnId: 't1',
    agentId: 'w1', reason: 'answer',
  })
  await clock.advance(5_000)
  expect(eng.status().agents[0]?.status).toBe('completed')
})

test('the task list beats the estimate', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const eng = engine(on, {
    agentId: 'a6', reply: '90|버그를 고치는 중',
    listed: [{ id: 'a6', description: 'fix bugs', type: 'general-purpose', status: 'running' }],
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.agent.spawn(spawn('Fix', 'fix bugs', 'general-purpose'))
  for (const subject of ['one', 'two', 'three']) {
    await $.tool.call({ tool: 'TaskCreate', subject, description: subject, agentId: 'a6' })
  }
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed', agentId: 'a6' })
  await clock.advance(10_000)

  expect(eng.status().agents[0]?.progress).toEqual({ pct: 33, label: '1/3' })
})

// Props of the engine's agent row, with only the fields the mod reads.
function agentRow(id: string, description: string, columns: number, extra: object = {}) {
  return {
    id, description, type: 'Explore', status: 'running', startTime: 1_000_000,
    rowIds: [id], columns, isHidden: false, model: 'claude-haiku-5-5', effort: 'low', ...extra,
  } as never
}

const plain = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '')

test('the agent row shows the robot, the bar, the phrase and the tool count', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const world = {
    agentId: 'a1', reply: '40|statusline 필드를 찾는 중',
    listed: [{ id: 'a1', description: 'find fields', type: 'Explore', status: 'running' as const }],
  }
  engine(on, world)
  const bodies: string[] = []
  on('ui.render', { component: 'AgentRow' }, async (_, e, next) => {
    bodies.push(e.props.body ?? '')
    return next(e)
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.agent.spawn(spawn('Find the fields', 'find fields', 'Explore'))
  await $.tool.call({ tool: 'Bash', command: 'grep -rn statusline /opt', agentId: 'a1' })
  await clock.advance(65_000)

  await $.ui.render({ surface: 'terminal', component: 'AgentRow', requestId: 'a1', props: agentRow('a1', 'find fields', 120) })
  expect(plain(bodies[0] ?? '')).toBe('🤖 ███▎     ~40%  find fields  Haiku 5.5 low  statusline 필드를 찾는 중  1m05s · 1 tools')

  // A narrow row cuts the phrase, not the time and the tool count, and a
  // row too narrow for 8 cells of it leaves the phrase out.
  await $.ui.render({ surface: 'terminal', component: 'AgentRow', requestId: 'a1', props: agentRow('a1', 'find fields', 75) })
  expect(plain(bodies[1] ?? '')).toBe('🤖 ███▎     ~40%  find fields  Haiku 5.5 low  statusline…  1m05s · 1 tools')
  await $.ui.render({ surface: 'terminal', component: 'AgentRow', requestId: 'a1', props: agentRow('a1', 'find fields', 66) })
  expect(plain(bodies[2] ?? '')).toBe('🤖 ███▎     ~40%  find fields  Haiku 5.5 low  1m05s · 1 tools')

  // The last request names what the agent really ran on; with no effort at
  // all, only the model shows.
  await $.ui.render({
    surface: 'terminal', component: 'AgentRow', requestId: 'a1',
    props: agentRow('a1', 'find fields', 120, { lastRequest: { at: 1, model: 'claude-opus-5-5', effort: 'xhigh' } }),
  })
  expect(plain(bodies[3] ?? '')).toContain('find fields  Opus 5.5 xhigh  statusline')
  await $.ui.render({ surface: 'terminal', component: 'AgentRow', requestId: 'a1', props: agentRow('a1', 'find fields', 120, { effort: undefined }) })
  expect(plain(bodies[4] ?? '')).toContain('find fields  Haiku 5.5  statusline')
})

test('a sentence before the reply form is dropped', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const world = {
    agentId: 'a1', listed: [] as Agent[],
    reply: '11 of 15 steps done, so about 73%. 73|모듈 15개 중 11개 컴파일',
    files: { '/out/b1.output': 'step 11/15: compiling module_11.c\n' } as Record<string, string>,
  }
  engine(on, world)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: './build.sh', description: 'build', run_in_background: true })
  await clock.advance(5_000)
  const row = bandRows(await $.ui.render(band(100)))[0]
  expect(row).toContain('~73%  build  모듈 15개 중 11개 컴파일  5s')
  expect(row).not.toContain('about')
})

test('a fraction reply gives the estimate too', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const world = {
    agentId: 'a1', reply: '5/7 done. sleep 명령 5개 실행',
    listed: [{ id: 'a1', description: 'run commands', type: 'Explore', status: 'running' as const }],
  }
  const eng = engine(on, world)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.agent.spawn(spawn('Run seven commands', 'run commands', 'Explore'))
  await $.tool.call({ tool: 'Bash', command: 'sleep 15 && date', agentId: 'a1' })
  await clock.advance(10_000)

  const [a] = eng.status().agents
  expect(a?.progress).toEqual({ pct: 71, label: '~71%' })
  expect(a?.summary).toBe('done. sleep 명령 5개 실행')
})

// The lines of the band, one string each, from the tree the mod drew.
function bandLines(tree: unknown): string[] {
  const textOf = (n: unknown): string => {
    if (n == null || typeof n === 'boolean') return ''
    if (typeof n === 'string' || typeof n === 'number') return String(n)
    if (Array.isArray(n)) return n.map(textOf).join('')
    const el = n as { children?: unknown; props?: { children?: unknown } }
    return textOf(el.children ?? el.props?.children ?? [])
  }
  const box = tree as { children?: unknown[]; props?: { children?: unknown[] } }
  return (box.children ?? box.props?.children ?? []).map(textOf)
}

// The task rows, under the header line.
const bandRows = (tree: unknown): string[] => bandLines(tree).slice(1)

function band(columns: number) {
  return {
    surface: 'terminal' as const, component: 'AbovePrompt' as const, requestId: 'band',
    props: {
      hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 10, bodyColumns: columns,
      scroll: { offset: 0, bodyRows: 9 }, view: {},
    } as never,
  }
}

const note = (id: string, inner: string): string =>
  `<task-notification>\n<task-id>${id}</task-id>\n${inner}\n</task-notification>`

// A notice as the engine stores it: first the queue's record of it, then the
// row of the conversation that started the task, a subagent's under its id.
let rowIds = 0
function notice(text: string, agentId?: string) {
  const row = (door: 'queue' | 'prompt' | 'delivery') => ({
    door, uuid: `row${++rowIds}`,
    origin: { kind: door === 'queue' ? 'engine' : 'task-notification' },
    message: {
      type: door === 'delivery' ? 'attachment' : 'user', role: 'user',
      ...(door === 'delivery' ? { name: 'queued_command' } : {}),
      content: [{ type: 'text', text: door === 'delivery' ? `<system-reminder>\n${text}\n</system-reminder>` : text }],
    },
    ...(door !== 'queue' && agentId ? { agentId } : {}),
  }) as never
  return [row('queue'), row(agentId ? 'delivery' : 'prompt')]
}

test('a background shell shows its Haiku phrase above the prompt until it ends', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const world = {
    agentId: 'a1', reply: '70|테스트 10개 중 7개 통과', listed: [] as Agent[],
    files: {} as Record<string, string>,
  }
  const eng = engine(on, world)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'npm test', description: 'run the tests', run_in_background: true })
  world.files['/out/b1.output'] = 'start\n\x1b[32mPASS\x1b[0m a.test.ts\r\nrunning 7/10\rrunning 8/10\n'
  await clock.advance(5_000)
  expect(eng.asked).toEqual(['haiku'])
  // Haiku reads the output without colors, and a line rewritten with \r as
  // its last state.
  expect(eng.prompts[0]).toContain('PASS a.test.ts\nrunning 8/10')
  expect(eng.prompts[0]).not.toContain('\x1b')
  expect(eng.prompts[0]).not.toContain('running 7/10')

  await clock.advance(5_000)
  const tree = await $.ui.render(band(100))
  expect(bandLines(tree)[0]).toBe('백그라운드 작업 1개')
  const rows = bandRows(tree)
  expect(rows.length).toBe(1)
  expect(rows[0]).toContain('💻')
  expect(rows[0]).toContain('~70%  run the tests  테스트 10개 중 7개 통과  10s')

  // No new output: no new Haiku call.
  await clock.advance(30_000)
  expect(eng.asked.length).toBe(1)

  for (const row of notice(note('b1', '<status>completed</status>\n<summary>Background command "npm test" completed</summary>'))) {
    await $.session.append(row)
  }
  world.files['/out/b1.output'] += 'all 10 tests passed\n\n[exited with code 0]\n'
  await clock.advance(5_000)
  const done = bandRows(await $.ui.render(band(100)))
  expect(done[0]).toContain('100%  run the tests  all 10 tests passed  40s ✓')
  expect(done[0]).toContain('████████ 100%')

  await clock.advance(65_000)
  expect(bandRows(await $.ui.render(band(100)))).toEqual([])
})

test('a monitor counts its events and ends when it times out', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const world = { agentId: 'a1', reply: '?|로그에서 오류 줄 대기 중', listed: [] as Agent[] }
  const eng = engine(on, world)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Monitor', description: 'watch the build log', command: 'tail -f build.log', timeout_ms: 300_000 })
  for (const line of ['compiling a.c', 'compiling b.c']) {
    for (const row of notice(note('m1', `<summary>Monitor event: "watch the build log"</summary>\n<event>${line}</event>`))) {
      await $.session.append(row)
    }
  }
  await clock.advance(10_000)
  expect(eng.asked).toEqual(['haiku'])
  const rows = bandRows(await $.ui.render(band(100)))
  expect(rows[0]).toContain('👀')
  expect(rows[0]).toContain('watch the build log  로그에서 오류 줄 대기 중  10s · 2 events')

  for (const row of notice(note('m1', '<event>[Monitor timed out — re-arm if needed.]</event>'))) {
    await $.session.append(row)
  }
  expect(bandRows(await $.ui.render(band(100)))[0]).toContain('watch the build log  compiling b.c  10s · 2 events ✓')
})

test('a stopped task ends as killed, and a narrow band drops the phrase first', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const world = {
    agentId: 'a1', reply: '?|개발 서버가 요청을 받는 중', listed: [] as Agent[],
    files: { '/out/b1.output': 'listening on :3000\nGET / 200\n' } as Record<string, string>,
  }
  engine(on, world)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', description: 'dev server', run_in_background: true })
  await clock.advance(10_000)
  expect(bandRows(await $.ui.render(band(100)))[0]).toContain('dev server  개발 서버가 요청을 받는 중  10s')
  expect(bandRows(await $.ui.render(band(36)))[0]).toContain('dev server  10s')

  await $.tool.call({ tool: 'TaskStop', task_id: 'b1' })
  expect(bandRows(await $.ui.render(band(100)))[0]).toContain('10s ✗ killed')
})

test('the terminal accepts the band tree', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const world = {
    agentId: 'a1', reply: '30|모듈 15개 중 4개 컴파일', listed: [] as Agent[],
    files: { '/out/b1.output': 'step 4/15: compiling module_4.c\n' } as Record<string, string>,
  }
  engine(on, world)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: './fake-build.sh', run_in_background: true })
  await clock.advance(5_000)
  const ui = await $.ui.mount({ ...band(120), plugin: 'agent-watch' } as never)
  const tree = await ui.drawn()
  expect(JSON.stringify(tree)).toContain('모듈 15개 중 4개 컴파일')
})

test("a subagent's tasks end by the notices its own conversation gets", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const world = { agentId: 'a1', reply: '?|대기 중', listed: [] as Agent[], files: {} as Record<string, string> }
  engine(on, world)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: './build.sh', description: 'build', run_in_background: true, agentId: 'a1' })
  await $.tool.call({ tool: 'Monitor', description: 'watch', command: './watch.sh', timeout_ms: 300_000, agentId: 'a1' })
  await clock.advance(5_000)
  for (const text of [
    note('m2', '<summary>Monitor event: "watch"</summary>\n<event>part 1/1</event>'),
    note('b1', '<status>completed</status>'),
    note('m2', '<status>completed</status>\n<summary>Monitor "watch" stream ended</summary>'),
  ]) for (const row of notice(text, 'a1')) await $.session.append(row)
  const rows = bandRows(await $.ui.render(band(100)))
  expect(rows[0]).toContain('build  5s ✓')
  expect(rows[1]).toContain('watch  part 1/1  5s · 1 events ✓')
  await clock.advance(70_000)
  expect(bandRows(await $.ui.render(band(100)))).toEqual([])
})

test('a shell ends by the last line of its output file when no notice comes', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const world = {
    agentId: 'a1', reply: '?|대기 중', listed: [] as Agent[],
    files: { '/out/b1.output': 'one\n', '/out/b2.output': 'two\n', '/out/b3.output': '[killed] job 7\n' } as Record<string, string>,
  }
  engine(on, world)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (const name of ['first', 'second', 'third']) {
    await $.tool.call({ tool: 'Bash', command: name, description: name, run_in_background: true, agentId: 'a1' })
  }
  await clock.advance(5_000)
  world.files['/out/b1.output'] += '\n[killed]\n'
  world.files['/out/b2.output'] += '\n[exited with code 2]\n'
  await clock.advance(5_000)
  const rows = bandRows(await $.ui.render(band(100)))
  expect(rows[0]).toContain('first  one  10s ✗ killed')
  expect(rows[1]).toContain('second  two  10s ✗ failed')
  expect(rows[2]).not.toContain('✗')
  await clock.advance(70_000)
  expect(bandRows(await $.ui.render(band(100))).length).toBe(1)
})

test("a monitor nobody reports on ends with its agent or at its time limit", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const world = { agentId: 'a1', reply: '?|대기 중', listed: [] as Agent[] }
  engine(on, world)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Monitor', description: 'of the agent', command: 'x', timeout_ms: 300_000, agentId: 'a1' })
  await $.tool.call({ tool: 'Monitor', description: 'of main', command: 'y', timeout_ms: 300_000 })
  await clock.advance(5_000)
  // An agent also reports "completed" while its own tasks still run.
  for (const row of notice(note('a1', '<status>completed</status>'))) await $.session.append(row)
  expect(bandRows(await $.ui.render(band(100)))[0]).not.toContain('✗')
  for (const row of notice(note('a1', '<status>killed</status>'))) await $.session.append(row)
  const rows = bandRows(await $.ui.render(band(100)))
  expect(rows[0]).toContain('of the agent  5s · 0 events ✗ killed')
  expect(rows[1]).not.toContain('✗')
  await clock.advance(280_000)
  expect(bandRows(await $.ui.render(band(100)))[0]).not.toContain('✓')
  await clock.advance(30_000)
  expect(bandRows(await $.ui.render(band(100)))[0]).toContain('of main')
  expect(bandRows(await $.ui.render(band(100)))[0]).toContain('✓')
  await clock.advance(70_000)
  expect(bandRows(await $.ui.render(band(100)))).toEqual([])
})

test('one notice can end several tasks', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on, { agentId: 'a1', reply: '?|대기 중', listed: [] as Agent[] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'a', description: 'one', run_in_background: true })
  await $.tool.call({ tool: 'Bash', command: 'b', description: 'two', run_in_background: true })
  await clock.advance(5_000)
  for (const row of notice(note('b1', '<task-id>b2</task-id>\n<status>stopped</status>'))) await $.session.append(row)
  const rows = bandRows(await $.ui.render(band(100)))
  expect(rows[0]).toContain('✗ stopped')
  expect(rows[1]).toContain('✗ stopped')
})

test('a notice that stays in the queue still ends the task', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on, { agentId: 'a1', reply: '?|대기 중', listed: [] as Agent[] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Monitor', description: 'watch', command: 'x', timeout_ms: 300_000, agentId: 'a1' })
  await clock.advance(5_000)
  // The agent has answered and rests, so the engine delivers no row to it.
  const [queued] = notice(note('m1', '<status>completed</status>\n<summary>Monitor "watch" stream ended</summary>'), 'a1')
  await $.session.append(queued as never)
  expect(bandRows(await $.ui.render(band(100)))[0]).toContain('watch  5s · 0 events ✓')
})
