import React, { useEffect, useMemo, useRef, useState } from "react";
import Etiqueta from "../components/Etiqueta";
import { MAQUINAS } from "../lib/constants";
import { fmtElapsedSince, getOrderStopDisplay, getProductionStartedAt, statusClass } from "../lib/utils";
import { fetchProductionTotals } from "../lib/productionTotals";
import { getApontadasPieces, getProductionOrderKey } from "../lib/productionTotalsMath";
import { selectMachineNotice, TV_NOTICE_PRESENTATION, getNoticeTimingLabel } from "../lib/machineTvNotices";
import { supabase } from "../lib/supabaseClient";
import "../styles/PainelTV.css";

function parsePiecesPerBox(value) {
  const digits = String(value ?? "").replace(/[^0-9]/g, "");
  return digits ? Number(digits) : 0;
}

function ItemResumo({ title, ordem, stopReason, productionTotals, isCurrent = false }) {
  if (!ordem) {
    return (
      <div className={`tv-item-wrap${isCurrent ? " tv-item-wrap--current" : ""}`}>
        <div className="tv-item-title">{title}</div>
        <div className="tv-item-empty-card">
          <span aria-hidden="true">▣</span>
          <strong>SEM PROGRAMAÇÃO</strong>
        </div>
      </div>
    );
  }

  const total = productionTotals.get(getProductionOrderKey(ordem));
  const lidas = total?.scannedCount ?? Number(ordem?.scanned_count || 0);
  const lidasPecas = total
    ? getApontadasPieces(total, parsePiecesPerBox(ordem?.standard))
    : ordem?.apontadas_pieces;
  const saldo = Math.max(0, (Number(ordem?.boxes) || 0) - lidas);
  const isMissingInputs = String(stopReason || "").toUpperCase().includes("FALTA DE INSUMOS");
  const cardClassName =
    ordem?.status === "PARADA" && !isMissingInputs
      ? "card gray"
      : statusClass(ordem?.status);

  return (
    <div className={`tv-item-wrap${isCurrent ? " tv-item-wrap--current" : " tv-item-wrap--next"}`}>
      <div className="tv-item-title">{title}</div>
      <div className={`${cardClassName} tv-order-card${isCurrent ? " tv-order-card--current" : ""}`}>
        <div className="tv-op-inline">
          O.P. {ordem?.code || ordem?.o?.code || ordem?.op_code || "—"}
        </div>

        {isCurrent ? (
          <Etiqueta
            o={ordem}
            variant="painel"
            tvLayout
            lidasCaixas={lidas}
            lidasPecas={lidasPecas}
            saldoCaixas={saldo}
          />
        ) : (
          <div className="tv-next-summary">
            {ordem?.product && <div><b>Produto:</b> {ordem.product}</div>}
            {ordem?.color && <div><b>Cor:</b> {ordem.color}</div>}
          </div>
        )}

        {ordem?.status === "PARADA" && stopReason && (
          <div className={`stop-reason-below${isMissingInputs ? " tv-stop-reason-critical" : ""}`}>
            {stopReason}
          </div>
        )}
      </div>
    </div>
  );
}

function AvisoTransicao({ notice }) {
  if (!notice) return null;
  const presentation = TV_NOTICE_PRESENTATION[notice.type] || TV_NOTICE_PRESENTATION.Outro;
  const label = String(notice.message || "").trim() || notice.type;

  return (
    <div className={`tv-transition-notice tv-transition-notice--${presentation.tone}`}>
      <span className="tv-transition-icon" aria-hidden="true">{presentation.icon}</span>
      <span className="tv-transition-copy">
        <strong>{label}</strong>
        <small>{getNoticeTimingLabel(notice.timing)}</small>
      </span>
    </div>
  );
}

