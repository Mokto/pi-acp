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
  const session = new PiAcpSession({
    sessionId: 's1',
    cwd: process.cwd(),
    mcpServers: [],
    proc: proc as any,
    conn: asAgentConn(new FakeAgentSideConnection()),
    fileCommands: []
  })
  let done: string | undefined
  const track = (p: Promise<string>) => void p.then(r => (done = r))
  return { proc, session, track, result: () => done }
}

test('PiAcpSession: turn stays open while background jobs run, ends when they finish', async () => {
  const { proc, session, track, result } = setup()
  track(session.prompt('go'))

  setStatus(proc, '1 background job running')
  settle(proc)
  await tick()
  assert.equal(result(), undefined)

  // the job's exit wakes the agent: same turn, new run
  proc.emit({ type: 'agent_start' })
  setStatus(proc, undefined)
  proc.emit({ type: 'agent_end' })
  proc.emit({ type: 'agent_settled' })
  await tick()
  assert.equal(result(), 'end_turn')
})

test('PiAcpSession: status clearing with nothing woken ends the held turn', async () => {
  const { proc, session, track, result } = setup()
  track(session.prompt('go'))
  setStatus(proc, '1 background job running')
  settle(proc)
  await tick()
  assert.equal(result(), undefined)

  setStatus(proc, undefined)
  await tick()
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
