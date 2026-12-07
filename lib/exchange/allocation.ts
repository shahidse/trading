import { getPriceDecimals } from '@/lib/format'
import { round } from '@/lib/utils'

/**
 * Pure capital allocation and position-sizing calculators.
 * Implements the 1-2% risk-per-trade rule, ATR-based sizing, multi-tier take-profits,
 * and fixed USDT profit-goal level planning.
 */

export type RiskSizingParams = {
  accountEquityUsd: number
  /** Risk percentage of equity per trade (typically 1.0 to 2.0). */
  riskPercent?: number
  entryPrice: number
  stopLossPrice: number
  /** Hard cap on notional order size. */
  maxNotionalUsd?: number
  /** Exchange minimum order size (Binance spot min is typically $10). */
  minNotionalUsd?: number
}

export type RiskSizingResult = {
  riskUsd: number
  stopDistancePct: number
  notionalUsd: number
  quantityEth: number
  capped: boolean
}

/**
 * Calculates position size so that hitting the stop loss loses exactly `riskPercent` of equity.
 *
 * Formula:
 *   Risk USD = Account Equity * (Risk % / 100)
 *   Stop Distance % = |Entry - Stop| / Entry
 *   Notional USD = Risk USD / Stop Distance %
 */
export function calculateRiskBasedNotional(params: RiskSizingParams): RiskSizingResult {
  const {
    accountEquityUsd,
    riskPercent = 1.5,
    entryPrice,
    stopLossPrice,
    maxNotionalUsd = 100,
    minNotionalUsd = 10,
  } = params

  if (accountEquityUsd <= 0 || entryPrice <= 0 || stopLossPrice <= 0) {
    return { riskUsd: 0, stopDistancePct: 0, notionalUsd: 0, quantityEth: 0, capped: false }
  }

  const stopDistancePct = Math.abs(entryPrice - stopLossPrice) / entryPrice
  if (stopDistancePct === 0) {
    return { riskUsd: 0, stopDistancePct: 0, notionalUsd: 0, quantityEth: 0, capped: false }
  }

  const riskUsd = accountEquityUsd * (riskPercent / 100)
  const rawNotional = riskUsd / stopDistancePct

  let notionalUsd = rawNotional
  let capped = false

  if (notionalUsd > maxNotionalUsd) {
    notionalUsd = maxNotionalUsd
    capped = true
  }

  if (notionalUsd < minNotionalUsd) {
    notionalUsd = 0
  }

  const quantityEth = notionalUsd > 0 ? notionalUsd / entryPrice : 0

  return {
    riskUsd,
    stopDistancePct,
    notionalUsd: Number(notionalUsd.toFixed(2)),
    quantityEth: Number(quantityEth.toFixed(6)),
    capped,
  }
}

export type StagedTargetsResult = {
  stopDistance: number
  stopDistancePct: number
  tp1: number
  tp2: number
  tp1Ratio: number
  tp2Ratio: number
  tp1GainPct: number
  tp2GainPct: number
}

/**
 * Computes staged take-profit targets based on risk-reward multiples.
 * Default: TP1 at 1:1.5 R:R, TP2 at 1:2.6 R:R.
 */
export function calculateStagedTargets(
  entryPrice: number,
  stopLossPrice: number,
  ratio1: number = 1.5,
  ratio2: number = 2.6,
): StagedTargetsResult {
  const stopDistance = Math.abs(entryPrice - stopLossPrice)
  const stopDistancePct = (stopDistance / entryPrice) * 100

  const tp1 = entryPrice + ratio1 * stopDistance
  const tp2 = entryPrice + ratio2 * stopDistance

  const tp1GainPct = ((tp1 - entryPrice) / entryPrice) * 100
  const tp2GainPct = ((tp2 - entryPrice) / entryPrice) * 100

  return {
    stopDistance: Number(stopDistance.toFixed(2)),
    stopDistancePct: Number(stopDistancePct.toFixed(2)),
    tp1: Number(tp1.toFixed(2)),
    tp2: Number(tp2.toFixed(2)),
    tp1Ratio: ratio1,
    tp2Ratio: ratio2,
    tp1GainPct: Number(tp1GainPct.toFixed(2)),
    tp2GainPct: Number(tp2GainPct.toFixed(2)),
  }
}

export type CryptoPortfolioSleeve = {
  totalCryptoSleeveUsd: number
  btcSleeveUsd: number
  ethSleeveUsd: number
}

/**
 * Calculates macro portfolio sleeve (1-5% institutional allocation) and 70/30 BTC/ETH split.
 */
