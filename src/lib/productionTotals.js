import { supabase } from './supabaseClient'
import { aggregateProductionRows, getProductionOrderTargets } from './productionTotalsMath'

async function fetchAllRows(queryFactory) {
  const rows = []
  const pageSize = 1000

  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await queryFactory().range(offset, offset + pageSize - 1)
    if (error) throw error
    rows.push(...(data || []))
    if (!data || data.length < pageSize) return rows
  }
}

export async function fetchProductionTotals(orders) {
  const targetList = getProductionOrderTargets(orders)
  if (!targetList.length) return new Map()

  const orderIds = Array.from(new Set(targetList.map(([, target]) => target.id).filter(Boolean)))
  const orderCodes = Array.from(new Set(targetList.map(([, target]) => target.code).filter(Boolean)))

  const [scansById, scansByCode, manualById, manualByCode] = await Promise.all([
    orderIds.length
      ? fetchAllRows(() => supabase.from('production_scans')
        .select('id, order_id, op_code, qty_pieces')
        .in('order_id', orderIds)
        .order('id', { ascending: true }))
      : Promise.resolve([]),
    orderCodes.length
      ? fetchAllRows(() => supabase.from('production_scans')
        .select('id, order_id, op_code, qty_pieces')
        .in('op_code', orderCodes)
        .order('id', { ascending: true }))
      : Promise.resolve([]),
    orderIds.length
      ? fetchAllRows(() => supabase.from('injection_production_entries')
        .select('id, order_id, order_code, good_qty')
        .in('order_id', orderIds)
        .order('id', { ascending: true }))
      : Promise.resolve([]),
    orderCodes.length
      ? fetchAllRows(() => supabase.from('injection_production_entries')
        .select('id, order_id, order_code, good_qty')
        .in('order_code', orderCodes)
        .order('id', { ascending: true }))
      : Promise.resolve([]),
  ])

  const scanRows = [...scansById, ...scansByCode]
  const manualRows = [...manualById, ...manualByCode]
  return aggregateProductionRows(orders, scanRows, manualRows)
}
