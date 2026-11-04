import React, { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { DateTime } from 'luxon'
import { MAQUINAS } from '../lib/constants'
import { getApontadasPieces, getProductionOrderKey } from '../lib/productionTotalsMath'
import { fetchProductionTotals } from '../lib/productionTotals'
import { buildProductionForecasts, getQueueProductCode, PRODUCTION_SCHEDULE_ZONE } from '../lib/productionSchedule'
import { selectMachineNotice } from '../lib/machineTvNotices'
import { supabase } from '../lib/supabaseClient'
import GerenciarAvisosTV from './GerenciarAvisosTV'
import CronogramaPCP from './CronogramaPCP'
import '../styles/pcp.css'

function getCurrentAndNext(queue = []) {
  const currentIndex = queue.findIndex((order) => String(order.status || '').toUpperCase() !== 'AGUARDANDO')
  if (currentIndex >= 0) {
    return { current: queue[currentIndex], next: queue[currentIndex + 1] || null }
  }
  return { current: null, next: queue[0] || null }
}

function Overview({ ativosPorMaquina, finalizadas }) {
  const navigate = useNavigate()
  const [productionTotals, setProductionTotals] = useState(new Map())
  const [totalsLoading, setTotalsLoading] = useState(true)
  const [totalsError, setTotalsError] = useState('')
  const [techByCode, setTechByCode] = useState({})
  const [technicalError, setTechnicalError] = useState('')
  const [notices, setNotices] = useState([])
  const [noticesError, setNoticesError] = useState('')
  const orders = useMemo(() => [
    ...MAQUINAS.flatMap((machineId) => ativosPorMaquina[machineId] || []),
    ...finalizadas,
  ], [ativosPorMaquina, finalizadas])
  const productCodes = useMemo(() => [...new Set(orders
    .map((order) => getQueueProductCode(order.product))
    .filter(Boolean))], [orders])

  useEffect(() => {
    let active = true
    async function loadTotals() {
      try {
        const totals = await fetchProductionTotals(orders)
        if (active) {
          setProductionTotals(totals)
          setTotalsError('')
          setTotalsLoading(false)
        }
      } catch (error) {
        console.warn('Falha ao carregar totais de produção para o PCP:', error)
        if (active) {
          setTotalsError(error.message || 'Falha ao consultar os apontamentos.')
          setTotalsLoading(false)
        }
      }
    }
    loadTotals()
    const intervalId = setInterval(loadTotals, 60000)
    return () => {
      active = false
      clearInterval(intervalId)
    }
  }, [orders])

  useEffect(() => {
    let active = true
    async function loadTechnicalData() {
      if (!productCodes.length) {
        setTechByCode({})
        return
      }
      const { data, error } = await supabase.from('items')
        .select('code,cycle_seconds,cavities')
        .in('code', productCodes)
      if (error) {
        console.warn('Falha ao carregar dados técnicos para previsões PCP:', error)
        if (active) setTechnicalError(error.message)
        return
      }
      const mapped = Object.fromEntries((data || []).map((item) => [item.code, {
        cycleSeconds: Number(item.cycle_seconds),
        cavities: Number(item.cavities),
      }]))
      if (active) {
        setTechByCode(mapped)
        setTechnicalError('')
      }
    }
    loadTechnicalData()
    return () => { active = false }
  }, [productCodes])

  useEffect(() => {
    let active = true
    async function loadNotices() {
      const { data, error } = await supabase.from('machine_tv_notices').select('*')
      if (error) {
        console.warn('Falha ao carregar avisos TV para o PCP:', error)
        if (active) setNoticesError(error.message)
        return
      }
      if (active) {
        setNotices(data || [])
        setNoticesError('')
      }
    }
    loadNotices()
    const intervalId = setInterval(loadNotices, 60000)
    return () => {
      active = false
      clearInterval(intervalId)
    }
  }, [])

  const forecastOrdersByMachine = useMemo(() => Object.fromEntries(MAQUINAS.map((machineId) => [
    machineId,
    (ativosPorMaquina[machineId] || []).map((order) => {
      const total = productionTotals.get(getProductionOrderKey(order))
      const piecesPerBox = Number(order.pieces_per_box ?? order.units_per_box ?? 0)
      const producedPieces = getApontadasPieces(total, piecesPerBox)
      return producedPieces == null ? order : { ...order, apontadas_pieces: producedPieces }
    }),
  ])), [ativosPorMaquina, productionTotals])
  const forecasts = useMemo(() => buildProductionForecasts(
    forecastOrdersByMachine,
    techByCode,
    new Map(),
    DateTime.now().setZone(PRODUCTION_SCHEDULE_ZONE),
  ), [forecastOrdersByMachine, techByCode])

  return (
    <section className="pcp-overview">
      <header className="pcp-section-heading">
        <div>
          <h1>Visão geral da programação</h1>
          <p>Ordens e estados observados no quadro operacional.</p>
        </div>
      </header>
      <div className="pcp-machine-grid">
        {MAQUINAS.map((machineId) => {
          const queue = ativosPorMaquina[machineId] || []
          const { current, next } = getCurrentAndNext(queue)
          const currentTotal = current ? productionTotals.get(getProductionOrderKey(current)) : null
          const producedPieces = current ? getApontadasPieces(
            currentTotal,
            Number(current.pieces_per_box ?? current.units_per_box ?? 0),
          ) : undefined
          const plannedPieces = Number(current?.plan_quantity ?? current?.qty ?? current?.quantity ?? current?.planned_quantity)
          const progress = producedPieces != null && Number.isFinite(plannedPieces) && plannedPieces > 0
            ? Math.min(100, producedPieces / plannedPieces * 100)
            : null
          const forecast = current ? forecasts.get(String(current.source_order_id ?? current.id ?? '')) : null
          const notice = selectMachineNotice(notices, machineId, current, next)
          return (
            <article className="pcp-machine-card" key={machineId}>
              <header><h2>{machineId}</h2><small className={`pcp-status status-${String(current?.status || 'sem-programacao').toLowerCase()}`}>{current?.status || 'Sem programação'}</small></header>
              <div><span>OP atual · {current?.customer || 'Cliente não informado'}</span><strong title={current?.product || ''}>{current ? `OP ${current.code || '—'} · ${current.product || 'Produto não informado'}` : 'Sem OP em execução'}</strong></div>
              {current && <div className="pcp-production-progress">
                <span>Produzido / programado</span>
                <strong>{totalsLoading ? 'Carregando apontamentos…' : totalsError ? 'Dados indisponíveis' : producedPieces == null ? 'Sem registro de apontamento' : `${producedPieces.toLocaleString('pt-BR')} / ${Number.isFinite(plannedPieces) ? plannedPieces.toLocaleString('pt-BR') : 'quantidade não informada'} peças`}</strong>
                {progress != null && <div className="pcp-progress-track" role="progressbar" aria-valuenow={Math.round(progress)} aria-valuemin="0" aria-valuemax="100"><span style={{ width: `${progress}%` }} /></div>}
              </div>}
              {current && <div className="pcp-release-forecast">
                <span>Previsão de liberação</span>
                <strong>{!technicalError && !totalsError && producedPieces != null && forecast?.updatedEndAt
                  ? DateTime.fromISO(forecast.updatedEndAt, { setZone: true }).setZone(PRODUCTION_SCHEDULE_ZONE).toFormat('dd/LL HH:mm')
                  : 'Previsão indisponível'}</strong>
                {(technicalError || totalsError || !producedPieces || forecast?.blockedReason) && <details>
                  <summary>Motivo</summary>
                  <small>{technicalError
                    ? `Dados técnicos indisponíveis: ${technicalError}`
                    : totalsError
                      ? 'Apontamentos indisponíveis; saldo executado não pode ser verificado.'
                      : !producedPieces
                        ? 'Sem apontamentos de produção para calcular o saldo restante.'
                        : forecast?.blockedReason}</small>
                </details>}
              </div>}
              <div><span>Próxima OP</span><strong title={next?.product || ''}>{next ? `OP ${next.code || '—'} · ${next.product || 'Produto não informado'}` : 'Sem próxima OP'}</strong></div>
              {notice && <div className="pcp-active-notice"><span>Aviso TV</span><strong>{notice.type}{notice.message ? ` · ${notice.message}` : ''}</strong></div>}
              {!queue.length && <small className="pcp-card-pending">Pendência · programação não informada</small>}
              {current && ['PARADA', 'BAIXA_EFICIENCIA'].includes(String(current.status || '').toUpperCase()) && <small className="pcp-card-pending">Atenção · {current.status}</small>}
              {totalsError && current && <small className="pcp-data-error">Apontamentos indisponíveis; progresso não calculado.</small>}
              <button className="pcp-card-link" onClick={() => navigate(`/pcp/cronograma?maquina=${encodeURIComponent(machineId)}`)}>Abrir cronograma</button>
            </article>
          )
        })}
      </div>
      {(totalsError || noticesError || technicalError) && <p className="pcp-overview-error" role="status">Não foi possível atualizar {totalsError ? 'apontamentos' : technicalError ? 'dados técnicos' : 'avisos TV'}; os dados dependentes estão sinalizados nos cartões.</p>}
    </section>
  )
}

export default function PCP({
  pathname,
  ativosPorMaquina = {},
  finalizadas = [],
  registroGrupos = [],
  isAdmin = false,
  authUser = null,
  onSignOut,
}) {
  const navigate = useNavigate()
  const page = pathname === '/pcp/cronograma'
    ? 'cronograma'
    : pathname === '/pcp/avisos-tv'
      ? 'avisos-tv'
      : 'overview'

  return (
    <main className="pcp-area">
      <header className="pcp-header">
        <div>
          <span className="pcp-eyebrow">PLANEJAMENTO E CONTROLE DA PRODUÇÃO</span>
          <h1>PCP</h1>
        </div>
        <nav className="pcp-nav" aria-label="Navegação PCP">
          <button className={page === 'overview' ? 'active' : ''} onClick={() => navigate('/pcp')}>Visão geral</button>
          <button className={page === 'cronograma' ? 'active' : ''} onClick={() => navigate('/pcp/cronograma')}>Cronograma</button>
          {isAdmin && <button className={page === 'avisos-tv' ? 'active' : ''} onClick={() => navigate('/pcp/avisos-tv')}>Avisos TV</button>}
        </nav>
        <div className="pcp-header-actions">
          <button onClick={() => navigate('/')}>Sistema</button>
          <button onClick={onSignOut}>Sair</button>
        </div>
      </header>
      {page === 'overview' && <Overview ativosPorMaquina={ativosPorMaquina} finalizadas={finalizadas} />}
      {page === 'cronograma' && (
        <CronogramaPCP
          ativosPorMaquina={ativosPorMaquina}
          finalizadas={finalizadas}
          registroGrupos={registroGrupos}
          authUser={authUser}
          isAdmin={isAdmin}
        />
      )}
      {page === 'avisos-tv' && isAdmin && <GerenciarAvisosTV ativosPorMaquina={ativosPorMaquina} isAdmin={isAdmin} />}
    </main>
  )
}
