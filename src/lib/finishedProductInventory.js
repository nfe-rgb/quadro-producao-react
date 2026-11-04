const normalize = (value) => String(value ?? '').trim()

export function getFinishedProductStockKey(itemCode, client) {
  return `${normalize(itemCode)}::${normalize(client).toLowerCase()}`
}

function getTimestamp(row, field) {
  return Date.parse(row?.[field] || '')
}

export function calculateFinishedProductStock({ entries = [], counts = [], invoices = [] }) {
  const latestCountByKey = new Map()

  counts.forEach((row) => {
    const itemCode = normalize(row?.item_code)
    if (!itemCode) return
    const key = getFinishedProductStockKey(itemCode, row?.client)
    const current = latestCountByKey.get(key)
    const rowTimestamp = getTimestamp(row, 'created_at')
    const currentTimestamp = current ? getTimestamp(current, 'created_at') : Number.NEGATIVE_INFINITY
    if (!current || rowTimestamp > currentTimestamp
      || (rowTimestamp === currentTimestamp && normalize(row.id) > normalize(current.id))) {
      latestCountByKey.set(key, row)
    }
  })

  const stockByKey = new Map(
    Array.from(latestCountByKey.entries()).map(([key, row]) => [key, Number(row.quantity) || 0])
  )

  entries.forEach((entry) => {
    const itemCode = normalize(entry?.finishedItemCode || entry?.item_code)
    if (!itemCode) return
    const key = getFinishedProductStockKey(itemCode, entry?.customer || entry?.client)
    const latestCount = latestCountByKey.get(key)
    if (latestCount && getTimestamp(entry, 'createdAt') <= getTimestamp(latestCount, 'created_at')) return
    stockByKey.set(key, (stockByKey.get(key) || 0) + (Number(entry?.qtyPieces ?? entry?.qty_pieces) || 0))
  })

  invoices.forEach((invoice) => {
    const itemCode = normalize(invoice?.item_code)
    if (!itemCode) return
    const key = getFinishedProductStockKey(itemCode, invoice?.customer)
    const latestCount = latestCountByKey.get(key)
    if (latestCount && getTimestamp(invoice, 'created_at') <= getTimestamp(latestCount, 'created_at')) return
    stockByKey.set(key, (stockByKey.get(key) || 0) - (Number(invoice?.quantity) || 0))
  })

  return Object.fromEntries(
    Array.from(stockByKey.entries()).map(([key, quantity]) => [key, Math.max(0, quantity)])
  )
}
