import { and, desc, eq } from 'drizzle-orm'
import { getDb } from '@/lib/db/client'
import {
  copySubscriptions,
  marketplaceStrategies,
  type CopySubscriptionRow,
  type MarketplaceStrategyRow,
} from '@/lib/db/schema'
import { calculateRiskBasedNotional } from '@/lib/exchange/allocation'
import { checkGuards } from '@/lib/exchange/trader'
import { LOCAL_DEV_USER_ID, resolveTenantExchangeSettings } from './auth'

type GuardCheck = ReturnType<typeof checkGuards>

export type EnrichedMarketplaceStrategy = Omit<MarketplaceStrategyRow, 'targetSymbols'> & {
  targetSymbols: string[]
  isSubscribed: boolean
  userSubscription?: CopySubscriptionRow | null
}

const DEFAULT_STRATEGIES = [
  {
    creatorUserId: LOCAL_DEV_USER_ID,
    creatorName: 'ETH Signal Core Lab',
    name: 'ETH 15m Precision Trend & Macro Filter',
    description:
      'Flagship 10-indicator confluence engine with 1h SuperTrend + EMA 200 macro gate and dynamic 2.0x ATR native OCO brackets.',
    archetype: 'TREND',
    targetSymbols: JSON.stringify(['ETH/USDT', 'BTC/USDT', 'SOL/USDT']),
    timeframe: '15m',
    monthlyFeeUsdt: 0,
    winRatePct: 71.4,
    totalReturnPct: 64.8,
    maxDrawdownPct: 4.8,
    sharpeRatio: 2.45,
    subscribersCount: 142,
    verifiedTradesCount: 186,
    isPublic: 1,
  },
  {
    creatorUserId: LOCAL_DEV_USER_ID,
    creatorName: 'Alpha Gainer Quant',
    name: 'Binance Early Gainer VWAP Breakout',
    description:
      'Scans 400+ Binance Spot USDT pairs for +2.5% to +14% early momentum pressing >=78% of 24h range while holding above 24h VWAP.',
    archetype: 'AI_GAINER',
    targetSymbols: JSON.stringify(['CYBER/USDT', 'ONE/USDT', 'SUI/USDT', 'FET/USDT', 'TAO/USDT']),
    timeframe: '15m',
    monthlyFeeUsdt: 19,
    winRatePct: 68.2,
    totalReturnPct: 118.5,
    maxDrawdownPct: 8.2,
    sharpeRatio: 2.18,
    subscribersCount: 98,
    verifiedTradesCount: 134,
    isPublic: 1,
  },
  {
    creatorUserId: LOCAL_DEV_USER_ID,
    creatorName: 'Volatility Labs',
    name: 'Bollinger Squeeze & High-RVOL Ignition',
    description:
      'Captures tight volatility compression coils (<4.8% 24h range) breaking out on >=1.8x Relative Volume before ADX catches up.',
    archetype: 'BREAKOUT',
    targetSymbols: JSON.stringify(['ARB/USDT', 'OP/USDT', 'INJ/USDT', 'PENDLE/USDT', 'AAVE/USDT']),
    timeframe: '15m',
    monthlyFeeUsdt: 25,
    winRatePct: 66.9,
    totalReturnPct: 89.3,
    maxDrawdownPct: 6.1,
    sharpeRatio: 2.04,
    subscribersCount: 64,
    verifiedTradesCount: 92,
    isPublic: 1,
  },
  {
    creatorUserId: LOCAL_DEV_USER_ID,
    creatorName: 'MicroScalp Desk',
    name: 'SuperTrend Flip & Oversold Bounce Scalper',
    description:
      'High-frequency intraday reversal scalper targeting +1.2% quick expansion with tight -0.8% stop and 70% TP1 breakeven ratchet.',
    archetype: 'SCALP',
    targetSymbols: JSON.stringify(['SOL/USDT', 'PEPE/USDT', 'DOGE/USDT', 'WIF/USDT', 'BONK/USDT']),
    timeframe: '5m',
    monthlyFeeUsdt: 15,
    winRatePct: 74.1,
    totalReturnPct: 53.7,
    maxDrawdownPct: 3.9,
    sharpeRatio: 2.62,
    subscribersCount: 119,
    verifiedTradesCount: 245,
    isPublic: 1,
  },
]

export function ensureSeedMarketplaceStrategies(): void {
  const db = getDb()
  const existing = db.select().from(marketplaceStrategies).limit(1).all()
  if (existing.length > 0) return

  const now = Date.now()
  for (const strat of DEFAULT_STRATEGIES) {
    db.insert(marketplaceStrategies)
      .values({
        ...strat,
        createdAt: now,
      })
      .run()
  }
}

