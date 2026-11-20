import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import {
  getActiveSaasUser,
  getPublicTenantVaultConfig,
  issueWalletNonce,
  loginWalletInDevMode,
  SAAS_SESSION_COOKIE,
  verifyWalletLogin,
} from '@/lib/saas/auth'
import { getTierEntitlements } from '@/lib/saas/billing'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    const url = new URL(request.url)
    const walletForNonce = url.searchParams.get('wallet')

    if (walletForNonce) {
      const challenge = issueWalletNonce(walletForNonce)
      return NextResponse.json(challenge)
    }

    const cookieStore = await cookies()
    const token = cookieStore.get(SAAS_SESSION_COOKIE)?.value
    const { user, isLocalDefaultSession } = getActiveSaasUser(token)
    const vaultConfig = getPublicTenantVaultConfig(user.id)
    const entitlements = getTierEntitlements(user.tier)

    return NextResponse.json({
      user,
      isLocalDefaultSession,
      vaultConfig,
      entitlements,
    })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to resolve SaaS session' },
      { status: 400 },
    )
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      action?: 'verify-siwe' | 'dev-wallet-login' | 'use-local-default' | 'logout'
      walletAddress?: string
      message?: string
      signature?: `0x${string}`
    }

    const cookieStore = await cookies()

    if (body.action === 'logout' || body.action === 'use-local-default') {
      cookieStore.delete(SAAS_SESSION_COOKIE)
      const { user, isLocalDefaultSession } = getActiveSaasUser(null)
      return NextResponse.json({
        user,
        isLocalDefaultSession,
        vaultConfig: getPublicTenantVaultConfig(user.id),
        entitlements: getTierEntitlements(user.tier),
      })
    }

    if (body.action === 'dev-wallet-login' && body.walletAddress) {
      const { user, sessionToken } = loginWalletInDevMode(body.walletAddress)
      cookieStore.set(SAAS_SESSION_COOKIE, sessionToken, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 30 * 24 * 60 * 60,
      })
      return NextResponse.json({
        user,
        isLocalDefaultSession: false,
        vaultConfig: getPublicTenantVaultConfig(user.id),
        entitlements: getTierEntitlements(user.tier),
      })
    }

    if (!body.walletAddress || !body.message || !body.signature) {
      return NextResponse.json(
        { error: 'walletAddress, message, and signature are required for SIWE verification' },
        { status: 400 },
      )
    }

    const { user, sessionToken } = await verifyWalletLogin({
      walletAddress: body.walletAddress,
      message: body.message,
      signature: body.signature,
    })

    cookieStore.set(SAAS_SESSION_COOKIE, sessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 30 * 24 * 60 * 60,
    })

    return NextResponse.json({
      user,
      isLocalDefaultSession: false,
      vaultConfig: getPublicTenantVaultConfig(user.id),
      entitlements: getTierEntitlements(user.tier),
    })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Wallet authentication failed' },
      { status: 400 },
    )
  }
}
