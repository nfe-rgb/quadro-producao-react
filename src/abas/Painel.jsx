// src/pages/Painel.jsx

import React, { useEffect, useState } from "react";
import Etiqueta from "../components/Etiqueta";
import { MAQUINAS, STATUS } from "../lib/constants";
import { fmtElapsedSince, getOrderStopDisplay, getProductionStartedAt, statusClass } from "../lib/utils";
import "../styles/Barrademeta.css";
import { DateTime } from "luxon";
import { supabase } from "../lib/supabaseClient";
import { fetchProductionTotals } from "../lib/productionTotals";
import {
  getApontadasPieces,
  getProductionOrderKey,
  mergeRowsById,
} from "../lib/productionTotalsMath";

function parsePiecesPerBox(val) {
  if (val == null) return 0;
  const s = String(val).trim();
  if (!s) return 0;
  const digitsOnly = s.replace(/[^0-9]/g, "");
  if (!digitsOnly) return 0;
  return parseInt(digitsOnly, 10);
}

function sumScannedPieces(scanRows, standard) {
  const piecesPerBox = parsePiecesPerBox(standard);
  return scanRows.reduce((sum, row) => {
    const pieces = Number(row?.qty_pieces ?? 0);
    return sum + (Number.isFinite(pieces) && pieces > 0 ? pieces : piecesPerBox);
  }, 0);
}

function extractItemCodeFromOrderProduct(product) {
  if (!product) return null;
  const t = String(product);
  return t.split("-")[0]?.trim() || null;
}

