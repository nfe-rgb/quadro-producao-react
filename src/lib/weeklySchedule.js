import { DateTime } from 'luxon'
import {
  addProductionDuration,
  getProductionDurationSeconds,
  getProductionRate,
  PRODUCTION_SCHEDULE_ZONE,
} from './productionSchedule.js'

export const WEEKLY_SCHEDULE_CALENDAR = {
  zone: PRODUCTION_SCHEDULE_ZONE,
  weeklyStopStart: 'Saturday 13:00',
  weeklyStopEnd: 'Sunday 23:00',
}

export function getTransitionSetupKey(machineId, fromOrderId, toOrderId) {
  return [machineId, fromOrderId, toOrderId].map((value) => String(value || '')).join(':')
}

function getOrderId(order) {
  return String(order?.source_order_id ?? order?.id ?? '')
}

function getProductCode(product) {
  return String(product || '').split(' - ')[0].trim()
}

export function buildWeeklyPlan(orderIdsByMachine, ordersById, techByCode, setupsByKey, startInput) {
  const planStart = DateTime.fromISO(String(startInput), { setZone: true }).setZone(PRODUCTION_SCHEDULE_ZONE)
  const machines = {}

  for (const [machineId, orderIds] of Object.entries(orderIdsByMachine || {})) {
    let cursor = planStart
    let blockedByMissingSetup = false
    let previousOrderId = null
    const orders = []
    const transitions = []

    for (const orderId of orderIds || []) {
      const order = ordersById.get(String(orderId))
      if (!order) continue
      const id = getOrderId(order)
      const technicalData = techByCode[getProductCode(order.product)]
      const cycleSeconds = Number(order.plan_cycle_seconds ?? technicalData?.cycleSeconds)
      const cavities = Number(order.plan_cavities ?? technicalData?.cavities)
      const quantity = Number(String(order.plan_quantity ?? order.qty ?? '').replace(',', '.'))
      const validQuantity = Number.isFinite(quantity) && quantity > 0
      const rate = getProductionRate({ cycleSeconds, cavities })
      const durationSeconds = validQuantity && rate
        ? getProductionDurationSeconds(quantity, rate.scheduledPiecesPerHour)
        : null
      let setup = null
      let setupStartAt = null
      let setupEndAt = null
      let startAt = null
      let endAt = null
      let blockedReason = null

      if (previousOrderId) {
        setup = setupsByKey.get(getTransitionSetupKey(machineId, previousOrderId, id)) || null
        const hasSetupDuration = setup?.duration_minutes != null
          && String(setup.duration_minutes).trim() !== ''
          && Number.isFinite(Number(setup.duration_minutes))
        if (!hasSetupDuration) {
          blockedByMissingSetup = true
          blockedReason = 'Set-up não informado para esta transição.'
          setup = { duration_minutes: null, type: null, notes: null }
          transitions.push({
            machine_id: machineId,
            from_order_id: previousOrderId,
            to_order_id: id,
            duration_minutes: null,
            type: null,
            notes: null,
            start_at: null,
            end_at: null,
            status: 'not_informed',
          })
        } else if (blockedByMissingSetup) {
          blockedReason = 'Sequência bloqueada por um set-up não informado anteriormente.'
        } else {
          const setupDurationSeconds = Number(setup.duration_minutes) * 60
          setupStartAt = cursor.toISO()
          setupEndAt = addProductionDuration(setupStartAt, setupDurationSeconds)
          cursor = DateTime.fromISO(setupEndAt, { setZone: true }).setZone(PRODUCTION_SCHEDULE_ZONE)
          transitions.push({
            machine_id: machineId,
            from_order_id: previousOrderId,
            to_order_id: id,
            duration_minutes: Number(setup.duration_minutes),
            type: setup.type || null,
            notes: setup.notes || null,
            start_at: setupStartAt,
            end_at: setupEndAt,
            status: 'planned',
          })
        }
      }

      if (!validQuantity) blockedReason ||= 'Quantidade programada inválida ou ausente.'
      if (!rate) blockedReason ||= 'Ciclo ou cavidades inválidos/ausentes no cadastro.'
      if (!blockedByMissingSetup && !blockedReason) {
        startAt = cursor.toISO()
        endAt = addProductionDuration(startAt, durationSeconds)
        if (endAt) cursor = DateTime.fromISO(endAt, { setZone: true }).setZone(PRODUCTION_SCHEDULE_ZONE)
        else blockedReason = 'Não foi possível calcular a duração prevista.'
      } else if (previousOrderId) {
        blockedByMissingSetup = true
      }

      orders.push({
        order_id: id,
        machine_id: machineId,
        op_code: String(order.code || order.op_code || ''),
        customer: order.customer || '',
        product: order.product || '',
        color: order.color || '',
        standard: order.standard || '',
        quantity: validQuantity ? quantity : null,
        cycle_seconds: Number.isFinite(cycleSeconds) && cycleSeconds > 0 ? cycleSeconds : null,
        cavities: Number.isFinite(cavities) && cavities > 0 ? cavities : null,
        efficiency: 0.85,
        rate_pieces_per_hour: rate?.scheduledPiecesPerHour ?? null,
        duration_seconds: durationSeconds,
        start_at: startAt,
        end_at: endAt,
        setup_before: setup ? {
          from_order_id: previousOrderId,
          to_order_id: id,
          duration_minutes: setup.duration_minutes != null && String(setup.duration_minutes).trim() !== ''
            && Number.isFinite(Number(setup.duration_minutes))
            ? Number(setup.duration_minutes)
            : null,
          type: setup.type || null,
          notes: setup.notes || null,
          start_at: setupStartAt,
          end_at: setupEndAt,
        } : null,
        blocked_reason: blockedReason,
      })
      previousOrderId = id
    }

    machines[machineId] = { orders, transitions }
  }

  return { machines, calendar: WEEKLY_SCHEDULE_CALENDAR }
}

