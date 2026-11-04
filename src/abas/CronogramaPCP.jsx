import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DateTime } from 'luxon'
import { useSearchParams } from 'react-router-dom'
import { MAQUINAS } from '../lib/constants'
import { getWeekendStopsInRange, PRODUCTION_SCHEDULE_ZONE } from '../lib/productionSchedule'
import {
  buildWeeklyPlan,
  getActualProductionSegments,
  includeActiveSessionFallbacks,
  getTransitionSetupKey,
} from '../lib/weeklySchedule'
import {
  aggregateProductionRows,
  getApontadasPieces,
  mergeRowsById,
  getProductionOrderKey,
} from '../lib/productionTotalsMath'
import { supabase } from '../lib/supabaseClient'
import '../styles/cronograma-pcp.css'

const SETUP_TYPES = ['Troca de cor', 'Troca de molde', 'Ajuste', 'Outro']
const EMPTY_PLAN_MACHINES = {}
function getOrderId(order) {
  return String(order?.source_order_id ?? order?.id ?? '')
}

function getProductCode(product) {
  return String(product || '').split(' - ')[0].trim()
}

function mondayFor(value) {
  return DateTime.fromISO(value, { zone: PRODUCTION_SCHEDULE_ZONE }).startOf('week')
}

function getRange(referenceDate, period) {
  if (period === 'day') {
    const start = referenceDate.startOf('day')
    return { start, end: start.plus({ days: 1 }) }
  }
  if (period === 'month') {
    const start = referenceDate.startOf('month')
    return { start, end: start.plus({ months: 1 }) }
  }
  const start = mondayFor(referenceDate.toISODate())
  return { start, end: start.plus({ weeks: 1 }) }
}

function formatQuantity(value) {
  return value == null || value === '' || !Number.isFinite(Number(value))
    ? '—'
    : Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 2 })
}

