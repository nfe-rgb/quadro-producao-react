import assert from 'node:assert/strict'
import test from 'node:test'
import { DateTime } from 'luxon'
import {
  buildWeeklyPlan,
  getActualProductionSegments,
  includeActiveSessionFallbacks,
} from './weeklySchedule.js'

const zone = 'America/Sao_Paulo'
const iso = (value) => DateTime.fromISO(value, { zone }).toISO()

test('sequences production through a defined setup and keeps missing setup distinct from zero', () => {
  const orderIdsByMachine = { P1: ['2185', '2241', '2300'] }
  const orders = new Map([
    ['2185', { id: '2185', qty: 85, product: 'A - Produto' }],
    ['2241', { id: '2241', qty: 85, product: 'A - Produto' }],
    ['2300', { id: '2300', qty: 85, product: 'A - Produto' }],
  ])
  const setups = new Map([
    ['P1:2185:2241', { duration_minutes: 120, type: 'ajuste' }],
    ['P1:2241:2300', { duration_minutes: 0, type: 'troca de cor' }],
  ])
  const plan = buildWeeklyPlan(orderIdsByMachine, orders, { A: { cycleSeconds: 36, cavities: 1 } }, setups, iso('2026-10-19T00:00:00'))
  const [first, second, third] = plan.machines.P1.orders
  assert.equal(first.end_at, iso('2026-10-19T01:00:00'))
  assert.equal(second.start_at, iso('2026-10-19T03:00:00'))
  assert.equal(third.start_at, second.end_at)

  const missingSetup = buildWeeklyPlan(orderIdsByMachine, orders, { A: { cycleSeconds: 36, cavities: 1 } }, new Map(), iso('2026-10-19T00:00:00'))
  assert.equal(missingSetup.machines.P1.orders[1].start_at, null)
  assert.equal(missingSetup.machines.P1.orders[1].setup_before.duration_minutes, null)
  assert.match(missingSetup.machines.P1.orders[1].blocked_reason, /Set-up não informado/)
  assert.equal(plan.machines.P1.transitions[1].duration_minutes, 0)
})

test('pauses planned production and setup across Saturday 13:00 to Sunday 23:00', () => {
  const planned = buildWeeklyPlan(
    { P1: ['2185', '2241'] },
    new Map([
      ['2185', { id: '2185', qty: 340, product: 'A' }],
      ['2241', { id: '2241', qty: 170, product: 'A' }],
    ]),
    { A: { cycleSeconds: 36, cavities: 1 } },
    new Map([['P1:2185:2241', { duration_minutes: 120 }]]),
    iso('2026-10-24T10:00:00'),
  )
  assert.equal(planned.machines.P1.orders[0].end_at, iso('2026-10-26T00:00:00'))
  assert.equal(planned.machines.P1.orders[1].setup_before.start_at, iso('2026-10-26T00:00:00'))
  assert.equal(planned.machines.P1.orders[1].start_at, iso('2026-10-26T02:00:00'))
})

test('includes recorded stops in machine occupancy and splits excess after planned duration', () => {
  const groups = [{
    orderId: '2185',
    session: { machine_id: 'P1', started_at: iso('2026-10-19T00:00:00'), ended_at: null },
    stops: [{ started_at: iso('2026-10-19T04:00:00'), ended_at: iso('2026-10-19T06:00:00') }],
  }]
  const segments = getActualProductionSegments(
    groups,
    iso('2026-10-19T00:00:00'),
    iso('2026-10-20T00:00:00'),
    iso('2026-10-19T14:00:00'),
    new Map([['2185', 10 * 3600]]),
  )
  assert.equal(segments.reduce((total, segment) => total + segment.end_ms - segment.start_ms, 0), 14 * 3600 * 1000)
  assert.equal(segments.filter((segment) => segment.kind === 'actual').reduce((total, segment) => total + segment.end_ms - segment.start_ms, 0), 10 * 3600 * 1000)
  assert.equal(segments.filter((segment) => segment.kind === 'excess').reduce((total, segment) => total + segment.end_ms - segment.start_ms, 0), 4 * 3600 * 1000)
  assert.ok(segments.every((segment) => segment.end_ms <= Date.parse(iso('2026-10-19T14:00:00'))))
})

