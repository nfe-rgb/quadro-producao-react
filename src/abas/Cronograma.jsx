import { useEffect, useMemo, useRef, useState } from 'react'
import { DateTime } from 'luxon'
import { supabase } from '../lib/supabaseClient'
import { MAQUINAS } from '../lib/constants'
import {
  buildProductionForecasts,
  formatDateTime,
  formatDelay,
  getDelayMetrics,
  getDueDateRisk,
  getWeekendStopsInRange,
  isQueuedProductionOrder,
  PRODUCTION_SCHEDULE_ZONE,
} from '../lib/productionSchedule'

const PERIODS = [
  { id: 'day', label: 'Dia' },
  { id: 'threeDays', label: 'Próximos dias' },
  { id: 'week', label: 'Semana' },
  { id: 'month', label: 'Mês' },
  { id: 'custom', label: 'Personalizado' },
]

function getProductCode(product) {
  return String(product || '').split(' - ')[0].trim()
}

function getOrderId(order) {
  return String(order?.source_order_id ?? order?.id ?? '')
}

function getMachineQueueIds(ordersByMachine, machineId, previewQueue, includePreview = true) {
  const orders = [...(ordersByMachine[machineId] || [])].sort((left, right) => {
    const leftPosition = Number.isFinite(Number(left.pos)) ? Number(left.pos) : 999999
    const rightPosition = Number.isFinite(Number(right.pos)) ? Number(right.pos) : 999999
    return leftPosition - rightPosition
  })
  const active = orders.filter((order) => !isQueuedProductionOrder(order))
  const queued = orders.filter(isQueuedProductionOrder)
  const previewIds = includePreview ? previewQueue?.[machineId] : null
  if (!previewIds) return [...active, ...queued].map((order) => String(order.id))
  const queuedById = new Map(queued.map((order) => [String(order.id), order]))
  return [
    ...active.map((order) => String(order.id)),
    ...previewIds.filter((id) => queuedById.has(id)),
    ...queued.map((order) => String(order.id)).filter((id) => !previewIds.includes(id)),
  ]
}

function toDateTime(value) {
  if (!value) return null
  const dateTime = DateTime.fromISO(String(value), { setZone: true }).setZone(PRODUCTION_SCHEDULE_ZONE)
  return dateTime.isValid ? dateTime : null
}

function formatQuantity(value) {
  return Number(value || 0).toLocaleString('pt-BR', { maximumFractionDigits: 2 })
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—'
  const totalSeconds = Math.round(seconds)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const rest = totalSeconds % 60
  return [hours && `${hours} h`, minutes && `${minutes} min`, rest && `${rest} s`].filter(Boolean).join(' ') || '0 s'
}

function formatPiecesPerHour(value) {
  return Number.isFinite(value) ? `${Math.round(value).toLocaleString('pt-BR')} peças/h` : '—'
}

function getDueDeadline(value) {
  const dueDate = String(value || '').trim()
  if (!dueDate) return null
  const deadline = /^\d{4}-\d{2}-\d{2}$/.test(dueDate)
    ? DateTime.fromISO(dueDate, { zone: PRODUCTION_SCHEDULE_ZONE }).endOf('day')
    : DateTime.fromISO(dueDate, { setZone: true }).setZone(PRODUCTION_SCHEDULE_ZONE)
  return deadline.isValid ? deadline : null
}

function getOrderState(order, forecast, plan, now) {
  if (order?.finalized) return 'concluída'
  const queued = isQueuedProductionOrder(order)
  const deadline = getDueDeadline(order?.due_date)
  const originalEnd = toDateTime(plan?.original_end_at)
  const updatedEnd = toDateTime(forecast?.updatedEndAt || plan?.updated_end_at)
  const originalStart = toDateTime(plan?.original_start_at)
  if (deadline && now > deadline) return 'atrasada'
  if (originalEnd && now > originalEnd) return 'atrasada'
  if (originalStart && now > originalStart && !order?.started_at) return 'atrasada'
  if (getDueDateRisk(order, forecast?.updatedEndAt)) return 'risco'
  if (originalEnd && updatedEnd && updatedEnd > originalEnd) return 'risco'
  if (String(order?.status || '').toUpperCase() === 'PARADA') return 'parada'
  if (!queued) return 'em produção'
  return 'programada'
}

function getOrderIndicators(order, forecast, plan, now) {
  const indicators = []
  if (order?.finalized) {
    const delay = getDelayMetrics(order, plan)
    if ((delay.deliveryDelayDays ?? 0) > 0 || (delay.deliveryDelayMinutes ?? 0) > 0) {
      indicators.push('Entrega concluída com atraso')
    }
    if ((delay.startDelayMinutes ?? 0) > 0) indicators.push('Início após programação original')
    if ((delay.endDelayMinutes ?? 0) > 0) indicators.push('Término após programação original')
    return indicators.length ? indicators : ['Concluída']
  }

  const deadline = getDueDeadline(order?.due_date)
  const actualStartDelay = getDelayMetrics(order, plan).startDelayMinutes
  if (deadline && now > deadline) indicators.push('Prazo de entrega vencido')
  const originalStart = toDateTime(plan?.original_start_at)
  const originalEnd = toDateTime(plan?.original_end_at)
  const updatedEnd = toDateTime(forecast?.updatedEndAt)
  if ((actualStartDelay ?? 0) > 0) indicators.push('Início real com atraso vs. programação original')
  if (originalStart && !order?.started_at && now > originalStart) indicators.push('Início original não cumprido')
  if (originalEnd && now > originalEnd) indicators.push('Término original ultrapassado')
  if (deadline && now <= deadline && getDueDateRisk(order, forecast?.updatedEndAt)) {
    indicators.push('Previsão ultrapassa o prazo de entrega')
  }
  if (originalEnd && now <= originalEnd && updatedEnd && updatedEnd > originalEnd) {
    indicators.push('Previsão ultrapassa o término original')
  }
  if (!indicators.length && getOrderState(order, forecast, plan, now) === 'risco') {
    indicators.push('Risco de atraso')
  }
  return indicators
}

