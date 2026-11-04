export const TV_NOTICE_TYPES = [
  'Troca de Cor',
  'Troca de Molde',
  'Parar Máquina',
  'Aguardando Insumos',
  'Sem programação',
  'Teste de Molde',
  'Aguardando PCP',
  'Outro',
]

export const TV_NOTICE_TIMINGS = [
  { value: 'now', label: 'Agora' },
  { value: 'after_current', label: 'Após concluir a OP atual' },
  { value: 'before_next', label: 'Antes da próxima OP' },
]

export const TV_NOTICE_PRESENTATION = {
  'Troca de Cor': { icon: '🎨', tone: 'attention' },
  'Troca de Molde': { icon: '🔧', tone: 'attention' },
  'Parar Máquina': { icon: '✋', tone: 'blocked' },
  'Aguardando Insumos': { icon: '📦', tone: 'blocked' },
  'Sem programação': { icon: '▣', tone: 'muted' },
  'Teste de Molde': { icon: '🔩', tone: 'info' },
  'Aguardando PCP': { icon: '◷', tone: 'info' },
  Outro: { icon: 'ℹ', tone: 'info' },
}

export function getNoticeOrderIdentity(order) {
  const id = String(order?.source_order_id ?? order?.id ?? order?.order_id ?? '').trim()
  const code = String(order?.code ?? order?.op_code ?? '').trim()
  return id || code || ''
}

export function getNoticeOrderCode(order) {
  return String(order?.code ?? order?.op_code ?? '').trim()
}

export function noticeMatchesSchedule(notice, machineId, currentOrder, nextOrder) {
  if (notice?.machine_id !== machineId) return false
  if (notice?.scope === 'machine') return true
  if (notice?.scope !== 'transition' || !currentOrder || !nextOrder) return false
  return notice.current_order_identity === getNoticeOrderIdentity(currentOrder)
    && notice.next_order_identity === getNoticeOrderIdentity(nextOrder)
}

export function selectMachineNotice(notices, machineId, currentOrder, nextOrder) {
  const machineNotices = (notices || []).filter((notice) => notice?.machine_id === machineId)
  const transitionNotice = machineNotices.find(
    (notice) => notice?.scope === 'transition'
      && noticeMatchesSchedule(notice, machineId, currentOrder, nextOrder)
  )
  return transitionNotice || machineNotices.find((notice) => notice?.scope === 'machine') || null
}

export function getNoticeTimingLabel(timing) {
  return TV_NOTICE_TIMINGS.find((option) => option.value === timing)?.label || TV_NOTICE_TIMINGS[0].label
}
