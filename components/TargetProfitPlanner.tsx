'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  calculateTargetProfitPlan,
  type TargetProfitMode,
} from '@/lib/exchange/allocation'
import { formatPrice } from '@/lib/format'
import { useTargetProfitConfig } from '@/hooks/useTargetProfitConfig'

const PROFIT_PRESETS = [3, 5, 10, 25]
const RR_PRESETS = [1.5, 2, 3]

function formatQty(qty: number): string {
  if (!Number.isFinite(qty) || qty <= 0) return '0'
  if (qty >= 1000) return qty.toLocaleString('en-US', { maximumFractionDigits: 2 })
  if (qty >= 1) return qty.toLocaleString('en-US', { maximumFractionDigits: 4 })
  return qty.toLocaleString('en-US', { maximumFractionDigits: 6 })
}

type TargetProfitPlannerProps = {
  /** Entry price to anchor the calculation (plan.levels.entry or live price). */
  entryPrice: number | null | undefined
  /** Optional signal stop-loss price (used in 'signal-targets' mode). */
  signalStopLoss?: number | null
  /** Optional signal take-profit price (used in 'signal-targets' mode). */
  signalTakeProfit?: number | null
  /** Trading pair symbol, e.g. 'ETH/USDT' (used for base coin label). */
  symbol?: string
}

/**
 * Full interactive USDT Profit Goal Planner embedded inside TradePlanCard.
 * Lets the user set a target USDT profit (e.g. $3 or $5 USDT) and immediately
 * displays Entry, Stop Loss, Take Profit, Required Rise %, Risk in USDT, and Quantity.
 */
