import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { getActiveSaasUser, SAAS_SESSION_COOKIE } from '@/lib/saas/auth'
import {
  listMarketplaceStrategies,
  pauseCopySubscription,
  publishMarketplaceStrategy,
  subscribeToCopyStrategy,
} from '@/lib/saas/marketplace'

export const dynamic = 'force-dynamic'

export async function GET() {
  const cookieStore = await cookies()
  const token = cookieStore.get(SAAS_SESSION_COOKIE)?.value
  const { user, isLocalDefaultSession } = getActiveSaasUser(token)

  return NextResponse.json({
    user,
    isLocalDefaultSession,
    strategies: listMarketplaceStrategies(user.id),
  })
}

export async function POST(request: Request) {
  try {
    const cookieStore = await cookies()
    const token = cookieStore.get(SAAS_SESSION_COOKIE)?.value
    const { user } = getActiveSaasUser(token)

    const body = (await request.json()) as {
      action: 'subscribe' | 'pause' | 'publish'
      strategyId?: number
      allocationUsd?: number
      maxRiskPerTradePct?: number
      autoExecute?: boolean
      name?: string
      description?: string
      archetype?: 'BREAKOUT' | 'TREND' | 'SCALP' | 'AI_GAINER'
      targetSymbols?: string[]
      timeframe?: string
      monthlyFeeUsdt?: number
    }

    if (body.action === 'subscribe' && body.strategyId) {
      subscribeToCopyStrategy({
        followerUserId: user.id,
        strategyId: Number(body.strategyId),
        allocationUsd: body.allocationUsd,
        maxRiskPerTradePct: body.maxRiskPerTradePct,
        autoExecute: body.autoExecute,
      })
    } else if (body.action === 'pause' && body.strategyId) {
      pauseCopySubscription({
        followerUserId: user.id,
        strategyId: Number(body.strategyId),
      })
    } else if (body.action === 'publish') {
      publishMarketplaceStrategy({
        creatorUserId: user.id,
        creatorName: user.displayName,
        name: body.name ?? '',
        description: body.description ?? '',
        archetype: body.archetype ?? 'TREND',
        targetSymbols: body.targetSymbols ?? ['ETH/USDT'],
        timeframe: body.timeframe ?? '15m',
        monthlyFeeUsdt: body.monthlyFeeUsdt ?? 0,
      })
    } else {
      return NextResponse.json({ error: 'Invalid marketplace action' }, { status: 400 })
    }

    return NextResponse.json({
      strategies: listMarketplaceStrategies(user.id),
    })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Marketplace operation failed' },
      { status: 400 },
    )
  }
}
