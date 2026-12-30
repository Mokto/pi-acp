import test from 'node:test'
import assert from 'node:assert/strict'
import { PiAcpSession } from '../../src/acp/session.js'
import { FakeAgentSideConnection, FakePiRpcProcess, asAgentConn } from '../helpers/fakes.js'

const setStatus = (proc: FakePiRpcProcess, text?: string) =>
  proc.emit({
    type: 'extension_ui_request',
    id: 'x',
    method: 'setStatus',
    statusKey: 'background-jobs',
    statusText: text
  })

const settle = (proc: FakePiRpcProcess) => {
  proc.emit({ type: 'agent_start' })
  proc.emit({ type: 'agent_end' })
  proc.emit({ type: 'agent_settled' })
}

const tick = () => new Promise(resolve => setTimeout(resolve, 20))

function setup() {
  const proc = new FakePiRpcProcess()
  const conn = new FakeAgentSideConnection()
  const session = new PiAcpSession({
    sessionId: 's1',
    cwd: process.cwd(),
    mcpServers: [],
    proc: proc as any,
    conn: asAgentConn(conn),
    fileCommands: []
  })
  let done: string | undefined
  const track = (p: Promise<string>) => void p.then(r => (done = r))
  const footers = () =>
    conn.updates.filter(u => {
      const update = (u as any).update
      return update.sessionUpdate === 'agent_message_chunk' && String(update.content?.text).includes('↳')
    }).length
  const plans = () =>
    conn.updates
      .map(u => (u as any).update)
      .filter(u => u.sessionUpdate === 'plan')
      .map(u => u.entries.map((e: { content: string }) => e.content).join())
  const footerText = () =>
    conn.updates
      .map(u => (u as any).update)
      .filter(u => u.sessionUpdate === 'agent_message_chunk' && String(u.content?.text).includes('↳'))
      .map(u => String(u.content.text))
      .join()
  return { proc, conn, session, track, result: () => done, footers, plans, footerText }
}

test('PiAcpSession: turn stays open while background jobs run, ends when they finish', async () => {
  const { proc, session, track, result, footers } = setup()
  track(session.prompt('go'))

  setStatus(proc, '1 background job running')
  settle(proc)
  await tick()
  assert.equal(result(), undefined)
  assert.equal(footers(), 0)

  // the job's exit wakes the agent: same turn, new run
  proc.emit({ type: 'agent_start' })
  setStatus(proc, undefined)
  proc.emit({ type: 'agent_end' })
  proc.emit({ type: 'agent_settled' })
  await tick()
  assert.equal(result(), 'end_turn')
  assert.equal(footers(), 1)
})

test('PiAcpSession: status clearing with nothing woken ends the held turn', async () => {
  const { proc, session, track, result, footers } = setup()
  track(session.prompt('go'))
  setStatus(proc, '1 background job running')
  settle(proc)
  await tick()
  assert.equal(result(), undefined)

  assert.equal(footers(), 0)

  setStatus(proc, undefined)
  await tick()
  assert.equal(result(), 'end_turn')
  assert.equal(footers(), 1)
})

test('PiAcpSession: a wake-up during footer measurement supersedes the idle footer', async () => {
  const { proc, session, track, result, footers } = setup()
  track(session.prompt('go'))
  setStatus(proc, '1 background job running')
  settle(proc)
  await tick()

  let finishStats!: () => void
  const stats = new Promise<void>(resolve => {
    finishStats = resolve
  })
  proc.getSessionStats = () => stats
  setStatus(proc, undefined)
  await tick()
  proc.emit({ type: 'agent_start' })
  finishStats()
  await tick()
  assert.equal(footers(), 0)
  assert.equal(result(), undefined)
  proc.emit({ type: 'agent_end' })
  proc.emit({ type: 'agent_settled' })
  await tick()
  assert.equal(footers(), 1)
  assert.equal(result(), 'end_turn')
})

test('PiAcpSession: cancel ends a held turn', async () => {
  const { proc, session, track, result } = setup()
  track(session.prompt('go'))
  setStatus(proc, '1 background job running')
  settle(proc)
  await tick()

  await session.cancel()
  await tick()
  assert.equal(result(), 'cancelled')
})

test('PiAcpSession: a new prompt ends a held turn and starts right away', async () => {
  const { proc, session, track, result } = setup()
  track(session.prompt('go'))
  setStatus(proc, '1 background job running')
  settle(proc)
  await tick()

  void session.prompt('next')
  await tick()
  assert.equal(result(), 'end_turn')
  assert.equal(proc.prompts.length, 2)
})

const setList = (proc: FakePiRpcProcess, text?: string) =>
  proc.emit({
    type: 'extension_ui_request',
    id: 'x',
    method: 'setStatus',
    statusKey: 'background-jobs-list',
    statusText: text
  })

test('PiAcpSession: the plan panel lists every running background job and clears when none run', async () => {
  const { proc, session, track, plans, footers } = setup()
  track(session.prompt('go'))
  setList(proc, '• sleep 45 · 12s\n• npm run dev · 1h 5m')
  await tick()
  setList(proc, '• npm run dev')
  await tick()
  settle(proc)
  await tick()
  setList(proc, undefined)
  await tick()
  assert.deepEqual(plans(), ['`sleep 45` · running 12s,`npm run dev` · running 1h 5m', '`npm run dev` · running', ''])
  assert.equal(footers(), 1)
})

