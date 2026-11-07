import { useCallback, useEffect, useMemo, useState } from 'react'
import { DateTime } from 'luxon'
import { supabase } from '../lib/supabaseClient'
import { fmtDateTime } from '../lib/utils'
import { getProductImageCandidates } from '../lib/productImageMap'
import { calculateFinishedProductStock, getFinishedProductStockKey } from '../lib/finishedProductInventory'
import Modal from '../components/Modal'
import '../styles/estoque.css'

const STOCK_CONTEXTS = [
  { id: 'inputs', label: 'Insumos' },
  { id: 'finished', label: 'Produtos acabados' },
]

const TABS = [
  { id: 'inventario', label: 'Inventário' },
  { id: 'requisicao', label: 'Requisição' },
  { id: 'retorno', label: 'Retorno' },
  { id: 'compras', label: 'Compras' },
]
const MANUAL_PURCHASE_INVOICE = 'Lançamento Manual'

const nowIsoDate = () => new Date().toISOString().slice(0, 10)
const nowBusinessDate = () => DateTime.now().setZone('America/Sao_Paulo').toISODate()
const formatIsoDate = (value) => {
  const [year, month, day] = String(value || '').slice(0, 10).split('-')
  return year && month && day ? `${day}/${month}/${year}` : '-'
}

