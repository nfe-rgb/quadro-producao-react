import assert from 'node:assert/strict'
import test from 'node:test'
import { selectMachineNotice } from './machineTvNotices.js'

const current = { id: 'current-id', code: '2185' }
const next = { id: 'next-id', code: '2241' }

test('does not render a notice when none is configured', () => {
  assert.equal(selectMachineNotice([], 'P1', current, next), null)
})

test('shows a transition notice only for its exact machine and OP pair', () => {
  const notice = {
    machine_id: 'P1',
    scope: 'transition',
    current_order_identity: 'current-id',
    next_order_identity: 'next-id',
    type: 'Troca de Cor',
  }

  assert.equal(selectMachineNotice([notice], 'P1', current, next), notice)
  assert.equal(selectMachineNotice([notice], 'P1', current, { id: 'following-id', code: '2242' }), null)
  assert.equal(selectMachineNotice([notice], 'P2', current, next), null)
  assert.equal(selectMachineNotice([notice], 'P1', current, null), null)
})

test('keeps general machine notices until cleared and prioritizes a matching transition', () => {
  const general = { machine_id: 'P1', scope: 'machine', type: 'Aguardando PCP' }
  const transition = {
    machine_id: 'P1',
    scope: 'transition',
    current_order_identity: 'current-id',
    next_order_identity: 'next-id',
    type: 'Troca de Cor',
  }

  assert.equal(selectMachineNotice([general], 'P1', null, null), general)
  assert.equal(selectMachineNotice([general, transition], 'P1', current, next), transition)
})
