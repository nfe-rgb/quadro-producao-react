import assert from 'node:assert/strict'
import test from 'node:test'
import { DateTime } from 'luxon'
import {
  addProductionDuration,
  buildProductionForecasts,
  getDelayMetrics,
  getDueDateRisk,
  getProductionDurationSeconds,
  getProductionRate,
} from './productionSchedule.js'
import { getScheduledStopWindowAt } from './shifts.js'

const zone = 'America/Sao_Paulo'
const iso = (value) => DateTime.fromISO(value, { zone }).toISO()

test('calculates nominal and scheduled pieces per hour with 85% applied once', () => {
  const rate = getProductionRate({ cycleSeconds: 15, cavities: 5 })
  assert.equal(rate.nominalPiecesPerHour, 1200)
  assert.equal(rate.scheduledPiecesPerHour, 1020)
  assert.equal(getProductionRate({ cycleSeconds: 0, cavities: 5 }), null)
  assert.equal(getProductionRate({ cycleSeconds: 15, cavities: 0 }), null)
})

test('keeps fractional production seconds when calculating an order duration', () => {
  const rate = getProductionRate({ cycleSeconds: 15, cavities: 5 })
  const duration = getProductionDurationSeconds(20000, rate.scheduledPiecesPerHour)
  assert.ok(Math.abs(duration - (20000 / 1020) * 3600) < 0.000001)
  assert.ok(Math.abs(duration - 19.607843137254903 * 3600) < 0.000001)
})

test('sequences machine orders and forecasts only the active balance', () => {
  const now = DateTime.fromISO('2026-10-21T08:00:00', { zone })
  const orders = {
    P1: [
      { id: 'queued', machine_id: 'P1', status: 'AGUARDANDO', pos: 0, product: 'ITEM-2 - Produto', qty: 10000 },
      {
        id: 'active',
        machine_id: 'P1',
        status: 'PRODUZINDO',
        pos: 9,
        active_session_id: 'session-1',
        active_session_started_at: DateTime.fromISO('2026-10-21T06:00:00', { zone }).toISO(),
        product: 'ITEM-1 - Produto',
        qty: 20000,
        apontadas_pieces: 15000,
      },
    ],
  }
  const technicalData = {
    'ITEM-1': { cycleSeconds: 15, cavities: 5 },
    'ITEM-2': { cycleSeconds: 15, cavities: 5 },
  }
  const forecasts = buildProductionForecasts(orders, technicalData, new Map(), now)
  const active = forecasts.get('active')
  const queued = forecasts.get('queued')
  assert.equal(active.remainingPieces, 5000)
  assert.equal(active.durationSeconds, getProductionDurationSeconds(5000, 1020))
  assert.equal(queued.updatedStartAt, active.updatedEndAt)
  assert.equal(queued.remainingPieces, 10000)
})

test('forecasts remaining production from recalculation time, not the real start', () => {
  const now = DateTime.fromISO('2026-10-22T17:22:00', { zone })
  const actualStart = DateTime.fromISO('2026-10-22T08:00:00', { zone }).toISO()
  const forecast = buildProductionForecasts({
    P1: [{
      id: '2184',
      code: '2184',
      status: 'PRODUZINDO',
      active_session_id: 'session-2184',
      active_session_started_at: actualStart,
      started_at: actualStart,
      product: 'ITEM-2184 - Produto',
      qty: 30240,
      apontadas_pieces: 10080,
    }],
  }, { 'ITEM-2184': { cycleSeconds: 20, cavities: 5 } }, new Map(), now).get('2184')

  assert.equal(forecast.remainingPieces, 20160)
  assert.equal(forecast.rate.nominalPiecesPerHour, 900)
  assert.equal(forecast.rate.scheduledPiecesPerHour, 765)
  assert.equal(forecast.updatedStartAt, now.toISO())
  assert.equal(forecast.durationSeconds, (20160 / 765) * 3600)
  assert.equal(forecast.updatedEndAt, iso('2026-10-23T19:43:10.588'))
  assert.ok(Math.abs(
    DateTime.fromISO(forecast.updatedEndAt, { setZone: true }).diff(now, 'seconds').seconds
      - forecast.durationSeconds,
  ) < 0.001)
})