export default function PainelTV({ ativosPorMaquina, paradas, lastFinalizadoPorMaquina }) {
  const source = useMemo(() => ativosPorMaquina || {}, [ativosPorMaquina]);
  const [currentTimeMs, setCurrentTimeMs] = useState(() => Date.now());
  const [productionTotals, setProductionTotals] = useState(new Map());
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [productionDataError, setProductionDataError] = useState("");
  const [notices, setNotices] = useState([]);
  const [noticeError, setNoticeError] = useState("");
  const noticeChangeCount = useRef(0);
  const [page, setPage] = useState(0);
  const expandedMode = useMemo(
    () => new URLSearchParams(window.location.search).get("modo") === "ampliado",
    []
  );
  const visibleMachines = expandedMode ? MAQUINAS.slice(page * 5, page * 5 + 5) : MAQUINAS;

  useEffect(() => {
    const intervalId = setInterval(() => setCurrentTimeMs(Date.now()), 1000);
    return () => clearInterval(intervalId);
  }, []);

  useEffect(() => {
    if (!expandedMode) return undefined;
    const intervalId = setInterval(() => setPage((current) => (current + 1) % 2), 20000);
    return () => clearInterval(intervalId);
  }, [expandedMode]);

  useEffect(() => {
    let active = true;

    async function refreshProductionTotals() {
      const currentOrders = MAQUINAS
        .map((machineId) => (source[machineId] || [])[0])
        .filter(Boolean);

      try {
        const totals = await fetchProductionTotals(currentOrders);
        if (!active) return;
        setProductionTotals(totals);
        setLastUpdatedAt(Date.now());
        setProductionDataError("");
      } catch (error) {
        console.warn("PainelTV: falha ao atualizar totais oficiais de produção:", error);
        if (active) setProductionDataError(error?.message || "Falha na consulta de produção");
      }
    }

    refreshProductionTotals();
    const intervalId = setInterval(refreshProductionTotals, 30000);
    return () => {
      active = false;
      clearInterval(intervalId);
    };
  }, [source]);

  useEffect(() => {
    let active = true;

    async function refreshNotices() {
      const requestChangeCount = noticeChangeCount.current;
      const { data, error } = await supabase
        .from("machine_tv_notices")
        .select("*")
        .order("updated_at", { ascending: false });

      if (!active || requestChangeCount !== noticeChangeCount.current) return;
      if (error) {
        console.warn("PainelTV: falha ao atualizar avisos:", error);
        setNoticeError(error.message);
        return;
      }
      setNotices(data || []);
      setNoticeError("");
    }

    const channel = supabase
      .channel("machine-tv-notices")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "machine_tv_notices" },
        (payload) => {
          if (!active) return;
          noticeChangeCount.current += 1;
          const notice = payload.eventType === "DELETE" ? payload.old : payload.new;
          if (!notice?.id) return;

          setNotices((current) => {
            const next = payload.eventType === "DELETE"
              ? current.filter((item) => item.id !== notice.id)
              : [...current.filter((item) => item.id !== notice.id), notice];
            return next.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
          });
          setNoticeError("");
        }
      )
      .subscribe((status, error) => {
        if (!active) return;
        if (status === "SUBSCRIBED") {
          refreshNotices();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.warn("PainelTV: falha na assinatura realtime dos avisos:", error || status);
          setNoticeError(error?.message || status);
        }
      });

    refreshNotices();
    const intervalId = setInterval(refreshNotices, 15000);
    return () => {
      active = false;
      clearInterval(intervalId);
      supabase.removeChannel(channel);
    };
  }, []);

  return (
    <div className={`tv-wrapper${expandedMode ? " tv-wrapper--expanded" : ""}`}>
      <div className="tv-header">
        <h1 className="tv-title">Painel Geral de Produção</h1>
        <div className="tv-header-meta">
          <span>{expandedMode ? `VISÃO AMPLIADA · ${page + 1}/2` : "VISÃO TV"}</span>
          <span className={productionDataError ? "tv-refresh-status is-stale" : "tv-refresh-status"}>
            {productionDataError
              ? `Dados desatualizados${lastUpdatedAt ? ` · último sucesso ${new Date(lastUpdatedAt).toLocaleTimeString("pt-BR")}` : ""}`
              : lastUpdatedAt
                ? `Atualizado ${new Date(lastUpdatedAt).toLocaleTimeString("pt-BR")}`
                : "Atualizando dados…"}
          </span>
          {noticeError && <span className="tv-refresh-status is-stale">Avisos desatualizados</span>}
        </div>
      </div>

      <div className="tv-board">
        {visibleMachines.map((machineId) => {
          const lista = source[machineId] || [];
          const atual = lista[0] || null;
          const proximo = lista[1] || null;
          const { stopStartedAt, stopReason } = getOrderStopDisplay(atual, paradas);
          const stopText = stopStartedAt ? fmtElapsedSince(stopStartedAt, currentTimeMs) : null;
          const produzindoText = atual?.status === "PRODUZINDO"
            ? fmtElapsedSince(getProductionStartedAt(atual), currentTimeMs)
            : null;
          const semProgText = !atual
            ? (() => {
                const lastFinISO = lastFinalizadoPorMaquina?.[machineId] || null;
                return lastFinISO ? fmtElapsedSince(lastFinISO, currentTimeMs) : null;
              })()
            : null;
          const lowEffText = atual?.status === "BAIXA_EFICIENCIA" && atual?.loweff_started_at
            ? fmtElapsedSince(atual.loweff_started_at, currentTimeMs)
            : null;
          const notice = selectMachineNotice(notices, machineId, atual, proximo);
          const statusLabel = {
            AGUARDANDO: "Aguardando",
            PRODUZINDO: "Produzindo",
            BAIXA_EFICIENCIA: "Baixa eficiência",
            PARADA: "Parada",
          }[atual?.status] || (!atual ? "Sem programação" : "");
          const statusClassName = String(atual?.status || "sem-programacao")
            .toLowerCase()
            .replaceAll("_", "-");

          return (
            <section key={machineId} className="column tv-column">
              <div className="column-header tv-column-header">
                <div className="tv-machine-name">{machineId}</div>
                <div className="tv-header-timers">
                  {stopText && <span className="parada-timer">{stopText}</span>}
                  {produzindoText && <span className="produzindo-timer">{produzindoText}</span>}
                  {lowEffText && <span className="loweff-timer">{lowEffText}</span>}
                  {semProgText && <span className="semprog-timer">{semProgText}</span>}
                </div>
                {statusLabel && (
                  <span className={`tv-machine-status tv-machine-status--${statusClassName}`}>
                    {statusLabel}
                  </span>
                )}
              </div>

              <div className="column-body tv-column-body">
                <div className={`tv-items-grid${notice ? " tv-items-grid--with-notice" : ""}`}>
                  <ItemResumo
                    title="Atual"
                    ordem={atual}
                    stopReason={stopReason}
                    productionTotals={productionTotals}
                    isCurrent
                  />
                  <AvisoTransicao notice={notice} />
                  <ItemResumo
                    title="Próximo"
                    ordem={proximo}
                    stopReason=""
                    productionTotals={productionTotals}
                  />
                </div>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