function formatDuration(seconds) {
  if (seconds == null || seconds === '' || !Number.isFinite(Number(seconds))) return '—'
  const minutes = Math.round(Number(seconds) / 60)
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}min`
}

function formatDate(value) {
  const date = DateTime.fromISO(String(value || ''), { setZone: true }).setZone(PRODUCTION_SCHEDULE_ZONE)
  return date.isValid ? date.toFormat('dd/LL HH:mm') : '—'
}

function formatTimeDeviation(actual, planned) {
  const actualMs = Date.parse(actual || '')
  const plannedMs = Date.parse(planned || '')
  if (!Number.isFinite(actualMs) || !Number.isFinite(plannedMs)) return 'Sem registro'
  const differenceMinutes = Math.round((actualMs - plannedMs) / 60000)
  if (differenceMinutes === 0) return 'No horário'
  const absoluteMinutes = Math.abs(differenceMinutes)
  const duration = `${Math.floor(absoluteMinutes / 60)}h ${String(absoluteMinutes % 60).padStart(2, '0')}min`
  return differenceMinutes > 0 ? `Atraso de ${duration}` : `Antecipação de ${duration}`
}

function hasSetupDuration(setup) {
  return setup?.duration_minutes != null
    && String(setup.duration_minutes).trim() !== ''
    && Number.isFinite(Number(setup.duration_minutes))
}

function clippedBar(start, end, rangeStartMs, rangeEndMs, width) {
  const startMs = Date.parse(start || '')
  const endMs = Date.parse(end || '')
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= rangeStartMs || startMs >= rangeEndMs) return null
  const left = Math.max(0, (Math.max(startMs, rangeStartMs) - rangeStartMs) / (rangeEndMs - rangeStartMs) * width)
  const right = Math.min(width, (Math.min(endMs, rangeEndMs) - rangeStartMs) / (rangeEndMs - rangeStartMs) * width)
  if (right <= left) return null
  return { left, width: right - left }
}

function orderLabel(order) {
  return `OP ${order.op_code || 'sem código'}`
}

function splitIntervalAtPauses(start, end, pauses) {
  const startMs = Date.parse(start || '')
  const endMs = Date.parse(end || '')
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return []
  let intervals = [{ start: startMs, end: endMs }]
  for (const pause of pauses) {
    const pauseStart = pause.start.toMillis()
    const pauseEnd = pause.end.toMillis()
    intervals = intervals.flatMap((interval) => {
      if (pauseStart >= interval.end || pauseEnd <= interval.start) return [interval]
      const visible = []
      if (pauseStart > interval.start) visible.push({ start: interval.start, end: pauseStart })
      if (pauseEnd < interval.end) visible.push({ start: pauseEnd, end: interval.end })
      return visible
    })
  }
  return intervals.map(({ start: from, end: to }) => ({
    start: DateTime.fromMillis(from, { zone: PRODUCTION_SCHEDULE_ZONE }).toISO(),
    end: DateTime.fromMillis(to, { zone: PRODUCTION_SCHEDULE_ZONE }).toISO(),
  }))
}

export default function CronogramaPCP({
  ativosPorMaquina = {},
  finalizadas = [],
  registroGrupos = [],
  authUser = null,
  isAdmin = false,
}) {
  const [searchParams] = useSearchParams()
  const initialMachine = MAQUINAS.includes(searchParams.get('maquina')) ? searchParams.get('maquina') : 'Todas'
  const [period, setPeriod] = useState('week')
  const [zoom, setZoom] = useState(1)
  const [selectedDate, setSelectedDate] = useState(() => DateTime.now().setZone(PRODUCTION_SCHEDULE_ZONE).toISODate())
  const [machineFilter, setMachineFilter] = useState(initialMachine)
  const [search, setSearch] = useState('')
  const [selectedMachineId, setSelectedMachineId] = useState(initialMachine === 'Todas' ? MAQUINAS[0] : initialMachine)
  const [sidePanelView, setSidePanelView] = useState('')
  const [selectedTransitionKeys, setSelectedTransitionKeys] = useState([])
  const [batchSetupHours, setBatchSetupHours] = useState('')
  const [batchSetupMinutes, setBatchSetupMinutes] = useState('')
  const [selectedOrderId, setSelectedOrderId] = useState('')
  const [selectedPlanBarId, setSelectedPlanBarId] = useState('')
  const [selectedActualSegment, setSelectedActualSegment] = useState(null)
  const [technicalData, setTechnicalData] = useState({})
  const [techError, setTechError] = useState('')
  const [setups, setSetups] = useState([])
  const [setupsError, setSetupsError] = useState('')
  const [revisions, setRevisions] = useState([])
  const [revisionError, setRevisionError] = useState('')
  const [selectedRevisionId, setSelectedRevisionId] = useState('')
  const [draftOrderIds, setDraftOrderIds] = useState({})
  const [draftParameters, setDraftParameters] = useState({})
  const [draftDirty, setDraftDirty] = useState(false)
  const [selectedSetup, setSelectedSetup] = useState(null)
  const [setupForm, setSetupForm] = useState({ hours: '', minutes: '', type: SETUP_TYPES[0], notes: '' })
  const [setupActualForm, setSetupActualForm] = useState({ startedAt: '', endedAt: '', notes: '' })
  const [actualSetups, setActualSetups] = useState([])
  const [actualSetupError, setActualSetupError] = useState('')
  const [productionEvents, setProductionEvents] = useState([])
  const [productionEventsError, setProductionEventsError] = useState('')
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const initializedDraftWeek = useRef('')

  useEffect(() => {
    const intervalId = setInterval(() => setNowMs(Date.now()), 30000)
    const handleResize = () => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', handleResize)
    return () => {
      clearInterval(intervalId)
      window.removeEventListener('resize', handleResize)
    }
  }, [])

  const referenceDate = useMemo(
    () => DateTime.fromISO(selectedDate, { zone: PRODUCTION_SCHEDULE_ZONE }),
    [selectedDate],
  )
  const range = useMemo(() => getRange(referenceDate, period), [referenceDate, period])
  const weekStart = useMemo(() => mondayFor(referenceDate.toISODate()), [referenceDate])
  const rangeStartMs = range.start.toMillis()
  const rangeEndMs = range.end.toMillis()
  const rangeHours = range.end.diff(range.start, 'hours').hours
  const weeklyWidth = Math.min(rangeHours * 9.4, Math.max(1090, viewportWidth - 274))
  const timelineWidth = Math.max(1090, Math.round((period === 'week' ? weeklyWidth : rangeHours * (period === 'month' ? 6 : 42)) * zoom))
  const currentNow = DateTime.fromMillis(nowMs, { zone: PRODUCTION_SCHEDULE_ZONE })
  const showNow = currentNow >= range.start && currentNow < range.end
  const nowX = showNow ? (nowMs - rangeStartMs) / (rangeEndMs - rangeStartMs) * timelineWidth : null
  const isHistoricalWeek = weekStart.plus({ weeks: 1 }) <= currentNow

  const allOrders = useMemo(() => {
    const unique = new Map()
    for (const order of [...MAQUINAS.flatMap((machineId) => ativosPorMaquina[machineId] || []), ...finalizadas]) {
      const id = getOrderId(order)
      if (id) unique.set(id, order)
    }
    return unique
  }, [ativosPorMaquina, finalizadas])

  const savedRevisionOrders = useMemo(() => revisions.flatMap((revision) => Object.values(
    revision.plan_json?.machines || {},
  ).flatMap((machine) => machine.orders || [])), [revisions])
  const productionTargetOrders = useMemo(() => [...allOrders.values(), ...savedRevisionOrders], [allOrders, savedRevisionOrders])
  const productionOrderIds = useMemo(() => [...new Set(productionTargetOrders.map(getOrderId).filter(Boolean))], [productionTargetOrders])
  const productionOrderCodes = useMemo(() => [...new Set(productionTargetOrders.map((order) => String(order.op_code || order.code || '').trim()).filter(Boolean))], [productionTargetOrders])
  const ordersSignature = useMemo(() => [...allOrders.keys()].sort().join('|'), [allOrders])
  const productCodes = useMemo(
    () => [...new Set([...allOrders.values()].map((order) => getProductCode(order.product)).filter(Boolean))].sort(),
    [allOrders],
  )
  const productCodesSignature = productCodes.join('|')
  const freshDraftOrderIds = Object.fromEntries(MAQUINAS.map((machineId) => [
    machineId,
    (ativosPorMaquina[machineId] || []).filter((order) => !order.finalized).map(getOrderId),
  ]))
  const freshDraftSignature = JSON.stringify(freshDraftOrderIds)

  useEffect(() => {
    let active = true
    async function loadTechnicalData() {
      if (!productCodes.length) {
        setTechnicalData({})
        setTechError('')
        return
      }
      const { data, error } = await supabase.from('items').select('code,cycle_seconds,cavities').in('code', productCodes)
      if (!active) return
      if (error) {
        setTechError(`Não foi possível carregar ciclo e cavidades: ${error.message}`)
        return
      }
      const mapped = {}
      for (const item of data || []) {
        const code = String(item.code || '').trim()
        if (code) mapped[code] = { cycleSeconds: Number(item.cycle_seconds), cavities: Number(item.cavities) }
      }
      setTechnicalData(mapped)
      setTechError('')
    }
    loadTechnicalData().catch((error) => {
      if (active) setTechError(`Falha ao carregar dados técnicos: ${error.message || 'erro desconhecido'}`)
    })
    return () => { active = false }
  }, [productCodesSignature, productCodes])

  useEffect(() => {
    let active = true
    async function loadSetups() {
      const { data, error } = await supabase.from('production_transition_setups').select('*')
      if (!active) return
      if (error) {
        setSetupsError(`Não foi possível carregar os set-ups previstos: ${error.message}. Aplique supabase/pcp_weekly_schedule.sql.`)
        return
      }
      setSetups(data || [])
      setSetupsError('')
    }
    loadSetups().catch((error) => {
      if (active) setSetupsError(`Falha ao carregar set-ups previstos: ${error.message || 'erro desconhecido'}`)
    })
    return () => { active = false }
  }, [])

  const weekStartDate = weekStart.toISODate()
  const loadRevisions = useCallback(async () => {
    let query = supabase
      .from('production_schedule_revisions')
      .select('*')
      .order('week_start_date', { ascending: false })
      .order('revision', { ascending: false })
    if (period === 'month') {
      const monthStartWeek = mondayFor(range.start.toISODate())
      const monthEndWeek = mondayFor(range.end.minus({ milliseconds: 1 }).toISODate()).plus({ weeks: 1 })
      query = query.gte('week_start_date', monthStartWeek.toISODate()).lt('week_start_date', monthEndWeek.toISODate())
    } else {
      query = query.eq('week_start_date', weekStartDate)
    }
    const { data, error } = await query
    if (error) {
      setRevisionError(`Não foi possível carregar as versões: ${error.message}. Aplique supabase/pcp_weekly_schedule.sql.`)
      setRevisions([])
      setSelectedRevisionId('')
      return
    }
    setRevisions(data || [])
    setRevisionError('')
    setSelectedRevisionId((current) => current && data?.some((row) => row.id === current && row.week_start_date === weekStartDate)
      ? current
      : String(data?.find((row) => row.week_start_date === weekStartDate)?.id || ''))
    setDraftDirty(false)
  }, [weekStartDate, period, range])

  useEffect(() => {
    loadRevisions().catch((error) => setRevisionError(`Falha ao carregar versões: ${error.message || 'erro desconhecido'}`))
  }, [loadRevisions])

  useEffect(() => {
    if (!ordersSignature || initializedDraftWeek.current === weekStartDate) return
    initializedDraftWeek.current = weekStartDate
    setDraftOrderIds(JSON.parse(freshDraftSignature))
    setDraftDirty(false)
    setDraftParameters({})
  }, [ordersSignature, freshDraftSignature, weekStartDate])

  const rangeStartIso = range.start.toISO()
  const rangeEndIso = range.end.toISO()
  useEffect(() => {
    let active = true
    async function loadActualSetups() {
      const { data, error } = await supabase
        .from('production_schedule_actual_setups')
        .select('*')
        .or(`ended_at.is.null,ended_at.gte.${rangeStartIso}`)
        .lt('started_at', rangeEndIso)
      if (!active) return
      if (error) {
        setActualSetupError(`Não foi possível carregar apontamentos reais de set-up: ${error.message}. Aplique supabase/pcp_weekly_schedule.sql.`)
        setActualSetups([])
        return
      }
      setActualSetups(data || [])
      setActualSetupError('')
    }
    loadActualSetups().catch((error) => {
      if (active) setActualSetupError(`Falha ao carregar set-ups reais: ${error.message || 'erro desconhecido'}`)
    })
    return () => { active = false }
  }, [rangeStartIso, rangeEndIso])

  useEffect(() => {
    let active = true
    async function readAllPages(table, columns, targetField, targetValues) {
      const rows = []
      for (let targetOffset = 0; targetOffset < targetValues.length; targetOffset += 100) {
        const targetChunk = targetValues.slice(targetOffset, targetOffset + 100)
        for (let offset = 0; ; offset += 1000) {
          const { data, error } = await supabase.from(table)
            .select(columns)
            .gte('created_at', rangeStartIso)
            .lt('created_at', rangeEndIso)
            .in(targetField, targetChunk)
            .order('created_at', { ascending: true })
            .range(offset, offset + 999)
          if (error) throw new Error(`${table}: ${error.message}`)
          rows.push(...(data || []))
          if (!data || data.length < 1000) break
        }
      }
      return rows
    }
    async function loadProductionEvents() {
      try {
        const [scansById, scansByCode, manualById, manualByCode] = await Promise.all([
          readAllPages('production_scans', 'id,order_id,machine_id,created_at,qty_pieces,op_code', 'order_id', productionOrderIds),
          readAllPages('production_scans', 'id,order_id,machine_id,created_at,qty_pieces,op_code', 'op_code', productionOrderCodes),
          readAllPages('injection_production_entries', 'id,order_id,machine_id,created_at,good_qty,product,order_code', 'order_id', productionOrderIds),
          readAllPages('injection_production_entries', 'id,order_id,machine_id,created_at,good_qty,product,order_code', 'order_code', productionOrderCodes),
        ])
        if (!active) return
        const scans = mergeRowsById([...scansById, ...scansByCode])
        const manualEntries = mergeRowsById([...manualById, ...manualByCode])
        setProductionEvents([
          ...scans.map((event) => ({ ...event, event_type: 'scan', quantity: Number(event.qty_pieces) })),
          ...manualEntries.map((event) => ({ ...event, event_type: 'manual', quantity: Number(event.good_qty) })),
        ])
        setProductionEventsError('')
      } catch (error) {
        if (!active) return
        setProductionEvents([])
        setProductionEventsError(`Não foi possível carregar apontamentos com horário para verificar exceções: ${error.message}`)
      }
    }
    loadProductionEvents()
    return () => { active = false }
  }, [rangeStartIso, rangeEndIso, productionOrderIds, productionOrderCodes])

  const setupMap = useMemo(() => new Map(setups.map((setup) => [
    getTransitionSetupKey(setup.machine_id, setup.from_order_id, setup.to_order_id),
    setup,
  ])), [setups])
  const draftPlan = useMemo(
    () => {
      const ordersWithParameters = new Map([...allOrders].map(([id, order]) => [
        id,
        draftParameters[id] ? { ...order, ...draftParameters[id] } : order,
      ]))
      return buildWeeklyPlan(draftOrderIds, ordersWithParameters, technicalData, setupMap, weekStart.toISO())
    },
    [draftOrderIds, draftParameters, allOrders, technicalData, setupMap, weekStart],
  )
  const selectedRevision = revisions.find((revision) => (
    String(revision.id) === selectedRevisionId && revision.week_start_date === weekStartDate
  )) || null
  const viewingPlan = useMemo(() => {
    if (period !== 'month') {
      if (!draftDirty && selectedRevision?.plan_json) return selectedRevision.plan_json
      return isHistoricalWeek ? { machines: EMPTY_PLAN_MACHINES, calendar: null } : draftPlan
    }

    const latestByWeek = new Map()
    for (const revision of revisions) {
      if (!latestByWeek.has(revision.week_start_date)) latestByWeek.set(revision.week_start_date, revision)
    }
    const currentWeekRevision = selectedRevision || latestByWeek.get(weekStartDate) || null
    if ((draftDirty || !currentWeekRevision) && !isHistoricalWeek) latestByWeek.set(weekStartDate, { plan_json: draftPlan })
    else if (currentWeekRevision) latestByWeek.set(weekStartDate, currentWeekRevision)
    else latestByWeek.delete(weekStartDate)

    const machines = {}
    for (const revision of latestByWeek.values()) {
      const weeklyMachines = revision.plan_json?.machines || {}
      for (const [machineId, machinePlan] of Object.entries(weeklyMachines)) {
        const existing = machines[machineId] || { orders: [], transitions: [] }
        machines[machineId] = {
          orders: [...existing.orders, ...(machinePlan.orders || [])],
          transitions: [...existing.transitions, ...(machinePlan.transitions || [])],
        }
      }
    }
    return { machines, calendar: draftPlan.calendar }
  }, [period, draftDirty, selectedRevision, isHistoricalWeek, draftPlan, revisions, weekStartDate])
  const planMachines = viewingPlan?.machines || EMPTY_PLAN_MACHINES
  const orderPlans = useMemo(
    () => Object.values(planMachines).flatMap((machine) => machine.orders || []),
    [planMachines],
  )
  const productionOrders = useMemo(() => {
    const orders = new Map()
    for (const order of [...allOrders.values(), ...orderPlans]) {
      orders.set(getProductionOrderKey(order), order)
    }
    return [...orders.values()]
  }, [allOrders, orderPlans])
  const periodProductionTotals = useMemo(() => aggregateProductionRows(
    productionOrders,
    productionEvents.filter((event) => event.event_type === 'scan'),
    productionEvents.filter((event) => event.event_type === 'manual'),
  ), [productionOrders, productionEvents])
  const planByOrderId = useMemo(() => new Map(orderPlans.map((order) => [String(order.order_id), order])), [orderPlans])
  const plannedDurations = useMemo(() => new Map(orderPlans
    .filter((order) => order.duration_seconds != null && order.start_at && order.end_at && Number.isFinite(Number(order.duration_seconds)))
    .map((order) => [String(order.order_id), Number(order.duration_seconds)])), [orderPlans])
  const actualSegments = useMemo(
    () => getActualProductionSegments(
      includeActiveSessionFallbacks(registroGrupos, [...allOrders.values()]),
      range.start.toISO(),
      range.end.toISO(),
      currentNow.toISO(),
      plannedDurations,
    ),
    [registroGrupos, allOrders, range.start, range.end, currentNow, plannedDurations],
  )

  const visibleMachines = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('pt-BR')
    return MAQUINAS.filter((machineId) => machineFilter === 'Todas' || machineFilter === machineId)
      .filter((machineId) => {
        if (!query) return true
        const searchableOrders = [
          ...(planMachines[machineId]?.orders || []),
          ...[...allOrders.values()].filter((order) => order.machine_id === machineId),
          ...registroGrupos
            .filter((group) => (group.session?.machine_id || group.ordem?.machine_id) === machineId)
            .map((group) => group.ordem),
        ]
        return searchableOrders.some((order) => (
          `${order?.op_code || order?.code || ''} ${order?.customer || ''} ${order?.product || ''}`
            .toLocaleLowerCase('pt-BR')
            .includes(query)
        ))
      })
  }, [machineFilter, search, planMachines, allOrders, registroGrupos])

  const selectedPlan = selectedOrderId ? planByOrderId.get(selectedOrderId) : null
  const selectedOrder = selectedOrderId ? allOrders.get(selectedOrderId) : null
  const selectedOrderGroups = registroGrupos.filter((group) => (
    String(group.orderId || group.ordem?.source_order_id || '') === selectedOrderId
    && group.session?.started_at
  ))
  const selectedOrderActualStart = selectedOrder?.started_at
    || selectedOrderGroups.map((group) => group.session.started_at).sort()[0]
    || null
  const selectedOrderActualEnd = selectedOrder?.finalized
    ? selectedOrder.finalized_at
      || selectedOrderGroups
        .filter((group) => group.session.end_reason === 'FINALIZED')
        .map((group) => group.session.ended_at)
        .filter(Boolean)
        .sort()
        .at(-1)
      || null
    : null
  const selectedProductionTotal = selectedPlan
    ? periodProductionTotals.get(getProductionOrderKey({
      order_id: selectedPlan.order_id,
      op_code: selectedPlan.op_code,
    }))
    : selectedOrder
      ? periodProductionTotals.get(getProductionOrderKey(selectedOrder))
      : null
  const selectedProducedPieces = getApontadasPieces(
    selectedProductionTotal,
    Number(String(selectedOrder?.standard || selectedPlan?.standard || '').replace(/[^0-9]/g, '')) || 0,
  )
  const selectedActualSegments = actualSegments.filter((segment) => segment.order_id === selectedOrderId)
  const selectedActualSegmentDurationSeconds = selectedActualSegment
    ? (selectedActualSegment.end_ms - selectedActualSegment.start_ms) / 1000
    : 0
  const selectedActualDurationSeconds = selectedActualSegments.reduce(
    (total, segment) => total + segment.end_ms - segment.start_ms,
    0,
  ) / 1000
  const selectedActualEnd = selectedActualSegments.length
    ? DateTime.fromMillis(Math.max(...selectedActualSegments.map((segment) => segment.end_ms)), { zone: PRODUCTION_SCHEDULE_ZONE }).toISO()
    : null
  const selectedExcessSeconds = selectedActualSegments
    .filter((segment) => segment.kind === 'excess')
    .reduce((total, segment) => total + segment.end_ms - segment.start_ms, 0) / 1000
  const selectedSetupActuals = selectedSetup
    ? actualSetups.filter((setup) => setup.machine_id === selectedSetup.machineId
      && setup.from_order_id === selectedSetup.fromOrderId
      && setup.to_order_id === selectedSetup.toOrderId)
    : []
  const draftOrders = Object.values(draftPlan.machines).flatMap((machine) => machine.orders || [])
  const hasDraftOrders = draftOrders.length > 0
  const hasCalculationErrors = draftOrders.some((order) => order.blocked_reason && !order.blocked_reason.includes('Set-up não informado') && !order.blocked_reason.includes('Sequência bloqueada'))
  const hasMissingSetups = Object.values(draftPlan.machines).some((machine) => (machine.transitions || []).some((transition) => transition.status === 'not_informed'))
  const pendingTransitions = (draftPlan.machines[selectedMachineId]?.transitions || [])
    .filter((transition) => transition.status === 'not_informed')
  const selectedMachineQueue = (draftOrderIds[selectedMachineId] || []).map((orderId) => allOrders.get(orderId)).filter(Boolean)
  const blockedOrders = draftOrders.filter((order) => order.blocked_reason
    && !order.blocked_reason.includes('Set-up não informado')
    && !order.blocked_reason.includes('Sequência bloqueada'))
  const dataErrors = [techError, setupsError, revisionError, actualSetupError, productionEventsError].filter(Boolean)
  const scheduleBlocked = hasCalculationErrors || hasMissingSetups || Boolean(techError || setupsError || revisionError)

  function openMachinePanel(machineId, view = 'sequence') {
    setSelectedMachineId(machineId)
    setSidePanelView(view)
    setSelectedSetup(null)
    setSelectedActualSegment(null)
    setSelectedOrderId('')
    setSelectedTransitionKeys([])
  }

  function openSetupPanel(machineId, fromOrderId, toOrderId) {
    const existing = setupMap.get(getTransitionSetupKey(machineId, fromOrderId, toOrderId))
    const transition = (draftPlan.machines[machineId]?.transitions || [])
      .find((item) => item.from_order_id === fromOrderId && item.to_order_id === toOrderId)
    setSelectedMachineId(machineId)
    setSidePanelView('setup')
    setSelectedOrderId('')
    setSelectedActualSegment(null)
    setSelectedSetup({ machineId, fromOrderId, toOrderId })
    setSelectedTransitionKeys([getTransitionSetupKey(machineId, fromOrderId, toOrderId)])
    setSetupForm({
      hours: hasSetupDuration(existing) ? String(Math.floor(Number(existing.duration_minutes) / 60)) : '',
      minutes: hasSetupDuration(existing) ? String(Number(existing.duration_minutes) % 60).padStart(2, '0') : '',
      type: existing?.type || SETUP_TYPES[0],
      notes: existing?.notes || '',
    })
    if (transition?.status === 'not_informed') setFeedback('')
  }

  function movePeriod(direction) {
    const unit = period === 'day' ? 'days' : period === 'month' ? 'months' : 'weeks'
    setSelectedDate(referenceDate.plus({ [unit]: direction }).toISODate())
  }

  function startNewRevision() {
    setDraftOrderIds(JSON.parse(freshDraftSignature))
    setDraftParameters({})
    setSelectedRevisionId('')
    setDraftDirty(true)
    setSelectedOrderId('')
    setSidePanelView('')
    setFeedback('Nova revisão em rascunho. A versão confirmada anterior permanece preservada.')
  }

  function moveOrder(machineId, index, offset) {
    setDraftOrderIds((current) => {
      const ids = [...(current[machineId] || [])]
      const destination = index + offset
      if (destination < 0 || destination >= ids.length) return current
      ;[ids[index], ids[destination]] = [ids[destination], ids[index]]
      return { ...current, [machineId]: ids }
    })
    setDraftDirty(true)
  }

  async function saveSetup(event) {
    event.preventDefault()
    if (!isAdmin || !selectedSetup) return
    if (isHistoricalWeek || (selectedRevisionId && !draftDirty)) {
      setFeedback('Para alterar o set-up previsto, inicie uma nova revisão da semana; versões confirmadas são preservadas.')
      return
    }
    const hours = setupForm.hours === '' ? 0 : Number(setupForm.hours)
    const minutes = setupForm.minutes === '' ? 0 : Number(setupForm.minutes)
    if (!Number.isFinite(hours) || hours < 0 || !Number.isInteger(minutes) || minutes < 0 || minutes > 59
      || (setupForm.hours === '' && setupForm.minutes === '')) {
      setFeedback('Informe horas e minutos previstos. Preencher 0 h e 00 min registra duração zero; deixar ambos vazios representa set-up não informado.')
      return
    }
    const duration = hours * 60 + minutes
    const payload = {
      machine_id: selectedSetup.machineId,
      from_order_id: selectedSetup.fromOrderId,
      to_order_id: selectedSetup.toOrderId,
      duration_minutes: duration,
      type: setupForm.type,
      notes: setupForm.notes.trim() || null,
      updated_by: authUser?.email || null,
    }
    setSaving(true)
    try {
      const { data, error } = await supabase.from('production_transition_setups').upsert(payload, {
        onConflict: 'machine_id,from_order_id,to_order_id',
      }).select().single()
      if (error) {
        setFeedback(`Não foi possível salvar o set-up: ${error.message}`)
        return
      }
      setSetups((current) => [
        ...current.filter((item) => getTransitionSetupKey(item.machine_id, item.from_order_id, item.to_order_id)
          !== getTransitionSetupKey(payload.machine_id, payload.from_order_id, payload.to_order_id)),
        data,
      ])
      setDraftDirty(true)
      setFeedback('Set-up previsto salvo no rascunho desta sequência.')
      setSidePanelView('sequence')
      setSelectedSetup(null)
    } catch (error) {
      setFeedback(`Falha ao salvar o set-up: ${error.message || 'erro de conexão'}`)
    } finally {
      setSaving(false)
    }
  }

  async function saveBatchSetups() {
    const transitions = (draftPlan.machines[selectedMachineId]?.transitions || []).filter((transition) => selectedTransitionKeys.includes(
      getTransitionSetupKey(selectedMachineId, transition.from_order_id, transition.to_order_id),
    ))
    if (!isAdmin || !transitions.length) return
    const hours = batchSetupHours === '' ? 0 : Number(batchSetupHours)
    const minutes = batchSetupMinutes === '' ? 0 : Number(batchSetupMinutes)
    if (!Number.isFinite(hours) || hours < 0 || !Number.isInteger(minutes) || minutes < 0 || minutes > 59
      || (batchSetupHours === '' && batchSetupMinutes === '')) {
      setFeedback('Informe horas e minutos. Para registrar explicitamente sem set-up, informe 0 h e 00 min.')
      return
    }
    setSaving(true)
    try {
      const duration = hours * 60 + minutes
      const updated = await Promise.all(transitions.map(async (transition) => {
        const payload = {
          machine_id: selectedMachineId,
          from_order_id: transition.from_order_id,
          to_order_id: transition.to_order_id,
          duration_minutes: duration,
          type: setupForm.type,
          notes: setupForm.notes.trim() || null,
          updated_by: authUser?.email || null,
        }
        const { data, error } = await supabase.from('production_transition_setups').upsert(payload, {
          onConflict: 'machine_id,from_order_id,to_order_id',
        }).select().single()
        if (error) throw new Error(error.message)
        return data
      }))
      setSetups((current) => [
        ...current.filter((item) => !updated.some((row) => getTransitionSetupKey(
          row.machine_id, row.from_order_id, row.to_order_id,
        ) === getTransitionSetupKey(item.machine_id, item.from_order_id, item.to_order_id))),
        ...updated,
      ])
      setDraftDirty(true)
      setSelectedTransitionKeys([])
      setFeedback(`${updated.length} set-up(s) atualizado(s) na máquina ${selectedMachineId}.`)
    } catch (error) {
      setFeedback(`Não foi possível aplicar os set-ups selecionados: ${error.message}`)
    } finally {
      setSaving(false)
    }
  }

  async function saveActualSetup(event) {
    event.preventDefault()
    if (!isAdmin || !selectedSetup) return
    const start = DateTime.fromISO(setupActualForm.startedAt, { zone: PRODUCTION_SCHEDULE_ZONE })
    const end = DateTime.fromISO(setupActualForm.endedAt, { zone: PRODUCTION_SCHEDULE_ZONE })
    if (!start.isValid || !end.isValid || end <= start) {
      setFeedback('Informe início e fim válidos; o término deve ser posterior ao início.')
      return
    }
    setSaving(true)
    try {
      const { data, error } = await supabase.from('production_schedule_actual_setups').insert({
        machine_id: selectedSetup.machineId,
        from_order_id: selectedSetup.fromOrderId,
        to_order_id: selectedSetup.toOrderId,
        started_at: start.toISO(),
        ended_at: end.toISO(),
        notes: setupActualForm.notes.trim() || null,
        created_by: authUser?.email || null,
      }).select().single()
      if (error) {
        setFeedback(`Não foi possível registrar o set-up real: ${error.message}`)
        return
      }
      setActualSetups((current) => [...current, data])
      setSetupActualForm({ startedAt: '', endedAt: '', notes: '' })
      setFeedback('Set-up real registrado com usuário, horário e observação.')
    } catch (error) {
      setFeedback(`Falha ao registrar o set-up real: ${error.message || 'erro de conexão'}`)
    } finally {
      setSaving(false)
    }
  }

  async function confirmSchedule() {
    if (!isAdmin) return
    if (!hasDraftOrders) {
      setFeedback('Inclua ao menos uma OP na sequência antes de confirmar a programação.')
      return
    }
    if (setupsError || revisionError || techError) {
      setFeedback('Corrija a falha de persistência antes de confirmar.')
      return
    }
    if (hasCalculationErrors || hasMissingSetups) {
      setFeedback('Há pendências impeditivas. Abra a lista de pendências, defina os parâmetros e set-ups necessários antes de confirmar.')
      setSidePanelView('pending')
      return
    }
    const latestRevision = revisions.reduce((latest, item) => Math.max(latest, Number(item.revision) || 0), 0)
    const payload = {
      week_start_date: weekStart.toISODate(),
      revision: latestRevision + 1,
      plan_json: {
        week_start_date: weekStart.toISODate(),
        created_at: DateTime.now().setZone(PRODUCTION_SCHEDULE_ZONE).toISO(),
        created_by: authUser?.email || null,
        machines: draftPlan.machines,
        calendar: draftPlan.calendar,
      },
      calendar_json: draftPlan.calendar,
      created_by: authUser?.email || null,
    }
    setSaving(true)
    try {
      const { data, error } = await supabase.from('production_schedule_revisions').insert(payload).select().single()
      if (error) {
        setFeedback(`Não foi possível confirmar a programação: ${error.message}`)
        return
      }
      setRevisions((current) => [data, ...current])
      setSelectedRevisionId(String(data.id))
      setDraftDirty(false)
      setFeedback(`Programação da semana confirmada como revisão ${data.revision}. A versão anterior não foi alterada.`)
    } catch (error) {
      setFeedback(`Falha ao confirmar a programação: ${error.message || 'erro de conexão'}`)
    } finally {
      setSaving(false)
    }
  }

  const hourStep = period === 'day' ? 2 : period === 'month' ? 24 : 24
  const gridLines = []
  for (let hour = 0; hour <= rangeHours; hour += hourStep) {
    const timestamp = range.start.plus({ hours: hour })
    gridLines.push({
      key: timestamp.toISO(),
      x: (hour / rangeHours) * timelineWidth,
      label: period === 'day'
        ? timestamp.toFormat('HH:mm')
        : period === 'week'
          ? timestamp.toFormat('ccc dd/LL HH:mm', { locale: 'pt-BR' })
          : timestamp.toFormat('dd/LL'),
    })
  }
  const weekendBands = getWeekendStopsInRange(range.start.toISO(), range.end.toISO())
    .map(({ start, end }) => ({
      start: DateTime.fromISO(start, { setZone: true }).setZone(PRODUCTION_SCHEDULE_ZONE),
      end: DateTime.fromISO(end, { setZone: true }).setZone(PRODUCTION_SCHEDULE_ZONE),
    }))
  return (
    <section className="pcp-schedule">
      <header className="pcp-schedule-toolbar">
        <div className="pcp-period-controls">
          <button onClick={() => movePeriod(-1)} aria-label="Período anterior">‹</button>
          <button onClick={() => setSelectedDate(DateTime.now().setZone(PRODUCTION_SCHEDULE_ZONE).toISODate())}>Hoje</button>
          <button onClick={() => movePeriod(1)} aria-label="Próximo período">›</button>
          <strong>{period === 'day' ? range.start.toFormat('dd LLL yyyy') : period === 'month' ? range.start.toFormat('LLLL yyyy') : `${range.start.toFormat('dd LLL')} – ${range.end.minus({ days: 1 }).toFormat('dd LLL yyyy')}`}</strong>
        </div>
        <div className="pcp-schedule-filters">
          <div className="pcp-scale" aria-label="Escala">
            {['day', 'week', 'month'].map((value) => <button key={value} className={period === value ? 'active' : ''} onClick={() => setPeriod(value)}>{value === 'day' ? 'Dia' : value === 'week' ? 'Semana' : 'Mês'}</button>)}
          </div>
          <select aria-label="Filtrar máquina" value={machineFilter} onChange={(event) => setMachineFilter(event.target.value)}>
            <option>Todas</option>{MAQUINAS.map((machineId) => <option key={machineId}>{machineId}</option>)}
          </select>
          <input aria-label="Buscar OP ou cliente" placeholder="Buscar OP ou cliente" value={search} onChange={(event) => setSearch(event.target.value)} />
          <div className="pcp-zoom-controls" aria-label="Ampliar escala temporal">
            <button onClick={() => setZoom((value) => Math.max(0.75, Number((value - 0.25).toFixed(2))))} disabled={zoom <= 0.75} aria-label="Reduzir escala">−</button>
            <span>{Math.round(zoom * 100)}%</span>
            <button onClick={() => setZoom((value) => Math.min(2, Number((value + 0.25).toFixed(2))))} disabled={zoom >= 2} aria-label="Ampliar escala">+</button>
          </div>
        </div>
      </header>

      <div className="pcp-schedule-actions">
        <label>Versão da semana em foco
          <select value={selectedRevisionId} onChange={(event) => {
            const revisionId = event.target.value
            setSelectedRevisionId(revisionId)
            setDraftDirty(!revisionId && !isHistoricalWeek)
          }}>
            <option value="" disabled={isHistoricalWeek && revisions.some((revision) => revision.week_start_date === weekStartDate)}>
              {isHistoricalWeek ? 'Selecione uma revisão' : 'Rascunho atual'}
            </option>
            {revisions.filter((revision) => revision.week_start_date === weekStartDate).map((revision) => <option value={revision.id} key={revision.id}>Rev. {revision.revision} · {formatDate(revision.confirmed_at || revision.created_at)} · {revision.created_by || 'usuário'}</option>)}
          </select>
        </label>
        {isAdmin && !isHistoricalWeek && <button className="pcp-secondary-button" onClick={startNewRevision}>Nova revisão</button>}
        {!isHistoricalWeek && hasMissingSetups && <button className="pcp-pending-button" onClick={() => setSidePanelView('pending')}>{pendingTransitions.length} set-up(s) pendente(s)</button>}
        {isAdmin && !isHistoricalWeek && <button className="pcp-confirm-button" onClick={confirmSchedule} disabled={saving || !hasDraftOrders || scheduleBlocked || !draftDirty && Boolean(selectedRevisionId)}>{saving ? 'Salvando…' : 'Confirmar programação'}</button>}
      </div>

      {dataErrors.length > 0 && <button className="pcp-inline-warning" onClick={() => setSidePanelView('diagnostics')}>Dados incompletos · {dataErrors.length} aviso(s). Ver detalhes.</button>}
      {hasCalculationErrors && <button className="pcp-inline-warning" onClick={() => setSidePanelView('diagnostics')}>Confirmação bloqueada · {blockedOrders.length} OP(s) sem cálculo completo. Ver detalhes.</button>}
      {isHistoricalWeek && !selectedRevision && <div className="pcp-data-warning">Sem registro de plano confirmado nesta semana. O sistema não reconstrói o plano com a fila ou parâmetros atuais; o Real permanece baseado nos registros históricos disponíveis.</div>}
      {feedback && <div className="pcp-feedback" role="status">{feedback}</div>}

      <div className={`pcp-workspace${sidePanelView ? ' pcp-workspace--with-panel' : ''}`}>
      <div className="pcp-timeline-viewport">
        <div className="pcp-timeline" style={{ '--timeline-width': `${timelineWidth}px`, '--machine-column-width': '96px', '--lane-label-width': '78px' }}>
          <div className="pcp-timeline-header">
            <div className="pcp-machine-heading">Máquina</div>
            <div className="pcp-time-heading" style={{ width: timelineWidth }}>
              {gridLines.map((line) => <span key={line.key} className={line.x === timelineWidth ? 'pcp-time-tick pcp-time-tick--end' : 'pcp-time-tick'} style={{ left: line.x }}>{line.label}</span>)}
              {weekendBands[0] && <span className="pcp-weekend-heading" style={{
                left: (weekendBands[0].start.toMillis() - rangeStartMs) / (rangeEndMs - rangeStartMs) * timelineWidth,
                width: (weekendBands[0].end.toMillis() - weekendBands[0].start.toMillis()) / (rangeEndMs - rangeStartMs) * timelineWidth,
              }}>Parada semanal · sáb 13h → dom 23h</span>}
              {nowX != null && <span className="pcp-now-heading" style={{ left: nowX }}>Agora · {currentNow.toFormat('ccc HH:mm', { locale: 'pt-BR' })}</span>}
            </div>
          </div>
          {visibleMachines.map((machineId) => {
            const machinePlan = planMachines[machineId] || { orders: [], transitions: [] }
            const machineOrders = machinePlan.orders || []
            const realForMachine = actualSegments.filter((segment) => segment.machine_id === machineId)
            const setupForMachine = actualSetups.filter((setup) => setup.machine_id === machineId)
            const weekendExceptions = productionEvents.filter((event) => {
              const orderId = String(event.order_id || '')
              const matchingOrder = allOrders.get(orderId)
              const eventMachine = event.machine_id || planByOrderId.get(orderId)?.machine_id || matchingOrder?.machine_id
              return eventMachine === machineId && weekendBands.some((band) => {
                const timestamp = DateTime.fromISO(event.created_at, { setZone: true }).setZone(PRODUCTION_SCHEDULE_ZONE)
                return timestamp.isValid && timestamp.toMillis() <= nowMs && timestamp >= band.start && timestamp < band.end
              })
            })
            return (
              <div className="pcp-machine-lanes" key={machineId}>
                <button className={`pcp-machine-label ${selectedMachineId === machineId ? 'selected' : ''}`}
                  onClick={() => openMachinePanel(machineId, 'sequence')}
                  aria-label={`${machineId}, editar sequência`}>
                  <strong>{machineId}</strong>
                </button>
                <div className="pcp-lane-names" aria-hidden="true">
                  <span className="pcp-lane-name">Plano</span>
                  <span className="pcp-lane-name">Real</span>
                </div>
                <div className="pcp-lanes" style={{ width: timelineWidth }}>
                  {weekendBands.map((band) => {
                    const position = clippedBar(band.start.toISO(), band.end.toISO(), rangeStartMs, rangeEndMs, timelineWidth)
                    return position && <div className="pcp-weekend-band" key={`${machineId}-weekend-${band.start.toISO()}`} style={position} />
                  })}
                  {gridLines.map((line) => <div key={line.key} className="pcp-grid-line" style={{ left: line.x }} />)}
                  <div className="pcp-lane pcp-plan-lane">
                    {machineOrders.flatMap((order) => splitIntervalAtPauses(order.start_at, order.end_at, weekendBands).map((interval, segmentIndex) => {
                      const position = clippedBar(interval.start, interval.end, rangeStartMs, rangeEndMs, timelineWidth)
                      if (!position) return null
                      const label = order.op_code ? `OP ${order.op_code}` : 'OP'
                      return <button
                        key={`plan-${order.order_id}-${segmentIndex}`}
                        className={`pcp-bar pcp-plan-bar${position.width < 76 ? ' pcp-bar--compact' : ''}${selectedPlanBarId === String(order.order_id) ? ' selected' : ''}`}
                        style={position}
                        onClick={() => {
                          setSelectedSetup(null)
                          setSelectedActualSegment(null)
                          setSelectedOrderId(String(order.order_id))
                          setSelectedPlanBarId(String(order.order_id))
                          setSidePanelView('order')
                        }}
                        title={`${label} · ${order.product || ''} · ${formatDate(interval.start)} → ${formatDate(interval.end)}`}
                        aria-label={`${label} no plano, ${formatDate(interval.start)} até ${formatDate(interval.end)}`}
                      >{position.width >= 76 ? label : order.op_code || ''}</button>
                    }))}
                    {(machinePlan.transitions || [])
                      .filter((transition) => transition.status === 'planned' && Number(transition.duration_minutes) > 0)
                      .flatMap((transition) => splitIntervalAtPauses(transition.start_at, transition.end_at, weekendBands).map((interval, segmentIndex) => {
                        const position = clippedBar(interval.start, interval.end, rangeStartMs, rangeEndMs, timelineWidth)
                        if (!position) return null
                        const openSetupEditor = () => openSetupPanel(machineId, transition.from_order_id, transition.to_order_id)
                        const fromOrder = planByOrderId.get(String(transition.from_order_id))
                        const toOrder = planByOrderId.get(String(transition.to_order_id))
                        const transitionTitle = `${machineId} · ${orderLabel(fromOrder || { op_code: allOrders.get(String(transition.from_order_id))?.code })} → ${orderLabel(toOrder || { op_code: allOrders.get(String(transition.to_order_id))?.code })}`
                        return <button className="pcp-bar pcp-setup-bar pcp-plan-setup-bar" key={`setup-${transition.from_order_id}-${transition.to_order_id}-${segmentIndex}`} style={position}
                          title={`${transitionTitle} · ${formatDuration(Number(transition.duration_minutes) * 60)}`}
                          aria-label={`${transitionTitle}, set-up previsto ${formatDuration(Number(transition.duration_minutes) * 60)}`}
                          onClick={openSetupEditor}>{position.width > 84 ? 'Set-up' : ''}</button>
                      }))}
                  </div>
                  <div className="pcp-lane pcp-real-lane">
                    {realForMachine.map((segment, index) => {
                      const position = clippedBar(
                        DateTime.fromMillis(segment.start_ms, { zone: PRODUCTION_SCHEDULE_ZONE }).toISO(),
                        DateTime.fromMillis(segment.end_ms, { zone: PRODUCTION_SCHEDULE_ZONE }).toISO(),
                        rangeStartMs,
                        rangeEndMs,
                        timelineWidth,
                      )
                      if (!position) return null
                      const label = planByOrderId.get(segment.order_id)?.op_code || allOrders.get(segment.order_id)?.code || ''
                      const firstSegment = !realForMachine.slice(0, index).some((item) => item.order_id === segment.order_id)
                      const visualName = label ? `OP ${label}` : 'OP sem código'
                      return (
                        <button key={`real-${segment.order_id}-${segment.start_ms}-${index}`}
                          className={`pcp-bar pcp-real-bar pcp-real-${segment.kind}${position.width < 76 ? ' pcp-bar--compact' : ''}`}
                          style={position}
                          onClick={() => {
                            setSelectedSetup(null)
                            setSelectedPlanBarId('')
                            setSelectedOrderId(segment.order_id)
                            setSelectedActualSegment(segment)
                            setSidePanelView('segment')
                          }}
                          title={`${visualName} · ${segment.kind === 'excess' ? `Atraso acumulado até agora: ${formatDuration((segment.end_ms - segment.start_ms) / 1000)}` : segment.kind === 'actual' ? `Tempo em máquina: ${formatDuration((segment.end_ms - segment.start_ms) / 1000)}` : `Tempo sem plano comparável: ${formatDuration((segment.end_ms - segment.start_ms) / 1000)}`}`}
                        >{firstSegment && position.width >= 76 ? visualName : position.width >= 35 && label ? label : ''}</button>
                      )
                    })}
                    {setupForMachine.map((setup) => {
                      const setupStart = DateTime.fromISO(setup.started_at, { setZone: true }).toMillis()
                      const setupEnd = setup.ended_at
                        ? DateTime.fromISO(setup.ended_at, { setZone: true }).toMillis()
                        : nowMs
                      const visibleSetupEnd = Math.min(setupEnd, nowMs)
                      const elapsedSeconds = Math.max(0, visibleSetupEnd - setupStart) / 1000
                      const position = clippedBar(setup.started_at, DateTime.fromMillis(visibleSetupEnd, { zone: PRODUCTION_SCHEDULE_ZONE }).toISO(), rangeStartMs, rangeEndMs, timelineWidth)
                      return position && (
                        <button className="pcp-bar pcp-setup-bar pcp-real-setup-bar" key={`actual-setup-${setup.id}`} style={position}
                          aria-label={`Set-up real entre OP ${allOrders.get(String(setup.from_order_id))?.code || '—'} e OP ${allOrders.get(String(setup.to_order_id))?.code || '—'}: ${formatDuration(elapsedSeconds)}`}
                          title={`Set-up real · ${formatDuration(elapsedSeconds)}${setup.ended_at ? '' : ' · em andamento'}`}
                          onClick={() => {
                            setSelectedActualSegment(null)
                            setSelectedOrderId('')
                            setSelectedSetup({ machineId, fromOrderId: setup.from_order_id, toOrderId: setup.to_order_id })
                            setSidePanelView('setup')
                          }}>{position.width >= 72 ? formatDuration(elapsedSeconds) : ''}</button>
                      )
                    })}
                    {weekendExceptions.map((event) => {
                      const timestamp = DateTime.fromISO(event.created_at, { setZone: true }).setZone(PRODUCTION_SCHEDULE_ZONE)
                      const x = (timestamp.toMillis() - rangeStartMs) / (rangeEndMs - rangeStartMs) * timelineWidth
                      const matchingOrder = [...allOrders.values()].find((order) => getOrderId(order) === String(event.order_id))
                      return <button className="pcp-exception-marker" key={`${event.event_type}-${event.id}`}
                        style={{ left: x }}
                        title={`${event.event_type === 'scan' ? 'Caixa apontada' : 'Produção manual'} durante a parada prevista · OP ${event.op_code || matchingOrder?.code || 'sem código'} · ${formatDate(event.created_at)} · ${formatQuantity(event.quantity)} peças`}
                        onClick={() => {
                          setSelectedSetup(null)
                          setSelectedActualSegment(null)
                          setSelectedOrderId(String(event.order_id || ''))
                          setSidePanelView('order')
                        }}>!</button>
                    })}
                  </div>
                </div>
              </div>
            )
          })}
          {!visibleMachines.length && <p className="pcp-no-machines">Nenhuma máquina corresponde ao filtro de OP ou cliente.</p>}
          {nowX != null && <div className="pcp-now-line" aria-hidden="true" style={{ left: `calc(var(--machine-column-width) + var(--lane-label-width) + ${nowX}px)` }} />}
        </div>
      </div>

      {sidePanelView === 'sequence' && (
        <aside className="pcp-side-panel">
          <div className="pcp-side-panel-heading">
            <h2>{selectedMachineId} · programação</h2>
            <button type="button" onClick={() => setSidePanelView('')} aria-label="Fechar painel">×</button>
          </div>
          <p>Reordene as OPs e configure cada transição. OPs sem horário calculável permanecem na fila.</p>
          <h3>Fila de OPs</h3>
          <ol className="pcp-edit-queue">
            {selectedMachineQueue.map((order, index) => {
              const plan = draftPlan.machines[selectedMachineId]?.orders.find((item) => item.order_id === getOrderId(order))
              return (
                <li key={getOrderId(order)}>
                  <div><strong>OP {order.code || order.op_code || 'sem código'}</strong><span>{order.customer || 'Cliente não informado'} · {order.product || 'Produto não informado'}</span>
                    {plan?.blocked_reason && <small>{plan.blocked_reason}</small>}
                  </div>
                  {isAdmin && !isHistoricalWeek && <div>
                    <button type="button" disabled={index === 0 || saving} onClick={() => moveOrder(selectedMachineId, index, -1)} aria-label="Mover OP para cima">↑</button>
                    <button type="button" disabled={index === selectedMachineQueue.length - 1 || saving} onClick={() => moveOrder(selectedMachineId, index, 1)} aria-label="Mover OP para baixo">↓</button>
                  </div>}
                </li>
              )
            })}
            {!selectedMachineQueue.length && <li>Nenhuma OP na fila desta máquina.</li>}
          </ol>
          <h3>Transições</h3>
          <div className="pcp-transition-list">
            {(draftPlan.machines[selectedMachineId]?.transitions || []).map((transition) => {
              const from = allOrders.get(String(transition.from_order_id))
              const to = allOrders.get(String(transition.to_order_id))
              const transitionKey = getTransitionSetupKey(selectedMachineId, transition.from_order_id, transition.to_order_id)
              return <div key={transitionKey}>
                {isAdmin && !isHistoricalWeek && <input type="checkbox" aria-label={`Selecionar transição OP ${from?.code || '—'} para OP ${to?.code || '—'}`} checked={selectedTransitionKeys.includes(transitionKey)}
                  onChange={(event) => setSelectedTransitionKeys((keys) => event.target.checked ? [...keys, transitionKey] : keys.filter((key) => key !== transitionKey))} />}
                <span>{selectedMachineId} · OP {from?.code || '—'} → OP {to?.code || '—'}</span>
                <small>{transition.status === 'not_informed' ? 'Set-up não informado' : `${transition.duration_minutes} min`}</small>
                {isAdmin && !isHistoricalWeek && <button type="button" onClick={() => openSetupPanel(selectedMachineId, transition.from_order_id, transition.to_order_id)}>Editar</button>}
              </div>
            })}
          </div>
          {isAdmin && selectedTransitionKeys.length > 0 && (
            <div className="pcp-batch-setups">
              <strong>Aplicar a {selectedTransitionKeys.length} transição(ões) selecionada(s)</strong>
              <div><label>Horas<input type="number" min="0" value={batchSetupHours} onChange={(event) => setBatchSetupHours(event.target.value)} /></label>
                <label>Minutos<input type="number" min="0" max="59" value={batchSetupMinutes} onChange={(event) => setBatchSetupMinutes(event.target.value)} /></label></div>
              <button type="button" onClick={saveBatchSetups} disabled={saving}>Salvar duração em lote</button>
              <button type="button" onClick={() => { setBatchSetupHours('0'); setBatchSetupMinutes('0'); }}>Preencher Sem set-up — 0 min</button>
            </div>
          )}
        </aside>
      )}
      {sidePanelView === 'pending' && (
        <aside className="pcp-side-panel">
          <div className="pcp-side-panel-heading"><h2>{selectedMachineId} · set-ups pendentes</h2><button type="button" onClick={() => setSidePanelView('')}>×</button></div>
          {(draftPlan.machines[selectedMachineId]?.transitions || []).filter((item) => item.status === 'not_informed').map((transition) => {
            const from = allOrders.get(String(transition.from_order_id))
            const to = allOrders.get(String(transition.to_order_id))
            return <button className="pcp-pending-transition" key={getTransitionSetupKey(selectedMachineId, transition.from_order_id, transition.to_order_id)}
              onClick={() => openSetupPanel(selectedMachineId, transition.from_order_id, transition.to_order_id)}>
              {selectedMachineId} · OP {from?.code || '—'} → OP {to?.code || '—'} · Definir set-up
            </button>
          })}
        </aside>
      )}
      {sidePanelView === 'diagnostics' && (
        <aside className="pcp-side-panel">
          <div className="pcp-side-panel-heading"><h2>Dados incompletos</h2><button type="button" onClick={() => setSidePanelView('')}>×</button></div>
          {dataErrors.map((error, index) => <p key={`error-${index}`}>{error.message || String(error)}</p>)}
          <ul>{blockedOrders.map((order) => <li key={order.order_id}>
            OP {order.op_code || 'sem código'} · {order.machine_id} — {order.blocked_reason}
            <button type="button" onClick={() => openMachinePanel(order.machine_id, 'sequence')}>Abrir fila</button>
          </li>)}</ul>
        </aside>
      )}
      {(sidePanelView === 'order' || sidePanelView === 'setup' || sidePanelView === 'segment') && <aside className="pcp-detail-panel">
        <div className="pcp-detail-content">
          <div className="pcp-side-panel-heading">
            <h2>{selectedActualSegment ? `OP ${selectedOrder?.code || 'sem código'} · ${selectedActualSegment.kind === 'excess' ? 'Atraso' : selectedActualSegment.kind === 'actual' ? 'Tempo realizado' : 'Real sem plano'}` : selectedPlan ? `${orderLabel(selectedPlan)} · ${selectedPlan.machine_id}` : selectedOrder ? `OP ${selectedOrder.code || 'sem código'} · ${selectedOrder.machine_id || 'Máquina não informada'}` : selectedSetup ? `Transição ${selectedSetup.machineId} · OP ${allOrders.get(String(selectedSetup.fromOrderId))?.code || '—'} → OP ${allOrders.get(String(selectedSetup.toOrderId))?.code || '—'}` : 'Detalhes da programação'}</h2>
            <button type="button" onClick={() => setSidePanelView('')} aria-label="Fechar painel">×</button>
          </div>
          {selectedActualSegment ? (
            <div className="pcp-detail-grid">
              <div><span>{selectedActualSegment.kind === 'excess' ? 'Atraso acumulado até agora' : selectedActualSegment.kind === 'actual' ? 'Tempo em máquina neste trecho' : 'Tempo sem plano comparável'}</span><strong>{formatDuration(selectedActualSegmentDurationSeconds)}</strong></div>
              <div><span>Início / fim do trecho</span><strong>{formatDate(DateTime.fromMillis(selectedActualSegment.start_ms, { zone: PRODUCTION_SCHEDULE_ZONE }).toISO())} → {formatDate(DateTime.fromMillis(selectedActualSegment.end_ms, { zone: PRODUCTION_SCHEDULE_ZONE }).toISO())}</strong></div>
              <div><span>Máquina</span><strong>{selectedActualSegment.machine_id}</strong></div>
            </div>
          ) : selectedPlan ? (
            <div className="pcp-detail-grid">
              <div><span>Cliente / produto</span><strong>{selectedPlan.customer || '—'} · {selectedPlan.product || '—'}</strong></div>
              <div><span>Cor</span><strong>{selectedPlan.color || '—'}</strong></div>
              <div><span>Quantidade planejada</span><strong>{formatQuantity(selectedPlan.quantity)} peças</strong></div>
              <div><span>Capacidade prevista</span><strong>{formatQuantity(selectedPlan.rate_pieces_per_hour)} peças/h</strong></div>
              <div><span>Duração prevista</span><strong>{formatDuration(selectedPlan.duration_seconds)}</strong></div>
              <div><span>Início / término planejados</span><strong>{formatDate(selectedPlan.start_at)} → {formatDate(selectedPlan.end_at)}</strong></div>
              <div><span>Execução registrada</span><strong>{selectedOrder?.status || 'Sem registro de status atual'}</strong></div>
              <div><span>Quantidade planejada / produzida neste período</span><strong>{formatQuantity(selectedPlan.quantity)} / {selectedProducedPieces == null ? 'Sem registro' : formatQuantity(selectedProducedPieces)} peças</strong></div>
              <div><span>Início real / término efetivo</span><strong>{selectedOrderActualStart
                ? `${formatDate(selectedOrderActualStart)} → ${selectedOrderActualEnd ? formatDate(selectedOrderActualEnd) : 'Sem término registrado'}`
                : 'Sem registro'}</strong></div>
              <div><span>Desvio de início</span><strong>{formatTimeDeviation(selectedOrderActualStart, selectedPlan.start_at)}</strong></div>
              <div><span>Desvio de término</span><strong>{selectedOrderActualEnd ? formatTimeDeviation(selectedOrderActualEnd, selectedPlan.end_at) : 'Sem término registrado'}</strong></div>
              <div><span>Último horário de execução observado neste período</span><strong>{selectedActualEnd ? formatDate(selectedActualEnd) : 'Sem registro'}</strong></div>
              <div><span>Duração executada no período</span><strong>{selectedActualSegments.length ? formatDuration(selectedActualDurationSeconds) : 'Sem registro'}</strong></div>
              <div><span>Excedente realizado</span><strong>{selectedActualSegments.length ? formatDuration(selectedExcessSeconds) : 'Sem registro'}</strong></div>
              <div><span>Set-up anterior</span><strong>{selectedPlan.setup_before ? `${selectedPlan.setup_before.duration_minutes == null ? 'Não informado' : formatDuration(selectedPlan.setup_before.duration_minutes * 60)} · ${selectedPlan.setup_before.type || 'tipo não informado'}` : 'Não aplicável'}</strong></div>
              <div><span>Set-up efetivamente registrado</span><strong>{selectedPlan.setup_before
                ? (actualSetups.filter((setup) => setup.machine_id === selectedPlan.machine_id
                  && setup.from_order_id === selectedPlan.setup_before.from_order_id
                  && setup.to_order_id === selectedPlan.setup_before.to_order_id).length
                  ? actualSetups.filter((setup) => setup.machine_id === selectedPlan.machine_id
                    && setup.from_order_id === selectedPlan.setup_before.from_order_id
                    && setup.to_order_id === selectedPlan.setup_before.to_order_id)
                    .map((setup) => `${formatDate(setup.started_at)} → ${formatDate(setup.ended_at)}`).join(' · ')
                  : 'Sem registro')
                : 'Não aplicável'}</strong></div>
              {(!selectedRevision || draftDirty) && isAdmin && <div className="pcp-plan-parameter-editor">
                <span>Parâmetros do rascunho</span>
                <label>Quantidade programada
                  <input type="number" min="1" value={draftParameters[selectedPlan.order_id]?.plan_quantity ?? selectedPlan.quantity ?? ''} onChange={(event) => {
                    setDraftParameters((current) => ({ ...current, [selectedPlan.order_id]: { ...current[selectedPlan.order_id], plan_quantity: event.target.value } }))
                    setDraftDirty(true)
                  }} />
                </label>
                <label>Ciclo (s)
                  <input type="number" min="0.001" step="any" value={draftParameters[selectedPlan.order_id]?.plan_cycle_seconds ?? selectedPlan.cycle_seconds ?? ''} onChange={(event) => {
                    setDraftParameters((current) => ({ ...current, [selectedPlan.order_id]: { ...current[selectedPlan.order_id], plan_cycle_seconds: event.target.value } }))
                    setDraftDirty(true)
                  }} />
                </label>
                <label>Cavidades
                  <input type="number" min="1" step="1" value={draftParameters[selectedPlan.order_id]?.plan_cavities ?? selectedPlan.cavities ?? ''} onChange={(event) => {
                    setDraftParameters((current) => ({ ...current, [selectedPlan.order_id]: { ...current[selectedPlan.order_id], plan_cavities: event.target.value } }))
                    setDraftDirty(true)
                  }} />
                </label>
              </div>}
              {selectedPlan.blocked_reason && <div className="pcp-detail-warning"><span>Dados / pendência</span><strong>{selectedPlan.blocked_reason}</strong></div>}
            </div>
          ) : selectedOrder ? (
            <div className="pcp-detail-grid">
              <div><span>Cliente / produto / cor</span><strong>{selectedOrder.customer || '—'} · {selectedOrder.product || '—'} · {selectedOrder.color || '—'}</strong></div>
              <div><span>Status observado</span><strong>{selectedOrder.status || 'Sem registro'}</strong></div>
              <div><span>Quantidade produzida neste período</span><strong>{selectedProducedPieces == null ? 'Sem registro' : `${formatQuantity(selectedProducedPieces)} peças`}</strong></div>
              <div><span>Início real / término efetivo</span><strong>{selectedOrderActualStart
                ? `${formatDate(selectedOrderActualStart)} → ${selectedOrderActualEnd ? formatDate(selectedOrderActualEnd) : 'Sem término registrado'}`
                : 'Sem registro'}</strong></div>
              <div><span>Duração executada registrada</span><strong>{selectedActualSegments.length ? formatDuration(selectedActualDurationSeconds) : 'Sem registro'}</strong></div>
              <div><span>Comparação com plano</span><strong>OP executada sem registro de programação nesta revisão</strong></div>
            </div>
          ) : !selectedSetup && <p>Selecione uma barra de OP ou set-up para consultar os valores e horários registrados.</p>}
          {!selectedPlan && selectedSetup && <div className="pcp-detail-grid">
            <div><span>Transição</span><strong>{selectedSetup.machineId} · OP {allOrders.get(String(selectedSetup.fromOrderId))?.code || '—'} → OP {allOrders.get(String(selectedSetup.toOrderId))?.code || '—'}</strong></div>
            <div><span>Set-up previsto</span><strong>{setupMap.get(getTransitionSetupKey(selectedSetup.machineId, selectedSetup.fromOrderId, selectedSetup.toOrderId))?.duration_minutes == null ? 'Não informado' : formatDuration(setupMap.get(getTransitionSetupKey(selectedSetup.machineId, selectedSetup.fromOrderId, selectedSetup.toOrderId)).duration_minutes * 60)}</strong></div>
            {selectedSetupActuals.length ? selectedSetupActuals.map((setup) => {
              const startMs = DateTime.fromISO(setup.started_at, { setZone: true }).toMillis()
              const endMs = setup.ended_at ? DateTime.fromISO(setup.ended_at, { setZone: true }).toMillis() : nowMs
              return <div key={setup.id}><span>Set-up real · {setup.ended_at ? 'concluído' : 'em andamento'}</span><strong>{formatDuration(Math.max(0, Math.min(endMs, nowMs) - startMs) / 1000)} · {formatDate(setup.started_at)} → {setup.ended_at ? formatDate(setup.ended_at) : 'Agora'}</strong></div>
            }) : <div><span>Set-up real</span><strong>Sem registro</strong></div>}
          </div>}
        </div>
        {selectedSetup && isAdmin && (
          <div className="pcp-setup-editors">
            {isHistoricalWeek
              ? <div className="pcp-readonly-note">O plano de uma semana encerrada é somente leitura. É possível registrar o set-up real separadamente.</div>
              : selectedRevisionId && !draftDirty
                ? <div className="pcp-readonly-note">A revisão selecionada é somente leitura. Use “Nova revisão” para alterar o set-up previsto.</div>
                : <form onSubmit={saveSetup}>
              <h3>Set-up previsto · {selectedSetup.machineId} · OP {allOrders.get(String(selectedSetup.fromOrderId))?.code || '—'} → OP {allOrders.get(String(selectedSetup.toOrderId))?.code || '—'}</h3>
              <div className="pcp-duration-inputs">
                <label>Duração prevista — horas<input type="number" min="0" step="1" value={setupForm.hours} onChange={(event) => setSetupForm({ ...setupForm, hours: event.target.value })} /></label>
                <label>Minutos<input type="number" min="0" max="59" step="1" value={setupForm.minutes} onChange={(event) => setSetupForm({ ...setupForm, minutes: event.target.value })} /></label>
              </div>
              <label>Tipo<select value={setupForm.type} onChange={(event) => setSetupForm({ ...setupForm, type: event.target.value })}>{SETUP_TYPES.map((type) => <option key={type}>{type}</option>)}</select></label>
              <label>Observação<input value={setupForm.notes} onChange={(event) => setSetupForm({ ...setupForm, notes: event.target.value })} /></label>
              <button disabled={saving}>Salvar set-up previsto</button>
              </form>}
            <form onSubmit={saveActualSetup}>
              <h3>Apontar set-up real (registro auditável)</h3>
              <label>Início<input type="datetime-local" value={setupActualForm.startedAt} onChange={(event) => setSetupActualForm({ ...setupActualForm, startedAt: event.target.value })} required /></label>
              <label>Fim<input type="datetime-local" value={setupActualForm.endedAt} onChange={(event) => setSetupActualForm({ ...setupActualForm, endedAt: event.target.value })} required /></label>
              <label>Observação<input value={setupActualForm.notes} onChange={(event) => setSetupActualForm({ ...setupActualForm, notes: event.target.value })} /></label>
              <button disabled={saving}>Registrar set-up real</button>
            </form>
          </div>
        )}
      </aside>}
      </div>
    </section>
  )
}