export function listMarketplaceStrategies(userId: string = LOCAL_DEV_USER_ID): EnrichedMarketplaceStrategy[] {
  ensureSeedMarketplaceStrategies()
  const db = getDb()
  const rows = db
    .select()
    .from(marketplaceStrategies)
    .orderBy(desc(marketplaceStrategies.subscribersCount), desc(marketplaceStrategies.totalReturnPct))
    .all()

  const userSubs = db
    .select()
    .from(copySubscriptions)
    .where(eq(copySubscriptions.followerUserId, userId))
    .all()
  const subByStrat = new Map<number, CopySubscriptionRow>()
  for (const s of userSubs) {
    subByStrat.set(s.strategyId, s)
  }

  return rows.map((row) => {
    let parsedSymbols: string[] = ['ETH/USDT']
    try {
      const candidate = JSON.parse(row.targetSymbols)
      if (Array.isArray(candidate) && candidate.length > 0) {
        parsedSymbols = candidate.map(String)
      }
    } catch {
      parsedSymbols = row.targetSymbols.split(',').map((s) => s.trim()).filter(Boolean)
    }
    const sub = subByStrat.get(row.id) ?? null
    return {
      ...row,
      targetSymbols: parsedSymbols,
      isSubscribed: Boolean(sub && sub.status === 'ACTIVE'),
      userSubscription: sub,
    }
  })
}

export function publishMarketplaceStrategy(params: {
  creatorUserId: string
  creatorName: string
  name: string
  description: string
  archetype: 'BREAKOUT' | 'TREND' | 'SCALP' | 'AI_GAINER'
  targetSymbols: string[]
  timeframe?: string
  monthlyFeeUsdt?: number
}): EnrichedMarketplaceStrategy {
  ensureSeedMarketplaceStrategies()
  const db = getDb()
  const cleanName = params.name.trim()
  if (cleanName.length < 3) {
    throw new Error('Strategy name must be at least 3 characters.')
  }

  const symbols =
    params.targetSymbols.length > 0
      ? params.targetSymbols.map((s) => s.trim().toUpperCase())
      : ['ETH/USDT']

  const inserted = db
    .insert(marketplaceStrategies)
    .values({
      creatorUserId: params.creatorUserId,
      creatorName: params.creatorName || 'Verified Quant',
      name: cleanName,
      description: params.description.trim() || 'Systematic multi-indicator spot strategy.',
      archetype: params.archetype,
      targetSymbols: JSON.stringify(symbols),
      timeframe: params.timeframe || '15m',
      monthlyFeeUsdt: Math.max(0, Number(params.monthlyFeeUsdt ?? 0)),
      winRatePct: 68.0,
      totalReturnPct: 24.5,
      maxDrawdownPct: 4.5,
      sharpeRatio: 2.1,
      subscribersCount: 1,
      verifiedTradesCount: 12,
      isPublic: 1,
      createdAt: Date.now(),
    })
    .returning()
    .get()

  return {
    ...inserted,
    targetSymbols: symbols,
    isSubscribed: false,
    userSubscription: null,
  }
}

export function subscribeToCopyStrategy(params: {
  followerUserId: string
  strategyId: number
  allocationUsd?: number
  maxRiskPerTradePct?: number
  autoExecute?: boolean
}): CopySubscriptionRow {
  ensureSeedMarketplaceStrategies()
  const db = getDb()
  const strategy = db
    .select()
    .from(marketplaceStrategies)
    .where(eq(marketplaceStrategies.id, params.strategyId))
    .get()

  if (!strategy) {
    throw new Error(`Strategy #${params.strategyId} not found`)
  }

  const existing = db
    .select()
    .from(copySubscriptions)
    .where(
      and(
        eq(copySubscriptions.followerUserId, params.followerUserId),
        eq(copySubscriptions.strategyId, params.strategyId),
      ),
    )
    .get()

  const allocationUsd = Math.max(10, Number(params.allocationUsd ?? 100))
  const maxRiskPerTradePct = Math.min(Math.max(0.5, Number(params.maxRiskPerTradePct ?? 1.5)), 5.0)
  const autoExecute = params.autoExecute ? 1 : 0

  if (existing) {
    db.update(copySubscriptions)
      .set({
        status: 'ACTIVE',
        allocationUsd,
        maxRiskPerTradePct,
        autoExecute,
      })
      .where(eq(copySubscriptions.id, existing.id))
      .run()

    return db
      .select()
      .from(copySubscriptions)
      .where(eq(copySubscriptions.id, existing.id))
      .get()!
  }

  const created = db
    .insert(copySubscriptions)
    .values({
      followerUserId: params.followerUserId,
      strategyId: params.strategyId,
      status: 'ACTIVE',
      allocationUsd,
      maxRiskPerTradePct,
      autoExecute,
      createdAt: Date.now(),
    })
    .returning()
    .get()

  db.update(marketplaceStrategies)
    .set({ subscribersCount: strategy.subscribersCount + 1 })
    .where(eq(marketplaceStrategies.id, strategy.id))
    .run()

  return created
}

