import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { getActiveSaasUser, SAAS_SESSION_COOKIE } from '@/lib/saas/auth'
import {
  getPlatformTreasuryWallet,
  getTierEntitlements,
  listUserPayments,
  recordAndVerifyCryptoPayment,
  SAAS_PLANS,
  SUPPORTED_PAYMENT_CHAINS,
} from '@/lib/saas/billing'

export const dynamic = 'force-dynamic'

export async function GET() {
  const cookieStore = await cookies()
  const token = cookieStore.get(SAAS_SESSION_COOKIE)?.value
  const { user, isLocalDefaultSession } = getActiveSaasUser(token)

  return NextResponse.json({
    user,
    isLocalDefaultSession,
    currentPlan: getTierEntitlements(user.tier),
    plans: Object.values(SAAS_PLANS),
    supportedChains: SUPPORTED_PAYMENT_CHAINS,
    treasuryWallet: getPlatformTreasuryWallet(),
    payments: listUserPayments(user.id),
  })
}

export async function POST(request: Request) {
  try {
    const cookieStore = await cookies()
    const token = cookieStore.get(SAAS_SESSION_COOKIE)?.value
    const { user } = getActiveSaasUser(token)

    const body = (await request.json()) as {
      targetTier: 'PRO' | 'VIP'
      txHash?: string
      chainId?: number
      tokenSymbol?: string
    }

    const result = await recordAndVerifyCryptoPayment({
      userId: user.id,
      walletAddress: user.walletAddress,
      targetTier: body.targetTier,
      txHash: body.txHash,
      chainId: body.chainId,
      tokenSymbol: body.tokenSymbol,
    })

    return NextResponse.json({
      payment: result.payment,
      user: result.user,
      currentPlan: getTierEntitlements(result.user.tier),
      payments: listUserPayments(result.user.id),
    })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Payment verification failed' },
      { status: 400 },
    )
  }
}