export function TargetProfitPlanner({
  entryPrice,
  signalStopLoss = null,
  signalTakeProfit = null,
  symbol = 'ETH/USDT',
}: TargetProfitPlannerProps) {
  const { config, updateConfig } = useTargetProfitConfig()
  const [showControls, setShowControls] = useState(false)
  const [profitDraft, setProfitDraft] = useState(String(config.targetProfitUsd))
  const [investDraft, setInvestDraft] = useState(String(config.investmentUsd))

  useEffect(() => {
    setProfitDraft(String(config.targetProfitUsd))
  }, [config.targetProfitUsd])

  useEffect(() => {
    setInvestDraft(String(config.investmentUsd))
  }, [config.investmentUsd])

  const baseCoin = symbol.split('/')[0] || 'ETH'
  const hasSignalTargets =
    entryPrice != null &&
    entryPrice > 0 &&
    signalTakeProfit != null &&
    signalTakeProfit > entryPrice

  const result = useMemo(() => {
    if (!entryPrice || !Number.isFinite(entryPrice) || entryPrice <= 0) return null
    return calculateTargetProfitPlan({
      targetProfitUsd: config.targetProfitUsd,
      investmentUsd: config.investmentUsd,
      entryPrice,
      signalStopLoss,
      signalTakeProfit,
      riskRewardRatio: config.riskRewardRatio,
      roundTripFeePct: config.includeFees ? 0.2 : 0,
      mode: config.mode,
    })
  }, [config, entryPrice, signalStopLoss, signalTakeProfit])

  if (!entryPrice || entryPrice <= 0) return null

  return (
    <div className="mt-4 rounded-xl border border-emerald-500/30 bg-surface-2/85 p-3.5 space-y-3">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-bold uppercase tracking-wider text-ink flex items-center gap-1.5">
            <span>🎯</span>
            <span>USDT Profit Goal Plan</span>
          </span>
          <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-bold text-up">
            Earn +${config.targetProfitUsd} USDT
          </span>
          {result && (
            <span className="rounded-full border border-line bg-surface px-2 py-0.5 text-[10px] font-semibold text-muted">
              {result.mode === 'signal-targets'
                ? `Need $${result.investmentUsd.toLocaleString()} USDT`
                : `On $${result.investmentUsd.toLocaleString()} USDT`}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setShowControls((v) => !v)}
          className="rounded-lg border border-line bg-surface px-2.5 py-1 text-[11px] font-semibold text-muted hover:border-accent hover:text-ink transition"
        >
          {showControls ? 'Hide Config ▲' : '⚙ Configure Goal ▼'}
        </button>
      </div>

      {/* Quick Inline Presets & Inputs (Always fast to adjust) */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <div className="flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2 py-1">
          <span className="text-[11px] font-semibold text-subtle">Target:</span>
          <span className="text-xs font-bold text-up">$</span>
          <input
            type="number"
            min={0.5}
            step={0.5}
            aria-label="Target profit in USDT"
            value={profitDraft}
            onChange={(e) => {
              setProfitDraft(e.target.value)
              const val = Number(e.target.value)
              if (Number.isFinite(val) && val > 0) {
                updateConfig({ targetProfitUsd: val })
              }
            }}
            onBlur={() => setProfitDraft(String(config.targetProfitUsd))}
            className="w-14 bg-transparent font-mono text-xs font-bold text-ink focus:outline-none"
          />
          <span className="text-[10px] font-semibold text-subtle">USDT</span>
        </div>

        {/* Preset Quick Chips ($3, $5, $10, $25) */}
        <div className="flex items-center gap-1">
          {PROFIT_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => updateConfig({ targetProfitUsd: preset })}
              className={`rounded-md px-2 py-1 text-[11px] font-bold transition ${
                config.targetProfitUsd === preset
                  ? 'bg-emerald-500 text-white shadow-xs'
                  : 'border border-line bg-surface text-muted hover:text-ink'
              }`}
            >
              +${preset}
            </button>
          ))}
        </div>

        {/* Capital Input (editable when in fixed-investment mode) */}
        {config.mode === 'fixed-investment' && (
          <div className="flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2 py-1">
            <span className="text-[11px] font-semibold text-subtle">Invest:</span>
            <span className="text-xs font-bold text-muted">$</span>
            <input
              type="number"
              min={1}
              step={10}
              aria-label="Investment capital in USDT"
              value={investDraft}
              onChange={(e) => {
                setInvestDraft(e.target.value)
                const val = Number(e.target.value)
                if (Number.isFinite(val) && val > 0) {
                  updateConfig({ investmentUsd: val })
                }
              }}
              onBlur={() => setInvestDraft(String(config.investmentUsd))}
              className="w-16 bg-transparent font-mono text-xs font-bold text-ink focus:outline-none"
            />
            <span className="text-[10px] font-semibold text-subtle">USDT</span>
          </div>
        )}
      </div>

      {/* Expanded Config Drawer: Mode, Risk:Reward, Fee toggle */}
      {showControls && (
        <div className="rounded-xl border border-line bg-surface p-3 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-subtle">
              Calculation Mode
            </span>
            <div className="flex items-center gap-1 rounded-lg border border-line bg-surface-2 p-0.5">
              {(
                [
                  { id: 'fixed-investment', label: 'By Investment ($)' },
                  { id: 'signal-targets', label: 'By Signal %' },
                ] as { id: TargetProfitMode; label: string }[]
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => updateConfig({ mode: m.id })}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition ${
                    config.mode === m.id
                      ? 'bg-accent text-white shadow-xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {config.mode === 'fixed-investment' && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-subtle">
                Goal Risk : Reward (for Stop Loss)
              </span>
              <div className="flex items-center gap-1">
                {RR_PRESETS.map((rr) => (
                  <button
                    key={rr}
                    type="button"
                    onClick={() => updateConfig({ riskRewardRatio: rr })}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-bold transition ${
                      config.riskRewardRatio === rr
                        ? 'bg-accent text-white'
                        : 'border border-line bg-surface-2 text-muted hover:text-ink'
                    }`}
                  >
                    {rr}:1
                  </button>
                ))}
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 text-[11px] text-muted cursor-pointer pt-1 border-t border-line-soft">
            <input
              type="checkbox"
              checked={config.includeFees}
              onChange={(e) => updateConfig({ includeFees: e.target.checked })}
              className="h-3.5 w-3.5 rounded border-line accent-emerald-500"
            />
            <span>Include 0.2% Binance Spot round-trip fee (0.1% buy + 0.1% sell)</span>
          </label>
        </div>
      )}

      {/* Calculated Entry, Stop Loss, Take Profit & Position Info */}
      {result ? (
        <>
          <div className="grid grid-cols-2 gap-2.5 xl:grid-cols-4">
            <div className="rounded-xl border border-line bg-surface p-2.5">
              <p className="text-[10px] uppercase tracking-wide text-subtle">Entry</p>
              <p className="mt-0.5 text-sm sm:text-base font-bold text-ink font-mono">
                {formatPrice(result.entryPrice)}
              </p>
              <p className="mt-0.5 text-[11px] text-subtle truncate">
                {formatQty(result.quantity)} {baseCoin} (${result.investmentUsd.toLocaleString()})
              </p>
            </div>

            <div className="rounded-xl border border-rose-500/25 bg-rose-500/5 p-2.5">
              <p className="text-[10px] uppercase tracking-wide text-rose-500/90">Stop loss</p>
              <p className="mt-0.5 text-sm sm:text-base font-bold text-down font-mono">
                {formatPrice(result.stopLossPrice)}
              </p>
              <p className="mt-0.5 text-[11px] text-subtle">
                −{result.stopLossPct}% · <span className="font-semibold text-down">−${result.riskUsd}</span>
              </p>
            </div>

            <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-2.5">
              <p className="text-[10px] uppercase tracking-wide text-emerald-500/90">Take profit</p>
              <p className="mt-0.5 text-sm sm:text-base font-bold text-up font-mono">
                {formatPrice(result.takeProfitPrice)}
              </p>
              <p className="mt-0.5 text-[11px] text-subtle">
                +{result.requiredRisePct}% · <span className="font-semibold text-up">+${result.targetProfitUsd}</span>
              </p>
            </div>

            <div className="rounded-xl border border-line bg-surface p-2.5">
              <p className="text-[10px] uppercase tracking-wide text-subtle">Reward : risk</p>
              <p className="mt-0.5 text-sm sm:text-base font-bold text-ink font-mono">
                {result.riskReward} : 1
              </p>
              <p className="mt-0.5 text-[11px] text-subtle">
                {config.includeFees
                  ? `incl. $${result.estimatedFeeUsd} fee`
                  : `risk $${result.riskUsd} → +$${result.targetProfitUsd}`}
              </p>
            </div>
          </div>

          {result.fellBackToFixed && !hasSignalTargets && (
            <p className="text-[11px] text-subtle">
              ℹ️ No active signal target right now — showing levels based on your ${result.investmentUsd} USDT investment.
            </p>
          )}

          {result.warning && (
            <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-warn">
              ⚠️ {result.warning}
            </p>
          )}
        </>
      ) : (
        <p className="text-xs text-subtle">
          Enter a positive Target Profit (USDT) and Investment amount to calculate levels.
        </p>
      )}
    </div>
  )
}

/**
 * Compact inline toolbar for setting Target Profit (USDT) & Investment (USDT)
 * inside HotCoinsRadar and FutureGainersPredictor. Changes stay synced globally.
 */
export function TargetProfitConfigBar({ label = 'USDT Profit Goal' }: { label?: string }) {
  const { config, updateConfig } = useTargetProfitConfig()
  const [profitDraft, setProfitDraft] = useState(String(config.targetProfitUsd))
  const [investDraft, setInvestDraft] = useState(String(config.investmentUsd))

  useEffect(() => {
    setProfitDraft(String(config.targetProfitUsd))
  }, [config.targetProfitUsd])

  useEffect(() => {
    setInvestDraft(String(config.investmentUsd))
  }, [config.investmentUsd])

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs">
      <span className="font-bold text-ink flex items-center gap-1 shrink-0">
        <span>🎯</span>
        <span>{label}:</span>
      </span>

      <div className="flex items-center gap-1 rounded-lg border border-line bg-surface px-2 py-0.5">
        <span className="text-[11px] text-subtle">Earn</span>
        <span className="font-bold text-up">$</span>
        <input
          type="number"
          min={0.5}
          step={0.5}
          aria-label="Target profit USDT"
          value={profitDraft}
          onChange={(e) => {
            setProfitDraft(e.target.value)
            const val = Number(e.target.value)
            if (Number.isFinite(val) && val > 0) updateConfig({ targetProfitUsd: val })
          }}
          onBlur={() => setProfitDraft(String(config.targetProfitUsd))}
          className="w-12 bg-transparent font-mono text-xs font-bold text-ink focus:outline-none"
        />
        <span className="text-[10px] text-subtle">USDT</span>
      </div>

      <div className="flex items-center gap-1">
        {PROFIT_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            onClick={() => updateConfig({ targetProfitUsd: preset })}
            className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold transition ${
              config.targetProfitUsd === preset
                ? 'bg-emerald-500 text-white'
                : 'border border-line bg-surface text-muted hover:text-ink'
            }`}
          >
            +${preset}
          </button>
        ))}
      </div>

      {config.mode === 'fixed-investment' && (
        <div className="flex items-center gap-1 rounded-lg border border-line bg-surface px-2 py-0.5">
          <span className="text-[11px] text-subtle">Capital</span>
          <span className="font-bold text-muted">$</span>
          <input
            type="number"
            min={1}
            step={10}
            aria-label="Investment capital USDT"
            value={investDraft}
            onChange={(e) => {
              setInvestDraft(e.target.value)
              const val = Number(e.target.value)
              if (Number.isFinite(val) && val > 0) updateConfig({ investmentUsd: val })
            }}
            onBlur={() => setInvestDraft(String(config.investmentUsd))}
            className="w-14 bg-transparent font-mono text-xs font-bold text-ink focus:outline-none"
          />
        </div>
      )}

      <div className="flex items-center gap-0.5 rounded-lg border border-line bg-surface p-0.5 ml-auto">
        <button
          type="button"
          onClick={() => updateConfig({ mode: 'fixed-investment' })}
          className={`rounded-md px-2 py-0.5 text-[10px] font-bold transition ${
            config.mode === 'fixed-investment'
              ? 'bg-accent text-white'
              : 'text-muted hover:text-ink'
          }`}
          title="Keep your capital fixed and compute custom TP & SL prices to earn your target USDT"
        >
          Fixed Capital
        </button>
        <button
          type="button"
          onClick={() => updateConfig({ mode: 'signal-targets' })}
          className={`rounded-md px-2 py-0.5 text-[10px] font-bold transition ${
            config.mode === 'signal-targets'
              ? 'bg-accent text-white'
              : 'text-muted hover:text-ink'
          }`}
          title="Use the coin's projected TP & SL and compute required capital to earn your target USDT"
        >
          Signal %
        </button>
      </div>
    </div>
  )
}

type TargetProfitMiniSummaryProps = {
  entryPrice: number
  signalStopLoss?: number | null
  signalTakeProfit?: number | null
  baseCoin: string
}

/**
 * Compact card-level summary showing exact Entry, Take Profit, Stop Loss, and Capital/Qty
 * to earn the user's configured USDT profit goal on a Hot Coin or AI Prediction card.
 */
export function TargetProfitMiniSummary({
  entryPrice,
  signalStopLoss = null,
  signalTakeProfit = null,
  baseCoin,
}: TargetProfitMiniSummaryProps) {
  const { config } = useTargetProfitConfig()

  const plan = useMemo(
    () =>
      calculateTargetProfitPlan({
        targetProfitUsd: config.targetProfitUsd,
        investmentUsd: config.investmentUsd,
        entryPrice,
        signalStopLoss,
        signalTakeProfit,
        riskRewardRatio: config.riskRewardRatio,
        roundTripFeePct: config.includeFees ? 0.2 : 0,
        mode: config.mode,
      }),
    [config, entryPrice, signalStopLoss, signalTakeProfit],
  )

  if (!plan) return null

  return (
    <div className="mt-2 rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-2 space-y-1.5 text-[10px]">
      <div className="flex items-center justify-between gap-1">
        <span className="font-bold text-up flex items-center gap-1">
          <span>🎯</span>
          <span>Goal: +${plan.targetProfitUsd} USDT</span>
        </span>
        <span className="font-mono font-semibold text-muted">
          {plan.mode === 'signal-targets' ? 'Invest' : 'Capital'} ${plan.investmentUsd.toLocaleString()} ({formatQty(plan.quantity)} {baseCoin})
        </span>
      </div>

      <div className="grid grid-cols-3 gap-1 font-mono">
        <div className="rounded border border-line/70 bg-surface/80 px-1.5 py-1">
          <span className="block text-[9px] text-subtle font-sans">Entry</span>
          <span className="font-bold text-ink">{formatPrice(plan.entryPrice)}</span>
        </div>
        <div className="rounded border border-rose-500/25 bg-rose-500/5 px-1.5 py-1">
          <span className="block text-[9px] text-rose-500/90 font-sans">
            SL (−{plan.stopLossPct}%)
          </span>
          <span className="font-bold text-down">{formatPrice(plan.stopLossPrice)}</span>
          <span className="block text-[9px] text-down/80">−${plan.riskUsd}</span>
        </div>
        <div className="rounded border border-emerald-500/25 bg-emerald-500/5 px-1.5 py-1">
          <span className="block text-[9px] text-emerald-500/90 font-sans">
            TP (+{plan.requiredRisePct}%)
          </span>
          <span className="font-bold text-up">{formatPrice(plan.takeProfitPrice)}</span>
          <span className="block text-[9px] text-up/90">+${plan.targetProfitUsd}</span>
        </div>
      </div>
    </div>
  )
}