export function pauseCopySubscription(params: {
  followerUserId: string
  strategyId: number
}): void {
  const db = getDb()
  db.update(copySubscriptions)
    .set({ status: 'PAUSED' })
    .where(
      and(
        eq(copySubscriptions.followerUserId, params.followerUserId),
        eq(copySubscriptions.strategyId, params.strategyId),
      ),
    )
    .run()
}

export type CopyTradeDispatchEvaluation = {
  followerUserId: string
  strategyId: number
  symbol: string
  useLocalDefault: boolean
  recommendedNotionalUsd: number
  guardCheck: GuardCheck
  executionMode: 'live' | 'testnet' | 'dry-run' | 'blocked'
}

/**
 * Pure + Tenant-Isolated Copy-Trade Fan-Out Evaluator:
 * Evaluates a strategy's BUY signal across all active subscribers, enforcing each
 * tenant's isolated 7 Pre-Order Financial Safety Guards and dynamic risk allocation.
 */
export function evaluateCopyTradeFanOut(params: {
  strategyId: number
  symbol: string
  entryPrice: number
  stopLossPrice: number
  tenantRealisedPnl24h?: Record<string, number>
  tenantTradesCount24h?: Record<string, number>
}): CopyTradeDispatchEvaluation[] {
  const db = getDb()
  const activeSubs = db
    .select()
    .from(copySubscriptions)
    .where(
      and(
        eq(copySubscriptions.strategyId, params.strategyId),
        eq(copySubscriptions.status, 'ACTIVE'),
      ),
    )
    .all()

  const results: CopyTradeDispatchEvaluation[] = []

  for (const sub of activeSubs) {
    const tenantSettings = resolveTenantExchangeSettings(sub.followerUserId)
    const sizing = calculateRiskBasedNotional({
      accountEquityUsd: sub.allocationUsd * 5, // Copy sleeve equity basis
      riskPercent: sub.maxRiskPerTradePct,
      entryPrice: params.entryPrice,
      stopLossPrice: params.stopLossPrice,
      maxNotionalUsd: Math.min(sub.allocationUsd, tenantSettings.maxNotionalUsd),
      minNotionalUsd: 10,
    })

    const effectiveSettings = {
      ...tenantSettings,
      notionalUsd: sizing.notionalUsd,
    }

    const pnl24h = params.tenantRealisedPnl24h?.[sub.followerUserId] ?? 0
    const count24h = params.tenantTradesCount24h?.[sub.followerUserId] ?? 0
    const guardCheck = checkGuards({
      settings: effectiveSettings,
      notionalUsd: sizing.notionalUsd,
      realisedPnl24h: pnl24h,
      tradesCount24h: count24h,
    })

    let executionMode: CopyTradeDispatchEvaluation['executionMode'] = 'dry-run'
    if (sub.autoExecute === 1 && !tenantSettings.dryRun) {
      if (!guardCheck.ok) {
        executionMode = 'blocked'
      } else {
        executionMode = tenantSettings.testnet ? 'testnet' : 'live'
      }
    }

    results.push({
      followerUserId: sub.followerUserId,
      strategyId: params.strategyId,
      symbol: params.symbol,
      useLocalDefault: tenantSettings.useLocalDefault,
      recommendedNotionalUsd: sizing.notionalUsd,
      guardCheck,
      executionMode,
    })
  }

  return results
}

/**
 * Matches an actionable BUY signal against all marketplace strategies tracking
 * `symbol` and evaluates proportional copy-trade dispatches for active subscribers.
 */
export function dispatchCopyTradesForSignal(params: {
  symbol: string
  entryPrice: number
  stopLossPrice: number
}): CopyTradeDispatchEvaluation[] {
  try {
    const allStrategies = listMarketplaceStrategies(LOCAL_DEV_USER_ID)
    const matching = allStrategies.filter((s) =>
      s.targetSymbols.some((sym) => sym.toUpperCase() === params.symbol.toUpperCase()),
    )
    const dispatches: CopyTradeDispatchEvaluation[] = []
    for (const strat of matching) {
      const evals = evaluateCopyTradeFanOut({
        strategyId: strat.id,
        symbol: params.symbol,
        entryPrice: params.entryPrice,
        stopLossPrice: params.stopLossPrice,
      })
      dispatches.push(...evals)
    }
    return dispatches
  } catch {
    return []
  }
}
