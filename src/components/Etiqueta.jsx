// src/components/Etiqueta.jsx

export default function Etiqueta({ o, variant = 'painel', lidasCaixas, lidasPecas, compactPills = false, tvLayout = false, productionLoading = false, productionLoadError = false }) {
  if (!o) return null

  const opCode = o.code || o.op_code || o.o?.code || o.ordem?.code
  const customer = o.customer || o.cliente || o.customer_name || o.client || ''

  const temObsLowEff = !!o.loweff_notes
  const interrompida = o.status === 'AGUARDANDO' && !!o.interrupted_at
  const isProgrammedStop = o.status === 'PARADA' && ['FIM DE SEMANA', 'PARADA PROGRAMADA'].includes(o.reason)
  const weekendClass = isProgrammedStop && variant !== 'painel' ? 'etiqueta-weekend' : ''
  const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('pt-BR') : '-')
  const fmtThousands = (v) => {
    if (v === null || v === undefined || v === '') return v
    if (typeof v === 'number' && Number.isFinite(v)) return v.toLocaleString('pt-BR')

    const parsed = Number(String(v).replace(/\./g, '').replace(',', '.'))
    return Number.isFinite(parsed) ? parsed.toLocaleString('pt-BR') : v
  }

  const parseNumber = (v) => {
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (v === null || v === undefined || v === '') return NaN
    const parsed = Number(String(v).replace(/\./g, '').replace(',', '.'))
    return Number.isFinite(parsed) ? parsed : NaN
  }

  const parsePiecesPerBox = (val) => {
    if (val == null) return 0
    const digits = String(val).replace(/[^0-9]/g, '')
    return digits ? Number(digits) : 0
  }

  const totalQty = parseNumber(o.qty)
  const totalCaixas = parseNumber(o.boxes)
  const productionCountLabel = productionLoadError ? 'Indisponível' : 'Carregando…'
  const piecesPerBox = parsePiecesPerBox(o.standard)
  const parsedLidasCaixas = parseNumber(lidasCaixas)
  const parsedScannedCount = parseNumber(o?.scanned_count)
  const caixasApontadas = Number.isFinite(parsedLidasCaixas)
    ? parsedLidasCaixas
    : Number.isFinite(parsedScannedCount)
      ? parsedScannedCount
      : 0
  const hasTotalCaixas = Number.isFinite(totalCaixas)
  const saldoCaixas = hasTotalCaixas ? Math.max(0, totalCaixas - caixasApontadas) : undefined
  const volumeDisplay = hasTotalCaixas
    ? `${fmtThousands(caixasApontadas)}/${fmtThousands(totalCaixas)}`
    : null
  const saldoBadge = hasTotalCaixas
    ? tvLayout
      ? (
        <div className="etiqueta-tv-meta-cell">
          <span>Saldo</span>
          <strong>{productionLoading || productionLoadError ? productionCountLabel : fmtThousands(saldoCaixas)}</strong>
        </div>
      )
      : (
        <div className={`etiqueta-saldo ${compactPills ? 'etiqueta-saldo-compact' : ''}`}>
          <span>
            Saldo:{' '}
            <strong>{productionLoading || productionLoadError ? productionCountLabel : fmtThousands(saldoCaixas)}</strong>{' '}
            Caixas
          </span>
        </div>
      )
    : null

  const effectiveLidasCaixas = Number.isFinite(caixasApontadas)
    ? caixasApontadas
    : undefined
  const parsedApontadasPecas = parseNumber(o?.apontadas_pieces)
  const effectiveLidasPecas = typeof lidasPecas === 'number' && Number.isFinite(lidasPecas)
    ? Math.max(0, lidasPecas)
    : Number.isFinite(parsedApontadasPecas)
      ? Math.max(0, parsedApontadasPecas)
      : undefined
  const lidasPiecesFromBoxes = (typeof effectiveLidasCaixas === 'number' && piecesPerBox > 0)
    ? effectiveLidasCaixas * piecesPerBox
    : undefined
  const lidasPieces = effectiveLidasPecas != null
    ? effectiveLidasPecas
    : lidasPiecesFromBoxes

  const numericLidasPieces = (typeof lidasPieces === 'number' && Number.isFinite(lidasPieces))
    ? Math.max(0, lidasPieces)
    : 0
  const hasProgress = totalQty > 0
  const progressPercent = hasProgress
    ? Math.round(Math.min(100, Math.max(0, (numericLidasPieces / totalQty) * 100)))
    : 0
  const displayLidas = hasProgress
    ? numericLidasPieces
    : typeof lidasCaixas === 'number' ? lidasCaixas : undefined

  // ===== variante FILA =====
  if (variant === 'fila') {
    return (
      <div className={`small etiqueta-layout etiqueta-fila-flex ${isProgrammedStop ? 'etiqueta-weekend' : ''}`}>
        {/* Removido saldoBadge da Fila */}
        <div className="etiqueta-fila-main">
          {interrompida && <div className="badge-interrompida">⚠️ Produção Interrompida</div>}
          {opCode && <div><b>O.P:</b> {opCode}</div>}
          {customer && <div><b>Cliente:</b> {customer}</div>}
          {o.product && <div><b>Produto:</b> {o.product}</div>}
          {o.color && <div><b>Cor:</b> {o.color}</div>}
          {o.qty && (
            <div className="etiqueta-qty">
              <b>Qtd:</b>{' '}
              {productionLoading || productionLoadError
                ? `${productionCountLabel}/${fmtThousands(o.qty)}`
                : displayLidas != null
                ? `${fmtThousands(displayLidas)}/${fmtThousands(o.qty)}`
                : fmtThousands(o.qty)}
            </div>
          )}
          {hasProgress && (
            <div className="etiqueta-progress">
              <div className="etiqueta-progress-track">
                <div
                  className="etiqueta-progress-fill"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <small>{progressPercent}%</small>
            </div>
          )}
          {volumeDisplay && <div><b>Volumes:</b> {volumeDisplay}</div>}
          {o.standard && <div><b>Padrão:</b> {fmtThousands(o.standard)}</div>}
          {o.due_date && <div><b>Prazo:</b> {fmtDate(o.due_date)}</div>}
          {temObsLowEff && <div><b>Baixa Eficiência:</b> {o.loweff_notes}</div>}
          {o.notes && <div className="muted">{o.notes}</div>}
        </div>
      </div>
    )
  }

    // ===== variante pet01 =====
  if (variant === 'pet01') {
  // Envolve saldoBadge numa div para aplicar posição fixa no canto inferior direito, compatível com mobile
  return (
    <div className={`small etiqueta-layout ${isProgrammedStop ? 'etiqueta-weekend' : ''}`} style={{position:'relative'}}>
      {interrompida && <div className="badge-interrompida">⚠️ Produção Interrompida</div>}

      {customer && <div><b>Cliente:</b> {customer}</div>}
      {o.product && <div><b>Produto:</b> {o.product}</div>}
      {o.color && <div><b>Cor:</b> {o.color}</div>}
      {o.qty && (
        <div className="etiqueta-qty">
          <b>Qtd:</b>{' '}
          {productionLoading || productionLoadError
            ? `${productionCountLabel}/${fmtThousands(o.qty)}`
            : displayLidas != null
            ? `${fmtThousands(displayLidas)}/${fmtThousands(o.qty)}`
            : fmtThousands(o.qty)}
        </div>
      )}
      {hasProgress && !productionLoading && !productionLoadError && (
        <div className="etiqueta-progress">
          <div className="etiqueta-progress-track">
            <div
              className="etiqueta-progress-fill"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <small>{progressPercent}%</small>
        </div>
      )}

      {volumeDisplay && (
        <div>
          <b>Volumes:</b>{' '}
          {productionLoading || productionLoadError
            ? `${productionCountLabel}/${fmtThousands(totalCaixas)}`
            : volumeDisplay}
        </div>
      )}

      {o.standard && <div><b>Padrão:</b> {fmtThousands(o.standard)}</div>}
      {o.due_date && <div><b>Prazo:</b> {fmtDate(o.due_date)}</div>}

      {temObsLowEff && <div><b>Baixa Eficiência:</b> {o.loweff_notes}</div>}
      {o.notes && <div className="muted">{o.notes}</div>}

      {/* Wrapper para saldoBadge sempre fixo no canto inferior direito */}
      {saldoBadge && (
        <div style={{position: 'absolute', right: 0, bottom: 0, zIndex: 5}}>
          {saldoBadge}
        </div>
      )}
    </div>
   )
  }

  // ===== variante PAINEL =====
  if (tvLayout) {
    return (
      <div className="small etiqueta-layout etiqueta-tv-layout">
        {interrompida && <div className="badge-interrompida">⚠️ Produção Interrompida</div>}
        {customer && <div><b>Cliente:</b> {customer}</div>}
        {o.product && <div><b>Produto:</b> {o.product}</div>}
        {o.color && <div><b>Cor:</b> {o.color}</div>}
        {o.qty && (
          <div className="etiqueta-tv-quantity">
            <b>Pçs:</b>
            <span>
              {displayLidas != null
                ? (
                  <>
                    <strong>{fmtThousands(displayLidas)}</strong>
                    <span className="etiqueta-tv-planned-quantity"> / {fmtThousands(o.qty)}</span>
                  </>
                )
                : fmtThousands(o.qty)}
            </span>
          </div>
        )}
        <div className="etiqueta-tv-progress-row">
          {hasProgress && (
            <div className="etiqueta-progress">
              <div className="etiqueta-progress-track">
                <div
                  className="etiqueta-progress-fill"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <small>{progressPercent}%</small>
            </div>
          )}
        </div>
        <div className="etiqueta-tv-meta">
          {volumeDisplay && (
            <div className="etiqueta-tv-meta-cell">
              <span>Volumes</span>
              <strong>{volumeDisplay}</strong>
            </div>
          )}
          {saldoBadge}
          {o.standard && (
            <div className="etiqueta-tv-meta-cell">
              <span>Padrão</span>
              <strong>{fmtThousands(o.standard)}</strong>
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div
      className={`small etiqueta-layout ${weekendClass} ${compactPills ? 'compact-pills-layout' : ''}`}
    >
      {saldoBadge}
      {interrompida && <div className="badge-interrompida">⚠️ Produção Interrompida</div>}
 
      {customer && <div><b>Cliente:</b> {customer}</div>}
      {o.product && <div><b>Produto:</b> {o.product}</div>}
      {o.color && <div><b>Cor:</b> {o.color}</div>}
      {o.qty && (
        <div className="etiqueta-qty">
          <b>Qtd:</b>{' '}
          {productionLoading || productionLoadError
            ? `${productionCountLabel}/${fmtThousands(o.qty)}`
            : displayLidas != null
            ? `${fmtThousands(displayLidas)}/${fmtThousands(o.qty)}`
            : fmtThousands(o.qty)}
        </div>
      )}
      {hasProgress && !productionLoading && !productionLoadError && (
        <div className="etiqueta-progress">
            <div className="etiqueta-progress-track">
              <div
                className="etiqueta-progress-fill"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <small>{progressPercent}%</small>
        </div>
      )}

      {volumeDisplay && (
        <div>
          <b>Volumes:</b>{' '}
          {productionLoading || productionLoadError
            ? `${productionCountLabel}/${fmtThousands(totalCaixas)}`
            : volumeDisplay}
        </div>
      )}

      {o.standard && <div><b>Padrão:</b> {fmtThousands(o.standard)}</div>}
      {o.due_date && <div><b>Prazo:</b> {fmtDate(o.due_date)}</div>}

      {temObsLowEff && <div><b>Baixa Eficiência:</b> {o.loweff_notes}</div>}
      {o.notes && <div className="muted">{o.notes}</div>}
    </div>
  )
}
