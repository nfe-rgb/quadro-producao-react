import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { MAQUINAS } from '../lib/constants'
import {
  getNoticeOrderCode,
  getNoticeOrderIdentity,
  getNoticeTimingLabel,
  noticeMatchesSchedule,
  TV_NOTICE_TIMINGS,
  TV_NOTICE_TYPES,
} from '../lib/machineTvNotices'
import { supabase } from '../lib/supabaseClient'
import '../styles/GerenciarAvisosTV.css'

const EMPTY_FORM = { type: TV_NOTICE_TYPES[0], message: '', timing: TV_NOTICE_TIMINGS[0].value }

function getOrderDescription(order) {
  if (!order) return 'Sem programação'
  const code = getNoticeOrderCode(order) || 'OP sem código'
  return `OP ${code}${order.product ? ` · ${order.product}` : ''}${order.color ? ` · ${order.color}` : ''}`
}

function noticeContextLabel(notice) {
  if (notice.scope === 'machine') return 'Aviso geral da máquina'
  return `Transição OP ${notice.current_op_code || '—'} → OP ${notice.next_op_code || '—'}`
}

export default function GerenciarAvisosTV({ ativosPorMaquina = {}, isAdmin }) {
  const [notices, setNotices] = useState([])
  const [machineId, setMachineId] = useState(MAQUINAS[0])
  const [scope, setScope] = useState('transition')
  const [form, setForm] = useState(EMPTY_FORM)
  const [editingId, setEditingId] = useState(null)
  const [forceNew, setForceNew] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState('')

  const queue = ativosPorMaquina[machineId] || []
  const currentOrder = queue[0] || null
  const nextOrder = queue[1] || null
  const canBindTransition = Boolean(
    getNoticeOrderIdentity(currentOrder) && getNoticeOrderIdentity(nextOrder)
  )

  const selectedNotice = useMemo(() => {
    if (forceNew) return null
    if (editingId) return notices.find((notice) => notice.id === editingId) || null
    return notices.find((notice) => notice.machine_id === machineId
      && notice.scope === scope
      && (scope === 'machine'
        || (notice.current_order_identity === getNoticeOrderIdentity(currentOrder)
          && notice.next_order_identity === getNoticeOrderIdentity(nextOrder)))) || null
  }, [notices, editingId, forceNew, machineId, scope, currentOrder, nextOrder])

  const loadNotices = useCallback(async () => {
    setLoading(true)
    try {
      const { data, error } = await supabase
        .from('machine_tv_notices')
        .select('*')
        .order('updated_at', { ascending: false })

      if (error) {
        console.warn('Falha ao carregar avisos da TV:', error)
        setFeedback(`Não foi possível carregar os avisos: ${error.message}`)
        return
      }

      setNotices(data || [])
      setFeedback('')
    } catch (error) {
      console.warn('Falha ao carregar avisos da TV:', error)
      setFeedback(`Não foi possível carregar os avisos: ${error.message || 'erro de conexão'}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadNotices()
  }, [loadNotices])

  useEffect(() => {
    if (selectedNotice) {
      setForm({
        type: selectedNotice.type,
        message: selectedNotice.message || '',
        timing: selectedNotice.timing,
      })
      setEditingId(selectedNotice.id)
    } else {
      setForm(EMPTY_FORM)
      setEditingId(null)
    }
  }, [selectedNotice])

  function startNewNotice() {
    setForceNew(true)
    setEditingId(null)
    setForm(EMPTY_FORM)
    setFeedback('')
  }

  function editNotice(notice) {
    setForceNew(false)
    setMachineId(notice.machine_id)
    setScope(notice.scope)
    setEditingId(notice.id)
    setForm({
      type: notice.type,
      message: notice.message || '',
      timing: notice.timing,
    })
    setFeedback('')
  }

  async function saveNotice(event) {
    event.preventDefault()
    if (!isAdmin) return
    if (scope === 'transition' && !canBindTransition) {
      setFeedback('Uma transição exige OP atual e próxima OP programadas.')
      return
    }

    const payload = {
      machine_id: machineId,
      scope,
      current_order_identity: scope === 'transition' ? getNoticeOrderIdentity(currentOrder) : null,
      current_op_code: scope === 'transition' ? getNoticeOrderCode(currentOrder) : null,
      next_order_identity: scope === 'transition' ? getNoticeOrderIdentity(nextOrder) : null,
      next_op_code: scope === 'transition' ? getNoticeOrderCode(nextOrder) : null,
      type: form.type,
      message: form.message.trim() || null,
      timing: form.timing,
      updated_at: new Date().toISOString(),
    }

    setSaving(true)
    setFeedback('')
    const noticeId = editingId || (forceNew ? null : selectedNotice?.id)
    try {
      const request = noticeId
        ? supabase.from('machine_tv_notices').update(payload).eq('id', noticeId).select().single()
        : supabase.from('machine_tv_notices').insert(payload).select().single()
      const { data, error } = await request
      if (error) {
        console.warn('Falha ao salvar aviso da TV:', error)
        setFeedback(`Não foi possível salvar o aviso: ${error.message}`)
        return
      }

      setNotices((prev) => [
        data,
        ...prev.filter((notice) => notice.id !== data.id),
      ])
      setEditingId(data.id)
      setForceNew(false)
      setFeedback('Aviso salvo. A TV será atualizada automaticamente.')
    } catch (error) {
      console.warn('Falha ao salvar aviso da TV:', error)
      setFeedback(`Não foi possível salvar o aviso: ${error.message || 'erro de conexão'}`)
    } finally {
      setSaving(false)
    }
  }

  async function clearNotice(notice) {
    if (!isAdmin) return
    if (!window.confirm(`Limpar ${noticeContextLabel(notice).toLowerCase()}?`)) return

    try {
      const { error } = await supabase.from('machine_tv_notices').delete().eq('id', notice.id)
      if (error) {
        console.warn('Falha ao limpar aviso da TV:', error)
        setFeedback(`Não foi possível limpar o aviso: ${error.message}`)
        return
      }

      setNotices((prev) => prev.filter((item) => item.id !== notice.id))
      if (editingId === notice.id) startNewNotice()
      setFeedback('Aviso limpo.')
    } catch (error) {
      console.warn('Falha ao limpar aviso da TV:', error)
      setFeedback(`Não foi possível limpar o aviso: ${error.message || 'erro de conexão'}`)
      return
    }
  }

  const visibleNotices = notices.filter((notice) => notice.machine_id === machineId)

  if (!isAdmin) {
    return <div className="tv-notice-access-denied">Acesso restrito à administração.</div>
  }

  return (
    <main className="tv-notice-manager">
      <header className="tv-notice-manager-header">
        <div>
          <h1>Avisos da TV</h1>
          <p>Configure orientações sem alterar o status real da máquina.</p>
        </div>
        <a href="/tv" target="_blank" rel="noreferrer">Abrir painel TV</a>
      </header>

      <div className="tv-notice-manager-grid">
        <form className="tv-notice-form" onSubmit={saveNotice}>
          <h2>{editingId ? 'Editar aviso' : 'Novo aviso'}</h2>

          <label>
            Máquina
            <select
              value={machineId}
              onChange={(event) => {
                setMachineId(event.target.value)
                setEditingId(null)
                setForceNew(false)
              }}
            >
              {MAQUINAS.map((id) => <option key={id} value={id}>{id}</option>)}
            </select>
          </label>

          <section className="tv-notice-context">
            <h3>Programação atual da máquina</h3>
            <p><b>OP atual:</b> {getOrderDescription(currentOrder)}</p>
            <p><b>Próxima OP:</b> {getOrderDescription(nextOrder)}</p>
          </section>

          <fieldset>
            <legend>Escopo do aviso</legend>
            <label className="tv-notice-radio">
              <input
                type="radio"
                name="scope"
                value="transition"
                checked={scope === 'transition'}
                onChange={() => { setScope('transition'); setEditingId(null); setForceNew(false) }}
              />
              Somente esta transição de OP
            </label>
            <label className="tv-notice-radio">
              <input
                type="radio"
                name="scope"
                value="machine"
                checked={scope === 'machine'}
                onChange={() => { setScope('machine'); setEditingId(null); setForceNew(false) }}
              />
              Aviso geral da máquina (permanece até limpar)
            </label>
            {scope === 'transition' && !canBindTransition && (
              <small className="tv-notice-validation">Sem par de OPs para vincular. Configure um aviso geral ou aguarde a próxima OP.</small>
            )}
          </fieldset>

          <label>
            Tipo de aviso
            <select
              value={form.type}
              onChange={(event) => setForm((prev) => ({ ...prev, type: event.target.value }))}
            >
              {TV_NOTICE_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </label>

          <label>
            Texto personalizado (opcional)
            <input
              maxLength={120}
              value={form.message}
              onChange={(event) => setForm((prev) => ({ ...prev, message: event.target.value }))}
              placeholder="Ex.: usar a cor azul na próxima ordem"
            />
          </label>

          <label>
            Momento da orientação
            <select
              value={form.timing}
              onChange={(event) => setForm((prev) => ({ ...prev, timing: event.target.value }))}
            >
              {TV_NOTICE_TIMINGS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>

          {feedback && <p className="tv-notice-feedback" role="status">{feedback}</p>}

          <div className="tv-notice-form-actions">
            <button type="submit" disabled={saving || loading || (scope === 'transition' && !canBindTransition)}>
              {saving ? 'Salvando…' : 'Salvar aviso'}
            </button>
            <button type="button" className="tv-notice-secondary" onClick={startNewNotice}>Novo</button>
            {selectedNotice && (
              <button type="button" className="tv-notice-clear" onClick={() => clearNotice(selectedNotice)}>
                Limpar aviso
              </button>
            )}
          </div>
        </form>

        <section className="tv-notice-list">
          <div className="tv-notice-list-heading">
            <h2>Avisos de {machineId}</h2>
            <button type="button" onClick={loadNotices} disabled={loading}>
              {loading ? 'Atualizando…' : 'Atualizar lista'}
            </button>
          </div>

          {loading && notices.length === 0 && <p>Carregando avisos…</p>}
          {!loading && visibleNotices.length === 0 && <p>Nenhum aviso configurado para esta máquina.</p>}

          {visibleNotices.map((notice) => {
            const activeTransition = noticeMatchesSchedule(notice, machineId, currentOrder, nextOrder)
            const inactive = notice.scope === 'transition' && !activeTransition
            return (
              <article key={notice.id} className={`tv-notice-saved${inactive ? ' is-inactive' : ''}`}>
                <div>
                  <strong>{notice.type}</strong>
                  <p>{noticeContextLabel(notice)}</p>
                  <small>{getNoticeTimingLabel(notice.timing)}{notice.message ? ` · ${notice.message}` : ''}</small>
                  {inactive && <small className="tv-notice-inactive-label">Fora da programação atual; não aparece na TV.</small>}
                </div>
                <div className="tv-notice-row-actions">
                  <button type="button" onClick={() => editNotice(notice)}>Editar</button>
                  <button type="button" className="tv-notice-clear" onClick={() => clearNotice(notice)}>Limpar</button>
                </div>
              </article>
            )
          })}
        </section>
      </div>
    </main>
  )
}