export default function Painel({
  ativosPorMaquina,
  paradas,
  onStatusChange,
  setStartModal,
  setFinalizando,
  lastFinalizadoPorMaquina,
  onScanned, // opcional: callback do pai para re-fetch geral
  machinePriorities = {},
}) {
  const [, setProducaoMesAtual] = useState(0);
  const [currentTimeMs, setCurrentTimeMs] = useState(() => Date.now());
  const [itemTechByCode, setItemTechByCode] = useState({});

  useEffect(() => {
    const intervalId = setInterval(() => setCurrentTimeMs(Date.now()), 1000);
    return () => clearInterval(intervalId);
  }, []);

  useEffect(() => {
    let active = true;

    async function fetchValorizacaoMes() {
      try {
        const nowSP = DateTime.now().setZone("America/Sao_Paulo");
        const startIso = nowSP.startOf("month").toUTC().toISO();
        const endIso = nowSP.toUTC().toISO();

        const [scansRes, apontRes] = await Promise.all([
          supabase
            .from("production_scans")
            .select("order_id,machine_id")
            .gte("created_at", startIso)
            .lte("created_at", endIso),
          supabase
            .from("injection_production_entries")
            .select("order_id,machine_id,good_qty,product")
            .gte("created_at", startIso)
            .lte("created_at", endIso),
        ]);

        if (scansRes.error) throw scansRes.error;
        if (apontRes.error) throw apontRes.error;

        const setorValido = (machineId) => {
          const m = String(machineId || "").toUpperCase();
          return m.startsWith("P") || m.startsWith("I");
        };

        const scans = (scansRes.data || []).filter((s) => setorValido(s.machine_id));
        const aponts = (apontRes.data || []).filter((a) => setorValido(a.machine_id));

        const orderIds = Array.from(
          new Set(
            [...scans, ...aponts]
              .map((r) => (r?.order_id != null ? String(r.order_id) : null))
              .filter(Boolean)
          )
        );

        let ordersMap = {};
        if (orderIds.length > 0) {
          const { data: ordersData, error: ordersErr } = await supabase
            .from("orders")
            .select("id,product,standard")
            .in("id", orderIds);
          if (ordersErr) throw ordersErr;
          ordersMap = (ordersData || []).reduce((acc, o) => {
            if (o?.id != null) acc[String(o.id)] = o;
            return acc;
          }, {});
        }

        const productCodesSet = new Set();
        scans.forEach((s) => {
          const order = s?.order_id != null ? ordersMap[String(s.order_id)] : null;
          const code = extractItemCodeFromOrderProduct(order?.product);
          if (code) productCodesSet.add(code);
        });
        aponts.forEach((a) => {
          const order = a?.order_id != null ? ordersMap[String(a.order_id)] : null;
          const product = a?.product || order?.product;
          const code = extractItemCodeFromOrderProduct(product);
          if (code) productCodesSet.add(code);
        });

        let itemValueMap = {};
        const productCodes = Array.from(productCodesSet);
        if (productCodes.length > 0) {
          const { data: itemsData, error: itemsErr } = await supabase
            .from("items")
            .select("code,unit_value")
            .in("code", productCodes);
          if (itemsErr) throw itemsErr;
          itemValueMap = (itemsData || []).reduce((acc, it) => {
            const code = String(it?.code || "").trim();
            if (code) acc[code] = Number(it?.unit_value) || 0;
            return acc;
          }, {});
        }

        let valorTotal = 0;

        scans.forEach((s) => {
          const order = s?.order_id != null ? ordersMap[String(s.order_id)] : null;
          const std = parsePiecesPerBox(order?.standard);
          if (std <= 0) return;
          const code = extractItemCodeFromOrderProduct(order?.product);
          const unitValue = code ? Number(itemValueMap[code] || 0) : 0;
          if (unitValue > 0) valorTotal += std * unitValue;
        });

        aponts.forEach((a) => {
          const qty = Number(a?.good_qty) || 0;
          if (qty <= 0) return;
          const order = a?.order_id != null ? ordersMap[String(a.order_id)] : null;
          const product = a?.product || order?.product;
          const code = extractItemCodeFromOrderProduct(product);
          const unitValue = code ? Number(itemValueMap[code] || 0) : 0;
          if (unitValue > 0) valorTotal += qty * unitValue;
        });

        if (active) setProducaoMesAtual(valorTotal);
      } catch (err) {
        console.warn("Painel: erro ao calcular valorizacao mensal:", err);
        if (active) setProducaoMesAtual(0);
      }
    }

    fetchValorizacaoMes();
    // IMPORTANTE: Intervalo aumentado para 5 minutos para reduzir consumo de saída do Supabase
    const intervalId = setInterval(fetchValorizacaoMes, 300000); // 5 minutos

    return () => {
      active = false;
      clearInterval(intervalId);
    };
  }, []);

  useEffect(() => {
    let active = true;

    async function fetchItemTech() {
      const codes = new Set();
      MAQUINAS.forEach((machineId) => {
        const queue = ativosPorMaquina?.[machineId] || [];
        [queue[0], queue[1]].forEach((ordem) => {
          const raw = ordem?.product;
          if (!raw) return;
          const code = extractItemCodeFromOrderProduct(raw);
          if (code) codes.add(code);
        });
      });

      const codeList = Array.from(codes);
      if (codeList.length === 0) {
        if (active) setItemTechByCode({});
        return;
      }

      const { data, error } = await supabase
        .from("items")
        .select("code,cycle_seconds,cavities")
        .in("code", codeList);

      if (!active) return;
      if (error) {
        console.warn("Painel: falha ao carregar ciclo/cavidades dos itens:", error);
        return;
      }

      const mapped = (data || []).reduce((acc, item) => {
        const code = String(item?.code || "").trim();
        if (!code) return acc;
        acc[code] = {
          cycleSeconds: Number(item?.cycle_seconds || 0),
          cavities: Number(item?.cavities || 0),
        };
        return acc;
      }, {});
      setItemTechByCode(mapped);
    }

    fetchItemTech();
    return () => {
      active = false;
    };
  }, [ativosPorMaquina]);

  // localAtivos é o estado usado para render e será atualizado via realtime
  const [localAtivos, setLocalAtivos] = useState(ativosPorMaquina || {});
  const [productionTotalsByOrder, setProductionTotalsByOrder] = useState({});

  // Sincroniza totais oficiais do hook, inclusive reduções causadas por estornos.
  useEffect(() => {
    const incoming = ativosPorMaquina || {};
    setLocalAtivos((prev) => {
      if (!prev || Object.keys(prev).length === 0) return incoming;

      const merged = {};
      for (const m of Object.keys(incoming)) {
        const incomingList = incoming[m] || [];
        const prevList = prev[m] || [];
        merged[m] = incomingList.map((inItem) => {
          const match = prevList.find(
            (p) =>
              String(p?.id) === String(inItem?.id) ||
              String(p?.code) === String(inItem?.code) ||
              String(p?.op_code) === String(inItem?.op_code)
          );
          return {
            ...inItem,
            scanned_count: typeof inItem.scanned_count === "number"
              ? inItem.scanned_count
              : Number(inItem.scanned_count ?? match?.scanned_count ?? 0),
            scanned_pieces: typeof inItem.scanned_pieces === "number"
              ? inItem.scanned_pieces
              : Number(inItem.scanned_pieces ?? match?.scanned_pieces ?? 0),
            manual_pieces: typeof inItem.manual_pieces === "number"
              ? inItem.manual_pieces
              : Number(inItem.manual_pieces ?? match?.manual_pieces ?? 0),
            manual_entry_count: Number(inItem.manual_entry_count ?? match?.manual_entry_count ?? 0),
            apontadas_pieces: inItem.apontadas_pieces
              ?? getApontadasPieces({
                ...inItem,
                scanned_count: Number(inItem.scanned_count ?? match?.scanned_count ?? 0),
                scanned_pieces: Number(inItem.scanned_pieces ?? match?.scanned_pieces ?? 0),
                manual_pieces: Number(inItem.manual_pieces ?? match?.manual_pieces ?? 0),
                manual_entry_count: Number(inItem.manual_entry_count ?? match?.manual_entry_count ?? 0),
              }, parsePiecesPerBox(inItem?.standard)),
          };
        });
      }
      // keep previous machines not present in incoming (rare)
      for (const m of Object.keys(prev)) {
        if (!(m in merged)) merged[m] = prev[m];
      }
      return merged;
    });
  }, [ativosPorMaquina]);

  useEffect(() => {
    let active = true;

    async function fetchVisibleProductionTotals() {
      const targets = MAQUINAS
        .map((machineId) => (ativosPorMaquina?.[machineId] || [])[0])
        .filter(Boolean);
      if (targets.length === 0) return;

      try {
        const totals = await fetchProductionTotals(targets);

        if (!active) return;

        setProductionTotalsByOrder((previous) => {
          const next = { ...previous };
          for (const item of targets) {
            const key = getProductionOrderKey(item);
            const total = totals.get(key);
            if (total) {
              next[key] = { total, error: false };
            } else if (!next[key]?.total) {
              next[key] = { total: null, error: true };
            }
          }
          return next;
        });

        setLocalAtivos((prev) => {
          if (!prev) return prev;
          const next = { ...prev };

          for (const machineId of Object.keys(next)) {
            next[machineId] = (next[machineId] || []).map((item) => {
              const key = getProductionOrderKey(item);
              const total = totals.get(key);
              if (!total) return item;

              const fallbackScannedPieces = total.scannedPieces > 0
                ? total.scannedPieces
                : total.scannedCount * parsePiecesPerBox(item?.standard);
              const updatedItem = {
                ...item,
                scanned_count: total.scannedCount,
                scanned_pieces: fallbackScannedPieces,
                manual_pieces: total.manualPieces,
                manual_entry_count: total.manualEntryCount,
              };

              return {
                ...updatedItem,
                apontadas_pieces: getApontadasPieces(updatedItem),
              };
            });
          }

          return next;
        });
      } catch (err) {
        console.warn("Painel: falha ao atualizar totais oficiais de producao:", err);
        if (!active) return;
        setProductionTotalsByOrder((previous) => {
          const next = { ...previous };
          for (const item of targets) {
            const key = getProductionOrderKey(item);
            if (!next[key]?.total) next[key] = { total: null, error: true };
          }
          return next;
        });
      }
    }

    fetchVisibleProductionTotals();
    const refreshId = setInterval(fetchVisibleProductionTotals, 30000);
    return () => {
      active = false;
      clearInterval(refreshId);
    };
  }, [ativosPorMaquina]);

  // util helper para testar se um item corresponde a um order_id / code
  function matchesOrder(item, orderIdOrCode) {
    if (!item || !orderIdOrCode) return false;
    const candidates = [
      item?.id,
      item?.source_order_id,
      item?.order_id,
      item?.ordem?.id,
      item?.order?.id,
      item?.o?.id,
      item?.op_code,
      item?.code,
      item?.ordem?.code,
    ]
      .filter(Boolean)
      .map(String);
    const target = String(orderIdOrCode);
    return candidates.includes(target);
  }

  // Realtime subscription: quando houver INSERT em production_scans, atualiza counted scans e chama onScanned
  useEffect(() => {
    const channel = supabase
      .channel("scans-ch")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "production_scans" },
        async (payload) => {
          try {
            const newRow = payload.new;
            if (!newRow) return;

            // prefer machine_id informado no scan; se não vier, deixamos procurar em todas
            const scanOrderId = newRow.order_id;
            const scanOpCode = String(newRow.op_code || "").trim();
            const scanMachineId = newRow.machine_id;

            // obtém contagem de caixas e peças atuais de production_scans para essa O.P.
            let scannedCount = 0;
            let scanRows = [];
            try {
              const [scanByIdRes, scanByCodeRes] = await Promise.all([
                scanOrderId != null
                  ? supabase
                      .from("production_scans")
                      .select("id, qty_pieces")
                      .eq("order_id", scanOrderId)
                  : Promise.resolve({ data: [], error: null }),
                scanOpCode
                  ? supabase
                      .from("production_scans")
                      .select("id, qty_pieces")
                      .eq("op_code", scanOpCode)
                  : Promise.resolve({ data: [], error: null }),
              ]);

              const scanErr = scanByIdRes.error || scanByCodeRes.error;

              if (!scanErr) {
                scanRows = mergeRowsById([...(scanByIdRes.data || []), ...(scanByCodeRes.data || [])]);
                scannedCount = scanRows.length;
              } else if (scanErr) {
                console.warn("Painel: falha ao carregar production_scans para O.P.:", scanErr);
              }
            } catch (err) {
              console.error("Painel: erro ao consultar production_scans:", err);
            }

            // Atualiza localAtivos apenas na máquina afetada (se souber) ou procura em todas
            setLocalAtivos((prev) => {
              if (!prev) return prev;
              const copy = { ...prev };
              const orderIdStr = String(scanOrderId);
              const orderTarget = scanOpCode || orderIdStr;
              let found = false;

              // prioridade: aplicar apenas na machine informada pelo scan (evita percorrer tudo)
              const machinesToCheck =
                scanMachineId && copy[scanMachineId]
                  ? [scanMachineId]
                  : Object.keys(copy);

              for (const machine of machinesToCheck) {
                copy[machine] = (copy[machine] || []).map((item) => {
                  if (matchesOrder(item, orderTarget)) {
                    found = true;
                    const updatedItem = {
                      ...item,
                      scanned_count: scannedCount,
                      scanned_pieces: scanRows.length > 0
                        ? sumScannedPieces(scanRows, item?.standard)
                        : item.scanned_pieces,
                    };
                    return {
                      ...updatedItem,
                      apontadas_pieces: getApontadasPieces(updatedItem, parsePiecesPerBox(updatedItem?.standard)),
                    };
                  }
                  return item;
                });
              }

              // fallback: se não encontrou e scan não informou machine_id, tente procurar em todas
              if (!found) {
                for (const machine of Object.keys(copy)) {
                  copy[machine] = (copy[machine] || []).map((item) => {
                    if (matchesOrder(item, orderTarget)) {
                      found = true;
                      const updatedItem = {
                        ...item,
                        scanned_count: scannedCount,
                        scanned_pieces: scanRows.length > 0
                          ? sumScannedPieces(scanRows, item?.standard)
                          : item.scanned_pieces,
                      };
                      return {
                        ...updatedItem,
                        apontadas_pieces: getApontadasPieces(updatedItem, parsePiecesPerBox(updatedItem?.standard)),
                      };
                    }
                    return item;
                  });
                }
              }

              // se nada for encontrado, retorna prev (sem alteração)
              return found ? copy : prev;
            });

            // opcional: avisa o pai (App) para, se quiser, refazer fetch completo
            if (typeof onScanned === "function") {
              try {
                onScanned(newRow);
              } catch (err) {
                console.warn("onScanned callback falhou:", err);
              }
            }
          } catch (err) {
            console.error("Erro no handler realtime scans:", err);
          }
        }
      )
      .subscribe();

    return () => {
      try {
        supabase.removeChannel(channel);
      } catch (err) {
        console.warn("Falha ao remover canal realtime:", err);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function priorityTone(value) {
    if (value == null || Number.isNaN(Number(value))) return "priority-chip-gray";
    const n = Number(value);
    if (n >= 5) return "priority-chip-green";
    if (n >= 3) return "priority-chip-yellow";
    if (n >= 1) return "priority-chip-red";
    return "priority-chip-gray";
  }

  const source = localAtivos || {};

  return (
    <div className="board-wrapper">
      <div className="board">
        {MAQUINAS.map((m) => {
          const lista = source[m] ?? [];
          const ativa = lista[0] || null;

          const { openStop, stopReason, stopStartedAt } = getOrderStopDisplay(ativa, paradas)

          const durText = stopStartedAt
            ? fmtElapsedSince(stopStartedAt, currentTimeMs)
            : null;

          const produzindoText =
            ativa?.status === "PRODUZINDO"
              ? fmtElapsedSince(getProductionStartedAt(ativa), currentTimeMs)
              : null;

          // Timer de baixa eficiência usando started_at do log aberto
          const lowEffText =
            ativa?.status === "BAIXA_EFICIENCIA" && ativa?.loweff_started_at
              ? (() => {
                  return fmtElapsedSince(ativa.loweff_started_at, currentTimeMs);
                })()
              : null;

          let semProgText = null;
          // Mostrar cronômetro "Sem Programação" quando não há ativa
          // ou quando a ordem está em "AGUARDANDO" (antes de iniciar produção)
          if (!ativa || ativa.status === "AGUARDANDO") {
            const lastFinISO = lastFinalizadoPorMaquina?.[m] || null;
            if (lastFinISO) {
              semProgText = fmtElapsedSince(lastFinISO, currentTimeMs);
            }
          }

          const opCode = ativa?.code || ativa?.o?.code || ativa?.op_code || "";
          const itemCode = extractItemCodeFromOrderProduct(ativa?.product);
          const itemTech = itemCode ? itemTechByCode[itemCode] || {} : {};
          const cycleSeconds = Number(itemTech?.cycleSeconds || 0);
          const cavities = Number(itemTech?.cavities || 0);
          const precisaRegularizarSessao = Boolean(
            ativa && String(ativa.status || '').toUpperCase() !== 'AGUARDANDO' && !ativa.active_session_id
          );

          const productionState = ativa
            ? productionTotalsByOrder[getProductionOrderKey(ativa)]
            : null;
          const productionLoading = Boolean(ativa) && !productionState;
          const productionLoadError = Boolean(productionState?.error && !productionState.total);
          const productionTotal = productionState?.total;
          const lidas = productionTotal
            ? productionTotal.scannedCount
            : productionLoading || productionLoadError
              ? 0
              : Number(ativa?.scanned_count || 0);
          const lidasPecas = productionTotal
            ? getApontadasPieces(productionTotal, parsePiecesPerBox(ativa?.standard))
            : productionLoading || productionLoadError
              ? undefined
              : Number(ativa?.apontadas_pieces || 0) > 0
                ? Number(ativa?.apontadas_pieces)
                : (Number(ativa?.manual_pieces || 0) + Number(ativa?.scanned_pieces || 0)) || undefined;
          const saldo = ativa ? Math.max(0, (Number(ativa.boxes) || 0) - lidas) : 0;

          const priorityValue = machinePriorities?.[m];

          return (
            <div key={m} className="column">
              <div
                className={
                  "column-header " +
                  (ativa?.status === "PARADA" ? "blink-red" : "")
                }
                style={{ display: "flex", alignItems: "center", gap: 8 }}
              >
                <div className="hdr-left" style={{ display: "flex", gap: 8 }}>
                  {m}

                  {ativa?.status === "PARADA" && durText && (
                    <span className="parada-timer">{durText}</span>
                  )}

                  {produzindoText && (
                    <span className="produzindo-timer">{produzindoText}</span>
                  )}

                  {lowEffText && (
                    <span className="loweff-timer">{lowEffText}</span>
                  )}

                  {semProgText && (
                    <span className="semprog-timer">{semProgText}</span>
                  )}
                </div>
                <div className="hdr-right" style={{ marginLeft: "auto" }}>
                  <span className={`priority-chip ${priorityTone(priorityValue)}`}>
                    PRIORIDADE: {priorityValue ?? "-"}
                  </span>
                </div>
              </div>

              <div className="column-body">
                {ativa ? (
                  <div className={statusClass(ativa.status)}>
                      {opCode && (
                      <div className="hdr-right op-inline" style={{ marginBottom: 4, textAlign: 'left' }}>
                        O.P - {opCode}
                      </div>
                    )}
                    <Etiqueta
                      o={ativa}
                      variant="painel"
                      lidasCaixas={lidas}
                      lidasPecas={lidasPecas}
                      saldoCaixas={saldo}
                      productionLoading={productionLoading}
                      productionLoadError={productionLoadError}
                      paradaReason={openStop?.reason}
                      paradaNotes={openStop?.notes}
                    />

                    {ativa?.status === "PARADA" && stopReason && (
                      <div className="stop-reason-below">{stopReason}</div>
                    )}

                    <div className="sep" />

                    <div className="grid2">
                      <div>
                        <div className="label">Situação</div>

                        <select
                          className="select"
                          value={ativa.status}
                          onChange={async (e) => {
                            const novoStatus = e.target.value;
                            // chama callback pai para atualizar status (mantém comportamento atual)
                            try {
                              onStatusChange(ativa, novoStatus);
                            } catch (err) {
                              console.warn("onStatusChange falhou:", err);
                            }
                          }}
                          disabled={ativa.status === "AGUARDANDO" || precisaRegularizarSessao}
                        >
                          {STATUS.filter((s) =>
                            s === "AGUARDANDO"
                              ? String(ativa?.status || "").toUpperCase() === "AGUARDANDO"
                              : true
                          ).map((s) => (
                            <option key={s} value={s}>
                              {s === "AGUARDANDO"
                                ? "Aguardando"
                                : s === "PRODUZINDO"
                                ? "Produzindo"
                                : s === "BAIXA_EFICIENCIA"
                                ? "Baixa Eficiência"
                                : "Parada"}
                            </option>
                          ))}
                        </select>
                        {precisaRegularizarSessao && (
                          <div className="small" style={{ marginTop: 6, color: '#b45309' }}>
                            Ordem sem sessão ativa. Regularize pelo botão de início.
                          </div>
                        )}
                      </div>

                      <div className="flex" style={{ justifyContent: "flex-end", gap: 8 }}>
                        {ativa.status === "AGUARDANDO" || precisaRegularizarSessao ? (
                          <button
                            className="btn"
                            onClick={() => {
                              const nowBr = DateTime.now().setZone("America/Sao_Paulo");
                              setStartModal({
                                ordem: ativa,
                                operador: "",
                                data: nowBr.toISODate(),
                                hora: nowBr.toFormat("HH:mm"),
                              });
                            }}
                          >
                            {precisaRegularizarSessao ? 'Regularizar Produção' : 'Iniciar Produção'}
                          </button>
                        ) : (
                          <button className="btn" onClick={() => setFinalizando(ativa)}>
                            Finalizar
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid2" style={{ marginTop: 12 }}>
                      <div>
                        <div className="label">Ciclo</div>
                        <div className="small">{cycleSeconds > 0 ? `${cycleSeconds} s` : '—'}</div>
                      </div>
                      <div>
                        <div className="label">Cavidades</div>
                        <div className="small">{cavities > 0 ? cavities : '—'}</div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="muted">Sem Programação</div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