test('PiAcpSession: a job with a details file links its name to that file in Zed', async () => {
  const { proc, session, track, plans } = setup()
  track(session.prompt('go'))
  setList(proc, '• wait [run] · 11m\t/tmp/my jobs/wait-proc_1.log\n• dev · server · 5s\t/tmp/dev.log')
  await tick()
  assert.equal(
    plans().at(-1),
    '[`wait [run]`](<zed://file/tmp/my%20jobs/wait-proc_1.log>) · running 11m,[`dev`](<zed://file/tmp/dev.log>) server · up 5s'
  )
  settle(proc)
})

test('PiAcpSession: a server shows as up without a spinner, below Working… while the agent replies', async () => {
  const { proc, conn, session, track, plans, result } = setup()
  track(session.prompt('go', [], { showInClient: true }))
  setList(proc, '• preview · server · 1h 51m\n• build · 5s')
  await tick()
  setList(proc, '• preview · server · 1h 52m')
  await tick()
  settle(proc)
  await tick()
  assert.deepEqual(plans(), [
    'Working…',
    '`preview` server · up 1h 51m,`build` · running 5s',
    'Working…,`preview` server · up 1h 52m',
    '`preview` server · up 1h 52m'
  ])
  const last = conn.updates
    .map(u => (u as any).update)
    .filter(u => u.sessionUpdate === 'plan')
    .at(-1)
  assert.equal(last.entries[0].status, 'pending')
  assert.equal(result(), 'end_turn')
  setList(proc, undefined)
  await tick()
  assert.equal(plans().at(-1), '')
})

test('PiAcpSession: the job list stays out of the footer text and shows below the agent plan', async () => {
  const { proc, session, track, plans, footerText } = setup()
  track(session.prompt('go'))
  setList(proc, '• npm run dev')
  await tick()
  session.showPlan([{ content: 'step', priority: 'medium', status: 'pending' }])
  setList(proc, '• npm run dev\n• sleep 9')
  settle(proc)
  await tick()
  setList(proc, undefined)
  await tick()
  assert.deepEqual(plans(), [
    '`npm run dev` · running',
    'step,`npm run dev` · running',
    'step,`npm run dev` · running,`sleep 9` · running',
    'step'
  ])
  assert.ok(footerText().includes('↳'))
  assert.ok(!footerText().includes('npm run dev'))
})

test('PiAcpSession: the reply after a background wake-up starts a new paragraph', async () => {
  const { proc, conn, session, track } = setup()
  track(session.prompt('go'))
  const say = (delta: string) =>
    proc.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } })

  proc.emit({ type: 'agent_start' })
  say('Waiting on the audit.')
  setStatus(proc, '1 background job running')
  proc.emit({ type: 'turn_end' })
  proc.emit({ type: 'agent_end' })
  proc.emit({ type: 'agent_settled' })
  await tick()

  proc.emit({ type: 'agent_start' })
  setStatus(proc, undefined)
  say('Audit done.')
  proc.emit({ type: 'turn_end' })
  proc.emit({ type: 'agent_end' })
  proc.emit({ type: 'agent_settled' })
  await tick()

  const text = conn.updates
    .map((u: any) => u.update)
    .filter((u: any) => u.sessionUpdate === 'agent_message_chunk')
    .map((u: any) => u.content.text)
    .join('')
  assert.match(text, /^Waiting on the audit\.\n\nAudit done\.\n\n↳/)
})

test('PiAcpSession: the job list clears when pi dies, while held or idle', async () => {
  for (const held of [true, false]) {
    const { proc, session, track, plans } = setup()
    track(session.prompt('go'))
    session.showPlan([{ content: 'keep', priority: 'medium', status: 'pending' }])
    setList(proc, '• sleep 120')
    setStatus(proc, held ? '1 background job running' : undefined)
    settle(proc)
    await tick()
    proc.emitExit(null, 'SIGKILL')
    await tick()
    assert.equal(plans().at(-1), 'keep', `held=${held}`)
  }
})

test('PiAcpSession: running jobs get a dropdown that stops them mid-turn', async () => {
  const { proc, conn, session, track, result } = setup()
  const sent = () => conn.updates.map(u => (u as any).update).filter(u => u.sessionUpdate === 'config_option_update')
  const names = () =>
    sent()
      .at(-1)
      .configOptions.find((o: any) => o.id === 'background_jobs')
      ?.options.flatMap((g: any) => g.options.map((o: any) => o.name))
  session.configOptionsSent([])
  track(session.prompt('go'))
  setStatus(proc, '1 background job running')
  setList(proc, '• build · 5s\t/tmp/b.log\tproc_1')
  settle(proc)
  await tick()
  assert.deepEqual(names(), ['1 job', 'build'])

  setList(proc, '• build · 6s\t/tmp/b.log\tproc_1')
  await tick()
  assert.equal(sent().length, 1, 'elapsed time alone must not close an open dropdown')

  setList(proc, '• build · 7s\t/tmp/b.log\tproc_1\n• dev · server · 1s\t/tmp/d.log\tproc_2')
  await tick()
  assert.deepEqual(names(), ['2 jobs', 'build', 'dev', 'All jobs'])

  proc.prompts.length = 0
  for (const value of ['running', 'proc_gone', 'proc_2', 'all']) await session.stopBackgroundJobs(value)
  assert.deepEqual(
    proc.prompts.map(p => p.message),
    ['/stop-jobs proc_2', '/stop-jobs']
  )
  assert.equal(result(), undefined)

  proc.emitExit(null, 'SIGKILL')
  await tick()
  assert.equal(names(), undefined)
  await session.stopBackgroundJobs('all')
  assert.equal(proc.prompts.length, 2)
})