export function includeActiveSessionFallbacks(registroGrupos, orders) {
  const groups = [...(registroGrupos || [])]
  const knownSessionIds = new Set(groups.map((group) => String(group?.session?.id || '')).filter(Boolean))
  const groupsByOrderId = new Map()
  for (const group of groups) {
    const orderId = String(group?.orderId || group?.ordem?.source_order_id || '')
    if (!orderId) continue
    const matching = groupsByOrderId.get(orderId) || []
    matching.push(group)
    groupsByOrderId.set(orderId, matching)
  }

  for (const order of orders || []) {
    const orderId = String(order?.source_order_id || order?.id || order?.order_id || '')
    const status = String(order?.status || '').toUpperCase()
    const isRunning = status === 'PRODUZINDO' || status === 'BAIXA_EFICIENCIA'
    const startedAt = order?.active_session_started_at
      || (isRunning ? order?.restarted_at || order?.started_at : null)
    const sessionId = String(order?.active_session_id || (isRunning && startedAt ? `legacy-active:${orderId}` : ''))
    if (!sessionId || !startedAt || !orderId || knownSessionIds.has(sessionId)) continue
    const orderGroups = groupsByOrderId.get(orderId) || []
    if (orderGroups.some((group) => group?.session && !group.session.ended_at)) continue
    const legacyGroup = orderGroups.find((group) => !group?.session)
    groups.push({
      id: `${orderId}:${sessionId}:active-fallback`,
      orderId,
      session: {
        id: sessionId,
        machine_id: order.active_machine_id || order.machine_id || legacyGroup?.ordem?.machine_id || '',
        started_at: startedAt,
        ended_at: null,
      },
      stops: legacyGroup?.stops || [],
      ordem: order,
    })
    knownSessionIds.add(sessionId)
  }

  return groups
}

export function getActualProductionSegments(registroGrupos, rangeStart, rangeEnd, nowInput, plannedDurationSecondsByOrder = new Map()) {
  const startBound = DateTime.fromISO(String(rangeStart), { setZone: true }).toMillis()
  const requestedEnd = DateTime.fromISO(String(rangeEnd), { setZone: true }).toMillis()
  const nowMs = DateTime.fromISO(String(nowInput), { setZone: true }).toMillis()
  const endBound = Math.min(requestedEnd, nowMs)
  if (![startBound, requestedEnd, nowMs].every(Number.isFinite) || endBound <= startBound) return []

  const segments = []
  const expectedRemainingByOrder = new Map()

  const chronologicalGroups = [...(registroGrupos || [])].sort((left, right) => (
    (Date.parse(left?.session?.started_at || '') || 0) - (Date.parse(right?.session?.started_at || '') || 0)
  ))
  for (const group of chronologicalGroups) {
    const session = group?.session
    const sessionStart = Date.parse(session?.started_at || '')
    if (!Number.isFinite(sessionStart)) continue
    const sessionEndValue = session?.ended_at ? Date.parse(session.ended_at) : nowMs
    if (!Number.isFinite(sessionEndValue) || sessionEndValue <= sessionStart) continue
    const clippedStart = Math.max(startBound, sessionStart)
    const clippedEnd = Math.min(endBound, sessionEndValue)
    if (clippedEnd <= clippedStart) continue

    const orderId = String(group.orderId || group.ordem?.source_order_id || '')
    const machineId = String(session.machine_id || group.ordem?.machine_id || '')
    if (!expectedRemainingByOrder.has(orderId)) {
      const plannedSeconds = plannedDurationSecondsByOrder.get(orderId)
      expectedRemainingByOrder.set(
        orderId,
        Number.isFinite(plannedSeconds) && plannedSeconds >= 0 ? plannedSeconds * 1000 : null,
      )
    }
    let expectedRemainingMs = expectedRemainingByOrder.get(orderId)

    if (expectedRemainingMs == null) {
      segments.push({ order_id: orderId, machine_id: machineId, start_ms: clippedStart, end_ms: clippedEnd, kind: 'unplanned' })
      continue
    }

    if (expectedRemainingMs <= 0) {
      segments.push({ order_id: orderId, machine_id: machineId, start_ms: clippedStart, end_ms: clippedEnd, kind: 'excess' })
      continue
    }

    const expectedEnd = Math.min(clippedEnd, clippedStart + expectedRemainingMs)
    if (expectedEnd > clippedStart) {
      segments.push({ order_id: orderId, machine_id: machineId, start_ms: clippedStart, end_ms: expectedEnd, kind: 'actual' })
      expectedRemainingMs -= expectedEnd - clippedStart
    }
    if (expectedEnd < clippedEnd) {
      segments.push({ order_id: orderId, machine_id: machineId, start_ms: expectedEnd, end_ms: clippedEnd, kind: 'excess' })
    }
    expectedRemainingByOrder.set(orderId, expectedRemainingMs)
  }

  return segments
}
