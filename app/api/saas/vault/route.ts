import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import {
  getActiveSaasUser,
  getPublicTenantVaultConfig,
  SAAS_SESSION_COOKIE,
  saveTenantVaultConfig,
} from '@/lib/saas/auth'
import type { SupportedExchangeId } from '@/lib/exchange/broker'

export const dynamic = 'force-dynamic'

export async function GET() {
  const cookieStore = await cookies()
  const token = cookieStore.get(SAAS_SESSION_COOKIE)?.value
  const { user, isLocalDefaultSession } = getActiveSaasUser(token)
  return NextResponse.json({
    user,
    isLocalDefaultSession,
    vaultConfig: getPublicTenantVaultConfig(user.id),
  })
}

export async function PUT(request: Request) {
  try {
    const cookieStore = await cookies()
    const token = cookieStore.get(SAAS_SESSION_COOKIE)?.value
    const { user, isLocalDefaultSession } = getActiveSaasUser(token)

    const patch = (await request.json()) as {
      useLocalDefault?: boolean
      exchangeId?: SupportedExchangeId
      apiKey?: string
      secret?: string
      password?: string
      enabled?: boolean
      killSwitch?: boolean
      dryRun?: boolean
      testnet?: boolean
      notionalUsd?: number
      maxNotionalUsd?: number
      dailyLossLimitUsd?: number
      maxDailyTrades?: number
      useOcoBracket?: boolean
      reversalScalpMode?: boolean
      telegramBotToken?: string
      telegramChatId?: string
      alertEmail?: string
    }

    const updated = saveTenantVaultConfig(user.id, patch)
    return NextResponse.json({
      user,
      isLocalDefaultSession,
      vaultConfig: updated,
    })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to save tenant vault config' },
      { status: 400 },
    )
  }
}
