function normalizeValue(value) {
  const normalized = String(value ?? '').trim()
  return normalized || null
}

export function getOrderId(order) {
  return normalizeValue(order?.source_order_id ?? order?.id ?? order?.order_id)
}

export function getOrderCode(order) {
  return normalizeValue(order?.code ?? order?.op_code)
}

export function getProductionOrderKey(order) {
  return `${getOrderId(order) || ''}|${getOrderCode(order) || ''}`
}

export function getProductionOrderTargets(orders) {
  const targets = new Map()
  for (const order of orders || []) {
    const id = getOrderId(order)
    const code = getOrderCode(order)
    if (id || code) targets.set(getProductionOrderKey(order), { id, code })
  }
  return Array.from(targets.entries())
}

export function mergeRowsById(rows) {
  const byId = new Map()
  const withoutId = []

  for (const row of rows || []) {
    const id = normalizeValue(row?.id)
    if (id) byId.set(id, row)
    else withoutId.push(row)
  }

  return [...byId.values(), ...withoutId]
}

function parsePiecesPerBox(value) {
  if (value == null) return 0
  const digits = String(value).replace(/[^0-9]/g, '')
  return digits ? Number(digits) : 0
}

export function aggregateProductionRows(orders, scanRows, manualRows) {
  const targets = getProductionOrderTargets(orders)
  const totals = new Map(targets.map(([key]) => [
    key,
    { scannedCount: 0, scannedPieces: 0, manualPieces: 0, manualEntryCount: 0 },
  ]))
  const piecesPerBoxByKey = new Map(
    (orders || []).map((order) => [getProductionOrderKey(order), parsePiecesPerBox(order?.standard)])
  )
  const orderKeysById = new Map()
  const orderKeysByCode = new Map()

  for (const [key, target] of targets) {
    if (target.id) orderKeysById.set(target.id, key)
    if (target.code) {
      const keys = orderKeysByCode.get(target.code) || []
      keys.push(key)
      orderKeysByCode.set(target.code, keys)
    }
  }

  const matchingKeys = (row, codeField) => {
    const keys = new Set()
    const rowId = normalizeValue(row?.order_id)
    const rowCode = normalizeValue(row?.op_code ?? row?.[codeField])
    if (rowId && orderKeysById.has(rowId)) keys.add(orderKeysById.get(rowId))
    for (const key of rowCode ? orderKeysByCode.get(rowCode) || [] : []) keys.add(key)
    return keys
  }

  for (const row of mergeRowsById(scanRows)) {
    const recordedPieces = Number(row?.qty_pieces ?? 0)
    for (const key of matchingKeys(row, 'op_code')) {
      const total = totals.get(key)
      total.scannedCount += 1
      const pieces = Number.isFinite(recordedPieces) && recordedPieces > 0
        ? recordedPieces
        : piecesPerBoxByKey.get(key) || 0
      if (Number.isFinite(pieces) && pieces > 0) total.scannedPieces += pieces
    }
  }

  for (const row of mergeRowsById(manualRows)) {
    const goodQty = Number(row?.good_qty ?? 0)
    if (!Number.isFinite(goodQty)) continue
    for (const key of matchingKeys(row, 'order_code')) {
      const total = totals.get(key)
      total.manualPieces += goodQty
      total.manualEntryCount += 1
    }
  }

  return totals
}

export function getApontadasPieces(total, piecesPerBox = 0) {
  const scannedPieces = total?.scannedPieces > 0
    ? total.scannedPieces
    : total?.scannedCount > 0 && piecesPerBox > 0
      ? total.scannedCount * piecesPerBox
      : 0
  const manualPieces = Number(total?.manualPieces || 0)
  const hasManualEntries = Number(total?.manualEntryCount ?? total?.manual_entry_count ?? 0) > 0
  return hasManualEntries || scannedPieces > 0
    ? Math.max(0, manualPieces + scannedPieces)
    : undefined
}
