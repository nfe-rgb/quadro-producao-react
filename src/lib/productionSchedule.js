import { DateTime } from 'luxon'
import { MAQUINAS } from './constants.js'

export const PRODUCTION_SCHEDULE_ZONE = 'America/Sao_Paulo'
export const DEFAULT_PRODUCTION_EFFICIENCY = 0.85
export const WEEKEND_STOP_START_HOUR = 13
export const WEEKEND_STOP_END_HOUR = 23

function getQueueOrderId(order) {
  return String(order?.source_order_id ?? order?.id ?? '')
}

export function getQueueProductCode(product) {
  return String(product || '').split(' - ')[0].trim()
}

function getQueueOrderCavities(order, catalogCavities, status) {
  if (status !== 'BAIXA_EFICIENCIA') return catalogCavities
  const match = String(order?.loweff_notes || '').match(/cavidades abertas\s*:\s*(\d+)/i)
  const openCavities = match ? Number(match[1]) : 0
  return Number.isFinite(openCavities) && openCavities > 0
    ? Math.min(catalogCavities, openCavities)
    : 0
}

function compareQueueOrders(left, right) {
  const leftStatus = String(left?.status || '').toUpperCase()
  const rightStatus = String(right?.status || '').toUpperCase()
  const leftUnderlyingStatus = String(left?.underlying_status || '').toUpperCase()
  const rightUnderlyingStatus = String(right?.underlying_status || '').toUpperCase()
  const leftPinned = Number(Boolean(
    (leftStatus && leftStatus !== 'AGUARDANDO')
    || (leftUnderlyingStatus && leftUnderlyingStatus !== 'AGUARDANDO')
    || left?.active_session_id
    || left?.scheduled_stop_active
  ))
  const rightPinned = Number(Boolean(
    (rightStatus && rightStatus !== 'AGUARDANDO')
    || (rightUnderlyingStatus && rightUnderlyingStatus !== 'AGUARDANDO')
    || right?.active_session_id
    || right?.scheduled_stop_active
  ))
  if (leftPinned !== rightPinned) return rightPinned - leftPinned
  const leftPos = Number.isFinite(Number(left?.pos)) ? Number(left.pos) : 999999
  const rightPos = Number.isFinite(Number(right?.pos)) ? Number(right.pos) : 999999
  if (leftPos !== rightPos) return leftPos - rightPos
  return (Date.parse(left?.created_at || '') || 0) - (Date.parse(right?.created_at || '') || 0)
}

export function isQueuedProductionOrder(order) {
  const status = String(order?.status || '').toUpperCase()
  const underlyingStatus = String(order?.underlying_status || '').toUpperCase()
  return status === 'AGUARDANDO'
    || (!order?.active_session_id && order?.scheduled_stop_active && underlyingStatus === 'AGUARDANDO')
}

export function buildProductionForecasts(ordersByMachine, techByCode, plansById, now) {
  const forecasts = new Map()
  for (const machineId of MAQUINAS) {
    let machineAvailableAt = now
    let blockedByUnknownDuration = false
    const queue = [...(ordersByMachine[machineId] || [])].sort(compareQueueOrders)

    for (const order of queue) {
      const id = getQueueOrderId(order)
      const status = String(order?.status || 'AGUARDANDO').toUpperCase()
      const active = Boolean(order?.active_session_id)
      const isProducing = active && ['PRODUZINDO', 'BAIXA_EFICIENCIA'].includes(status)
      const isStopped = status === 'PARADA'
      const expectedStopEnd = order?.scheduled_stop_ends_at ? asDateTime(order.scheduled_stop_ends_at) : null
      const productCode = getQueueProductCode(order?.product)
      const tech = techByCode[productCode]
      const calculationCavities = tech
        ? getQueueOrderCavities(order, tech.cavities, status)
        : 0
      const rate = tech && calculationCavities > 0 ? getProductionRate({
        cycleSeconds: tech.cycleSeconds,
        cavities: calculationCavities,
        efficiency: DEFAULT_PRODUCTION_EFFICIENCY,
      }) : null
      const totalPieces = Number(String(order?.qty ?? '').replace(',', '.'))
      const quantityValid = Number.isFinite(totalPieces) && totalPieces > 0
      const normalizedTotal = quantityValid ? totalPieces : 0
      const producedPieces = Math.min(normalizedTotal, Math.max(0, Number(order?.apontadas_pieces || 0)))
      const remainingPieces = Math.max(0, normalizedTotal - producedPieces)
      const durationSeconds = quantityValid && rate && remainingPieces > 0
        ? getProductionDurationSeconds(remainingPieces, rate.scheduledPiecesPerHour)
        : quantityValid && rate && remainingPieces === 0 ? 0 : null

      let start = machineAvailableAt
      let blockedReason = null
      if (blockedByUnknownDuration) {
        blockedReason = 'Previsão indisponível: duração da ordem anterior desconhecida.'
      } else if (isStopped) {
        if (expectedStopEnd?.isValid && expectedStopEnd > now) start = expectedStopEnd
        else {
          blockedReason = 'Máquina parada sem horário previsto de retomada.'
          blockedByUnknownDuration = true
        }
      } else if (status !== 'AGUARDANDO' && !active) {
        blockedReason = 'Previsão indisponível: regularize a sessão de produção desta ordem.'
        blockedByUnknownDuration = true
      } else if (isProducing) {
        start = now > machineAvailableAt ? now : machineAvailableAt
      }

      const startIso = blockedReason ? null : start.toISO()
      const endIso = !blockedReason && durationSeconds != null
        ? addProductionDuration(startIso, durationSeconds)
        : null
      if (!quantityValid && !blockedReason) {
        blockedReason = 'Previsão indisponível: quantidade total da ordem inválida.'
        blockedByUnknownDuration = true
      }
      if (!rate && !blockedReason) {
        blockedReason = status === 'BAIXA_EFICIENCIA'
          ? 'Previsão indisponível: cavidades abertas da baixa eficiência não identificadas.'
          : 'Previsão indisponível: ciclo ou cavidades inválidos/não cadastrados.'
        blockedByUnknownDuration = true
      }
      if (endIso) machineAvailableAt = DateTime.fromISO(endIso, { setZone: true }).setZone(PRODUCTION_SCHEDULE_ZONE)
      else if (!blockedReason) blockedByUnknownDuration = true

      const storedPlan = plansById.get(id)
      const isQueued = !active && isQueuedProductionOrder(order)
      const canEstablishBaseline = isQueued && rate && endIso
      const originalStartAt = storedPlan?.original_start_at || (canEstablishBaseline ? startIso : null)
      const originalEndAt = storedPlan?.original_end_at || (canEstablishBaseline ? endIso : null)
      forecasts.set(id, {
        order,
        machineId,
        tech: tech || null,
        rate,
        calculationCavities,
        totalPieces: normalizedTotal,
        producedPieces,
        remainingPieces,
        durationSeconds,
        updatedStartAt: startIso,
        updatedEndAt: endIso,
        originalStartAt,
        originalEndAt,
        blockedReason,
        isProducing,
      })
    }
  }
  return forecasts
}