export function calculateMacroCryptoAllocation(
  totalNetWorthUsd: number,
  cryptoPercent: number = 5,
  btcRatio: number = 0.7,
): CryptoPortfolioSleeve {
  const totalCryptoSleeveUsd = totalNetWorthUsd * (cryptoPercent / 100)
  const btcSleeveUsd = totalCryptoSleeveUsd * btcRatio
  const ethSleeveUsd = totalCryptoSleeveUsd * (1 - btcRatio)

  return {
    totalCryptoSleeveUsd: Number(totalCryptoSleeveUsd.toFixed(2)),
    btcSleeveUsd: Number(btcSleeveUsd.toFixed(2)),
    ethSleeveUsd: Number(ethSleeveUsd.toFixed(2)),
  }
}

/** Key Ethereum structural levels (USD). */
export const ETH_KEY_LEVELS = {
  PIVOTAL_SUPPORT: 2400,
  EMA_SUPPORT_MIN: 2357,
  EMA_SUPPORT_MAX: 2370,
  FORMER_RESISTANCE: 2600,
  RANGE_TOP_MIN: 2808,
  RANGE_TOP_MAX: 2813,
  BREAKOUT_LEVEL: 2825,
} as const

export type TargetProfitMode = 'fixed-investment' | 'signal-targets'

export type TargetProfitPlanParams = {
  /** Desired profit amount in USDT (e.g. 3, 5, 10). */
  targetProfitUsd: number
  /** Capital to deploy in USDT when using 'fixed-investment' mode (e.g. 100). */
  investmentUsd: number
  /** Current or planned entry price of the asset. */
  entryPrice: number
  /** Optional signal/card stop-loss price. */
  signalStopLoss?: number | null
  /** Optional signal/card take-profit price. */
  signalTakeProfit?: number | null
  /** Reward:Risk ratio used to derive stop-loss in 'fixed-investment' mode (default 2.0). */
  riskRewardRatio?: number
  /** Round-trip spot fee percentage (e.g. 0.2 for 0.1% buy + 0.1% sell; default 0). */
  roundTripFeePct?: number
  /**
   * 'fixed-investment' — Keep investmentUsd fixed; derive exact Take Profit & Stop Loss prices for targetProfitUsd.
   * 'signal-targets'   — Keep signal TP & SL prices; derive required investment USDT & quantity for targetProfitUsd.
   */
  mode?: TargetProfitMode
}

export type TargetProfitPlanResult = {
  /** Effective calculation mode used. */
  mode: TargetProfitMode
  /** True if 'signal-targets' was requested but signal TP was unavailable, so it fell back to 'fixed-investment'. */
  fellBackToFixed: boolean
  /** Desired net profit in USDT. */
  targetProfitUsd: number
  /** Capital invested in USDT (configured investment or calculated required capital). */
  investmentUsd: number
  /** Asset quantity to buy at entry. */
  quantity: number
  /** Entry price. */
  entryPrice: number
  /** Calculated Take Profit price. */
  takeProfitPrice: number
  /** Calculated Stop Loss price. */
  stopLossPrice: number
  /** Required price rise percentage from entry to take profit. */
  requiredRisePct: number
  /** Stop-loss distance percentage below entry. */
  stopLossPct: number
  /** Potential loss in USDT if stop loss is hit (including fees). */
  riskUsd: number
  /** Estimated round-trip trading fee in USDT. */
  estimatedFeeUsd: number
  /** Effective Reward:Risk ratio (target distance / stop distance). */
  riskReward: number
  /** Optional advisory warning when the target requires an unusually large move. */
  warning?: string
}

function roundQuantity(qty: number): number {
  if (!Number.isFinite(qty) || qty <= 0) return 0
  if (qty >= 100) return round(qty, 2)
  if (qty >= 1) return round(qty, 4)
  if (qty >= 0.01) return round(qty, 5)
  return round(qty, 6)
}

/**
 * Pure calculator that turns a fixed USDT profit goal (e.g. earn $3 or $5 USDT)
 * into concrete Entry, Stop Loss, Take Profit, required % rise, risk in USDT,
 * and position quantity.
 */
