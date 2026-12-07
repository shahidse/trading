import { describe, expect, it } from 'vitest'
import {
  calculateMacroCryptoAllocation,
  calculateRiskBasedNotional,
  calculateStagedTargets,
  calculateTargetProfitPlan,
  ETH_KEY_LEVELS,
} from '@/lib/exchange/allocation'

describe('Capital Allocation & Sizing Engine', () => {
  it('calculates position size based on 1.5% account risk', () => {
    // $10,000 account, entry 2500, stop 2375 (5% stop distance).
    // Risk = $150.
    // Raw notional = 150 / 0.05 = $3000.
    // With maxNotionalUsd cap set to $5000:
    const result = calculateRiskBasedNotional({
      accountEquityUsd: 10000,
      riskPercent: 1.5,
      entryPrice: 2500,
      stopLossPrice: 2375,
      maxNotionalUsd: 5000,
    })

    expect(result.riskUsd).toBe(150)
    expect(result.stopDistancePct).toBeCloseTo(0.05, 4)
    expect(result.notionalUsd).toBe(3000)
    expect(result.quantityEth).toBeCloseTo(1.2, 3)
    expect(result.capped).toBe(false)
  })

  it('respects hard maxNotionalUsd ceiling cap', () => {
    const result = calculateRiskBasedNotional({
      accountEquityUsd: 10000,
      riskPercent: 1.5,
      entryPrice: 2500,
      stopLossPrice: 2450, // 2% stop -> raw notional = $7500
      maxNotionalUsd: 500, // Hard ceiling
    })

    expect(result.notionalUsd).toBe(500)
    expect(result.capped).toBe(true)
  })

  it('refuses sizes below minimum exchange notional', () => {
    const result = calculateRiskBasedNotional({
      accountEquityUsd: 100,
      riskPercent: 1.0, // $1 risk
      entryPrice: 2500,
      stopLossPrice: 2000, // 20% stop -> $5 notional
      minNotionalUsd: 10,
    })

    expect(result.notionalUsd).toBe(0)
    expect(result.quantityEth).toBe(0)
  })

  it('calculates staged take-profit targets for 1:1.5 and 1:2.6 ratios', () => {
    // Entry 2500, Stop 2400 (stop distance 100 = 4%)
    // TP1 = 2500 + 1.5 * 100 = 2650 (+6%)
    // TP2 = 2500 + 2.6 * 100 = 2760 (+10.4%)
    const staged = calculateStagedTargets(2500, 2400, 1.5, 2.6)

    expect(staged.stopDistance).toBe(100)
    expect(staged.stopDistancePct).toBe(4)
    expect(staged.tp1).toBe(2650)
    expect(staged.tp2).toBe(2760)
    expect(staged.tp1GainPct).toBe(6)
    expect(staged.tp2GainPct).toBe(10.4)
  })

  it('calculates institutional portfolio crypto split (5% total, 70/30 BTC/ETH)', () => {
    // $100,000 total net worth
    // 5% crypto = $5,000
    // 70% BTC = $3,500
    // 30% ETH = $1,500
    const alloc = calculateMacroCryptoAllocation(100000, 5, 0.7)

    expect(alloc.totalCryptoSleeveUsd).toBe(5000)
    expect(alloc.btcSleeveUsd).toBe(3500)
    expect(alloc.ethSleeveUsd).toBe(1500)
  })

  it('provides reference ETH structural key levels', () => {
    expect(ETH_KEY_LEVELS.PIVOTAL_SUPPORT).toBe(2400)
    expect(ETH_KEY_LEVELS.BREAKOUT_LEVEL).toBe(2825)
  })
})

