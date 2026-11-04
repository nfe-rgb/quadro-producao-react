import assert from 'node:assert/strict'
import test from 'node:test'
import {
  aggregateProductionRows,
  getApontadasPieces,
  getProductionOrderKey,
} from './productionTotalsMath.js'

test('aggregates unique scans and applies a signed manual production reversal', () => {
  const order = { id: 'test-order-1', code: 'TEST-CURRENT', standard: '24 peças/caixa' }
  const totals = aggregateProductionRows(
    [order],
    [
      { id: 'test-scan-1', order_id: 'test-order-1', op_code: 'TEST-CURRENT', qty_pieces: 24 },
      { id: 'test-scan-2', order_id: 'test-order-1', op_code: 'TEST-CURRENT', qty_pieces: 24 },
      { id: 'test-scan-2', order_id: 'test-order-1', op_code: 'TEST-CURRENT', qty_pieces: 24 },
    ],
    [
      { id: 'test-manual-1', order_id: 'test-order-1', order_code: 'TEST-CURRENT', good_qty: 30 },
      { id: 'test-manual-1', order_id: 'test-order-1', order_code: 'TEST-CURRENT', good_qty: 30 },
      { id: 'test-manual-2', order_id: 'test-order-1', order_code: 'TEST-CURRENT', good_qty: -5 },
    ],
  )

  const total = totals.get(getProductionOrderKey(order))
  assert.deepEqual(total, { scannedCount: 2, scannedPieces: 48, manualPieces: 25, manualEntryCount: 2 })
  assert.equal(getApontadasPieces(total, 24), 73)
  assert.equal(getApontadasPieces({
    scannedCount: 0,
    scannedPieces: 0,
    manualPieces: -5,
    manualEntryCount: 1,
  }), 0)
})

test('matches by OP code and order id once without summing a box as pieces', () => {
  const order = { id: 'test-order-2', code: 'TEST-NEXT' }
  const totals = aggregateProductionRows(
    [order],
    [{ id: 'test-scan-3', order_id: 'test-order-2', op_code: 'TEST-NEXT', qty_pieces: 10 }],
    [],
  )

  assert.deepEqual(totals.get(getProductionOrderKey(order)), {
    scannedCount: 1,
    scannedPieces: 10,
    manualPieces: 0,
    manualEntryCount: 0,
  })
})
