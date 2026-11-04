import test from 'node:test'
import assert from 'node:assert/strict'
import { calculateFinishedProductStock, getFinishedProductStockKey } from './finishedProductInventory.js'

test('a physical count replaces earlier movement and keeps later entries and invoices', () => {
  const stock = calculateFinishedProductStock({
    counts: [{
      id: 'count-1',
      item_code: '50001',
      client: 'Cliente A',
      quantity: 100,
      created_at: '2026-01-02T10:00:00.000Z',
    }],
    entries: [
      { finishedItemCode: '50001', customer: 'Cliente A', qtyPieces: 80, createdAt: '2026-01-01T10:00:00.000Z' },
      { finishedItemCode: '50001', customer: 'Cliente A', qtyPieces: 12, createdAt: '2026-01-03T10:00:00.000Z' },
    ],
    invoices: [
      { item_code: '50001', customer: 'Cliente A', quantity: 20, created_at: '2026-01-01T12:00:00.000Z' },
      { item_code: '50001', customer: 'Cliente A', quantity: 7, created_at: '2026-01-04T10:00:00.000Z' },
    ],
  })

  assert.equal(stock[getFinishedProductStockKey('50001', 'Cliente A')], 105)
})

test('stock balances are isolated by customer and never include production scans', () => {
  const stock = calculateFinishedProductStock({
    productionScans: [{ item_code: '50001', customer: 'Cliente A', qty_pieces: 9999 }],
    entries: [
      { finishedItemCode: '50001', customer: 'Cliente A', qtyPieces: 30, createdAt: '2026-01-01T10:00:00.000Z' },
      { finishedItemCode: '50001', customer: 'Cliente B', qtyPieces: 50, createdAt: '2026-01-01T10:00:00.000Z' },
    ],
    invoices: [
      { item_code: '50001', customer: 'Cliente B', quantity: 10, created_at: '2026-01-02T10:00:00.000Z' },
    ],
  })

  assert.equal(stock[getFinishedProductStockKey('50001', 'Cliente A')], 30)
  assert.equal(stock[getFinishedProductStockKey('50001', 'Cliente B')], 40)
})