describe('Target Profit (USDT Goal) Plan Calculator', () => {
  it('computes Entry, Take Profit, Stop Loss, rise %, risk $, and quantity for $5 USDT goal on $100 investment', () => {
    const plan = calculateTargetProfitPlan({
      targetProfitUsd: 5,
      investmentUsd: 100,
      entryPrice: 2500,
      riskRewardRatio: 2.0,
      roundTripFeePct: 0,
      mode: 'fixed-investment',
    })

    expect(plan).not.toBeNull()
    expect(plan!.mode).toBe('fixed-investment')
    expect(plan!.entryPrice).toBe(2500)
    expect(plan!.takeProfitPrice).toBe(2625) // +5%
    expect(plan!.stopLossPrice).toBe(2437.5) // -2.5% (2:1 R:R)
    expect(plan!.requiredRisePct).toBe(5)
    expect(plan!.stopLossPct).toBe(2.5)
    expect(plan!.riskUsd).toBe(2.5)
    expect(plan!.quantity).toBe(0.04)
    expect(plan!.riskReward).toBe(2)
    expect(plan!.warning).toBeUndefined()
  })

  it('adjusts TP and SL accurately when 0.2% round-trip spot fees are included', () => {
    const plan = calculateTargetProfitPlan({
      targetProfitUsd: 3,
      investmentUsd: 100,
      entryPrice: 2000,
      riskRewardRatio: 2.0,
      roundTripFeePct: 0.2,
      mode: 'fixed-investment',
    })

    expect(plan).not.toBeNull()
    // $0.20 fee -> gross needed = $3.20 (+3.20%)
    expect(plan!.estimatedFeeUsd).toBe(0.2)
    expect(plan!.requiredRisePct).toBe(3.2)
    expect(plan!.takeProfitPrice).toBe(2064)
    // SL = -1.6% -> 2000 * 0.984 = 1968, risk = $1.60 + $0.20 fee = $1.80
    expect(plan!.stopLossPct).toBe(1.6)
    expect(plan!.stopLossPrice).toBe(1968)
    expect(plan!.riskUsd).toBe(1.8)
  })

  it('computes required USDT investment when using signal-targets mode', () => {
    const plan = calculateTargetProfitPlan({
      targetProfitUsd: 5,
      investmentUsd: 100,
      entryPrice: 2500,
      signalStopLoss: 2450, // -2%
      signalTakeProfit: 2600, // +4%
      roundTripFeePct: 0,
      mode: 'signal-targets',
    })

    expect(plan).not.toBeNull()
    expect(plan!.mode).toBe('signal-targets')
    expect(plan!.fellBackToFixed).toBe(false)
    // To make $5 on a +4% rise, invest $125 (0.05 ETH); SL risk = 2% of $125 = $2.50
    expect(plan!.investmentUsd).toBe(125)
    expect(plan!.quantity).toBe(0.05)
    expect(plan!.takeProfitPrice).toBe(2600)
    expect(plan!.stopLossPrice).toBe(2450)
    expect(plan!.requiredRisePct).toBe(4)
    expect(plan!.stopLossPct).toBe(2)
    expect(plan!.riskUsd).toBe(2.5)
    expect(plan!.riskReward).toBe(2)
  })

  it('falls back cleanly to fixed-investment mode when signal-targets has no signal TP', () => {
    const plan = calculateTargetProfitPlan({
      targetProfitUsd: 3,
      investmentUsd: 100,
      entryPrice: 100,
      signalTakeProfit: null,
      signalStopLoss: null,
      riskRewardRatio: 2.0,
      mode: 'signal-targets',
    })

    expect(plan).not.toBeNull()
    expect(plan!.mode).toBe('fixed-investment')
    expect(plan!.fellBackToFixed).toBe(true)
    expect(plan!.takeProfitPrice).toBe(103)
    expect(plan!.stopLossPrice).toBe(98.5)
  })

  it('preserves high decimal precision for low-priced altcoins and memes (e.g. DOGE, PEPE)', () => {
    const dogePlan = calculateTargetProfitPlan({
      targetProfitUsd: 5,
      investmentUsd: 100,
      entryPrice: 0.0845,
      riskRewardRatio: 2.0,
    })

    expect(dogePlan).not.toBeNull()
    expect(dogePlan!.takeProfitPrice).toBeGreaterThan(0.0845)
    expect(dogePlan!.stopLossPrice).toBeLessThan(0.0845)
    expect(dogePlan!.takeProfitPrice).toBeCloseTo(0.0887, 4)
    expect(dogePlan!.stopLossPrice).toBeCloseTo(0.0824, 4)

    const pepePlan = calculateTargetProfitPlan({
      targetProfitUsd: 3,
      investmentUsd: 100,
      entryPrice: 0.0000125,
      riskRewardRatio: 2.0,
    })

    expect(pepePlan).not.toBeNull()
    expect(pepePlan!.takeProfitPrice).toBeGreaterThan(0.0000125)
    expect(pepePlan!.stopLossPrice).toBeLessThan(0.0000125)
  })

  it('emits an advisory warning when the target requires a >25% move', () => {
    const plan = calculateTargetProfitPlan({
      targetProfitUsd: 10,
      investmentUsd: 20, // requires +50% move
      entryPrice: 100,
      riskRewardRatio: 2.0,
    })

    expect(plan).not.toBeNull()
    expect(plan!.requiredRisePct).toBe(50)
    expect(plan!.warning).toBeDefined()
  })

  it('returns null on invalid non-positive inputs', () => {
    expect(
      calculateTargetProfitPlan({ targetProfitUsd: 0, investmentUsd: 100, entryPrice: 2500 }),
    ).toBeNull()
    expect(
      calculateTargetProfitPlan({ targetProfitUsd: 5, investmentUsd: 0, entryPrice: 2500 }),
    ).toBeNull()
    expect(
      calculateTargetProfitPlan({ targetProfitUsd: 5, investmentUsd: 100, entryPrice: 0 }),
    ).toBeNull()
  })
})