test('renders separate actual bars for production sessions separated by interruption', () => {
  const groups = [
    {
      orderId: '2185',
      session: { id: 'first', machine_id: 'P1', started_at: iso('2026-10-23T08:00:00'), ended_at: iso('2026-10-24T08:00:00') },
      stops: [],
    },
    {
      orderId: '2185',
      session: { id: 'resumed', machine_id: 'P1', started_at: iso('2026-10-26T08:00:00'), ended_at: iso('2026-10-27T08:00:00') },
      stops: [],
    },
  ]
  const segments = getActualProductionSegments(
    groups,
    iso('2026-10-19T00:00:00'),
    iso('2026-10-28T00:00:00'),
    iso('2026-10-27T12:00:00'),
    new Map([['2185', 72 * 3600]]),
  )

  assert.equal(segments.length, 2)
  assert.deepEqual(segments.map(({ start_ms, end_ms, kind }) => ({
    start: DateTime.fromMillis(start_ms, { zone }).toISO(),
    end: DateTime.fromMillis(end_ms, { zone }).toISO(),
    kind,
  })), [
    { start: iso('2026-10-23T08:00:00'), end: iso('2026-10-24T08:00:00'), kind: 'actual' },
    { start: iso('2026-10-26T08:00:00'), end: iso('2026-10-27T08:00:00'), kind: 'actual' },
  ])
})

test('uses the explicit active session start when a session group was not loaded', () => {
  const activeOrder = {
    id: '2185',
    source_order_id: '2185',
    status: 'PRODUZINDO',
    active_session_id: 'session-2185',
    active_session_started_at: iso('2026-10-27T08:00:00'),
    active_machine_id: 'P1',
  }
  const groups = includeActiveSessionFallbacks([], [activeOrder])
  const segments = getActualProductionSegments(
    groups,
    iso('2026-10-26T00:00:00'),
    iso('2026-11-02T00:00:00'),
    iso('2026-10-27T10:00:00'),
    new Map([['2185', 10 * 3600]]),
  )

  assert.equal(segments.length, 1)
  assert.equal(segments[0].machine_id, 'P1')
  assert.equal(segments[0].kind, 'actual')
  assert.equal(segments[0].start_ms, Date.parse(iso('2026-10-27T08:00:00')))
  assert.equal(segments[0].end_ms, Date.parse(iso('2026-10-27T10:00:00')))
})

test('requires a recorded start for legacy active production and does not duplicate loaded sessions', () => {
  const statusOnly = includeActiveSessionFallbacks([], [{
    id: '2185',
    status: 'PRODUZINDO',
  }])
  assert.equal(statusOnly.length, 0)

  const legacyActive = includeActiveSessionFallbacks([], [{
    id: '2185',
    status: 'PRODUZINDO',
    started_at: iso('2026-10-27T08:00:00'),
    machine_id: 'P1',
  }])
  assert.equal(legacyActive.length, 1)
  assert.equal(legacyActive[0].session.started_at, iso('2026-10-27T08:00:00'))

  const loadedGroup = {
    orderId: '2185',
    session: { id: 'session-2185', machine_id: 'P1', started_at: iso('2026-10-27T08:00:00') },
    stops: [],
  }
  const groups = includeActiveSessionFallbacks([loadedGroup], [{
    id: '2185',
    active_session_id: 'session-2185',
    active_session_started_at: iso('2026-10-27T08:00:00'),
    active_machine_id: 'P1',
  }])
  assert.equal(groups.length, 1)
})

test('keeps machine occupancy continuous across the scheduled weekend pause', () => {
  const groups = [{
    orderId: '2185',
    session: { machine_id: 'P1', started_at: iso('2026-10-24T10:00:00'), ended_at: iso('2026-10-26T02:00:00') },
    stops: [],
  }]
  const segments = getActualProductionSegments(
    groups,
    iso('2026-10-24T00:00:00'),
    iso('2026-10-27T00:00:00'),
    iso('2026-10-27T00:00:00'),
    new Map([['2185', 100 * 3600]]),
  )
  const executedMs = segments.reduce((total, segment) => total + segment.end_ms - segment.start_ms, 0)
  assert.equal(executedMs, 40 * 3600 * 1000)
  assert.equal(segments.length, 1)
  assert.equal(segments[0].start_ms, Date.parse(iso('2026-10-24T10:00:00')))
  assert.equal(segments[0].end_ms, Date.parse(iso('2026-10-26T02:00:00')))
})