export function calculateTargetProfitPlan(
  params: TargetProfitPlanParams,
): TargetProfitPlanResult | null {
  const {
    targetProfitUsd,
    investmentUsd,
    entryPrice,
    signalStopLoss = null,
    signalTakeProfit = null,
    riskRewardRatio,
    roundTripFeePct = 0,
    mode = 'fixed-investment',
  } = params

  if (
    !Number.isFinite(targetProfitUsd) ||
    targetProfitUsd <= 0 ||
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0
  ) {
    return null
  }

  const feeRate = Number.isFinite(roundTripFeePct) && roundTripFeePct > 0 ? roundTripFeePct / 100 : 0
  const dec = getPriceDecimals(entryPrice)

  // Determine effective Reward:Risk ratio
  let effectiveRR = 2.0
  if (riskRewardRatio != null && Number.isFinite(riskRewardRatio) && riskRewardRatio > 0) {
    effectiveRR = Math.min(Math.max(riskRewardRatio, 0.25), 20)
  } else if (
    signalTakeProfit != null &&
    signalStopLoss != null &&
    signalTakeProfit > entryPrice &&
    signalStopLoss > 0 &&
    signalStopLoss < entryPrice
  ) {
    const derived = (signalTakeProfit - entryPrice) / (entryPrice - signalStopLoss)
    if (Number.isFinite(derived) && derived > 0) {
      effectiveRR = Math.min(Math.max(derived, 0.5), 10)
    }
  }

  const hasValidSignalTp =
    signalTakeProfit != null &&
    Number.isFinite(signalTakeProfit) &&
    signalTakeProfit > entryPrice

  // Mode 2: Keep signal's exact TP & SL prices and solve for required USDT investment
  if (mode === 'signal-targets' && hasValidSignalTp) {
    const riseFraction = (signalTakeProfit! - entryPrice) / entryPrice
    const netRiseFraction = riseFraction - feeRate
    if (netRiseFraction <= 0) {
      return null
    }

    const requiredInvestment = targetProfitUsd / netRiseFraction
    const estimatedFeeUsd = requiredInvestment * feeRate
    const quantity = requiredInvestment / entryPrice

    const hasValidSignalSl =
      signalStopLoss != null &&
      Number.isFinite(signalStopLoss) &&
      signalStopLoss > 0 &&
      signalStopLoss < entryPrice

    const rawStopPrice = hasValidSignalSl
      ? signalStopLoss!
      : entryPrice * (1 - Math.min(riseFraction / effectiveRR, 0.95))

    const stopFraction = (entryPrice - rawStopPrice) / entryPrice
    const riskUsd = requiredInvestment * stopFraction + estimatedFeeUsd
    const actualRR = stopFraction > 0 ? riseFraction / stopFraction : effectiveRR

    return {
      mode: 'signal-targets',
      fellBackToFixed: false,
      targetProfitUsd: round(targetProfitUsd, 2),
      investmentUsd: round(requiredInvestment, 2),
      quantity: roundQuantity(quantity),
      entryPrice: round(entryPrice, dec),
      takeProfitPrice: round(signalTakeProfit!, dec),
      stopLossPrice: round(rawStopPrice, dec),
      requiredRisePct: round(riseFraction * 100, 2),
      stopLossPct: round(stopFraction * 100, 2),
      riskUsd: round(riskUsd, 2),
      estimatedFeeUsd: round(estimatedFeeUsd, 2),
      riskReward: round(actualRR, 2),
    }
  }

  // Mode 1 (default or fallback): Keep investmentUsd fixed and solve for custom TP & SL prices
  if (!Number.isFinite(investmentUsd) || investmentUsd <= 0) {
    return null
  }

  const estimatedFeeUsd = investmentUsd * feeRate
  const grossProfitNeeded = targetProfitUsd + estimatedFeeUsd
  const requiredRiseFraction = grossProfitNeeded / investmentUsd
  const rawTakeProfit = entryPrice * (1 + requiredRiseFraction)

  const rawStopFraction = requiredRiseFraction / effectiveRR
  const stopFraction = Math.min(rawStopFraction, 0.95)
  const rawStopLoss = entryPrice * (1 - stopFraction)

  const riskUsd = investmentUsd * stopFraction + estimatedFeeUsd
  const quantity = investmentUsd / entryPrice
  const requiredRisePct = round(requiredRiseFraction * 100, 2)

  let warning: string | undefined
  if (rawStopFraction >= 0.95) {
    warning = `Target requires +${requiredRisePct}% rise — stop loss clamped at −95%. Increase investment or lower target USDT.`
  } else if (requiredRisePct > 25) {
    warning = `Requires a +${requiredRisePct}% move on $${round(investmentUsd, 2)} capital — consider increasing investment or lowering target profit.`
  }

  return {
    mode: 'fixed-investment',
    fellBackToFixed: mode === 'signal-targets',
    targetProfitUsd: round(targetProfitUsd, 2),
    investmentUsd: round(investmentUsd, 2),
    quantity: roundQuantity(quantity),
    entryPrice: round(entryPrice, dec),
    takeProfitPrice: round(rawTakeProfit, dec),
    stopLossPrice: round(rawStopLoss, dec),
    requiredRisePct,
    stopLossPct: round(stopFraction * 100, 2),
    riskUsd: round(riskUsd, 2),
    estimatedFeeUsd: round(estimatedFeeUsd, 2),
    riskReward: round(stopFraction > 0 ? requiredRiseFraction / stopFraction : effectiveRR, 2),
    warning,
  }
}