const toPositiveNumber = (value) => {
  const parsed = Number(String(value ?? '').replace(',', '.').trim())
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

const parsePiecesPerBox = (value) => {
  if (value == null) return 0
  const digitsOnly = String(value).replace(/[^0-9]/g, '')
  return digitsOnly ? Number.parseInt(digitsOnly, 10) : 0
}

const parseScannedBoxLabel = (value) => {
  const normalized = normalize(value)
  const match = normalized.match(/^(?:OS\s*)?(\d+)\s*-\s*(\d+)$/i)
  if (!match) return null

  return {
    opCode: match[1],
    boxNumber: Number.parseInt(match[2], 10),
    normalizedCode: `OS ${match[1]} - ${match[2].padStart(3, '0')}`,
  }
}

const normalize = (value) => String(value ?? '').trim()
const normalizeClientValue = (value) => normalize(value).toLowerCase()
const isUnitUN = (value) => normalize(value).toUpperCase() === 'UN'
const matchesAllowedClient = (value, allowedClientNormalized) => {
  if (!allowedClientNormalized) return true
  return normalizeClientValue(value) === allowedClientNormalized
}
const isFinishedProductCode = (code) => normalize(code).startsWith('5')
const extractFinishedCodeFromOrderProduct = (productValue) => {
  const normalized = normalize(productValue)
  if (!normalized) return ''
  return normalize(normalized.split('-')[0])
}

const makeId = () => {
  if (typeof crypto !== 'undefined' && crypto?.randomUUID) {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.round(Math.random() * 1e9)}`
}

async function fetchAllRows(queryFactory) {
  const pageSize = 1000
  const rows = []
  let offset = 0

  while (true) {
    const { data, error: queryError } = await queryFactory().range(offset, offset + pageSize - 1)
    if (queryError) throw queryError
    const pageRows = data || []
    rows.push(...pageRows)
    if (pageRows.length < pageSize) return rows
    offset += pageSize
  }
}

function sortByFifoDate(a, b) {
  const aDate = new Date(a?.date || a?.createdAt || 0).getTime()
  const bDate = new Date(b?.date || b?.createdAt || 0).getTime()
  if (aDate !== bDate) return aDate - bDate
  const aCreated = new Date(a?.createdAt || 0).getTime()
  const bCreated = new Date(b?.createdAt || 0).getTime()
  return aCreated - bCreated
}

function sortByLatest(a, b) {
  const aDate = new Date(a?.createdAt || a?.date || 0).getTime()
  const bDate = new Date(b?.createdAt || b?.date || 0).getTime()
  return bDate - aDate
}

const formatMoney = (value) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return '-'
  return number.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

const formatQty = (value) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return '-'
  return number.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 3 })
}

const formatQtyByUnit = (value, unit) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return '-'
  if (isUnitUN(unit)) {
    return Math.round(number).toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })
  }
  return formatQty(number)
}

const formatQtyPerPiece = (value) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return '-'
  return number.toLocaleString('pt-BR', { minimumFractionDigits: 4, maximumFractionDigits: 6 })
}

const mapPurchaseFromDb = (row) => ({
  id: row.id,
  date: row.date,
  invoiceNumber: row.invoice_number,
  itemCode: row.item_code,
  product: row.product,
  client: row.client,
  quantity: Number(row.quantity),
  unitValue: Number(row.unit_value),
  balance: Number(row.balance),
  createdAt: row.created_at,
})

const mapRequisitionFromDb = (row) => ({
  id: row.id,
  itemCode: row.item_code,
  op: row.op,
  client: row.client,
  quantity: Number(row.quantity),
  createdAt: row.created_at,
  allocations: Array.isArray(row.allocations) ? row.allocations : [],
})

const mapReturnFromDb = (row) => ({
  id: row.id,
  op: row.op,
  itemCode: row.item_code,
  itemDescription: row.item_description,
  quantity: Number(row.quantity),
  createdAt: row.created_at,
  allocations: Array.isArray(row.allocations) ? row.allocations : [],
})

const emptyPurchaseForm = {
  date: nowIsoDate(),
  invoiceNumber: '',
  itemCode: '',
  product: '',
  client: '',
  quantity: '',
  unitValue: '',
}

const emptyRequisitionForm = {
  op: '',
  opQuantity: '',
}

const emptySalesInvoiceForm = {
  identifier: '',
  salesOrderItemId: '',
  invoiceNumber: '',
  quantity: '',
  invoiceDate: nowBusinessDate(),
}

const emptyReturnForm = {
  op: '',
  itemCode: '',
  itemDescription: '',
  quantity: '',
}

function ProductCellWithHoverImage({
  itemCode,
  product,
  imageUrl = '',
  enablePreview = false,
}) {
  const label = normalize(product) || '-'
  const candidates = useMemo(() => (
    enablePreview ? getProductImageCandidates(itemCode, imageUrl) : []
  ), [enablePreview, itemCode, imageUrl])
  const [resolvedImageUrl, setResolvedImageUrl] = useState('')
  const [openUpward, setOpenUpward] = useState(false)

  useEffect(() => {
    let active = true

    if (!enablePreview || candidates.length === 0) {
      setResolvedImageUrl('')
      return () => {
        active = false
      }
    }

    const checkCandidate = (index) => {
      if (!active) return
      if (index >= candidates.length) {
        setResolvedImageUrl('')
        return
      }

      const candidate = candidates[index]
      if (!candidate) {
        checkCandidate(index + 1)
        return
      }

      const img = new Image()
      img.onload = () => {
        if (active) setResolvedImageUrl(candidate)
      }
      img.onerror = () => {
        if (active) checkCandidate(index + 1)
      }
      img.src = candidate
    }

    setResolvedImageUrl('')
    checkCandidate(0)

    return () => {
      active = false
    }
  }, [enablePreview, candidates])

  const hasPreview = !!resolvedImageUrl

  const handleMouseEnter = (event) => {
    const triggerRect = event.currentTarget.getBoundingClientRect()
    const previewHeight = 220
    const margin = 16
    const spaceBelow = window.innerHeight - triggerRect.bottom
    setOpenUpward(spaceBelow < (previewHeight + margin))
  }

  if (!enablePreview || !hasPreview) {
    return <span>{label}</span>
  }

  return (
    <span className="estoque-product-hover" tabIndex={0} onMouseEnter={handleMouseEnter}>
      <span className="estoque-product-label">{label}</span>
      <span className={`estoque-product-preview ${openUpward ? 'estoque-product-preview--up' : ''}`} role="tooltip">
        <img
          src={resolvedImageUrl}
          alt={label}
          loading="lazy"
        />
      </span>
    </span>
  )
}

export default function Estoque({ readOnly = false, allowedClient = '', enableProductImagePreview = false, authUser = null }) {
  const [stockContext, setStockContext] = useState('inputs')
  const [tab, setTab] = useState('inventario')
  const [finishedTab, setFinishedTab] = useState('inventory')
  const [inventoryClientFilter, setInventoryClientFilter] = useState('')
  const [finishedInventoryClientFilter, setFinishedInventoryClientFilter] = useState('')
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [showPurchaseForm, setShowPurchaseForm] = useState(false)
  const [purchaseEntryMode, setPurchaseEntryMode] = useState('nf')
  const [purchaseForm, setPurchaseForm] = useState(emptyPurchaseForm)
  const [editingPurchaseId, setEditingPurchaseId] = useState(null)
  const [purchaseSaving, setPurchaseSaving] = useState(false)
  const [manualInventoryModalOpen, setManualInventoryModalOpen] = useState(false)
  const [manualInventoryDate, setManualInventoryDate] = useState(nowIsoDate())
  const [manualInventoryQtyByCode, setManualInventoryQtyByCode] = useState({})
  const [manualInventorySaving, setManualInventorySaving] = useState(false)
  const [manualInventoryError, setManualInventoryError] = useState('')
  const [requisitionForm, setRequisitionForm] = useState(emptyRequisitionForm)
  const [purchaseError, setPurchaseError] = useState('')
  const [requisitionError, setRequisitionError] = useState('')
  const [requisitionInfo, setRequisitionInfo] = useState('')
  const [requisitionOpContext, setRequisitionOpContext] = useState({
    loading: false,
    finishedItemCode: '',
    client: '',
    product: '',
  })
  const [returnForm, setReturnForm] = useState(emptyReturnForm)
  const [returnError, setReturnError] = useState('')
  const [returnInfo, setReturnInfo] = useState('')
  const [usageModal, setUsageModal] = useState({ open: false, purchase: null, rows: [] })
  const [purchases, setPurchases] = useState([])
  const [requisitions, setRequisitions] = useState([])
  const [returns, setReturns] = useState([])
  const [itemStructures, setItemStructures] = useState([])
  const [requisitionManualByCode, setRequisitionManualByCode] = useState({})
  const [finishedScans, setFinishedScans] = useState([])
  const [finishedInventoryCounts, setFinishedInventoryCounts] = useState([])
  const [finishedInventoryCountsError, setFinishedInventoryCountsError] = useState('')
  const [inventoryCaptureDate, setInventoryCaptureDate] = useState(nowBusinessDate())
  const [inventoryCaptureClient, setInventoryCaptureClient] = useState('')
  const [inventoryCaptureResponsible, setInventoryCaptureResponsible] = useState(
    () => normalize(authUser?.user_metadata?.full_name || authUser?.email)
  )
  const [inventoryCaptureQtyByCode, setInventoryCaptureQtyByCode] = useState({})
  const [inventoryCaptureSaving, setInventoryCaptureSaving] = useState(false)
  const [inventoryCaptureError, setInventoryCaptureError] = useState('')
  const [finishedInvoices, setFinishedInvoices] = useState([])
  const [finishedInvoicesError, setFinishedInvoicesError] = useState('')
  const [invoiceOrders, setInvoiceOrders] = useState([])
  const [invoiceOrdersLoading, setInvoiceOrdersLoading] = useState(false)
  const [salesInvoiceForm, setSalesInvoiceForm] = useState(emptySalesInvoiceForm)
  const [salesInvoiceSaving, setSalesInvoiceSaving] = useState(false)
  const [salesInvoiceError, setSalesInvoiceError] = useState('')
  const [salesInvoiceInfo, setSalesInvoiceInfo] = useState('')
  const [finishedScansLoading, setFinishedScansLoading] = useState(false)
  const [finishedScansError, setFinishedScansError] = useState('')
  const [finishedEntrySubmitting, setFinishedEntrySubmitting] = useState(false)
  const [finishedEntryError, setFinishedEntryError] = useState('')
  const [finishedEntryInfo, setFinishedEntryInfo] = useState('')
  const [finishedEntryOpen, setFinishedEntryOpen] = useState(false)
  const [finishedEntryOrders, setFinishedEntryOrders] = useState([])
  const [finishedEntryOrdersLoading, setFinishedEntryOrdersLoading] = useState(false)
  const [finishedEntryOrdersError, setFinishedEntryOrdersError] = useState('')
  const [finishedEntryOrderId, setFinishedEntryOrderId] = useState('')
  const [finishedEntryProductionScans, setFinishedEntryProductionScans] = useState([])
  const [finishedEntryExistingBoxes, setFinishedEntryExistingBoxes] = useState([])
  const [finishedEntryBoxScans, setFinishedEntryBoxScans] = useState([])
  const [finishedEntryScanCode, setFinishedEntryScanCode] = useState('')
  const [finishedEntryResponsible, setFinishedEntryResponsible] = useState('')
  const [finishedEntryPiecesPerBox, setFinishedEntryPiecesPerBox] = useState('')
  const allowedClientNormalized = useMemo(() => normalizeClientValue(allowedClient), [allowedClient])
  const fetchInvoiceOrders = useCallback(async () => {
    setInvoiceOrdersLoading(true)
    const { data, error: queryError } = await supabase
      .from('sales_orders')
      .select('id, identifier, customer_order_number, customer, delivery_date, items:sales_order_items(id, code, description, color, quantity, unit_value, ipi_percent, invoiced_quantity)')
      .order('created_at', { ascending: false })

    if (queryError) {
      setSalesInvoiceError(queryError.message)
      setInvoiceOrders([])
      setInvoiceOrdersLoading(false)
      return
    }

    setInvoiceOrders((data || []).map((order) => ({
      ...order,
      items: (order.items || []).filter((line) => (
        Number(line.quantity) > Number(line.invoiced_quantity || 0)
      )),
    })).filter((order) => (
      order.items.length > 0 && matchesAllowedClient(order.customer, allowedClientNormalized)
    )))
    setInvoiceOrdersLoading(false)
  }, [allowedClientNormalized])

  useEffect(() => {
    fetchItems()
    fetchStockMovements()
    fetchItemStructures()
    fetchFinishedProductScans()
    fetchFinishedInventoryCounts()
    fetchSalesInvoices()
    fetchInvoiceOrders()
  }, [fetchInvoiceOrders])

  useEffect(() => {
    const channel = supabase
      .channel('estoque-realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'items' },
        () => {
          fetchItems()
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'estoque_purchases' },
        () => {
          fetchStockMovements()
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'estoque_requisitions' },
        () => {
          fetchStockMovements()
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'estoque_returns' },
        () => {
          fetchStockMovements()
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'item_structures' },
        () => {
          fetchItemStructures()
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'finished_product_stock_entries' },
        () => {
          fetchFinishedProductScans()
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'finished_product_inventory_counts' },
        () => {
          fetchFinishedInventoryCounts()
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'sales_invoices' },
        () => {
          fetchSalesInvoices()
          fetchInvoiceOrders()
        }
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
  }, [fetchInvoiceOrders])

  function buildReturnAllocationPlan(op, itemCode, quantity, returnsBase = []) {
    const matchingRequisitions = [...(requisitions || [])]
      .filter((req) => normalize(req?.op) === op && normalize(req?.itemCode) === itemCode)
      .sort((a, b) => {
        const aDate = new Date(a?.createdAt || 0).getTime()
        const bDate = new Date(b?.createdAt || 0).getTime()
        return aDate - bDate
      })

    if (matchingRequisitions.length === 0) {
      return { ok: false, error: 'Nenhuma requisição encontrada para esta O.P e item.' }
    }

    const returnedByReqAlloc = {}
    ;(returnsBase || []).forEach((ret) => {
      ;(ret?.allocations || []).forEach((allocation) => {
        const reqId = normalize(allocation?.requisitionId)
        const purchaseId = normalize(allocation?.purchaseId)
        const returnedQty = Number(allocation?.returnedQty)
        if (!reqId || !purchaseId || !Number.isFinite(returnedQty) || returnedQty <= 0) return
        const key = `${reqId}::${purchaseId}`
        returnedByReqAlloc[key] = (returnedByReqAlloc[key] || 0) + returnedQty
      })
    })

    const returnableAllocations = []
    matchingRequisitions.forEach((req) => {
      ;(req?.allocations || []).forEach((allocation) => {
        const reqId = normalize(req?.id)
        const purchaseId = normalize(allocation?.purchaseId)
        const usedQty = Number(allocation?.usedQty)
        if (!reqId || !purchaseId || !Number.isFinite(usedQty) || usedQty <= 0) return
        const key = `${reqId}::${purchaseId}`
        const alreadyReturned = Number(returnedByReqAlloc[key] || 0)
        const availableToReturn = Math.max(0, usedQty - alreadyReturned)
        if (availableToReturn <= 0) return
        returnableAllocations.push({
          requisitionId: reqId,
          purchaseId,
          invoiceNumber: allocation?.invoiceNumber,
          availableToReturn,
        })
      })
    })

    const totalReturnable = returnableAllocations.reduce((sum, row) => sum + row.availableToReturn, 0)
    if (totalReturnable < quantity) {
      return {
        ok: false,
        error: `Quantidade retornada excede o consumido da O.P. Disponível para retorno: ${formatQty(totalReturnable)}.`
      }
    }

    let remainingReturn = quantity
    const allocationsApplied = []
    for (const row of returnableAllocations) {
      if (remainingReturn <= 0) break
      const appliedQty = Math.min(row.availableToReturn, remainingReturn)
      if (appliedQty <= 0) continue
      allocationsApplied.push({
        requisitionId: row.requisitionId,
        purchaseId: row.purchaseId,
        invoiceNumber: row.invoiceNumber,
        returnedQty: appliedQty,
      })
      remainingReturn -= appliedQty
    }

    return { ok: true, allocations: allocationsApplied }
  }

  async function fetchStockMovements() {
    try {
      const [purchasesRes, requisitionsRes, returnsRes] = await Promise.all([
        supabase.from('estoque_purchases').select('*').order('created_at', { ascending: false }),
        supabase.from('estoque_requisitions').select('*').order('created_at', { ascending: false }),
        supabase.from('estoque_returns').select('*').order('created_at', { ascending: false }),
      ])

      if (purchasesRes.error) throw purchasesRes.error
      if (requisitionsRes.error) throw requisitionsRes.error
      if (returnsRes.error) throw returnsRes.error

      setPurchases((purchasesRes.data || []).map(mapPurchaseFromDb))
      setRequisitions((requisitionsRes.data || []).map(mapRequisitionFromDb))
      setReturns((returnsRes.data || []).map(mapReturnFromDb))
    } catch (err) {
      setError(err?.message || 'Não foi possível carregar os lançamentos de estoque.')
    }
  }

  async function fetchItemStructures() {
    try {
      const { data, error: queryError } = await supabase
        .from('item_structures')
        .select('*')

      if (queryError) throw queryError
      setItemStructures(data || [])
    } catch (err) {
      setError(err?.message || 'Não foi possível carregar as estruturas dos itens.')
    }
  }

  async function fetchFinishedProductScans() {
    setFinishedScansLoading(true)
    setFinishedScansError('')

    try {
      const data = await fetchAllRows(() => supabase
        .from('finished_product_stock_entries')
        .select('*')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false }))

      setFinishedScans(data.map((row) => ({
        id: row.id,
        createdAt: row.created_at,
        orderId: normalize(row.order_id),
        opCode: normalize(row.op_code),
        machineId: normalize(row.machine_id),
        scannedBox: Number(row.scanned_box),
        qtyPieces: Number(row.qty_pieces),
        customer: normalize(row.client),
        product: normalize(row.description),
        finishedItemCode: normalize(row.item_code),
        color: normalize(row.color),
        responsible: normalize(row.responsible),
      })))
    } catch (err) {
      setFinishedScans([])
      setFinishedScansError(err?.message || 'Não foi possível carregar as entradas confirmadas de produtos acabados.')
    } finally {
      setFinishedScansLoading(false)
    }
  }

  async function fetchFinishedInventoryCounts() {
    try {
      const data = await fetchAllRows(() => supabase
        .from('finished_product_inventory_counts')
        .select('*')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false }))
      setFinishedInventoryCounts(data)
      setFinishedInventoryCountsError('')
    } catch (err) {
      setFinishedInventoryCountsError(err?.message || 'Não foi possível carregar os inventários de produtos acabados.')
    }
  }

  async function fetchFinishedEntryOrders() {
    setFinishedEntryOrdersLoading(true)
    setFinishedEntryOrdersError('')
    try {
      const { data, error: queryError } = await supabase
        .from('orders')
        .select('id, code, customer, product, machine_id, boxes, standard, created_at')
        .order('created_at', { ascending: false })
        .limit(1000)

      if (queryError) throw queryError
      setFinishedEntryOrders((data || []).filter((order) => (
        extractFinishedCodeFromOrderProduct(order?.product).startsWith('5')
      )))
    } catch (err) {
      setFinishedEntryOrdersError(err?.message || 'Não foi possível carregar as O.Ps de produtos acabados.')
    } finally {
      setFinishedEntryOrdersLoading(false)
    }
  }

  async function fetchFinishedEntryOrderDetails(order) {
    setFinishedEntryProductionScans([])
    setFinishedEntryExistingBoxes([])
    setFinishedEntryBoxScans([])
    if (!order?.id) return

    try {
      const [productionRes, entriesRes] = await Promise.all([
        supabase
          .from('production_scans')
          .select('scanned_box, qty_pieces')
          .eq('order_id', order.id),
        supabase
          .from('finished_product_stock_entries')
          .select('scanned_box')
          .eq('order_id', order.id),
      ])
      if (productionRes.error) throw productionRes.error
      if (entriesRes.error) throw entriesRes.error
      setFinishedEntryProductionScans(productionRes.data || [])
      setFinishedEntryExistingBoxes((entriesRes.data || []).map((row) => Number(row.scanned_box)))
    } catch (err) {
      setFinishedEntryOrdersError(err?.message || 'Não foi possível carregar os dados de conferência da O.P.')
    }
  }

  async function fetchSalesInvoices() {
    try {
      const data = await fetchAllRows(() => supabase
        .from('sales_invoices')
        .select('*')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false }))
      setFinishedInvoicesError('')
      setFinishedInvoices(data)
    } catch (queryError) {
      setFinishedInvoicesError(queryError?.message || 'Não foi possível carregar as notas faturadas.')
      setFinishedInvoices([])
    }
  }

  async function handleSalesInvoiceSubmit(event) {
    event.preventDefault()
    setSalesInvoiceError('')
    setSalesInvoiceInfo('')

    const invoiceNumber = normalize(salesInvoiceForm.invoiceNumber)
    const quantity = toPositiveNumber(salesInvoiceForm.quantity)
    const invoiceDate = normalize(salesInvoiceForm.invoiceDate)
    const selectedOrder = invoiceOrders.find((order) => order.identifier === salesInvoiceForm.identifier)
    const selectedLine = selectedOrder?.items.find((line) => line.id === salesInvoiceForm.salesOrderItemId)

    if (!selectedOrder || !selectedLine) {
      setSalesInvoiceError('Selecione o identificador e o item do pedido.')
      return
    }
    if (!invoiceNumber) {
      setSalesInvoiceError('Informe o número da Nota Fiscal.')
      return
    }
    if (!invoiceDate) {
      setSalesInvoiceError('Informe a Data da Nota.')
      return
    }
    if (!quantity) {
      setSalesInvoiceError('A quantidade faturada deve ser maior que zero.')
      return
    }

    const openBalance = Number(selectedLine.quantity) - Number(selectedLine.invoiced_quantity || 0)
    if (quantity > openBalance) {
      setSalesInvoiceError(`Quantidade maior que o saldo aberto do pedido (${formatQty(openBalance)}).`)
      return
    }

    const availableStock = Number(finishedStockByCode[getFinishedProductStockKey(selectedLine.code, invoiceSelectedOrder?.customer)] || 0)
    if (quantity > availableStock) {
      setSalesInvoiceError(`Estoque insuficiente. Disponível: ${formatQty(availableStock)}.`)
      return
    }

    setSalesInvoiceSaving(true)
    try {
      const { error: registerError } = await supabase.rpc('register_sales_invoice', {
        p_sales_order_item_id: selectedLine.id,
        p_invoice_number: invoiceNumber,
        p_quantity: quantity,
        p_invoice_date: invoiceDate,
      })

      if (registerError) throw registerError

      setSalesInvoiceForm({ ...emptySalesInvoiceForm, invoiceDate: nowBusinessDate() })
      await Promise.all([
        fetchSalesInvoices(),
        fetchInvoiceOrders(),
        fetchFinishedProductScans(),
      ])
      setSalesInvoiceInfo(`Nota Fiscal ${invoiceNumber} registrada; saldo do pedido e estoque atualizados.`)
    } catch (err) {
      setSalesInvoiceError(err?.message || 'Não foi possível registrar a Nota Fiscal.')
    } finally {
      setSalesInvoiceSaving(false)
    }
  }

  async function resolveRequisitionOpContext(opValue) {
    const op = normalize(opValue)
    if (!op) {
      setRequisitionOpContext({ loading: false, finishedItemCode: '', client: '', product: '' })
      return
    }

    setRequisitionOpContext((prev) => ({ ...prev, loading: true }))
    try {
      const { data, error: queryError } = await supabase
        .from('orders')
        .select('code, customer, product, created_at')
        .eq('code', op)
        .order('created_at', { ascending: false })
        .limit(1)

      if (queryError) throw queryError

      const order = Array.isArray(data) && data.length > 0 ? data[0] : null
      const finishedItemCode = extractFinishedCodeFromOrderProduct(order?.product)
      const client = normalize(order?.customer)
      const product = normalize(order?.product)

      setRequisitionOpContext({
        loading: false,
        finishedItemCode,
        client,
        product,
      })
    } catch {
      setRequisitionOpContext({ loading: false, finishedItemCode: '', client: '', product: '' })
    }
  }

  async function fetchItems() {
    setLoading(true)
    setError('')
    try {
      const { data, error: queryError } = await supabase
        .from('items')
        .select('*')
        .order('code', { ascending: true })

      if (queryError) throw queryError
      setItems(data || [])
    } catch (err) {
      setItems([])
      setError(err?.message || 'Não foi possível carregar os insumos.')
    } finally {
      setLoading(false)
    }
  }

  const itemByCode = useMemo(() => {
    const map = {}
    ;(items || []).forEach((item) => {
      if (!matchesAllowedClient(item?.cliente || item?.client, allowedClientNormalized)) return
      const code = normalize(item?.code)
      if (!code) return
      map[code] = item
    })
    return map
  }, [items, allowedClientNormalized])

  const allItemsByCode = useMemo(() => {
    const map = {}
    ;(items || []).forEach((item) => {
      const code = normalize(item?.code)
      if (!code) return
      map[code] = item
    })
    return map
  }, [items])

  const scopedItems = useMemo(() => {
    return (items || []).filter((item) => matchesAllowedClient(item?.cliente || item?.client, allowedClientNormalized))
  }, [items, allowedClientNormalized])

  const purchasableItems = useMemo(
    () => (scopedItems || []).filter((item) => !isFinishedProductCode(item?.code)),
    [scopedItems]
  )

  const inventoryClientOptions = useMemo(() => {
    const set = new Set()
    ;(scopedItems || []).forEach((item) => {
      const client = normalize(item?.cliente || item?.client)
      if (!client) return
      set.add(client)
    })
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'))
  }, [scopedItems])

  useEffect(() => {
    if (!inventoryClientFilter) return
    const selectedNormalized = normalizeClientValue(inventoryClientFilter)
    const stillExists = inventoryClientOptions.some(
      (client) => normalizeClientValue(client) === selectedNormalized
    )
    if (!stillExists) {
      setInventoryClientFilter('')
    }
  }, [inventoryClientFilter, inventoryClientOptions])

  useEffect(() => {
    if (!allowedClientNormalized) return
    if (inventoryClientFilter) setInventoryClientFilter('')
  }, [allowedClientNormalized, inventoryClientFilter])

  useEffect(() => {
    if (!allowedClientNormalized) return
    if (finishedInventoryClientFilter) setFinishedInventoryClientFilter('')
  }, [allowedClientNormalized, finishedInventoryClientFilter])

  const purchaseBalanceByCode = useMemo(() => {
    const acc = {}
    ;(purchases || []).forEach((row) => {
      const code = normalize(row?.itemCode)
      const balance = Number(row?.balance)
      if (!code || !Number.isFinite(balance) || balance <= 0) return
      acc[code] = (acc[code] || 0) + balance
    })
    return acc
  }, [purchases])

  const inventoryRows = useMemo(() => {
    const list = Array.isArray(scopedItems) ? scopedItems : []
    const selectedClientNormalized = allowedClientNormalized
      ? ''
      : normalizeClientValue(inventoryClientFilter)

    return list
      .filter((item) => {
        const code = String(item?.code || '').trim()
        if (!code) return false
        if (selectedClientNormalized) {
          const itemClient = item?.cliente || item?.client
          if (!matchesAllowedClient(itemClient, selectedClientNormalized)) return false
        }
        return !code.startsWith('5')
      })
      .map((item) => {
        const code = normalize(item?.code)
        const stockFromPurchase = purchaseBalanceByCode[code]
        const stockValue = Number.isFinite(stockFromPurchase)
          ? stockFromPurchase
          : (item.estoque ?? item.stock ?? item.estoque_atual ?? null)
        const minValue = item.estoque_minimo ?? item.minimo ?? item.min_stock ?? null
        const stockNum = Number(stockValue)
        const minNum = Number(minValue)
        const hasStock = Number.isFinite(stockNum)
        const hasMin = Number.isFinite(minNum)
        const status = hasStock && hasMin
          ? (stockNum <= minNum ? 'Baixo' : 'OK')
          : '-'

        return {
        id: item.id,
        itemCode: code,
        product: item.description,
        imageUrl: normalize(item?.image_url),
        client: item.cliente || item.client || '-',
        stock: hasStock ? stockNum : '-',
        min: hasMin ? minNum : '-',
        status,
        updatedAt: item.created_at ? fmtDateTime(item.created_at) : '-',
        }
      })
  }, [scopedItems, purchaseBalanceByCode, inventoryClientFilter, allowedClientNormalized])

  const purchaseRows = useMemo(
    () => [...(purchases || [])]
      .filter((row) => matchesAllowedClient(row?.client, allowedClientNormalized))
      .sort(sortByLatest)
      .slice(0, 30),
    [purchases, allowedClientNormalized]
  )
  const purchaseById = useMemo(
    () => new Map((purchases || []).map((row) => [normalize(row?.id), row])),
    [purchases]
  )

  const latestUnitValueByItemCode = useMemo(() => {
    const map = {}
    ;(purchases || [])
      .slice()
      .sort(sortByLatest)
      .forEach((row) => {
        const code = normalize(row?.itemCode)
        const unitValue = Number(row?.unitValue)
        if (!code || !Number.isFinite(unitValue) || unitValue <= 0) return
        if (!map[code]) map[code] = unitValue
      })
    return map
  }, [purchases])

  const requisitionRows = useMemo(
    () => [...(requisitions || [])]
      .filter((row) => matchesAllowedClient(row?.client, allowedClientNormalized))
      .sort(sortByLatest)
      .slice(0, 20),
    [requisitions, allowedClientNormalized]
  )

  const returnRows = useMemo(
    () => [...(returns || [])]
      .filter((row) => {
        if (!allowedClientNormalized) return true
        const itemCode = normalize(row?.itemCode)
        const sourceItem = (items || []).find((item) => normalize(item?.code) === itemCode)
        return matchesAllowedClient(sourceItem?.cliente || sourceItem?.client, allowedClientNormalized)
      })
      .sort(sortByLatest)
      .slice(0, 30),
    [returns, items, allowedClientNormalized]
  )

  const purchaseHistoryIds = useMemo(() => {
    const set = new Set()

    ;(requisitions || []).forEach((req) => {
      ;(req?.allocations || []).forEach((allocation) => {
        const purchaseId = normalize(allocation?.purchaseId)
        if (purchaseId) set.add(purchaseId)
      })
    })

    ;(returns || []).forEach((ret) => {
      ;(ret?.allocations || []).forEach((allocation) => {
        const purchaseId = normalize(allocation?.purchaseId)
        if (purchaseId) set.add(purchaseId)
      })
    })

    return set
  }, [requisitions, returns])

  const finishedInventoryClientOptions = useMemo(() => {
    const set = new Set()

    ;(items || []).forEach((item) => {
      if (!isFinishedProductCode(item?.code)) return
      const client = normalize(item?.cliente || item?.client)
      if (!client) return
      if (allowedClientNormalized && !matchesAllowedClient(client, allowedClientNormalized)) return
      set.add(client)
    })

    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'))
  }, [items, allowedClientNormalized])

  useEffect(() => {
    if (!finishedInventoryClientFilter) return
    const selectedNormalized = normalizeClientValue(finishedInventoryClientFilter)
    const stillExists = finishedInventoryClientOptions.some(
      (client) => normalizeClientValue(client) === selectedNormalized
    )
    if (!stillExists) setFinishedInventoryClientFilter('')
  }, [finishedInventoryClientFilter, finishedInventoryClientOptions])

  const finishedStockByCode = useMemo(() => {
    return calculateFinishedProductStock({
      entries: finishedScans,
      counts: finishedInventoryCounts,
      invoices: finishedInvoices,
    })
  }, [finishedScans, finishedInvoices, finishedInventoryCounts])

  const invoiceSelectedOrder = invoiceOrders.find((order) => order.identifier === salesInvoiceForm.identifier)
  const invoiceSelectedLine = invoiceSelectedOrder?.items.find((line) => line.id === salesInvoiceForm.salesOrderItemId)
  const visibleFinishedInvoices = useMemo(() => (
    (finishedInvoices || []).filter((invoice) => matchesAllowedClient(invoice?.customer, allowedClientNormalized))
  ), [finishedInvoices, allowedClientNormalized])

  const finishedInventoryRows = useMemo(() => {
    const selectedClientNormalized = allowedClientNormalized || normalizeClientValue(finishedInventoryClientFilter)
    const latestEntryByCode = new Map()
    ;(finishedScans || []).forEach((entry) => {
      const code = normalize(entry?.finishedItemCode)
      const key = getFinishedProductStockKey(code, entry?.customer)
      const current = latestEntryByCode.get(key)
      if (code && (!current || Date.parse(entry.createdAt) > Date.parse(current.createdAt))) {
        latestEntryByCode.set(key, entry)
      }
    })

    return (items || [])
      .filter((item) => {
        const code = normalize(item?.code)
        const client = normalize(item?.cliente || item?.client)
        return isFinishedProductCode(code)
          && (!selectedClientNormalized || matchesAllowedClient(client, selectedClientNormalized))
      })
      .map((item) => {
        const itemCode = normalize(item?.code)
        const client = normalize(item?.cliente || item?.client)
        const key = getFinishedProductStockKey(itemCode, client)
        const lastEntry = latestEntryByCode.get(key)
        return {
          key,
          itemCode,
          product: normalize(item?.description) || '-',
          color: normalize(item?.color) || '-',
          imageUrl: normalize(item?.image_url),
          client: client || '-',
          pieces: Number(finishedStockByCode[key] || 0),
          lastEntryAt: lastEntry?.createdAt || null,
          lastOp: lastEntry?.opCode || '-',
        }
      })
      .sort((left, right) => left.itemCode.localeCompare(right.itemCode, 'pt-BR'))
  }, [items, finishedScans, finishedStockByCode, allowedClientNormalized, finishedInventoryClientFilter])

  const inventoryCaptureProducts = useMemo(() => (
    (items || []).filter((item) => (
      isFinishedProductCode(item?.code)
      && matchesAllowedClient(item?.cliente || item?.client, normalizeClientValue(inventoryCaptureClient))
    )).sort((a, b) => normalize(a?.code).localeCompare(normalize(b?.code), 'pt-BR'))
  ), [items, inventoryCaptureClient])

  const finishedInventoryTotals = useMemo(() => {
    return finishedInventoryRows.reduce((acc, row) => {
      acc.pieces += Number(row?.pieces) || 0
      return acc
    }, { pieces: 0 })
  }, [finishedInventoryRows])

  function openFinishedEntryModal() {
    if (readOnly) return
    setFinishedEntryOpen(true)
    setFinishedEntryOrdersError('')
    setFinishedEntryError('')
    setFinishedEntryInfo('')
    setFinishedEntryOrderId('')
    setFinishedEntryBoxScans([])
    setFinishedEntryExistingBoxes([])
    setFinishedEntryProductionScans([])
    setFinishedEntryScanCode('')
    setFinishedEntryPiecesPerBox('')
    setFinishedEntryResponsible(
      normalize(authUser?.user_metadata?.full_name || authUser?.email)
    )
    fetchFinishedEntryOrders()
  }

  function closeFinishedEntryModal() {
    if (finishedEntrySubmitting) return
    setFinishedEntryOpen(false)
    setFinishedEntryError('')
  }

  async function handleFinishedEntryOrderChange(orderId) {
    setFinishedEntryOrderId(orderId)
    setFinishedEntryScanCode('')
    setFinishedEntryError('')
    setFinishedEntryOrdersError('')
    const order = finishedEntryOrders.find((row) => row.id === orderId)
    setFinishedEntryPiecesPerBox(String(parsePiecesPerBox(order?.standard) || ''))
    await fetchFinishedEntryOrderDetails(order)
  }

  function handleFinishedEntryScanSubmit(event) {
    event.preventDefault()
    setFinishedEntryError('')
    const order = finishedEntryOrders.find((row) => row.id === finishedEntryOrderId)
    if (!order) {
      setFinishedEntryError('Selecione a O.P antes de bipar as caixas.')
      return
    }

    const parsedScan = parseScannedBoxLabel(finishedEntryScanCode)
    if (!parsedScan) {
      setFinishedEntryError('Formato inválido. Use: OS 753 - 001.')
      return
    }
    if (normalize(parsedScan.opCode) !== normalize(order.code)) {
      setFinishedEntryError(`A caixa informada não pertence à O.P ${order.code}.`)
      return
    }

    const totalBoxes = Number(order.boxes)
    if (Number.isFinite(totalBoxes) && totalBoxes > 0
      && (parsedScan.boxNumber < 1 || parsedScan.boxNumber > totalBoxes)) {
      setFinishedEntryError(`Caixa fora do intervalo desta O.P. Máximo permitido: ${totalBoxes}.`)
      return
    }
    if (finishedEntryBoxScans.some((scan) => scan.boxNumber === parsedScan.boxNumber)
      || finishedEntryExistingBoxes.includes(parsedScan.boxNumber)) {
      setFinishedEntryError(`A caixa ${String(parsedScan.boxNumber).padStart(3, '0')} já foi conferida para o estoque.`)
      return
    }

    const qtyPieces = parsePiecesPerBox(finishedEntryPiecesPerBox)
    if (qtyPieces <= 0) {
      setFinishedEntryError('Informe a quantidade de peças por caixa para esta conferência.')
      return
    }

    setFinishedEntryBoxScans((current) => [
      ...current,
      { boxNumber: parsedScan.boxNumber, scanCode: parsedScan.normalizedCode, qtyPieces },
    ])
    setFinishedEntryScanCode('')
  }

  async function confirmFinishedProductEntry() {
    const order = finishedEntryOrders.find((row) => row.id === finishedEntryOrderId)
    const responsible = normalize(finishedEntryResponsible)
    if (!order) {
      setFinishedEntryError('Selecione a O.P que será conferida.')
      return
    }
    if (!responsible) {
      setFinishedEntryError('Informe o responsável pela conferência.')
      return
    }
    if (finishedEntryBoxScans.length === 0) {
      setFinishedEntryError('Bipe novamente ao menos uma caixa para confirmar a entrada.')
      return
    }

    const itemCode = extractFinishedCodeFromOrderProduct(order.product)
    if (!isFinishedProductCode(itemCode)) {
      setFinishedEntryError('Não foi possível identificar o código do produto acabado desta O.P.')
      return
    }
    const client = normalize(order.customer)
    if (!client) {
      setFinishedEntryError('A O.P selecionada não possui cliente cadastrado.')
      return
    }
    const sourceItem = allItemsByCode[itemCode]
    const totalPieces = finishedEntryBoxScans.reduce((sum, scan) => sum + scan.qtyPieces, 0)
    const payload = finishedEntryBoxScans.map((scan) => ({
      order_id: order.id,
      op_code: normalize(order.code),
      scanned_box: scan.boxNumber,
      item_code: itemCode,
      description: normalize(sourceItem?.description || order.product) || itemCode,
      color: normalize(sourceItem?.color) || null,
      client,
      machine_id: normalize(order.machine_id) || null,
      qty_pieces: scan.qtyPieces,
      responsible,
    }))

    setFinishedEntrySubmitting(true)
    setFinishedEntryError('')
    try {
      const { error: insertError } = await supabase
        .from('finished_product_stock_entries')
        .insert(payload)
      if (insertError) throw insertError

      await fetchFinishedProductScans()
      setFinishedEntryOpen(false)
      setFinishedEntryInfo(
        `Entrada confirmada: ${finishedEntryBoxScans.length} caixa(s), ${formatQty(totalPieces)} peça(s) da O.P ${order.code}.`
      )
    } catch (err) {
      setFinishedEntryError(err?.message || 'Não foi possível confirmar a entrada no estoque.')
    } finally {
      setFinishedEntrySubmitting(false)
    }
  }

  async function saveFinishedInventory() {
    setInventoryCaptureError('')
    const inventoryDate = normalize(inventoryCaptureDate)
    const client = normalize(inventoryCaptureClient)
    const responsible = normalize(inventoryCaptureResponsible)

    if (!inventoryDate || !client || !responsible) {
      setInventoryCaptureError('Informe a data, o cliente e o responsável pelo inventário.')
      return
    }
    if (inventoryCaptureProducts.length === 0) {
      setInventoryCaptureError('Não há produtos acabados cadastrados para este cliente.')
      return
    }

    const rows = []
    for (const item of inventoryCaptureProducts) {
      const itemCode = normalize(item.code)
      const rawQuantity = inventoryCaptureQtyByCode[itemCode]
      if (rawQuantity == null || normalize(rawQuantity) === '') {
        setInventoryCaptureError(`Informe a quantidade contada para o item ${itemCode}. Use 0 se não houver saldo.`)
        return
      }
      const quantity = Number(String(rawQuantity).replace(',', '.'))
      if (!Number.isFinite(quantity) || quantity < 0) {
        setInventoryCaptureError(`Quantidade inválida para o item ${itemCode}.`)
        return
      }
      rows.push({
        inventory_date: inventoryDate,
        client,
        responsible,
        item_code: itemCode,
        description: normalize(item.description || itemCode),
        color: normalize(item.color) || null,
        quantity,
      })
    }

    const inventoryId = makeId()
    const createdAt = new Date().toISOString()
    const rowsWithBatch = rows.map((row) => ({
      ...row,
      inventory_id: inventoryId,
      created_at: createdAt,
    }))

    setInventoryCaptureSaving(true)
    try {
      const { error: insertError } = await supabase
        .from('finished_product_inventory_counts')
        .insert(rowsWithBatch)
      if (insertError) throw insertError

      setInventoryCaptureQtyByCode({})
      setInventoryCaptureError('')
      setFinishedInventoryClientFilter(client)
      setFinishedTab('inventory')
      setFinishedEntryInfo(`Inventário de ${client} salvo. O saldo foi substituído pelas quantidades contadas.`)
      await fetchFinishedInventoryCounts()
    } catch (err) {
      setInventoryCaptureError(err?.message || 'Não foi possível salvar o inventário.')
    } finally {
      setInventoryCaptureSaving(false)
    }
  }

  const requisitionStructureRows = useMemo(() => {
    const finishedItemCode = normalize(requisitionOpContext.finishedItemCode)
    const opQty = toPositiveNumber(requisitionForm.opQuantity) || 0
    if (!finishedItemCode) return []

    return (itemStructures || [])
      .filter((row) => normalize(row?.finished_item_code) === finishedItemCode)
      .map((row) => {
        const inputCode = normalize(row?.input_item_code)
        const qtyPerPiece = Number(row?.quantity_per_piece)
        const source = itemByCode[inputCode]
        const sourceUnit = normalize(source?.unidade)
        const availableStock = Number(purchaseBalanceByCode[inputCode] || 0)
        const totalRaw = Number.isFinite(qtyPerPiece) ? qtyPerPiece * opQty : 0
        const totalRequired = isUnitUN(sourceUnit) ? Math.round(totalRaw) : totalRaw
        const manualRaw = requisitionManualByCode[inputCode]
        const manualParsed = toPositiveNumber(manualRaw)
        const manualQty = manualParsed
          ? (isUnitUN(sourceUnit) ? Math.round(manualParsed) : manualParsed)
          : null
        const requestedQty = manualQty || totalRequired

        return {
          itemCode: inputCode,
          description: source?.description || '-',
          unidade: source?.unidade || '-',
          availableStock,
          qtyPerPiece,
          totalRequired,
          requestedQty,
          manualRaw: manualRaw ?? '',
        }
      })
  }, [itemStructures, requisitionOpContext.finishedItemCode, requisitionForm.opQuantity, itemByCode, purchaseBalanceByCode, requisitionManualByCode])

  function handlePurchaseFieldChange(e) {
    const { name, value } = e.target

    setPurchaseForm((prev) => {
      const next = { ...prev, [name]: value }
      if (name === 'itemCode') {
        const code = normalize(value)
        const source = itemByCode[code]
        if (source) {
          next.product = normalize(source.description)
          next.client = normalize(source.cliente || source.client)
        }
      }
      return next
    })
  }

  function closeManualInventoryModal() {
    if (manualInventorySaving) return
    setManualInventoryModalOpen(false)
    setManualInventoryError('')
  }

  function handleManualInventoryQtyChange(itemCode, value) {
    const code = normalize(itemCode)
    if (!code) return
    setManualInventoryQtyByCode((prev) => ({ ...prev, [code]: value }))
  }

  async function handleManualInventorySubmit() {
    setManualInventoryError('')
    const date = normalize(manualInventoryDate) || nowIsoDate()

    const rowsToInsert = (purchasableItems || []).map((item) => {
      const code = normalize(item?.code)
      const unit = normalize(item?.unidade)
      const rawQty = manualInventoryQtyByCode[code]
      const parsed = toPositiveNumber(rawQty)
      if (!parsed) return null

      const quantity = isUnitUN(unit) ? Math.round(parsed) : parsed
      if (!Number.isFinite(quantity) || quantity <= 0) return null

      const itemUnitValue = Number(item?.unit_value)
      const latestUnitValue = Number(latestUnitValueByItemCode[code])
      const fallbackUnitValue = Number.isFinite(itemUnitValue) && itemUnitValue > 0
        ? itemUnitValue
        : (Number.isFinite(latestUnitValue) && latestUnitValue > 0 ? latestUnitValue : 1)

      return {
        id: makeId(),
        date,
        invoice_number: MANUAL_PURCHASE_INVOICE,
        item_code: code,
        product: normalize(item?.description || code),
        client: normalize(item?.cliente || item?.client),
        quantity,
        unit_value: fallbackUnitValue,
        balance: quantity,
      }
    }).filter(Boolean)

    if (rowsToInsert.length === 0) {
      setManualInventoryError('Informe pelo menos uma quantidade maior que zero para lançar o inventário manual.')
      return
    }

    setManualInventorySaving(true)
    try {
      const { data, error: insertError } = await supabase
        .from('estoque_purchases')
        .insert(rowsToInsert)
        .select('*')

      if (insertError) throw insertError

      const mapped = (data || []).map(mapPurchaseFromDb)
      setPurchases((prev) => [...mapped, ...(prev || [])])
      setManualInventoryModalOpen(false)
      setManualInventoryQtyByCode({})
      setManualInventoryError('')
    } catch (err) {
      setManualInventoryError(err?.message || 'Não foi possível salvar o inventário manual.')
    } finally {
      setManualInventorySaving(false)
    }
  }

  function resetPurchaseForm() {
    setPurchaseForm({ ...emptyPurchaseForm, date: nowIsoDate() })
    setPurchaseError('')
    setPurchaseEntryMode('nf')
    setEditingPurchaseId(null)
  }

  function openPurchaseForm(mode = 'nf') {
    setShowPurchaseForm(true)
    setPurchaseError('')
    setPurchaseEntryMode(mode)
    setEditingPurchaseId(null)
    setPurchaseForm({
      ...emptyPurchaseForm,
      date: nowIsoDate(),
      invoiceNumber: mode === 'manual' ? MANUAL_PURCHASE_INVOICE : '',
    })
  }

  function openPurchaseEditForm(row) {
    setEditingPurchaseId(row.id)
    setPurchaseEntryMode(row.invoiceNumber === MANUAL_PURCHASE_INVOICE ? 'manual' : 'nf')
    setPurchaseForm({
      date: normalize(row.date).slice(0, 10) || nowIsoDate(),
      invoiceNumber: normalize(row.invoiceNumber),
      itemCode: normalize(row.itemCode),
      product: normalize(row.product),
      client: normalize(row.client),
      quantity: String(row.quantity ?? ''),
      unitValue: String(row.unitValue ?? ''),
    })
    setPurchaseError('')
    setShowPurchaseForm(true)
  }

  async function handlePurchaseSubmit(e) {
    e.preventDefault()
    setPurchaseError('')

    const date = normalize(purchaseForm.date) || nowIsoDate()
    const invoiceNumber = purchaseEntryMode === 'manual'
      ? MANUAL_PURCHASE_INVOICE
      : normalize(purchaseForm.invoiceNumber)
    const itemCode = normalize(purchaseForm.itemCode)
    const product = normalize(purchaseForm.product)
    const client = normalize(purchaseForm.client)
    const quantity = toPositiveNumber(purchaseForm.quantity)
    const unitValue = toPositiveNumber(purchaseForm.unitValue)

    if (purchaseEntryMode !== 'manual' && !invoiceNumber) {
      setPurchaseError('Informe a Nota Fiscal.')
      return
    }
    if (!itemCode) {
      setPurchaseError('Informe o código do item.')
      return
    }
    if (isFinishedProductCode(itemCode)) {
      setPurchaseError('Produto acabado (código iniciado por 5) não pode ser lançado em compras.')
      return
    }
    if (!product) {
      setPurchaseError('Informe o produto.')
      return
    }
    if (!client) {
      setPurchaseError('Informe o cliente.')
      return
    }
    if (!quantity) {
      setPurchaseError('Quantidade deve ser maior que zero.')
      return
    }
    if (!unitValue) {
      setPurchaseError('Valor unitário deve ser maior que zero.')
      return
    }

    const payload = {
      date,
      invoice_number: invoiceNumber,
      item_code: itemCode,
      product,
      client,
      quantity,
      unit_value: unitValue,
    }

    setPurchaseSaving(true)
    try {
      if (editingPurchaseId) {
        const existingPurchase = (purchases || []).find((row) => row.id === editingPurchaseId)
        if (!existingPurchase) throw new Error('O lançamento selecionado não está mais disponível.')

        const hasHistory = purchaseHistoryIds.has(normalize(existingPurchase.id))
        if (hasHistory && itemCode !== normalize(existingPurchase.itemCode)) {
          setPurchaseError('Não é possível alterar o código do item após movimentações vinculadas a esta compra.')
          return
        }

        const purchaseQuantity = Number(existingPurchase.quantity)
        const purchaseBalance = Number(existingPurchase.balance)
        if (!Number.isFinite(purchaseQuantity) || !Number.isFinite(purchaseBalance)) {
          throw new Error('Não foi possível calcular o saldo atual deste lançamento.')
        }
        const usedQuantity = Math.max(0, purchaseQuantity - purchaseBalance)
        if (quantity < usedQuantity) {
          setPurchaseError(`A quantidade não pode ser menor que o já utilizado (${formatQty(usedQuantity)}).`)
          return
        }

        const { data, error: updateError } = await supabase
          .from('estoque_purchases')
          .update({ ...payload, balance: quantity - usedQuantity })
          .eq('id', editingPurchaseId)
          .select('*')
          .single()

        if (updateError) throw updateError

        setPurchases((prev) => (prev || []).map((row) => (
          row.id === editingPurchaseId ? mapPurchaseFromDb(data) : row
        )))
      } else {
        const { data, error: insertError } = await supabase
          .from('estoque_purchases')
          .insert({ ...payload, id: makeId(), balance: quantity })
          .select('*')
          .single()

        if (insertError) throw insertError

        setPurchases((prev) => [mapPurchaseFromDb(data), ...(prev || [])])
      }

      resetPurchaseForm()
      setShowPurchaseForm(false)
    } catch (err) {
      setPurchaseError(err?.message || 'Não foi possível salvar o lançamento no Supabase.')
    } finally {
      setPurchaseSaving(false)
    }
  }

  async function handlePurchaseDelete(row) {
    if (readOnly) return
    const hasHistory = purchaseHistoryIds.has(normalize(row?.id))
    const quantity = Number(row?.quantity)
    const balance = Number(row?.balance)
    const usedQty = quantity - balance
    if (!Number.isFinite(usedQty) || hasHistory || usedQty > 0) {
      setPurchaseError('Não é possível excluir uma compra que já possui movimentações vinculadas.')
      return
    }
    if (!window.confirm(`Excluir o lançamento da NF ${row.invoiceNumber || '-'} do item ${row.itemCode || '-'}?`)) return

    setPurchaseSaving(true)
    setPurchaseError('')
    try {
      const { data, error: deleteError } = await supabase
        .from('estoque_purchases')
        .delete()
        .eq('id', row.id)
        .select('id')
        .single()

      if (deleteError) throw deleteError
      if (!data) throw new Error('O lançamento não foi encontrado para exclusão.')
      setPurchases((prev) => (prev || []).filter((purchase) => purchase.id !== row.id))
      if (editingPurchaseId === row.id) {
        resetPurchaseForm()
        setShowPurchaseForm(false)
      }
    } catch (err) {
      setPurchaseError(err?.message || 'Não foi possível excluir o lançamento.')
    } finally {
      setPurchaseSaving(false)
    }
  }

  function handleRequisitionFieldChange(e) {
    const { name, value } = e.target
    setRequisitionForm((prev) => ({ ...prev, [name]: value }))

    if (name === 'op') {
      setRequisitionManualByCode({})
      resolveRequisitionOpContext(value)
    }
  }

  function handleManualRequisitionChange(itemCode, value) {
    const code = normalize(itemCode)
    if (!code) return
    setRequisitionManualByCode((prev) => ({ ...prev, [code]: value }))
  }

  function handleReturnFieldChange(e) {
    const { name, value } = e.target
    setReturnForm((prev) => {
      const next = { ...prev, [name]: value }
      if (name === 'itemCode') {
        const code = normalize(value)
        const source = itemByCode[code]
        if (source) {
          next.itemDescription = normalize(source.description)
        }
      }
      return next
    })
  }

  async function handleReturnSubmit(e) {
    e.preventDefault()
    setReturnError('')
    setReturnInfo('')

    const op = normalize(returnForm.op)
    const itemCode = normalize(returnForm.itemCode)
    const typedDescription = normalize(returnForm.itemDescription)
    const quantity = toPositiveNumber(returnForm.quantity)

    if (!op) {
      setReturnError('Informe a O.P do retorno.')
      return
    }
    if (!itemCode) {
      setReturnError('Informe o item do retorno.')
      return
    }
    if (isFinishedProductCode(itemCode)) {
      setReturnError('Produto acabado (código iniciado por 5) não pode ser lançado em retorno de material.')
      return
    }
    if (!quantity) {
      setReturnError('Quantidade retornada deve ser maior que zero.')
      return
    }

    const sourceItem = itemByCode[itemCode]

    const plan = buildReturnAllocationPlan(op, itemCode, quantity, returns)
    if (!plan?.ok) {
      setReturnError(plan?.error || 'Não foi possível calcular o retorno para as NFs originais.')
      return
    }

    const allocationsApplied = plan.allocations || []
    const purchaseBalanceAddMap = new Map()
    allocationsApplied.forEach((row) => {
      const pid = normalize(row?.purchaseId)
      const q = Number(row?.returnedQty)
      if (!pid || !Number.isFinite(q) || q <= 0) return
      purchaseBalanceAddMap.set(pid, (purchaseBalanceAddMap.get(pid) || 0) + q)
    })

    const product = normalize(
      typedDescription || sourceItem?.description || itemCode
    )

    try {
      const purchaseUpdates = Array.from(purchaseBalanceAddMap.entries()).map(([id, qtyToAdd]) => {
        const source = (purchases || []).find((purchase) => normalize(purchase?.id) === id)
        const currentBalance = Number(source?.balance)
        const nextBalance = Number.isFinite(currentBalance)
          ? currentBalance + Number(qtyToAdd || 0)
          : Number(qtyToAdd || 0)

        return supabase
          .from('estoque_purchases')
          .update({ balance: nextBalance })
          .eq('id', id)
      })

      const purchaseUpdateResults = await Promise.all(purchaseUpdates)
      const purchaseUpdateError = purchaseUpdateResults.find((result) => result.error)?.error
      if (purchaseUpdateError) throw purchaseUpdateError

      const returnPayload = {
        id: makeId(),
        op,
        item_code: itemCode,
        item_description: product,
        quantity,
        allocations: allocationsApplied,
      }

      const { data: returnData, error: returnInsertError } = await supabase
        .from('estoque_returns')
        .insert(returnPayload)
        .select('*')
        .single()

      if (returnInsertError) throw returnInsertError

      setReturns((prev) => [mapReturnFromDb(returnData), ...(prev || [])])
      setPurchases((prev) =>
        (prev || []).map((purchase) => {
          const currentId = normalize(purchase?.id)
          if (!purchaseBalanceAddMap.has(currentId)) return purchase
          const currentBalance = Number(purchase?.balance)
          const nextBalance = Number.isFinite(currentBalance)
            ? currentBalance + Number(purchaseBalanceAddMap.get(currentId) || 0)
            : Number(purchaseBalanceAddMap.get(currentId) || 0)
          return { ...purchase, balance: nextBalance }
        })
      )
      setReturnForm(emptyReturnForm)
      setReturnInfo(`Retorno lançado com sucesso na(s) NF(s) original(is): ${allocationsApplied.length}.`)
    } catch (err) {
      setReturnError(err?.message || 'Não foi possível salvar o retorno no Supabase.')
    }
  }

  async function handleRequisitionSubmit(e) {
    e.preventDefault()
    setRequisitionError('')
    setRequisitionInfo('')

    const op = normalize(requisitionForm.op)
    const finishedItemCode = normalize(requisitionOpContext.finishedItemCode)
    const client = normalize(requisitionOpContext.client)
    const opQuantity = toPositiveNumber(requisitionForm.opQuantity)

    if (!op) {
      setRequisitionError('Informe a O.P da requisição.')
      return
    }

    if (!opQuantity) {
      setRequisitionError('Quantidade da O.P deve ser maior que zero.')
      return
    }

    if (!finishedItemCode) {
      setRequisitionError('Não foi possível identificar o produto acabado desta O.P.')
      return
    }

    if (!client) {
      setRequisitionError('Informe o cliente da requisição.')
      return
    }

    if (requisitionStructureRows.length === 0) {
      setRequisitionError('Este produto acabado não possui estrutura cadastrada.')
      return
    }

    const plannedRows = requisitionStructureRows
      .filter((row) => Number(row.requestedQty) > 0)

    if (plannedRows.length === 0) {
      setRequisitionError('Nenhum insumo foi informado para requisição.')
      return
    }

    const workingBalanceByPurchase = new Map(
      (purchases || []).map((purchase) => [normalize(purchase?.id), Number(purchase?.balance) || 0])
    )

    const allocationMap = new Map()
    const requisitionInsertRows = []

    for (const structureRow of plannedRows) {
      const itemCode = normalize(structureRow.itemCode)
      const qtyRequested = Number(structureRow.requestedQty)

      const availableRows = [...(purchases || [])]
        .filter((row) => {
          const sameCode = normalize(row?.itemCode) === itemCode
          if (!sameCode) return false
          const rowId = normalize(row?.id)
          const balance = Number(workingBalanceByPurchase.get(rowId) || 0)
          return Number.isFinite(balance) && balance > 0
        })
        .sort(sortByFifoDate)

      const availableTotal = availableRows.reduce((sum, row) => {
        const rowId = normalize(row?.id)
        return sum + Number(workingBalanceByPurchase.get(rowId) || 0)
      }, 0)

      if (availableTotal < qtyRequested) {
        setRequisitionError(
          `Estoque insuficiente para ${itemCode}. Disponível: ${formatQty(availableTotal)}.`
        )
        return
      }

      let remaining = qtyRequested
      const allocations = []

      for (const row of availableRows) {
        if (remaining <= 0) break
        const rowId = normalize(row?.id)
        const currentBalance = Number(workingBalanceByPurchase.get(rowId) || 0)
        if (currentBalance <= 0) continue

        const usedQty = Math.min(currentBalance, remaining)
        const nextBalance = currentBalance - usedQty

        workingBalanceByPurchase.set(rowId, nextBalance)
        allocationMap.set(row.id, nextBalance)
        allocations.push({
          purchaseId: row.id,
          invoiceNumber: row.invoiceNumber,
          date: row.date,
          usedQty,
          balanceAfter: nextBalance,
          finishedItemCode,
          opQuantity,
          quantityPerPiece: Number(structureRow.qtyPerPiece || 0),
        })
        remaining -= usedQty
      }

      requisitionInsertRows.push({
        id: makeId(),
        item_code: itemCode,
        op,
        client,
        quantity: qtyRequested,
        allocations,
      })
    }

    try {
      const purchaseUpdates = Array.from(allocationMap.entries()).map(([id, balance]) =>
        supabase
          .from('estoque_purchases')
          .update({ balance })
          .eq('id', id)
      )

      const purchaseUpdateResults = await Promise.all(purchaseUpdates)
      const purchaseUpdateError = purchaseUpdateResults.find((result) => result.error)?.error
      if (purchaseUpdateError) throw purchaseUpdateError

      const { data: reqData, error: reqError } = await supabase
        .from('estoque_requisitions')
        .insert(requisitionInsertRows)
        .select('*')

      if (reqError) throw reqError

      setPurchases((prev) =>
        (prev || []).map((row) => {
          if (!allocationMap.has(row.id)) return row
          return { ...row, balance: allocationMap.get(row.id) }
        })
      )
      setRequisitions((prev) => [...(reqData || []).map(mapRequisitionFromDb), ...(prev || [])])
      setRequisitionForm(emptyRequisitionForm)
      setRequisitionManualByCode({})
      setRequisitionOpContext({ loading: false, finishedItemCode: '', client: '', product: '' })
      setRequisitionInfo(
        `Requisição concluída pela estrutura. ${requisitionInsertRows.length} insumo(s) processado(s).`
      )
    } catch (err) {
      setRequisitionError(err?.message || 'Não foi possível salvar a requisição no Supabase.')
    }
  }

  async function openUsageModal(purchaseRow) {
    if (!purchaseRow) return
    const requisitionById = new Map((requisitions || []).map((req) => [normalize(req?.id), req]))
    const itemByCodeAll = new Map((items || []).map((item) => [normalize(item?.code), item]))
    const rows = []
    ;(requisitions || []).forEach((req) => {
      const reqDate = req?.createdAt || null
      const reqOp = normalize(req?.op)
      const reqClient = normalize(req?.client)
      ;(req?.allocations || []).forEach((allocation) => {
        if (allocation?.purchaseId !== purchaseRow.id) return
        const finishedItemCode = normalize(allocation?.finishedItemCode)
        rows.push({
          id: `${req.id}-${allocation.purchaseId}-${allocation.invoiceNumber}-${allocation.usedQty}`,
          requisitionDate: reqDate,
          op: reqOp,
          client: reqClient,
          finishedItemCode,
          productDescription: '-',
          productColor: '-',
          qty: Number(allocation?.usedQty) || 0,
          movementType: 'utilizacao',
        })
      })
    })

    ;(returns || []).forEach((ret) => {
      const retDate = ret?.createdAt || null
      const retOp = normalize(ret?.op)
      ;(ret?.allocations || []).forEach((allocation) => {
        if (allocation?.purchaseId !== purchaseRow.id) return
        const linkedReq = requisitionById.get(normalize(allocation?.requisitionId))
        const linkedReqAllocation = (linkedReq?.allocations || []).find(
          (reqAllocation) => normalize(reqAllocation?.purchaseId) === normalize(allocation?.purchaseId)
        )
        const finishedItemCode = normalize(linkedReqAllocation?.finishedItemCode)
        rows.push({
          id: `${ret.id}-${allocation.purchaseId}-${allocation.invoiceNumber}-${allocation.returnedQty}`,
          requisitionDate: retDate,
          op: retOp,
          client: 'RETORNO',
          finishedItemCode,
          productDescription: '-',
          productColor: '-',
          qty: Number(allocation?.returnedQty) || 0,
          movementType: 'retorno',
        })
      })
    })

    const missingOpCodes = Array.from(new Set(
      rows
        .filter((row) => !normalize(row?.finishedItemCode) && normalize(row?.op))
        .map((row) => normalize(row?.op))
    ))

    const finishedCodeByOp = new Map()
    if (missingOpCodes.length > 0) {
      try {
        const { data, error: ordersError } = await supabase
          .from('orders')
          .select('code, product, created_at')
          .in('code', missingOpCodes)
          .order('created_at', { ascending: false })

        if (!ordersError) {
          ;(data || []).forEach((order) => {
            const opCode = normalize(order?.code)
            if (!opCode || finishedCodeByOp.has(opCode)) return
            const finishedCode = extractFinishedCodeFromOrderProduct(order?.product)
            if (finishedCode) finishedCodeByOp.set(opCode, finishedCode)
          })
        }
      } catch {
        // Mantem a importacao mesmo se a resolucao auxiliar de OP falhar.
      }
    }

    const rowsWithProduct = rows.map((row) => {
      const directCode = normalize(row?.finishedItemCode)
      const opCode = normalize(row?.op)
      const resolvedCode = directCode || finishedCodeByOp.get(opCode) || ''
      const finishedItem = itemByCodeAll.get(resolvedCode)

      return {
        ...row,
        finishedItemCode: resolvedCode,
        productDescription: normalize(finishedItem?.description) || '-',
        productColor: normalize(finishedItem?.color) || '-',
      }
    })

    rowsWithProduct.sort((a, b) => {
      const aDate = new Date(a?.requisitionDate || 0).getTime()
      const bDate = new Date(b?.requisitionDate || 0).getTime()
      return bDate - aDate
    })

    setUsageModal({ open: true, purchase: purchaseRow, rows: rowsWithProduct })
  }

  return (
    <div className="estoque-page">
      <div className="estoque-header">
        <div>
          <h2 className="estoque-title">
            {stockContext === 'inputs' ? 'Controle de Insumos' : 'Controle de Produtos Acabados'}
          </h2>
          <p className="estoque-sub">
            {stockContext === 'inputs'
              ? 'Inventário, requisição, retorno e compras por Nota Fiscal.'
              : 'Validação de bipagem e entrada de caixas em estoque para qualquer O.S.'}
          </p>
        </div>

        <div className="estoque-actions">
          {STOCK_CONTEXTS.map((context) => (
            <button
              key={context.id}
              type="button"
              className={`estoque-tabbtn ${stockContext === context.id ? 'active' : ''}`}
              onClick={() => setStockContext(context.id)}
            >
              {context.label}
            </button>
          ))}
        </div>
      </div>

      {stockContext === 'inputs' && (
        <div className="estoque-tabs">
          {TABS.map((item) => (
            <button
              key={item.id}
              className={`estoque-tabbtn ${tab === item.id ? 'active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}

      {stockContext === 'finished' && (
        <>
          <div className="estoque-tabs">
            <button
              className={`estoque-tabbtn ${finishedTab === 'inventory' ? 'active' : ''}`}
              onClick={() => setFinishedTab('inventory')}
            >
              Estoque
            </button>
            <button
              className={`estoque-tabbtn ${finishedTab === 'physical-inventory' ? 'active' : ''}`}
              onClick={() => {
                setFinishedTab('physical-inventory')
                setInventoryCaptureError('')
                setFinishedEntryInfo('')
              }}
            >
              Inventário
            </button>
            <button
              className={`estoque-tabbtn ${finishedTab === 'invoices' ? 'active' : ''}`}
              onClick={() => {
                setFinishedTab('invoices')
                setSalesInvoiceError('')
                void fetchInvoiceOrders()
              }}
            >
              Notas faturadas
            </button>
          </div>

          {finishedTab === 'inventory' && <>
          <div className="estoque-card">
            <div className="estoque-card-head">
              <div>
                <h3>Entrada por bipagem com dupla checagem</h3>
                <p className="estoque-sub">A entrada exige uma nova conferência das caixas e não altera as bipagens nem os dados da produção.</p>
              </div>
            </div>

            {!readOnly ? (
              <button className="btn primary" type="button" onClick={openFinishedEntryModal}>
                Iniciar conferência de entrada
              </button>
            ) : (
              <div className="estoque-alert">Visualização habilitada. A bipagem de entrada está bloqueada para este perfil.</div>
            )}

            {finishedEntryInfo ? <div className="estoque-alert">{finishedEntryInfo}</div> : null}
          </div>

          <div className="estoque-card">
            <div className="estoque-card-head">
              <div>
                <h3>Estoque de produtos acabados</h3>
                <p className="estoque-sub">{formatQty(finishedInventoryTotals.pieces)} peças disponíveis. O saldo considera inventário físico, entradas conferidas e faturamentos; bipagens produtivas não alteram este estoque.</p>
              </div>

              <div className="estoque-inventory-controls">
                {!allowedClientNormalized && (
                  <select
                    className="estoque-filter-select"
                    value={finishedInventoryClientFilter}
                    onChange={(e) => setFinishedInventoryClientFilter(e.target.value)}
                    aria-label="Filtrar produtos acabados por cliente"
                    disabled={finishedInventoryClientOptions.length === 0}
                  >
                    <option value="">Todos os clientes</option>
                    {finishedInventoryClientOptions.map((client) => (
                      <option key={client} value={client}>{client}</option>
                    ))}
                  </select>
                )}
              </div>
            </div>

            {finishedScansError ? <div className="estoque-alert">{finishedScansError}</div> : null}
            {finishedInventoryCountsError ? <div className="estoque-alert">{finishedInventoryCountsError}</div> : null}
            {finishedInvoicesError ? <div className="estoque-alert">Não foi possível carregar as baixas de notas fiscais: {finishedInvoicesError}</div> : null}

            <div className="estoque-table-wrap">
              <table className="estoque-table">
                <thead>
                  <tr>
                    <th>Cod Item</th>
                    <th>Produto</th>
                    <th>Cor</th>
                    <th>Cliente</th>
                    <th>Saldo (peças)</th>
                    <th>Última entrada</th>
                    <th>Última O.S</th>
                  </tr>
                </thead>
                <tbody>
                  {finishedInventoryRows.length === 0 && (
                    <tr>
                      <td colSpan="7" className="estoque-empty">
                        {finishedScansLoading ? 'Carregando produtos acabados…' : 'Nenhuma caixa de produto acabado foi registrada ainda.'}
                      </td>
                    </tr>
                  )}

                  {finishedInventoryRows.map((row) => (
                    <tr key={row.key}>
                      <td>{row.itemCode || '-'}</td>
                      <td>
                        <ProductCellWithHoverImage
                          itemCode={row.itemCode}
                          product={row.product}
                          imageUrl={row.imageUrl}
                          enablePreview={enableProductImagePreview}
                        />
                      </td>
                      <td>{row.color || '-'}</td>
                      <td>{row.client || '-'}</td>
                      <td>{formatQty(row.pieces)}</td>
                      <td>{row.lastEntryAt ? fmtDateTime(row.lastEntryAt) : '-'}</td>
                      <td>{row.lastOp || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          </>}

          {finishedTab === 'physical-inventory' && (
            <div className="estoque-card">
              <div className="estoque-card-head">
                <div>
                  <h3>Inventário físico de produtos acabados</h3>
                  <p className="estoque-sub">Ao salvar, as quantidades contadas substituem o saldo anterior para cada item informado. Novas entradas conferidas e faturamentos posteriores continuam sendo aplicados.</p>
                </div>
              </div>

              {!readOnly ? (
                <>
                  <div className="estoque-form">
                    <div className="estoque-form-grid">
                      <label>
                        Data
                        <input
                          type="date"
                          value={inventoryCaptureDate}
                          onChange={(event) => setInventoryCaptureDate(event.target.value)}
                        />
                      </label>
                      <label>
                        Cliente
                        <select
                          value={inventoryCaptureClient}
                          onChange={(event) => {
                            setInventoryCaptureClient(event.target.value)
                            setInventoryCaptureQtyByCode({})
                          }}
                        >
                          <option value="">Selecione o cliente</option>
                          {finishedInventoryClientOptions.map((client) => (
                            <option key={client} value={client}>{client}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Responsável
                        <input
                          value={inventoryCaptureResponsible}
                          onChange={(event) => setInventoryCaptureResponsible(event.target.value)}
                          placeholder="Nome do responsável"
                        />
                      </label>
                    </div>
                  </div>

                  {inventoryCaptureError && <div className="estoque-alert">{inventoryCaptureError}</div>}
                  {inventoryCaptureClient && (
                    <>
                      <div className="estoque-table-wrap">
                        <table className="estoque-table">
                          <thead>
                            <tr>
                              <th>Código do item</th>
                              <th>Descrição</th>
                              <th>Cor</th>
                              <th>Quantidade contada (peças)</th>
                            </tr>
                          </thead>
                          <tbody>
                            {inventoryCaptureProducts.length === 0 && (
                              <tr><td colSpan="4" className="estoque-empty">Nenhum produto acabado cadastrado para este cliente.</td></tr>
                            )}
                            {inventoryCaptureProducts.map((item) => {
                              const code = normalize(item.code)
                              return (
                                <tr key={item.id || code}>
                                  <td>{code}</td>
                                  <td>{item.description || '-'}</td>
                                  <td>{item.color || '-'}</td>
                                  <td>
                                    <input
                                      type="number"
                                      min="0"
                                      step="1"
                                      value={inventoryCaptureQtyByCode[code] ?? ''}
                                      onChange={(event) => setInventoryCaptureQtyByCode((current) => ({
                                        ...current,
                                        [code]: event.target.value,
                                      }))}
                                      placeholder="Informe a contagem"
                                      aria-label={`Quantidade contada para ${code}`}
                                      style={{ width: 180 }}
                                    />
                                  </td>
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      </div>
                      <div className="estoque-form-actions" style={{ marginTop: 12 }}>
                        <button
                          className="btn primary"
                          type="button"
                          onClick={saveFinishedInventory}
                          disabled={inventoryCaptureSaving || inventoryCaptureProducts.length === 0}
                        >
                          {inventoryCaptureSaving ? 'Salvando inventário…' : 'Salvar inventário físico'}
                        </button>
                      </div>
                    </>
                  )}
                </>
              ) : (
                <div className="estoque-alert">Visualização habilitada. O lançamento de inventário está bloqueado para este perfil.</div>
              )}
            </div>
          )}

          {finishedTab === 'invoices' && (
            <>
              <div className="estoque-card">
                <div className="estoque-card-head">
                  <div>
                    <h3>Registrar nota faturada</h3>
                    <p className="estoque-sub">Informe o pedido, o item faturado, a NF e a quantidade para baixar do pedido e do estoque acabado.</p>
                  </div>
                </div>

                {!readOnly ? (
                  <form className="estoque-form" onSubmit={handleSalesInvoiceSubmit}>
                    <div className="estoque-form-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
                      <label>
                        Identificador do pedido
                        <select
                          required
                          value={salesInvoiceForm.identifier}
                          onChange={(event) => setSalesInvoiceForm({
                            ...emptySalesInvoiceForm,
                            identifier: event.target.value,
                          })}
                          disabled={invoiceOrdersLoading || salesInvoiceSaving}
                        >
                          <option value="">Selecione o identificador</option>
                          {invoiceOrders.map((order) => (
                            <option key={order.id} value={order.identifier}>
                              {order.identifier} - {order.customer_order_number} - {order.customer}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label>
                        Item do pedido
                        <select
                          required
                          value={salesInvoiceForm.salesOrderItemId}
                          onChange={(event) => setSalesInvoiceForm((current) => ({ ...current, salesOrderItemId: event.target.value }))}
                          disabled={!invoiceSelectedOrder || salesInvoiceSaving}
                        >
                          <option value="">Selecione o item</option>
                          {(invoiceSelectedOrder?.items || []).map((line) => {
                            const openBalance = Number(line.quantity) - Number(line.invoiced_quantity || 0)
                            const availableStock = Number(finishedStockByCode[getFinishedProductStockKey(line.code, invoiceSelectedOrder?.customer)] || 0)
                            return (
                              <option key={line.id} value={line.id}>
                                {line.code} - {line.description} • Pedido: {formatQty(openBalance)} • Estoque: {formatQty(availableStock)}
                              </option>
                            )
                          })}
                        </select>
                      </label>

                      <label>
                        Número da Nota Fiscal
                        <input
                          required
                          value={salesInvoiceForm.invoiceNumber}
                          onChange={(event) => setSalesInvoiceForm((current) => ({ ...current, invoiceNumber: event.target.value }))}
                          disabled={salesInvoiceSaving}
                        />
                      </label>

                      <label>
                        Data da Nota
                        <input
                          required
                          type="date"
                          value={salesInvoiceForm.invoiceDate}
                          onChange={(event) => setSalesInvoiceForm((current) => ({ ...current, invoiceDate: event.target.value }))}
                          disabled={salesInvoiceSaving}
                        />
                      </label>

                      <label>
                        Quantidade faturada
                        <input
                          required
                          type="number"
                          min="0.001"
                          step="0.001"
                          max={invoiceSelectedLine ? Math.min(
                            Number(invoiceSelectedLine.quantity) - Number(invoiceSelectedLine.invoiced_quantity || 0),
                            Number(finishedStockByCode[getFinishedProductStockKey(invoiceSelectedLine.code, invoiceSelectedOrder?.customer)] || 0)
                          ) : undefined}
                          value={salesInvoiceForm.quantity}
                          onChange={(event) => setSalesInvoiceForm((current) => ({ ...current, quantity: event.target.value }))}
                          disabled={!invoiceSelectedLine || salesInvoiceSaving}
                        />
                      </label>
                    </div>

                    {invoiceSelectedLine && (
                      <p className="estoque-sub">
                        Saldo do pedido: {formatQty(Number(invoiceSelectedLine.quantity) - Number(invoiceSelectedLine.invoiced_quantity || 0))}
                        {' • '}
                        Estoque disponível: {formatQty(finishedStockByCode[getFinishedProductStockKey(invoiceSelectedLine.code, invoiceSelectedOrder?.customer)] || 0)}
                      </p>
                    )}
                    {salesInvoiceError && <div className="estoque-alert">{salesInvoiceError}</div>}
                    {salesInvoiceInfo && <div className="estoque-alert">{salesInvoiceInfo}</div>}

                    <div className="estoque-form-actions">
                      <button className="btn primary" type="submit" disabled={salesInvoiceSaving || invoiceOrdersLoading || !invoiceOrders.length}>
                        {salesInvoiceSaving ? 'Salvando…' : 'Registrar faturamento'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="estoque-alert">Visualização habilitada. O registro de notas fiscais está bloqueado para este perfil.</div>
                )}
                {invoiceOrdersLoading && <p className="estoque-sub">Carregando pedidos com saldo...</p>}
                {!invoiceOrdersLoading && invoiceOrders.length === 0 && <p className="estoque-sub">Nenhum pedido com saldo em aberto disponível para faturamento.</p>}
              </div>

              <div className="estoque-card">
                <div className="estoque-card-head">
                  <div>
                    <h3>Notas faturadas</h3>
                    <p className="estoque-sub">Histórico das baixas registradas no pedido e no estoque de produtos acabados.</p>
                  </div>
                </div>
                {finishedInvoicesError && <div className="estoque-alert">{finishedInvoicesError}</div>}
                <div className="estoque-table-wrap">
                  <table className="estoque-table">
                    <thead>
                      <tr>
                        <th>Data da NF</th><th>Identificador</th><th>Nota Fiscal</th><th>Cod Item</th><th>Produto</th><th>Cor</th><th>Cliente</th><th>Quantidade</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleFinishedInvoices.length === 0 ? (
                        <tr><td colSpan="8" className="estoque-empty">Nenhuma nota faturada registrada.</td></tr>
                      ) : visibleFinishedInvoices.map((invoice) => (
                        <tr key={invoice.id}>
                          <td>{formatIsoDate(invoice.invoice_date)}</td>
                          <td>{invoice.sales_order_identifier}</td>
                          <td>{invoice.invoice_number}</td>
                          <td>{invoice.item_code}</td>
                          <td>{invoice.item_description}</td>
                          <td>{invoice.color || '-'}</td>
                          <td>{invoice.customer}</td>
                          <td>{formatQty(invoice.quantity)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      )}

      {stockContext === 'inputs' && tab === 'inventario' && (
        <div className="estoque-card">
          <div className="estoque-card-head">
            <h3>Inventário</h3>
            <div className="estoque-inventory-controls">
              {!allowedClientNormalized && (
                <select
                  className="estoque-filter-select"
                  value={inventoryClientFilter}
                  onChange={(e) => setInventoryClientFilter(e.target.value)}
                  aria-label="Filtrar inventário por cliente"
                  disabled={inventoryClientOptions.length === 0}
                >
                  <option value="">Todos os clientes</option>
                  {inventoryClientOptions.map((client) => (
                    <option key={client} value={client}>{client}</option>
                  ))}
                </select>
              )}
            </div>
          </div>
          {error && <div className="estoque-alert">{error}</div>}
          <div className="estoque-table-wrap">
            <table className="estoque-table">
              <thead>
                <tr>
                  <th>Cod Item</th>
                  <th>Produto</th>
                  <th>Cliente</th>
                  <th>Estoque</th>
                  <th>Mínimo</th>
                  <th>Situação</th>
                  <th>Última atualização</th>
                </tr>
              </thead>
              <tbody>
                {inventoryRows.length === 0 && (
                  <tr>
                    <td colSpan="7" className="estoque-empty">
                      {loading ? 'Carregando insumos…' : 'Nenhum insumo encontrado no cadastro de itens.'}
                    </td>
                  </tr>
                )}
                {inventoryRows.map((row) => (
                  <tr key={row.id || row.itemCode}>
                    <td>{row.itemCode || '-'}</td>
                    <td>
                      <ProductCellWithHoverImage
                        itemCode={row.itemCode}
                        product={row.product}
                        imageUrl={row.imageUrl}
                        enablePreview={enableProductImagePreview}
                      />
                    </td>
                    <td>{row.client || '-'}</td>
                    <td>{row.stock ?? '-'}</td>
                    <td>{row.min ?? '-'}</td>
                    <td>{row.status || '-'}</td>
                    <td>{row.updatedAt || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {stockContext === 'inputs' && tab === 'requisicao' && (
        <div className="estoque-card">
          <div className="estoque-card-head">
            <h3>Requisição</h3>
          </div>

          {!readOnly && (
            <form className="estoque-form" onSubmit={handleRequisitionSubmit}>
              <div className="estoque-form-grid">
                <label>
                  O.P
                  <input
                    name="op"
                    value={requisitionForm.op}
                    onChange={handleRequisitionFieldChange}
                    placeholder="Ex.: OP-24010"
                  />
                </label>

                <label>
                  Quantidade da O.P
                  <input
                    name="opQuantity"
                    type="number"
                    min="0.001"
                    step="0.001"
                    value={requisitionForm.opQuantity}
                    onChange={handleRequisitionFieldChange}
                    placeholder="Ex.: 5000"
                  />
                </label>
              </div>

              {requisitionForm.op && (
                <div className="estoque-alert" style={{ marginBottom: 0 }}>
                  {requisitionOpContext.loading
                    ? 'Buscando dados da O.P…'
                    : (requisitionOpContext.finishedItemCode
                      ? `Produto: ${requisitionOpContext.product || requisitionOpContext.finishedItemCode} • Cliente: ${requisitionOpContext.client || '-'}`
                      : 'O.P não encontrada ou sem produto válido para estrutura.')}
                </div>
              )}

              <div className="estoque-table-wrap">
                <table className="estoque-table">
                  <thead>
                    <tr>
                      <th>Cod</th>
                      <th>Descrição</th>
                      <th>Unidade</th>
                      <th>Estoque</th>
                      <th>Quantidade</th>
                      <th>Total</th>
                      <th>Requisição</th>
                    </tr>
                  </thead>
                  <tbody>
                    {requisitionStructureRows.length === 0 && (
                      <tr>
                        <td colSpan="7" className="estoque-empty">
                          Informe a O.P para carregar a estrutura automaticamente.
                        </td>
                      </tr>
                    )}

                    {requisitionStructureRows.map((row) => (
                      <tr key={row.itemCode}>
                        <td>{row.itemCode || '-'}</td>
                        <td>{row.description || '-'}</td>
                        <td>{row.unidade || '-'}</td>
                        <td>{formatQtyByUnit(row.availableStock, row.unidade)}</td>
                        <td>{formatQtyPerPiece(row.qtyPerPiece)}</td>
                        <td>{formatQtyByUnit(row.totalRequired, row.unidade)}</td>
                        <td>
                          <input
                            type="number"
                            min={isUnitUN(row.unidade) ? '1' : '0.001'}
                            step={isUnitUN(row.unidade) ? '1' : '0.001'}
                            value={row.manualRaw}
                            onChange={(e) => handleManualRequisitionChange(row.itemCode, e.target.value)}
                            placeholder={formatQtyByUnit(row.totalRequired, row.unidade)}
                            style={{ width: 120 }}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="estoque-form-actions">
                <button className="btn primary" type="submit">Requisitar</button>
              </div>
            </form>
          )}

          {readOnly && (
            <div className="estoque-alert">Visualização habilitada. Lançamentos de requisição estão bloqueados para este perfil.</div>
          )}

          {requisitionError && <div className="estoque-alert">{requisitionError}</div>}
          {requisitionInfo && <div className="estoque-alert">{requisitionInfo}</div>}

          <div className="estoque-table-wrap">
            <table className="estoque-table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>O.P</th>
                  <th>Cod Item</th>
                  <th>Quantidade</th>
                  <th>Notas consumidas</th>
                </tr>
              </thead>
              <tbody>
                {requisitionRows.length === 0 && (
                  <tr>
                    <td colSpan="5" className="estoque-empty">
                      Nenhuma requisição registrada.
                    </td>
                  </tr>
                )}

                {requisitionRows.map((row) => {
                  const sourceItem = itemByCode[normalize(row.itemCode)]
                  const sourceUnit = sourceItem?.unidade || ''
                  const notesText = (row.allocations || [])
                    .map((a) => {
                      const invoiceNumber = purchaseById.get(normalize(a.purchaseId))?.invoiceNumber || a.invoiceNumber
                      return `${invoiceNumber}: ${formatQtyByUnit(a.usedQty, sourceUnit)}`
                    })
                    .join(' • ')

                  return (
                    <tr key={row.id}>
                      <td>{fmtDateTime(row.createdAt) || '-'}</td>
                      <td>{row.op || '-'}</td>
                      <td>{row.itemCode || '-'}</td>
                      <td>{formatQtyByUnit(row.quantity, sourceUnit)}</td>
                      <td>{notesText || '-'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {stockContext === 'inputs' && tab === 'retorno' && (
        <div className="estoque-card">
          <div className="estoque-card-head">
            <h3>Retorno</h3>
          </div>

          {!readOnly && (
            <form className="estoque-form" onSubmit={handleReturnSubmit}>
              <div className="estoque-form-grid">
                <label>
                  O.P
                  <input
                    name="op"
                    value={returnForm.op}
                    onChange={handleReturnFieldChange}
                    placeholder="Ex.: OP-24010"
                  />
                </label>

                <label>
                  Item
                  <input
                    name="itemCode"
                    value={returnForm.itemCode}
                    onChange={handleReturnFieldChange}
                    list="retorno-codes"
                    placeholder="Ex.: 40123"
                  />
                  <datalist id="retorno-codes">
                    {purchasableItems.map((item) => {
                      const code = normalize(item?.code)
                      if (!code) return null
                      return <option key={code} value={code} />
                    })}
                  </datalist>
                </label>

                <label>
                  Descrição Item
                  <input
                    name="itemDescription"
                    value={returnForm.itemDescription}
                    onChange={handleReturnFieldChange}
                    placeholder="Descrição do item"
                  />
                </label>

                <label>
                  Quantidade retornada
                  <input
                    name="quantity"
                    type="number"
                    min="0.001"
                    step="0.001"
                    value={returnForm.quantity}
                    onChange={handleReturnFieldChange}
                    placeholder="Ex.: 3.5"
                  />
                </label>
              </div>

              <div className="estoque-form-actions">
                <button className="btn primary" type="submit">Lançar retorno</button>
              </div>
            </form>
          )}

          {readOnly && (
            <div className="estoque-alert">Visualização habilitada. Lançamentos de retorno estão bloqueados para este perfil.</div>
          )}

          {returnError && <div className="estoque-alert">{returnError}</div>}
          {returnInfo && <div className="estoque-alert">{returnInfo}</div>}

          <div className="estoque-table-wrap">
            <table className="estoque-table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>O.P</th>
                  <th>Item</th>
                  <th>Descrição Item</th>
                  <th>Quantidade retornada</th>
                </tr>
              </thead>
              <tbody>
                {returnRows.length === 0 && (
                  <tr>
                    <td colSpan="5" className="estoque-empty">Nenhum retorno registrado.</td>
                  </tr>
                )}
                {returnRows.map((row) => (
                  <tr key={row.id}>
                    <td>{row.createdAt ? fmtDateTime(row.createdAt) : '-'}</td>
                    <td>{row.op || '-'}</td>
                    <td>{row.itemCode || '-'}</td>
                    <td>{row.itemDescription || '-'}</td>
                    <td>{formatQty(row.quantity)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {stockContext === 'inputs' && tab === 'compras' && (
        <div className="estoque-card">
          <div className="estoque-card-head">
            <h3>Compras</h3>
            {!readOnly && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  className="btn primary"
                  onClick={() => {
                    if (showPurchaseForm && purchaseEntryMode === 'nf') {
                      setShowPurchaseForm(false)
                      resetPurchaseForm()
                      setPurchaseError('')
                      return
                    }
                    openPurchaseForm('nf')
                  }}
                  type="button"
                >
                  {showPurchaseForm && purchaseEntryMode === 'nf' ? 'Fechar entrada' : 'Nova entrada (NF)'}
                </button>
              </div>
            )}
          </div>

          {!readOnly && showPurchaseForm && (
            <form className="estoque-form" onSubmit={handlePurchaseSubmit}>
              <div className="estoque-form-grid">
                <label>
                  Data
                  <input
                    name="date"
                    type="date"
                    value={purchaseForm.date}
                    onChange={handlePurchaseFieldChange}
                  />
                </label>

                <label>
                  Nota Fiscal
                  <input
                    name="invoiceNumber"
                    value={purchaseForm.invoiceNumber}
                    onChange={handlePurchaseFieldChange}
                    placeholder={purchaseEntryMode === 'manual' ? MANUAL_PURCHASE_INVOICE : 'Ex.: 000123'}
                    readOnly={purchaseEntryMode === 'manual'}
                  />
                </label>

                <label>
                  Cod Item
                  <input
                    name="itemCode"
                    value={purchaseForm.itemCode}
                    onChange={handlePurchaseFieldChange}
                    placeholder="Ex.: 40123"
                    list="compras-codes"
                    readOnly={Boolean(
                      editingPurchaseId && purchaseHistoryIds.has(normalize(editingPurchaseId))
                    )}
                  />
                  <datalist id="compras-codes">
                    {purchasableItems.map((item) => {
                      const code = normalize(item?.code)
                      if (!code) return null
                      return <option key={code} value={code} />
                    })}
                  </datalist>
                </label>

                <label>
                  Produto
                  <input
                    name="product"
                    value={purchaseForm.product}
                    onChange={handlePurchaseFieldChange}
                    placeholder="Descrição do item"
                  />
                </label>

                <label>
                  Cliente
                  <input
                    name="client"
                    value={purchaseForm.client}
                    onChange={handlePurchaseFieldChange}
                    placeholder="Cliente"
                  />
                </label>

                <label>
                  Quantidade
                  <input
                    name="quantity"
                    type="number"
                    min="0.001"
                    step="0.001"
                    value={purchaseForm.quantity}
                    onChange={handlePurchaseFieldChange}
                    placeholder="Ex.: 15"
                  />
                </label>

                <label>
                  Valor unitário
                  <input
                    name="unitValue"
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={purchaseForm.unitValue}
                    onChange={handlePurchaseFieldChange}
                    placeholder="Ex.: 9.80"
                  />
                </label>
              </div>

              {editingPurchaseId && purchaseHistoryIds.has(normalize(editingPurchaseId)) && (
                <div className="estoque-alert">
                  Esta compra possui movimentações vinculadas. O código do item não pode ser alterado, e a quantidade não pode ficar abaixo do já utilizado.
                </div>
              )}

              <div className="estoque-form-actions" style={{ gap: 8 }}>
                <button
                  className="btn ghost"
                  type="button"
                  disabled={purchaseSaving}
                  onClick={() => {
                    resetPurchaseForm()
                    setShowPurchaseForm(false)
                  }}
                >
                  Cancelar
                </button>
                <button className="btn primary" type="submit" disabled={purchaseSaving}>
                  {purchaseSaving ? 'Salvando…' : (editingPurchaseId ? 'Salvar alterações' : 'Dar entrada')}
                </button>
              </div>
            </form>
          )}

          {readOnly && (
            <div className="estoque-alert">Visualização habilitada. Lançamentos de compra estão bloqueados para este perfil.</div>
          )}

          {purchaseError && <div className="estoque-alert">{purchaseError}</div>}

          <div className="estoque-table-wrap">
            <table className="estoque-table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Nota Fiscal</th>
                  <th>Cod Item</th>
                  <th>Produto</th>
                  <th>Cliente</th>
                  <th>Quantidade</th>
                  <th>Valor unitário</th>
                  <th>Saldo</th>
                  <th>Entregue</th>
                  {!readOnly && <th>Ações</th>}
                </tr>
              </thead>
              <tbody>
                {purchaseRows.length === 0 && (
                  <tr>
                    <td colSpan={readOnly ? 9 : 10} className="estoque-empty">
                      Nenhuma compra registrada.
                    </td>
                  </tr>
                )}

                {purchaseRows.map((row) => {
                  const quantityNum = Number(row?.quantity)
                  const balanceNum = Number(row?.balance)
                  const usedQty = Number.isFinite(quantityNum) && Number.isFinite(balanceNum)
                    ? Math.max(0, quantityNum - balanceNum)
                    : null
                  const hasUsage = Number(usedQty) > 0
                  const hasHistory = purchaseHistoryIds.has(normalize(row?.id))
                  const canDelete = Number.isFinite(usedQty) && !hasHistory && !hasUsage && !purchaseSaving
                  const itemImageUrl = normalize(itemByCode[normalize(row?.itemCode)]?.image_url)

                  return (
                    <tr key={row.id}>
                      <td>{row.date ? new Date(row.date).toLocaleDateString('pt-BR') : '-'}</td>
                      <td>{row.invoiceNumber || '-'}</td>
                      <td>{row.itemCode || '-'}</td>
                      <td>
                        <ProductCellWithHoverImage
                          itemCode={row.itemCode}
                          product={row.product}
                          imageUrl={itemImageUrl}
                          enablePreview={enableProductImagePreview}
                        />
                      </td>
                      <td>{row.client || '-'}</td>
                      <td>{formatQty(row.quantity)}</td>
                      <td>R$ {formatMoney(row.unitValue)}</td>
                      <td>{formatQty(row.balance)}</td>
                      <td>
                        {hasHistory || hasUsage ? (
                          <button
                            type="button"
                            className="btn ghost"
                            onClick={() => openUsageModal(row)}
                            style={{ padding: '4px 8px' }}
                          >
                            {formatQty(usedQty)}
                          </button>
                        ) : (
                          formatQty(usedQty)
                        )}
                      </td>
                      {!readOnly && (
                        <td>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="btn ghost"
                              onClick={() => openPurchaseEditForm(row)}
                              disabled={purchaseSaving}
                              style={{ padding: '4px 8px' }}
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              className="btn ghost"
                              onClick={() => handlePurchaseDelete(row)}
                              disabled={!canDelete}
                              title={canDelete ? 'Excluir lançamento' : 'Não é possível excluir uma compra com movimentações vinculadas'}
                              style={{ padding: '4px 8px' }}
                            >
                              Excluir
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal
        open={manualInventoryModalOpen}
        onClose={closeManualInventoryModal}
        title="Lançamento manual de inventário"
      >
        <div className="estoque-form" style={{ marginBottom: 0 }}>
          <div className="estoque-form-grid" style={{ gridTemplateColumns: '220px 1fr' }}>
            <label>
              Data
              <input
                type="date"
                value={manualInventoryDate}
                onChange={(e) => setManualInventoryDate(e.target.value)}
              />
            </label>

            <label>
              Nota Fiscal
              <input value={MANUAL_PURCHASE_INVOICE} readOnly />
            </label>
          </div>

          {manualInventoryError && <div className="estoque-alert">{manualInventoryError}</div>}

          <div className="estoque-table-wrap">
            <table className="estoque-table">
              <thead>
                <tr>
                  <th>Cod Item</th>
                  <th>Produto</th>
                  <th>Cliente</th>
                  <th>Unidade</th>
                  <th>Estoque atual</th>
                  <th>Quantidade (lançar)</th>
                </tr>
              </thead>
              <tbody>
                {purchasableItems.length === 0 && (
                  <tr>
                    <td colSpan="6" className="estoque-empty">Nenhum insumo disponível para lançamento manual.</td>
                  </tr>
                )}
                {purchasableItems.map((item) => {
                  const code = normalize(item?.code)
                  const unit = normalize(item?.unidade)
                  const currentStock = Number(purchaseBalanceByCode[code] || 0)
                  return (
                    <tr key={item.id || code}>
                      <td>{code || '-'}</td>
                      <td>{item?.description || '-'}</td>
                      <td>{item?.cliente || item?.client || '-'}</td>
                      <td>{unit || '-'}</td>
                      <td>{formatQtyByUnit(currentStock, unit)}</td>
                      <td>
                        <input
                          type="number"
                          min={isUnitUN(unit) ? '1' : '0.001'}
                          step={isUnitUN(unit) ? '1' : '0.001'}
                          value={manualInventoryQtyByCode[code] ?? ''}
                          onChange={(e) => handleManualInventoryQtyChange(code, e.target.value)}
                          placeholder="0"
                          style={{ width: 140 }}
                        />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <div className="estoque-form-actions" style={{ gap: 8 }}>
            <button className="btn ghost" type="button" onClick={closeManualInventoryModal} disabled={manualInventorySaving}>
              Cancelar
            </button>
            <button className="btn primary" type="button" onClick={handleManualInventorySubmit} disabled={manualInventorySaving}>
              {manualInventorySaving ? 'Salvando…' : 'Salvar todos'}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={usageModal.open}
        onClose={() => setUsageModal({ open: false, purchase: null, rows: [] })}
        title={usageModal?.purchase ? `Material utilizado em • NF ${usageModal.purchase.invoiceNumber}` : 'Material utilizado em'}
      >
        <div className="estoque-table-wrap">
          <table className="estoque-table">
            <thead>
              <tr>
                <th>Data Requisição</th>
                <th>O.P</th>
                <th>Cliente</th>
                <th>Descrição</th>
                <th>Cor</th>
                <th>Movimento</th>
                <th>Quantidade</th>
              </tr>
            </thead>
            <tbody>
              {usageModal.rows.length === 0 && (
                <tr>
                  <td colSpan="7" className="estoque-empty">Nenhum consumo/retorno registrado para esta nota.</td>
                </tr>
              )}
              {usageModal.rows.map((row) => (
                <tr key={row.id}>
                  <td>{row.requisitionDate ? fmtDateTime(row.requisitionDate) : '-'}</td>
                  <td>{row.op || '-'}</td>
                  <td>{row.client || '-'}</td>
                  <td>{row.productDescription || '-'}</td>
                  <td>{row.productColor || '-'}</td>
                  <td>{row.movementType === 'retorno' ? 'Retorno' : 'Utilização'}</td>
                  <td>{formatQty(row.qty)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Modal>

      <Modal
        open={finishedEntryOpen}
        onClose={closeFinishedEntryModal}
        title="Dupla checagem de entrada de produtos acabados"
        closeOnBackdrop={!finishedEntrySubmitting}
        modalClassName="estoque-entry-modal"
      >
        <div className="estoque-form" style={{ marginBottom: 0 }}>
          <div className="estoque-form-grid">
            <label>
              Selecionar O.P
              <select
                value={finishedEntryOrderId}
                onChange={(event) => handleFinishedEntryOrderChange(event.target.value)}
                disabled={finishedEntryOrdersLoading || finishedEntrySubmitting}
              >
                <option value="">
                  {finishedEntryOrdersLoading ? 'Carregando O.Ps…' : 'Selecione uma O.P'}
                </option>
                {finishedEntryOrders.map((order) => (
                  <option key={order.id} value={order.id}>
                    {order.code} · {order.customer || 'Sem cliente'}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Responsável pela conferência
              <input
                value={finishedEntryResponsible}
                onChange={(event) => setFinishedEntryResponsible(event.target.value)}
                placeholder="Nome do responsável"
                disabled={finishedEntrySubmitting}
              />
            </label>
          </div>

          {finishedEntryOrdersError && <div className="estoque-alert">{finishedEntryOrdersError}</div>}
          {finishedEntryError && <div className="estoque-alert">{finishedEntryError}</div>}

          {finishedEntryOrderId && (() => {
            const order = finishedEntryOrders.find((row) => row.id === finishedEntryOrderId)
            const code = extractFinishedCodeFromOrderProduct(order?.product)
            const item = allItemsByCode[code]
            const productionPieces = finishedEntryProductionScans.reduce(
              (sum, scan) => sum + (Number(scan.qty_pieces) || 0),
              0
            )
            const checkedPieces = finishedEntryBoxScans.reduce((sum, scan) => sum + scan.qtyPieces, 0)
            return (
              <>
                <div className="estoque-entry-order-summary">
                  <strong>Dados da produção</strong>
                  <span>O.P: {order?.code || '-'}</span>
                  <span>Cliente: {order?.customer || '-'}</span>
                  <span>Item: {code || '-'} · {item?.description || order?.product || '-'}</span>
                  <span>Cor: {item?.color || '-'}</span>
                  <span>Máquina: {order?.machine_id || '-'}</span>
                  <span>Caixas previstas: {formatQty(order?.boxes)}</span>
                  <span>Bipagens na produção: {finishedEntryProductionScans.length} caixa(s) · {formatQty(productionPieces)} peça(s)</span>
                  <strong>Conferência atual: {finishedEntryBoxScans.length} caixa(s) · {formatQty(checkedPieces)} peça(s)</strong>
                </div>
                {finishedEntryBoxScans.length > 0
                  && finishedEntryBoxScans.length !== finishedEntryProductionScans.length
                  && (
                    <div className="estoque-alert">
                      A contagem da conferência difere da produção. A entrada usará as {finishedEntryBoxScans.length} caixa(s) re-bipadas.
                    </div>
                  )}

                <div className="estoque-form-grid">
                  <label>
                    Peças por caixa
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={finishedEntryPiecesPerBox}
                      onChange={(event) => setFinishedEntryPiecesPerBox(event.target.value)}
                      disabled={finishedEntrySubmitting}
                    />
                  </label>
                </div>

                <form className="estoque-form" onSubmit={handleFinishedEntryScanSubmit}>
                  <div className="estoque-form-grid" style={{ gridTemplateColumns: 'minmax(240px, 1fr) auto' }}>
                    <label>
                      Bipe novamente cada caixa desta O.P
                      <input
                        autoFocus
                        value={finishedEntryScanCode}
                        onChange={(event) => setFinishedEntryScanCode(event.target.value)}
                        placeholder={`Ex.: OS ${order?.code || '753'} - 001`}
                        disabled={finishedEntrySubmitting}
                      />
                    </label>
                    <div className="estoque-form-actions" style={{ alignItems: 'flex-end' }}>
                      <button
                        className="btn ghost"
                        type="submit"
                        disabled={finishedEntrySubmitting || !finishedEntryOrderId}
                      >
                        Adicionar caixa
                      </button>
                    </div>
                  </div>
                </form>

                {finishedEntryBoxScans.length > 0 && (
                  <div className="estoque-table-wrap">
                    <table className="estoque-table">
                      <thead>
                        <tr><th>Caixa conferida</th><th>Peças</th><th></th></tr>
                      </thead>
                      <tbody>
                        {finishedEntryBoxScans.map((scan) => (
                          <tr key={scan.boxNumber}>
                            <td>{scan.scanCode}</td>
                            <td>{formatQty(scan.qtyPieces)}</td>
                            <td>
                              <button
                                type="button"
                                className="btn ghost"
                                onClick={() => setFinishedEntryBoxScans((current) => current.filter((row) => row.boxNumber !== scan.boxNumber))}
                                disabled={finishedEntrySubmitting}
                              >
                                Remover
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )
          })()}

          <div className="estoque-form-actions" style={{ gap: 8 }}>
            <button className="btn ghost" type="button" onClick={closeFinishedEntryModal} disabled={finishedEntrySubmitting}>
              Cancelar
            </button>
            <button
              className="btn primary"
              type="button"
              onClick={confirmFinishedProductEntry}
              disabled={finishedEntrySubmitting || finishedEntryBoxScans.length === 0}
            >
              {finishedEntrySubmitting ? 'Confirmando…' : 'Confirmar entrada no estoque'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