function asDateTime(value, zone = PRODUCTION_SCHEDULE_ZONE) {
  if (DateTime.isDateTime(value)) return value.setZone(zone)
  if (value instanceof Date) return DateTime.fromJSDate(value, { zone })
  if (typeof value === 'number') return DateTime.fromMillis(value, { zone })
  if (typeof value !== 'string' || !value.trim()) return DateTime.invalid('missing date')
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? DateTime.fromISO(value, { zone }).startOf('day')
    : DateTime.fromISO(value, { setZone: true }).setZone(zone)
  return parsed
}

function getWeekendPauseAt(dateTime) {
  const saturday = dateTime.weekday === 6
    ? dateTime.startOf('day')
    : dateTime.weekday === 7
      ? dateTime.startOf('day').minus({ days: 1 })
      : null
  if (!saturday) return null

  const start = saturday.set({ hour: WEEKEND_STOP_START_HOUR, minute: 0, second: 0, millisecond: 0 })
  const end = saturday.plus({ days: 1 }).set({ hour: WEEKEND_STOP_END_HOUR, minute: 0, second: 0, millisecond: 0 })
  return dateTime >= start && dateTime < end ? { start, end } : null
}

export function getProductionRate({ cycleSeconds, cavities, efficiency = DEFAULT_PRODUCTION_EFFICIENCY }) {
  const cycle = Number(cycleSeconds)
  const cavityCount = Number(cavities)
  const rate = Number(efficiency)
  if (![cycle, cavityCount, rate].every(Number.isFinite) || cycle <= 0 || cavityCount <= 0 || rate <= 0 || rate > 1) {
    return null
  }

  const nominalPiecesPerHour = (3600 / cycle) * cavityCount
  return {
    nominalPiecesPerHour,
    scheduledPiecesPerHour: nominalPiecesPerHour * rate,
  }
}

export function getProductionDurationSeconds(quantity, rate) {
  const pieces = Number(quantity)
  const piecesPerHour = Number(rate)
  if (!Number.isFinite(pieces) || pieces < 0 || !Number.isFinite(piecesPerHour) || piecesPerHour <= 0) return null
  return (pieces / piecesPerHour) * 3600
}

export function normalizeProductionStart(startInput, zone = PRODUCTION_SCHEDULE_ZONE) {
  let start = asDateTime(startInput, zone)
  if (!start.isValid) return null
  const pause = getWeekendPauseAt(start)
  if (pause) start = pause.end
  return start
}