function formatDeliveryDelay(metrics, dueDate, order, now) {
  if (metrics.deliveryDelayDays != null) {
    const days = metrics.deliveryDelayDays
    return days > 0 ? `${days} dia${days === 1 ? '' : 's'} de atraso` : days < 0 ? `${Math.abs(days)} dia${days === -1 ? '' : 's'} de antecipação` : 'No prazo'
  }
  if (metrics.deliveryDelayMinutes != null) return formatDelay(metrics.deliveryDelayMinutes)
  if (!order?.finalized && dueDate) {
    const deadline = getDueDeadline(dueDate)
    if (!deadline) return 'Prazo inválido'
    if (now > deadline) {
      const plainDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dueDate).trim())
      if (plainDate) {
        const due = DateTime.fromISO(String(dueDate), { zone: PRODUCTION_SCHEDULE_ZONE }).startOf('day')
        return `${Math.floor(now.startOf('day').diff(due, 'days').days)} dia(s) de atraso`
      }
      return formatDelay(now.diff(deadline, 'minutes').minutes)
    }
    return 'Prazo ainda não vencido'
  }
  return dueDate ? 'Sem conclusão' : '—'
}

function rangeForPeriod(period, customStart, customEnd, referenceDate) {
  if (period === 'custom') {
    const start = DateTime.fromISO(customStart, { zone: PRODUCTION_SCHEDULE_ZONE }).startOf('day')
    const end = DateTime.fromISO(customEnd, { zone: PRODUCTION_SCHEDULE_ZONE }).endOf('day')
    return start.isValid && end.isValid && end >= start ? { start, end: end.plus({ milliseconds: 1 }) } : null
  }
  if (period === 'threeDays') return { start: referenceDate.startOf('day'), end: referenceDate.startOf('day').plus({ days: 3 }) }
  if (period === 'week') return { start: referenceDate.startOf('week'), end: referenceDate.startOf('week').plus({ weeks: 1 }) }
  if (period === 'month') return { start: referenceDate.startOf('month'), end: referenceDate.startOf('month').plus({ months: 1 }) }
  return { start: referenceDate.startOf('day'), end: referenceDate.startOf('day').plus({ days: 1 }) }
}

function rangeContains(start, end, range) {
  if (!range) return true
  const startDate = toDateTime(start)
  const endDate = toDateTime(end)
  return Boolean(
    (startDate && startDate < range.end && (!endDate || endDate >= range.start))
    || (endDate && endDate >= range.start && endDate < range.end)
  )
}

function getTimelineScale(period) {
  if (period === 'day') return { pixelsPerHour: 80, stepHours: 2 }
  if (period === 'threeDays') return { pixelsPerHour: 30, stepHours: 6 }
  if (period === 'week') return { pixelsPerHour: 18, stepHours: 12 }
  if (period === 'custom') return { pixelsPerHour: 20, stepHours: 12 }
  return { pixelsPerHour: 8, stepHours: 24 }
}

function makeBar(startValue, endValue, range, pixelsPerHour) {
  const start = toDateTime(startValue)
  const end = toDateTime(endValue)
  if (!start || !end || end < range.start || start >= range.end) return null
  const clippedStart = start < range.start ? range.start : start
  const clippedEnd = end > range.end ? range.end : end
  return {
    left: Math.max(0, clippedStart.diff(range.start, 'hours').hours * pixelsPerHour),
    width: Math.max(3, clippedEnd.diff(clippedStart, 'hours').hours * pixelsPerHour),
    continuesBefore: start < range.start,
    continuesAfter: end > range.end,
  }
}

function average(values) {
  const valid = values.filter((value) => Number.isFinite(value))
  return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null
}

