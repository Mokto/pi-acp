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
  return { proc, session, track, result: () => done, footers, plans }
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

test('PiAcpSession: the plan panel shows the background jobs while the turn waits on them', async () => {
  const { proc, session, track, plans } = setup()
  track(session.prompt('go'))
  setStatus(proc, '2 background jobs running')
  settle(proc)
  await tick()
  assert.deepEqual(plans(), ['2 background jobs running'])

  setStatus(proc, '1 background job running')
  await tick()
  assert.deepEqual(plans(), ['2 background jobs running', '1 background job running'])

  proc.emit({ type: 'agent_start' })
  await tick()
  assert.deepEqual(plans(), ['2 background jobs running', '1 background job running', ''])
})