export function addProductionDuration(startInput, durationSeconds, zone = PRODUCTION_SCHEDULE_ZONE) {
  const duration = Number(durationSeconds)
  const start = normalizeProductionStart(startInput, zone)
  if (!start?.isValid || !Number.isFinite(duration) || duration < 0) return null
  if (duration === 0) return start.toISO()

  let cursor = start
  let remainingMs = duration * 1000
  while (remainingMs > 0) {
    const local = cursor.setZone(zone)
    const daysUntilSaturday = (6 - local.weekday + 7) % 7
    const nextSaturday = local.startOf('day').plus({ days: daysUntilSaturday })
    const pauseStart = nextSaturday.set({ hour: WEEKEND_STOP_START_HOUR, minute: 0, second: 0, millisecond: 0 })
    const pause = getWeekendPauseAt(cursor)

    if (pause) {
      cursor = pause.end
      continue
    }

    const availableMs = pauseStart.toMillis() - cursor.toMillis()
    if (availableMs <= 0) {
      cursor = pauseStart.plus({ days: 1 }).set({ hour: WEEKEND_STOP_END_HOUR })
      continue
    }
    if (remainingMs <= availableMs) return cursor.plus({ milliseconds: remainingMs }).toISO()

    remainingMs -= availableMs
    cursor = pauseStart.plus({ days: 1 }).set({ hour: WEEKEND_STOP_END_HOUR, minute: 0, second: 0, millisecond: 0 })
  }

  return cursor.toISO()
}

export function getWeekendStopsInRange(startInput, endInput, zone = PRODUCTION_SCHEDULE_ZONE) {
  const start = asDateTime(startInput, zone)
  const end = asDateTime(endInput, zone)
  if (!start.isValid || !end.isValid || end <= start) return []

  const intervals = []
  let saturday = start.startOf('day').minus({ days: (start.weekday + 1) % 7 })
  if (saturday.plus({ days: 1 }).set({ hour: WEEKEND_STOP_END_HOUR }) <= start) {
    saturday = saturday.plus({ days: 7 })
  }
  while (saturday.set({ hour: WEEKEND_STOP_START_HOUR }) < end) {
    const pauseStart = saturday.set({ hour: WEEKEND_STOP_START_HOUR, minute: 0, second: 0, millisecond: 0 })
    const pauseEnd = saturday.plus({ days: 1 }).set({ hour: WEEKEND_STOP_END_HOUR, minute: 0, second: 0, millisecond: 0 })
    const clippedStart = pauseStart < start ? start : pauseStart
    const clippedEnd = pauseEnd > end ? end : pauseEnd
    if (clippedEnd > clippedStart) intervals.push({ start: clippedStart.toISO(), end: clippedEnd.toISO() })
    saturday = saturday.plus({ days: 7 })
  }
  return intervals
}

export function getDelayMetrics(order, plan) {
  const actualStart = order?.started_at || order?.active_session_started_at || null
  const actualEnd = order?.finalized_at || null
  const originalStart = plan?.original_start_at || null
  const originalEnd = plan?.original_end_at || null
  const startDelayMinutes = actualStart && originalStart
    ? (Date.parse(actualStart) - Date.parse(originalStart)) / 60000
    : null
  const endDelayMinutes = actualEnd && originalEnd
    ? (Date.parse(actualEnd) - Date.parse(originalEnd)) / 60000
    : null
  const dueDate = String(order?.due_date || '').trim()
  let deliveryDelayMinutes = null
  let deliveryDelayDays = null

  if (actualEnd && dueDate) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
      const due = asDateTime(dueDate).startOf('day')
      const completed = asDateTime(actualEnd).startOf('day')
      if (due.isValid && completed.isValid) {
        deliveryDelayDays = Math.round(completed.diff(due, 'days').days)
      }
    } else {
      const due = asDateTime(dueDate)
      if (due.isValid) deliveryDelayMinutes = (Date.parse(actualEnd) - due.toMillis()) / 60000
    }
  }

  return { startDelayMinutes, endDelayMinutes, deliveryDelayMinutes, deliveryDelayDays }
}

export function getDueDateRisk(order, predictedEnd) {
  if (!predictedEnd || !order?.due_date) return false
  const dueDate = String(order.due_date).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    const predicted = asDateTime(predictedEnd)
    const due = asDateTime(dueDate).endOf('day')
    return predicted.isValid && due.isValid && predicted > due
  }
  const due = asDateTime(dueDate)
  const predicted = asDateTime(predictedEnd)
  return due.isValid && predicted.isValid && predicted > due
}

export function formatDelay(minutes) {
  if (minutes == null || !Number.isFinite(minutes)) return '—'
  const rounded = Math.round(Math.abs(minutes))
  const days = Math.floor(rounded / (24 * 60))
  const hours = Math.floor((rounded % (24 * 60)) / 60)
  const mins = rounded % 60
  const prefix = minutes > 0 ? 'Atraso de ' : minutes < 0 ? 'Antecipação de ' : 'No horário'
  if (minutes === 0) return prefix
  const parts = []
  if (days) parts.push(`${days} dia${days === 1 ? '' : 's'}`)
  if (hours) parts.push(`${hours} h`)
  if (mins || parts.length === 0) parts.push(`${mins} min`)
  return `${prefix}${parts.join(' ')}`
}

export function formatDateTime(value, zone = PRODUCTION_SCHEDULE_ZONE) {
  const dateTime = asDateTime(value, zone)
  return dateTime.isValid ? dateTime.toFormat('dd/LL HH:mm') : '—'
}