export default function Cronograma({
  ativosPorMaquina = {},
  finalizadas = [],
  isAdmin = false,
  authUser = null,
  refreshOrdens,
}) {
  const [period, setPeriod] = useState('day')
  const [selectedDate, setSelectedDate] = useState(() => DateTime.now().setZone(PRODUCTION_SCHEDULE_ZONE).toISODate())
  const [machineFilter, setMachineFilter] = useState('Todas')
  const [statusFilter, setStatusFilter] = useState('Todas')
  const [customerFilter, setCustomerFilter] = useState('')
  const [orderFilter, setOrderFilter] = useState('')
  const [customStart, setCustomStart] = useState(() => DateTime.now().setZone(PRODUCTION_SCHEDULE_ZONE).toISODate())
  const [customEnd, setCustomEnd] = useState(() => DateTime.now().setZone(PRODUCTION_SCHEDULE_ZONE).toISODate())
  const [selectedOrderId, setSelectedOrderId] = useState(null)
  const [plans, setPlans] = useState([])
  const [history, setHistory] = useState([])
  const [techByCode, setTechByCode] = useState({})
  const [techLoaded, setTechLoaded] = useState(false)
  const [dataError, setDataError] = useState('')
  const [techError, setTechError] = useState('')
  const [syncError, setSyncError] = useState('')
  const [previewQueue, setPreviewQueue] = useState(null)
  const [previewBaselineEnds, setPreviewBaselineEnds] = useState(null)
  const [draggedOrderId, setDraggedOrderId] = useState(null)
  const [reorderReason, setReorderReason] = useState('')
  const [savingReorder, setSavingReorder] = useState(false)
  const [reorderError, setReorderError] = useState('')
  const [nowMs, setNowMs] = useState(() => Date.now())
  const syncSignatureRef = useRef('')
  const syncTimerRef = useRef(null)

  useEffect(() => {
    const intervalId = setInterval(() => setNowMs(Date.now()), 60000)
    return () => clearInterval(intervalId)
  }, [])

  const allOrders = useMemo(() => {
    const open = MAQUINAS.flatMap((machineId) => ativosPorMaquina[machineId] || [])
    const unique = new Map()
    for (const order of [...open, ...finalizadas]) {
      const id = getOrderId(order)
      if (id) unique.set(id, order)
    }
    return [...unique.values()]
  }, [ativosPorMaquina, finalizadas])

  const orderIdsKey = allOrders.map(getOrderId).sort().join('|')
  useEffect(() => {
    let active = true
    const ids = orderIdsKey ? orderIdsKey.split('|') : []
    if (!ids.length) {
      setPlans([])
      setHistory([])
      setDataError('')
      return () => { active = false }
    }
    async function loadPlans() {
      const [plansResult, historyResult] = await Promise.all([
        supabase.from('production_schedule_plans').select('*').in('order_id', ids),
        supabase.from('production_schedule_history').select('*').in('order_id', ids).order('changed_at', { ascending: false }).limit(2000),
      ])
      if (!active) return
      if (plansResult.error || historyResult.error) {
        const error = plansResult.error || historyResult.error
        setDataError(`Não foi possível carregar a programação e seu histórico: ${error.message}. Aplique a migração supabase/production_schedule.sql.`)
        return
      }
      setDataError('')
      setPlans(plansResult.data || [])
      setHistory(historyResult.data || [])
    }
    void loadPlans()
    return () => { active = false }
  }, [orderIdsKey])

  const productCodesKey = [...new Set(allOrders.map((order) => getProductCode(order.product)).filter(Boolean))].sort().join('|')
  useEffect(() => {
    let active = true
    const codes = productCodesKey ? productCodesKey.split('|') : []
    if (!codes.length) {
      setTechByCode({})
      setTechError('')
      setTechLoaded(true)
      return () => { active = false }
    }
    setTechLoaded(false)
    setTechError('')
    async function loadTechnicalData() {
      const { data, error } = await supabase
        .from('items')
        .select('code,cycle_seconds,cavities')
        .in('code', codes)
      if (!active) return
      if (error) {
        setTechError(`Não foi possível carregar ciclo e cavidades dos itens: ${error.message}`)
        return
      }
      const mapped = {}
      for (const item of data || []) {
        const code = String(item.code || '').trim()
        if (code) mapped[code] = { cycleSeconds: Number(item.cycle_seconds), cavities: Number(item.cavities) }
      }
      setTechByCode(mapped)
      setTechLoaded(true)
    }
    void loadTechnicalData()
    return () => { active = false }
  }, [productCodesKey])

  const now = useMemo(() => DateTime.fromMillis(nowMs, { zone: PRODUCTION_SCHEDULE_ZONE }), [nowMs])
  const referenceDate = useMemo(
    () => DateTime.fromISO(selectedDate, { zone: PRODUCTION_SCHEDULE_ZONE }),
    [selectedDate],
  )
  const range = useMemo(
    () => rangeForPeriod(period, customStart, customEnd, referenceDate),
    [period, customStart, customEnd, referenceDate],
  )
  const plansById = useMemo(() => new Map(plans.map((plan) => [String(plan.order_id), plan])), [plans])
  const forecastOrdersByMachine = useMemo(() => {
    if (!previewQueue) return ativosPorMaquina
    return Object.fromEntries(MAQUINAS.map((machineId) => {
      const orders = [...(ativosPorMaquina[machineId] || [])]
      const positions = new Map((previewQueue[machineId] || []).map((id, index) => [id, index]))
      return [machineId, orders.map((order) => {
        const position = positions.get(String(order.id))
        return position == null ? order : { ...order, pos: position }
      })]
    }))
  }, [ativosPorMaquina, previewQueue])
  const forecasts = useMemo(
    () => buildProductionForecasts(forecastOrdersByMachine, techByCode, plansById, now),
    [forecastOrdersByMachine, techByCode, plansById, now],
  )

  useEffect(() => {
    if (!range || dataError || techError || !techLoaded || previewQueue) return
    const openOrders = MAQUINAS.flatMap((machineId) => ativosPorMaquina[machineId] || [])
    const payload = openOrders.map((order) => {
      const id = getOrderId(order)
      const forecast = forecasts.get(id)
      const stored = plansById.get(id)
      return {
        order_id: id,
        machine_id: order.machine_id,
        queue_position: Number.isFinite(Number(order.pos)) ? Number(order.pos) : null,
        original_start_at: stored?.original_start_at || forecast?.originalStartAt || null,
        original_end_at: stored?.original_end_at || forecast?.originalEndAt || null,
        updated_start_at: ['PRODUZINDO', 'BAIXA_EFICIENCIA'].includes(String(order.status || '').toUpperCase())
          ? stored?.updated_start_at || order.started_at || null
          : forecast?.updatedStartAt || null,
        updated_end_at: forecast?.updatedEndAt || null,
      }
    }).filter((plan) => plan.order_id)
    const signature = JSON.stringify(openOrders.map((order) => ({
      orderId: getOrderId(order),
      machineId: order.machine_id,
      queuePosition: order.pos,
      status: order.status,
      underlyingStatus: order.underlying_status,
      activeSessionId: order.active_session_id,
      activeSessionStartedAt: order.active_session_started_at,
      startedAt: order.started_at,
      scheduledStopEndsAt: order.scheduled_stop_ends_at,
      quantity: order.qty,
      producedPieces: order.apontadas_pieces,
      lowEfficiencyNotes: order.loweff_notes,
      technicalData: techByCode[getProductCode(order.product)] || null,
    })))
    if (!payload.length || signature === syncSignatureRef.current) return

    clearTimeout(syncTimerRef.current)
    syncTimerRef.current = setTimeout(async () => {
      syncSignatureRef.current = signature
      const { error } = await supabase.rpc('sync_production_schedule', {
        p_plans: payload,
        p_actor: 'SISTEMA',
        p_reason: 'Recalculo automático da fila, do progresso ou dos dados técnicos',
      })
      if (error) {
        syncSignatureRef.current = ''
        setSyncError(`Não foi possível salvar o histórico de programação: ${error.message}`)
        return
      }
      setSyncError('')
      const ids = payload.map((plan) => plan.order_id)
      const [planResult, historyResult] = await Promise.all([
        supabase.from('production_schedule_plans').select('*').in('order_id', ids),
        supabase.from('production_schedule_history').select('*').in('order_id', ids).order('changed_at', { ascending: false }).limit(2000),
      ])
      if (planResult.error || historyResult.error) {
        setSyncError(`A programação foi atualizada, mas não foi possível reler seu histórico: ${(planResult.error || historyResult.error).message}`)
        return
      }
      setPlans(planResult.data || [])
      setHistory(historyResult.data || [])
    }, 500)

    return () => clearTimeout(syncTimerRef.current)
  }, [range, dataError, techError, techLoaded, ativosPorMaquina, forecasts, plansById, previewQueue, techByCode])

  const ordersWithForecast = useMemo(() => allOrders.map((order) => {
    const id = getOrderId(order)
    return { order, id, forecast: forecasts.get(id), plan: plansById.get(id) }
  }), [allOrders, forecasts, plansById])

  const visibleOrders = useMemo(() => ordersWithForecast.filter(({ order, forecast, plan }) => {
    if (machineFilter !== 'Todas' && String(order.machine_id).toUpperCase() !== machineFilter) return false
    if (customerFilter && !String(order.customer || '').toLowerCase().includes(customerFilter.toLowerCase())) return false
    if (orderFilter && !String(order.code || '').toLowerCase().includes(orderFilter.toLowerCase())) return false
    const state = getOrderState(order, forecast, plan, now)
    if (statusFilter !== 'Todas' && state !== statusFilter) return false
    const rangeStart = order.finalized
      ? order.started_at || order.active_session_started_at || order.finalized_at
      : forecast?.updatedStartAt || plan?.original_start_at || order.started_at
    const rangeEnd = order.finalized
      ? order.finalized_at
      : forecast?.updatedEndAt || plan?.original_end_at
    if (!rangeStart && !rangeEnd && !order.finalized && !order.started_at) return true
    return rangeContains(
      rangeStart,
      rangeEnd,
      range,
    )
  }), [ordersWithForecast, machineFilter, customerFilter, orderFilter, statusFilter, now, range])

  const historyByOrderId = useMemo(() => {
    const grouped = new Map()
    for (const event of history) {
      const id = String(event.order_id)
      if (!grouped.has(id)) grouped.set(id, [])
      grouped.get(id).push(event)
    }
    return grouped
  }, [history])

  const metrics = useMemo(() => {
    const rows = visibleOrders
    const completed = rows.filter(({ order }) => order.finalized && order.finalized_at)
    const completedWithDue = completed.filter(({ order }) => getDueDeadline(order.due_date))
    const delays = completed.map(({ order, plan }) => getDelayMetrics(order, plan))
    const positiveAverage = (values) => average(values.filter((value) => Number.isFinite(value) && value > 0))
    const deliveryDelays = completedWithDue.map(({ order, plan }) => {
      const delay = getDelayMetrics(order, plan)
      return delay.deliveryDelayMinutes ?? (
        delay.deliveryDelayDays == null ? null : delay.deliveryDelayDays * 24 * 60
      )
    })
    return {
      producing: rows.filter(({ order }) => !order.finalized && ['PRODUZINDO', 'BAIXA_EFICIENCIA'].includes(String(order.status || '').toUpperCase())).length,
      scheduled: rows.filter(({ order }) => !order.finalized && isQueuedProductionOrder(order)).length,
      late: rows.filter(({ order, forecast, plan }) => getOrderState(order, forecast, plan, now) === 'atrasada').length,
      risk: rows.filter(({ order, forecast, plan }) => getOrderState(order, forecast, plan, now) === 'risco').length,
      completedLate: deliveryDelays.filter((delay) => Number.isFinite(delay) && delay > 0).length,
      startDelay: positiveAverage(delays.map((item) => item.startDelayMinutes)),
      endDelay: positiveAverage(delays.map((item) => item.endDelayMinutes)),
      deliveryDelay: positiveAverage(deliveryDelays),
    }
  }, [visibleOrders, now])

  const machineRows = useMemo(() => {
    const machines = machineFilter === 'Todas' ? MAQUINAS : [machineFilter]
    return machines.map((machineId) => {
      const queuePositions = new Map(
        getMachineQueueIds(ativosPorMaquina, machineId, previewQueue)
          .map((id, position) => [id, position]),
      )
      const orders = visibleOrders
        .filter(({ order }) => String(order.machine_id).toUpperCase() === machineId)
        .sort((left, right) => {
          const leftPosition = queuePositions.get(String(left.order.id))
          const rightPosition = queuePositions.get(String(right.order.id))
          if (leftPosition != null || rightPosition != null) {
            return (leftPosition ?? 999999) - (rightPosition ?? 999999)
          }
          return (Date.parse(left.order.started_at || '') || 0) - (Date.parse(right.order.started_at || '') || 0)
        })
      return { machineId, orders }
    })
  }, [machineFilter, visibleOrders, previewQueue, ativosPorMaquina])

  const scale = getTimelineScale(period)
  const timelineHours = range ? range.end.diff(range.start, 'hours').hours : 0
  const timelineWidth = Math.max(900, timelineHours * scale.pixelsPerHour)
  const ticks = useMemo(() => {
    if (!range) return []
    const result = []
    let tick = range.start.startOf('hour')
    const step = scale.stepHours
    while (tick < range.end) {
      if (tick >= range.start) result.push(tick)
      tick = tick.plus({ hours: step })
    }
    return result
  }, [range, scale.stepHours])
  const weekendStops = range ? getWeekendStopsInRange(range.start, range.end) : []
  const nowPosition = range && now >= range.start && now < range.end
    ? now.diff(range.start, 'hours').hours * scale.pixelsPerHour
    : null

  function handleOrderDrop(machineId, targetOrderId, event) {
    event.preventDefault()
    const sourceOrderId = draggedOrderId || event.dataTransfer.getData('text/plain')
    if (!isAdmin || !sourceOrderId || sourceOrderId === targetOrderId) return
    const queue = getMachineQueueIds(ativosPorMaquina, machineId, previewQueue)
    const activeCount = (ativosPorMaquina[machineId] || []).filter((order) => !isQueuedProductionOrder(order)).length
    const queued = queue.slice(activeCount)
    const sourceIndex = queued.indexOf(sourceOrderId)
    const targetIndex = queued.indexOf(targetOrderId)
    if (sourceIndex < 0 || targetIndex < 0) return

    const reordered = [...queued]
    const [moved] = reordered.splice(sourceIndex, 1)
    reordered.splice(targetIndex, 0, moved)
    if (!previewQueue) {
      setPreviewBaselineEnds(Object.fromEntries(
        ordersWithForecast.map(({ id, forecast }) => [id, forecast?.updatedEndAt || null]),
      ))
    }
    setPreviewQueue((current) => ({
      ...(current || {}),
      [machineId]: reordered,
    }))
    setReorderError('')
  }

  async function confirmReorder() {
    if (!previewQueue || savingReorder) return
    setSavingReorder(true)
    setReorderError('')
    try {
      for (const [machineId, nextQueue] of Object.entries(previewQueue)) {
        const previousIds = getMachineQueueIds(ativosPorMaquina, machineId, previewQueue, false)
        const nextIds = [
          ...previousIds.slice(0, (ativosPorMaquina[machineId] || []).filter((order) => !isQueuedProductionOrder(order)).length),
          ...nextQueue,
        ]
        if (previousIds.join('|') === nextIds.join('|')) continue
        const { error: reorderErrorResult } = await supabase.rpc('reorder_machine_queue', {
          p_machine: machineId,
          p_ids: nextIds,
        })
        if (reorderErrorResult) throw reorderErrorResult
        const { error: historyError } = await supabase.rpc('record_production_schedule_reorder', {
          p_machine: machineId,
          p_previous_order_ids: previousIds,
          p_new_order_ids: nextIds,
          p_actor: authUser?.email || 'SISTEMA',
          p_reason: reorderReason.trim() || 'Reordenação pelo cronograma',
        })
        if (historyError) {
          throw new Error(`A fila de ${machineId} foi atualizada, mas o histórico falhou: ${historyError.message}`)
        }
      }
      setPreviewQueue(null)
      setPreviewBaselineEnds(null)
      setReorderReason('')
      if (typeof refreshOrdens === 'function') await refreshOrdens()
    } catch (error) {
      setReorderError(`Não foi possível concluir a reprogramação: ${error.message || 'erro inesperado'}`)
    } finally {
      setSavingReorder(false)
    }
  }

  function cancelReorderPreview() {
    setPreviewQueue(null)
    setPreviewBaselineEnds(null)
    setDraggedOrderId(null)
    setReorderReason('')
    setReorderError('')
  }

  function navigatePeriod(direction) {
    if (period === 'custom') {
      const start = DateTime.fromISO(customStart, { zone: PRODUCTION_SCHEDULE_ZONE }).plus({ days: direction })
      const end = DateTime.fromISO(customEnd, { zone: PRODUCTION_SCHEDULE_ZONE }).plus({ days: direction })
      setCustomStart(start.toISODate())
      setCustomEnd(end.toISODate())
      setSelectedDate(start.toISODate())
      return
    }
    const unit = period === 'threeDays' ? 'days' : period === 'week' ? 'weeks' : period === 'month' ? 'months' : 'days'
    const amount = period === 'threeDays' ? 3 : 1
    setSelectedDate(referenceDate.plus({ [unit]: direction * amount }).toISODate())
  }

  function returnToToday() {
    const today = now.toISODate()
    setSelectedDate(today)
    if (period === 'custom') {
      setCustomStart(today)
      setCustomEnd(today)
    }
  }

  function renderBar(item, type, label, top) {
    const start = type === 'original' ? item.forecast?.originalStartAt || item.plan?.original_start_at : type === 'updated'
      ? item.forecast?.updatedStartAt || item.plan?.updated_start_at
      : item.order.started_at || item.order.active_session_started_at
    const end = type === 'original' ? item.forecast?.originalEndAt || item.plan?.original_end_at : type === 'updated'
      ? item.forecast?.updatedEndAt || item.plan?.updated_end_at
      : item.order.finalized_at || ((item.order.started_at || item.order.active_session_started_at) && !item.order.finalized ? now.toISO() : null)
    const rangeBar = makeBar(start, end, range, scale.pixelsPerHour)
    if (!rangeBar) return null
    const state = getOrderState(item.order, item.forecast, item.plan, now)
    const lateClass = state === 'atrasada' || state === 'risco' ? ' is-late' : ''
    return (
      <button
        key={`${item.id}-${type}`}
        type="button"
        className={`schedule-bar ${type}${lateClass}${rangeBar.continuesBefore ? ' continues-before' : ''}${rangeBar.continuesAfter ? ' continues-after' : ''}`}
        style={{ left: rangeBar.left, width: rangeBar.width, top }}
        title={`${label}: ${formatDateTime(start)} – ${formatDateTime(end)}\n${item.order.code || ''} • ${item.order.customer || ''} • ${item.order.product || ''}`}
        onClick={() => setSelectedOrderId(item.id)}
      >
        {rangeBar.continuesBefore && <span className="schedule-continuation" aria-hidden="true">‹</span>}
        {rangeBar.width > 55 && <span>{item.order.code || 'O.P.'} · {String(item.order.customer || '').slice(0, 12)}</span>}
        {rangeBar.continuesAfter && <span className="schedule-continuation" aria-hidden="true">›</span>}
      </button>
    )
  }

  const selected = ordersWithForecast.find(({ id }) => id === selectedOrderId)
  const previewImpact = useMemo(() => {
    if (!previewQueue) return null
    let moved = 0
    let newlyLate = 0
    const affected = []
    for (const { order, id, forecast } of ordersWithForecast) {
      const previousEnd = previewBaselineEnds?.[id] || null
      if (forecast?.updatedEndAt !== previousEnd) {
        moved += 1
        affected.push({
          id,
          code: order.code || id,
          machine: order.machine_id,
          previousEnd,
          nextEnd: forecast?.updatedEndAt || null,
        })
      }
      const wasLate = getDueDateRisk(order, previewBaselineEnds?.[id])
      if (!order.finalized && !wasLate && getDueDateRisk(order, forecast?.updatedEndAt)) newlyLate += 1
    }
    return { moved, newlyLate, affected }
  }, [previewQueue, previewBaselineEnds, ordersWithForecast])

  const rangeLabel = range
    ? `${range.start.toFormat('dd/LL/yyyy')} – ${range.end.minus({ milliseconds: 1 }).toFormat('dd/LL/yyyy')}`
    : 'Período inválido'

  return (
    <section className="production-schedule">
      <header className="schedule-heading">
        <div>
          <h2>Cronograma de Produção</h2>
          <p>{rangeLabel} · horário de Brasília</p>
        </div>
      </header>
      <div className="schedule-note">
        Ordens antigas em produção ou concluídas não recebem horários originais retroativos. Ordens em fila recebem uma referência quando houver dados técnicos válidos. Dados de setup não estão disponíveis no sistema e, por isso, não são incluídos nos cálculos.
      </div>

      <div className="schedule-metrics">
        <Metric label="Em produção" value={metrics.producing} />
        <Metric label="Na fila" value={metrics.scheduled} />
        <Metric label="Atrasadas" value={metrics.late} tone="late" description="Prazo vencido ou início/término original ultrapassado." />
        <Metric label="Em risco de atraso" value={metrics.risk} tone="risk" description="Previsão ultrapassa prazo de entrega ou fim original futuro." />
        <Metric label="Concluídas fora do prazo de entrega" value={metrics.completedLate} tone="late" />
      </div>

      <div className="schedule-controls">
        <div className="schedule-period-navigation" aria-label="Navegação do período">
          <button type="button" onClick={() => navigatePeriod(-1)} aria-label="Período anterior">‹</button>
          <input aria-label="Data de referência" type="date" value={selectedDate} onChange={(event) => {
            setSelectedDate(event.target.value)
            if (period === 'custom') {
              setCustomStart(event.target.value)
              setCustomEnd(event.target.value)
            }
          }} />
          <button type="button" onClick={() => navigatePeriod(1)} aria-label="Próximo período">›</button>
          <button type="button" onClick={returnToToday}>Hoje</button>
        </div>
        <div className="schedule-periods" role="group" aria-label="Período do cronograma">
          {PERIODS.map((item) => (
            <button key={item.id} type="button" className={period === item.id ? 'selected' : ''} onClick={() => setPeriod(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
        {period === 'custom' && (
          <div className="schedule-custom-range">
            <label>De <input type="date" value={customStart} onChange={(event) => setCustomStart(event.target.value)} /></label>
            <label>Até <input type="date" value={customEnd} onChange={(event) => setCustomEnd(event.target.value)} /></label>
          </div>
        )}
        <label>Máquina
          <select value={machineFilter} onChange={(event) => setMachineFilter(event.target.value)}>
            <option>Todas</option>
            {MAQUINAS.map((machineId) => <option key={machineId}>{machineId}</option>)}
          </select>
        </label>
        <label>Situação
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            {['Todas', 'programada', 'em produção', 'parada', 'atrasada', 'risco', 'concluída'].map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label>Cliente
          <input type="search" value={customerFilter} onChange={(event) => setCustomerFilter(event.target.value)} placeholder="Filtrar cliente" />
        </label>
        <label>Número da O.P.
          <input type="search" value={orderFilter} onChange={(event) => setOrderFilter(event.target.value)} placeholder="Filtrar O.P." />
        </label>
      </div>

      {(dataError || techError || syncError || reorderError) && (
        <div className="schedule-error" role="alert">{dataError || techError || syncError || reorderError}</div>
      )}
      {previewQueue && previewImpact && (
        <section className="schedule-reorder-preview" aria-label="Prévia da reprogramação">
          <div>
            <strong>Prévia da reprogramação</strong>
            <span>{previewImpact.moved} previsões recalculadas · {previewImpact.newlyLate} novas ordens ultrapassam o prazo cadastrado.</span>
            {previewImpact.affected.length > 0 && (
              <ul className="schedule-impact-list">
                {previewImpact.affected.slice(0, 8).map((item) => (
                  <li key={item.id}>O.P. {item.code} · {item.machine}: {formatDateTime(item.previousEnd)} → {formatDateTime(item.nextEnd)}</li>
                ))}
                {previewImpact.affected.length > 8 && <li>+ {previewImpact.affected.length - 8} ordens afetadas</li>}
              </ul>
            )}
          </div>
          <label>Motivo (opcional)
            <input value={reorderReason} onChange={(event) => setReorderReason(event.target.value)} maxLength={240} />
          </label>
          <div className="schedule-reorder-actions">
            <button type="button" onClick={cancelReorderPreview} disabled={savingReorder}>Cancelar simulação</button>
            <button type="button" className="confirm" onClick={confirmReorder} disabled={savingReorder}>
              {savingReorder ? 'Salvando…' : 'Confirmar reprogramação'}
            </button>
          </div>
        </section>
      )}

      <div className="schedule-secondary-metrics" aria-label="Indicadores históricos">
        <span>Ordens concluídas; atrasos médios calculados apenas com dados válidos e atrasos positivos</span>
        <Metric label="Atraso médio no início" value={formatDelay(metrics.startDelay)} description={metrics.startDelay == null ? 'Nenhuma ordem concluída com atraso e referência original.' : ''} />
        <Metric label="Atraso médio no término" value={formatDelay(metrics.endDelay)} description={metrics.endDelay == null ? 'Nenhuma ordem concluída com atraso e referência original.' : ''} />
        <Metric label="Atraso médio na entrega" value={formatDelay(metrics.deliveryDelay)} description={metrics.deliveryDelay == null ? 'Nenhuma ordem concluída com atraso e prazo válido.' : ''} />
      </div>

      <div className="schedule-legend" aria-label="Legenda">
        <span><i className="legend-original" /> Programação original</span>
        <span><i className="legend-updated" /> Previsão atualizada</span>
        <span><i className="legend-real" /> Execução real</span>
        <span><i className="legend-setup" /> Setup (duração não cadastrada)</span>
        <span><i className="legend-late" /> Contorno: atraso / risco</span>
        <span><i className="legend-stop" /> Parada: sáb. 13:00 a dom. 23:00</span>
      </div>

      {!range ? (
        <div className="schedule-empty">Informe um intervalo válido.</div>
      ) : (
        <div className="schedule-scroll">
          <div className="schedule-grid" style={{ minWidth: 88 + timelineWidth }}>
            <div className="schedule-axis-row">
              <div className="schedule-machine-head">Máquina</div>
              <div className="schedule-axis" style={{ width: timelineWidth }}>
                {weekendStops.map((stop) => {
                  const bar = makeBar(stop.start, stop.end, range, scale.pixelsPerHour)
                  return bar && <div key={stop.start} className="schedule-weekend-band" style={{ left: bar.left, width: bar.width }} title="Parada programada" />
                })}
                {ticks.map((tick) => (
                  <div key={tick.toISO()} className={`schedule-tick${tick.hour === 0 ? ' day-boundary' : ''}`} style={{ left: tick.diff(range.start, 'hours').hours * scale.pixelsPerHour }}>
                    <span>{period === 'month' ? tick.toFormat('dd/LL') : tick.toFormat('dd/LL HH:mm')}</span>
                  </div>
                ))}
                <div className="schedule-period-boundary" style={{ left: timelineWidth }} aria-hidden="true" />
              </div>
            </div>
            {machineRows.map(({ machineId, orders }) => (
              <div className="schedule-machine-row" key={machineId}>
                <div className="schedule-machine-name">{machineId}<small>{orders.length} O.P.</small></div>
                <div className="schedule-lane" style={{ width: timelineWidth, minHeight: Math.max(88, orders.length * 82) }}>
                  {weekendStops.map((stop) => {
                    const bar = makeBar(stop.start, stop.end, range, scale.pixelsPerHour)
                    return bar && <div key={stop.start} className="schedule-weekend-band" style={{ left: bar.left, width: bar.width }} />
                  })}
                  {ticks.map((tick) => (
                    <div key={tick.toISO()} className={`schedule-grid-line${tick.hour === 0 ? ' day-boundary' : ''}`} style={{ left: tick.diff(range.start, 'hours').hours * scale.pixelsPerHour }} />
                  ))}
                  {nowPosition != null && <div className="schedule-now-line" style={{ left: nowPosition }}><span>Agora</span></div>}
                  {orders.map((item, index) => {
                    const canReorder = isAdmin && isQueuedProductionOrder(item.order)
                    return (
                    <div
                      className={`schedule-order-track${canReorder ? ' draggable' : ''}${draggedOrderId === String(item.order.id) ? ' dragging' : ''}`}
                      key={item.id}
                      style={{ top: index * 82 }}
                      draggable={canReorder}
                      onDragStart={(event) => {
                        if (!canReorder) return
                        const id = String(item.order.id)
                        event.dataTransfer.setData('text/plain', id)
                        event.dataTransfer.effectAllowed = 'move'
                        setDraggedOrderId(id)
                      }}
                      onDragEnd={() => setDraggedOrderId(null)}
                      onDragOver={(event) => {
                        if (canReorder && draggedOrderId) event.preventDefault()
                      }}
                      onDrop={(event) => handleOrderDrop(machineId, String(item.order.id), event)}
                    >
                      {canReorder && <span className="schedule-drag-handle" title="Arraste para reordenar nesta máquina" aria-hidden="true">⠿</span>}
                      {renderBar(item, 'original', 'Original', 4)}
                      {renderBar(item, 'updated', 'Previsão atualizada', 29)}
                      {renderBar(item, 'real', 'Execução real', 54)}
                    </div>
                    )
                  })}
                  {orders.length === 0 && <span className="schedule-no-orders">Sem ordens no período</span>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="schedule-visible-orders">
        <h3>Ordens no período</h3>
        {visibleOrders.length === 0 ? <p className="schedule-empty">Nenhuma ordem encontrada para os filtros selecionados.</p> : (
          <div className="schedule-table-scroll">
            <table className="schedule-orders-table">
              <thead>
                <tr>
                  <th>O.P.</th><th>Máquina</th><th>Cliente e produto</th><th>Situação</th>
                  <th>Início original</th><th>Fim original</th>
                  <th>Início atualizado</th><th>Fim atualizado</th>
                  <th>Início real</th><th>Fim real</th><th>Prazo de entrega</th><th>Indicadores</th>
                </tr>
              </thead>
              <tbody>
                {visibleOrders.map((item) => {
                  const indicators = getOrderIndicators(item.order, item.forecast, item.plan, now)
                  const originalStart = item.plan?.original_start_at || item.forecast?.originalStartAt
                  const originalEnd = item.plan?.original_end_at || item.forecast?.originalEndAt
                  const hasOriginalSchedule = Boolean(originalStart || originalEnd)
                  return (
                    <tr key={item.id} onClick={() => setSelectedOrderId(item.id)}>
                      <td><button type="button" className="schedule-order-link" onClick={() => setSelectedOrderId(item.id)}>O.P. {item.order.code || '—'}</button></td>
                      <td>{item.order.machine_id || '—'}</td>
                      <td><strong>{item.order.customer || 'Cliente não informado'}</strong><small>{item.order.product || 'Produto não informado'}</small></td>
                      <td><span className={`schedule-status ${getOrderState(item.order, item.forecast, item.plan, now).replaceAll(' ', '-')}`}>{getOrderState(item.order, item.forecast, item.plan, now)}</span></td>
                      <td>{hasOriginalSchedule ? formatDateTime(originalStart) : 'Sem programação original registrada'}</td>
                      <td>{hasOriginalSchedule ? formatDateTime(originalEnd) : 'Sem programação original registrada'}</td>
                      <td>{formatDateTime(item.forecast?.updatedStartAt || item.plan?.updated_start_at)}</td>
                      <td>{formatDateTime(item.forecast?.updatedEndAt || item.plan?.updated_end_at)}</td>
                      <td>{formatDateTime(item.order.started_at || item.order.active_session_started_at)}</td>
                      <td>{formatDateTime(item.order.finalized_at)}</td>
                      <td className={getDueDeadline(item.order.due_date) && now > getDueDeadline(item.order.due_date) && !item.order.finalized ? 'schedule-overdue' : ''}>{item.order.due_date || '—'}</td>
                      <td>
                        <div className="schedule-indicators">
                          {indicators.map((indicator) => {
                            const isLate = indicator.includes('atras') || indicator.includes('vencido') || indicator.includes('não cumprido')
                            const isRisk = indicator.includes('ultrapassa') || indicator.includes('Risco')
                            return <span key={indicator} className={isLate ? 'warning' : isRisk ? 'risk' : ''}>{indicator}</span>
                          })}
                          {item.forecast?.blockedReason && <span className="warning">{item.forecast.blockedReason}</span>}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selected && (
        <OrderDetails
          item={selected}
          history={historyByOrderId.get(selected.id) || []}
          now={now}
          onClose={() => setSelectedOrderId(null)}
        />
      )}
    </section>
  )
}

function Metric({ label, value, tone = '', description = '' }) {
  return <div className={`schedule-metric ${tone}`}><span>{label}</span><strong>{value}</strong>{description && <small>{description}</small>}</div>
}

function OrderDetails({ item, history, onClose, now }) {
  const { order, forecast, plan } = item
  const metrics = getDelayMetrics(order, plan)
  const rate = forecast?.rate
  const orderHistory = history
  return (
    <aside className="schedule-details" aria-label={`Detalhes da O.P. ${order.code || ''}`}>
      <div className="schedule-details-heading">
        <h3>O.P. {order.code || '—'} · Detalhes</h3>
        <button type="button" onClick={onClose} aria-label="Fechar detalhes">Fechar</button>
      </div>
      <DetailGroup title="Identificação da ordem">
        <Detail label="Cliente" value={order.customer} />
        <Detail label="Produto e cor" value={`${order.product || '—'}${order.color ? ` · ${order.color}` : ''}`} />
        <Detail label="Máquina / situação" value={`${order.machine_id || '—'} · ${order.status || (order.finalized ? 'Concluída' : '—')}`} />
      </DetailGroup>
      <DetailGroup title="Quantidades, ciclo e capacidade">
        <Detail label="Quantidade total" value={`${formatQuantity(forecast?.totalPieces)} peças`} />
        <Detail label="Quantidade produzida" value={`${formatQuantity(forecast?.producedPieces)} peças`} />
        <Detail label="Quantidade restante" value={`${formatQuantity(forecast?.remainingPieces)} peças`} />
        <Detail label="Ciclo / cavidades usados" value={forecast?.tech ? `${forecast.tech.cycleSeconds || '—'} s / ${forecast.calculationCavities || '—'}${forecast.calculationCavities && forecast.calculationCavities !== forecast.tech.cavities ? ` (cadastro: ${forecast.tech.cavities})` : ''}` : 'Não cadastrado'} />
        <Detail label="Capacidade nominal" value={formatPiecesPerHour(rate?.nominalPiecesPerHour)} />
        <Detail label="Capacidade programada (85%)" value={formatPiecesPerHour(rate?.scheduledPiecesPerHour)} />
      </DetailGroup>
      <DetailGroup title="Programação original">
        <Detail label="Início previsto original" value={formatDateTime(plan?.original_start_at || forecast?.originalStartAt)} />
        <Detail label="Fim previsto original" value={formatDateTime(plan?.original_end_at || forecast?.originalEndAt)} />
        <Detail label="Referência de cronograma criada em" value={plan?.created_at ? formatDateTime(plan.created_at) : 'Sem referência de cronograma registrada'} />
        {!plan?.original_start_at && !plan?.original_end_at && !forecast?.originalStartAt && !forecast?.originalEndAt && (
          <p className="schedule-original-missing">Sem programação original registrada.</p>
        )}
      </DetailGroup>
      <DetailGroup title="Previsão atualizada">
        <Detail label="Início do recálculo" value={formatDateTime(forecast?.updatedStartAt || plan?.updated_start_at)} />
        <Detail label="Duração restante prevista" value={formatDuration(forecast?.durationSeconds)} />
        <Detail label="Término previsto atualizado" value={formatDateTime(forecast?.updatedEndAt || plan?.updated_end_at)} />
        {forecast?.blockedReason && <Detail label="Aviso de previsão" value={forecast.blockedReason} />}
      </DetailGroup>
      <DetailGroup title="Execução real">
        <Detail label="Início real" value={formatDateTime(order.started_at || order.active_session_started_at)} />
        <Detail label="Fim real" value={formatDateTime(order.finalized_at)} />
      </DetailGroup>
      <DetailGroup title="Prazo de entrega e atrasos">
        <Detail label="Prazo cadastrado" value={order.due_date || 'Sem prazo cadastrado'} />
        <Detail label="Atraso no início vs. programação original" value={formatDelay(metrics.startDelayMinutes)} />
        <Detail label="Atraso no término vs. programação original" value={formatDelay(metrics.endDelayMinutes)} />
        <Detail label="Atraso na entrega" value={formatDeliveryDelay(metrics, order.due_date, order, now)} />
        <Detail label="Indicadores atuais" value={getOrderIndicators(order, forecast, plan, now).join(' · ') || 'Sem alertas'} />
      </DetailGroup>
      <DetailGroup title="Setup previsto e real">
        <Detail label="Duração prevista" value="Não calculada: duração de setup não cadastrada" />
        <Detail label="Início / fim real" value="Sem registros de setup no sistema" />
      </DetailGroup>
      <h4>Histórico de reprogramações</h4>
      {orderHistory.length === 0 ? <p className="schedule-empty">Nenhuma reprogramação registrada.</p> : (
        <ul className="schedule-history">
          {orderHistory.map((event) => (
            <li key={event.id}>
              <strong>{formatDateTime(event.changed_at)} · {event.changed_by || 'SISTEMA'}</strong>
              <span>{event.reason || 'Reprogramação automática'}</span>
              <span>Anterior: {event.previous_machine_id || '—'} · posição {event.previous_position ?? '—'} · {formatDateTime(event.previous_start_at)} – {formatDateTime(event.previous_end_at)}</span>
              <span>Novo: {event.new_machine_id || '—'} · posição {event.new_position ?? '—'} · {formatDateTime(event.new_start_at)} – {formatDateTime(event.new_end_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </aside>
  )
}

function DetailGroup({ title, children }) {
  return <section className="schedule-detail-section"><h4>{title}</h4><div className="schedule-detail-grid">{children}</div></section>
}

function Detail({ label, value }) {
  return <div><span>{label}</span><strong>{value || '—'}</strong></div>
}