test('uses active low-efficiency cavities and blocks an invalid queue forecast', () => {
  const now = DateTime.fromISO('2026-10-21T08:00:00', { zone })
  const lowEfficiency = buildProductionForecasts({
    P1: [{
      id: 'low',
      status: 'BAIXA_EFICIENCIA',
      active_session_id: 'session-1',
      active_session_started_at: now.toISO(),
      loweff_notes: 'Cavidades abertas: 2',
      product: 'ITEM-1 - Produto',
      qty: 1000,
    }],
  }, { 'ITEM-1': { cycleSeconds: 15, cavities: 5 } }, new Map(), now).get('low')
  assert.equal(lowEfficiency.calculationCavities, 2)
  assert.equal(lowEfficiency.rate.scheduledPiecesPerHour, 408)

  const invalidQueue = buildProductionForecasts({
    P1: [
      { id: 'missing-tech', status: 'AGUARDANDO', pos: 0, product: 'SEM-ITEM - Produto', qty: 1000 },
      { id: 'blocked-next', status: 'AGUARDANDO', pos: 1, product: 'ITEM-1 - Produto', qty: 1000 },
    ],
  }, { 'ITEM-1': { cycleSeconds: 15, cavities: 5 } }, new Map(), now)
  assert.match(invalidQueue.get('missing-tech').blockedReason, /ciclo ou cavidades/)
  assert.match(invalidQueue.get('blocked-next').blockedReason, /ordem anterior/)
  assert.equal(invalidQueue.get('blocked-next').updatedEndAt, null)

  const invalidQuantity = buildProductionForecasts({
    P1: [{ id: 'invalid-quantity', status: 'AGUARDANDO', product: 'ITEM-1 - Produto', qty: '' }],
  }, { 'ITEM-1': { cycleSeconds: 15, cavities: 5 } }, new Map(), now).get('invalid-quantity')
  assert.match(invalidQuantity.blockedReason, /quantidade total/)
  assert.equal(invalidQuantity.updatedEndAt, null)
})

test('pauses Saturday at 13:00 and resumes Sunday at 23:00', () => {
  assert.equal(addProductionDuration(iso('2026-10-24T10:00:00'), 19 * 3600), iso('2026-10-26T15:00:00'))
  const rate = getProductionRate({ cycleSeconds: 15, cavities: 5 })
  const duration = getProductionDurationSeconds(20000, rate.scheduledPiecesPerHour)
  const result = DateTime.fromISO(addProductionDuration(iso('2026-10-24T10:00:00'), duration), { setZone: true }).setZone(zone)
  assert.equal(result.toFormat('yyyy-LL-dd HH:mm'), '2026-10-26 15:36')
})

test('handles exact pause boundaries and starts scheduled during the pause', () => {
  assert.equal(addProductionDuration(iso('2026-10-24T10:00:00'), 3 * 3600), iso('2026-10-24T13:00:00'))
  assert.equal(addProductionDuration(iso('2026-10-24T13:00:00'), 0), iso('2026-10-25T23:00:00'))
  assert.equal(addProductionDuration(iso('2026-10-24T13:00:00'), 3600), iso('2026-10-26T00:00:00'))
  assert.equal(addProductionDuration(iso('2026-10-25T22:59:00'), 60), iso('2026-10-25T23:01:00'))
})

test('central shift rules expose the same weekend pause boundaries', () => {
  assert.equal(getScheduledStopWindowAt(iso('2026-10-24T12:59:00')), null)
  assert.ok(getScheduledStopWindowAt(iso('2026-10-24T13:00:00')))
  assert.ok(getScheduledStopWindowAt(iso('2026-10-25T22:59:00')))
  assert.equal(getScheduledStopWindowAt(iso('2026-10-25T23:00:00')), null)
})

test('subtracts every weekend pause crossed by a long order', () => {
  assert.equal(addProductionDuration(iso('2026-10-24T10:00:00'), 40 * 3600), iso('2026-10-27T12:00:00'))
})

test('keeps start and end delay metrics independent', () => {
  const actualStart = iso('2026-10-21T15:00:00')
  const originalStart = iso('2026-10-20T22:00:00')
  const actualEnd = iso('2026-10-22T09:00:00')
  const originalEnd = iso('2026-10-22T05:00:00')
  const metrics = getDelayMetrics(
    { started_at: actualStart, finalized_at: actualEnd, due_date: '2026-10-21' },
    { original_start_at: originalStart, original_end_at: originalEnd },
  )
  assert.equal(metrics.startDelayMinutes, 17 * 60)
  assert.equal(metrics.endDelayMinutes, 4 * 60)
  assert.equal(metrics.deliveryDelayDays, 1)
})

test('compares date-only delivery deadlines at end of day without inventing a time', () => {
  assert.equal(getDueDateRisk(
    { due_date: '2026-10-23' },
    iso('2026-10-23T23:59:59'),
  ), false)
  assert.equal(getDueDateRisk(
    { due_date: '2026-10-23' },
    iso('2026-10-24T00:00:00'),
  ), true)
})
