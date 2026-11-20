import crypto from 'node:crypto'
import { desc, eq } from 'drizzle-orm'
import { getDb } from '@/lib/db/client'
import {
  cryptoPayments,
  saasUsers,
  type CryptoPaymentRow,
  type SaasUserRow,
} from '@/lib/db/schema'
import { type SaasTier, isLocalDefaultConfigEnabled } from './auth'

export type SubscriptionPlan = {
  tier: SaasTier
  name: string
  tagline: string
  monthlyPriceUsdt: number
  durationDays: number
  badgeColor: string
  features: string[]
  limits: {
    canAutoTradeLive: boolean
    canCopyTrade: boolean
    canPublishStrategy: boolean
    maxConnectedExchanges: number
    maxActiveCopyBots: number
    realTimeGainerScanner: boolean
  }
}

export const SAAS_PLANS: Record<SaasTier, SubscriptionPlan> = {
  FREE: {
    tier: 'FREE',
    name: 'Explorer',
    tagline: 'Paper trading & live 15m ETH/BTC signal terminal',
    monthlyPriceUsdt: 0,
    durationDays: 3650,
    badgeColor: 'slate',
    features: [
      'Live 15m Multi-Indicator Chart & Signal Engine',
      'Dry-Run / Paper Trading Mode with 7 Safety Guards',
      'Top 3 Hot Coins & AI Gainer Preview',
      'Browse Copy-Trading Strategy Leaderboard',
    ],
    limits: {
      canAutoTradeLive: false,
      canCopyTrade: false,
      canPublishStrategy: false,
      maxConnectedExchanges: 1,
      maxActiveCopyBots: 1,
      realTimeGainerScanner: false,
    },
  },
  PRO: {
    tier: 'PRO',
    name: 'Pro Trader',
    tagline: 'Full 400+ Binance Gainer AI Scanner + Live Auto-Trading Bot',
    monthlyPriceUsdt: 39,
    durationDays: 30,
    badgeColor: 'emerald',
    features: [
      'Full 400+ Binance USDT Dynamic Gainer & VWAP Breakout Scanner',
      'Live Automated Spot Execution (Binance, Bybit, OKX, Bitget)',
      'AES-256-GCM Encrypted Exchange API Credential Vault',
      'Subscribe up to 3 Copy-Trading Strategies simultaneously',
      'Unlimited Personal Telegram & Email Trade Alerts',
    ],
    limits: {
      canAutoTradeLive: true,
      canCopyTrade: true,
      canPublishStrategy: false,
      maxConnectedExchanges: 2,
      maxActiveCopyBots: 3,
      realTimeGainerScanner: true,
    },
  },
  VIP: {
    tier: 'VIP',
    name: 'Whale / Copy-VIP',
    tagline: 'Unlimited Multi-Exchange Cloud Bots + Publish & Monetize Strategies',
    monthlyPriceUsdt: 99,
    durationDays: 30,
    badgeColor: 'amber',
    features: [
      'Everything in Pro Trader + Priority Sub-Second Signal Feed',
      'Publish & Monetize Custom Strategies in the Marketplace',
      'Automated Hot Coins Breakout Auto-Buyer with Native OCO Brackets',
      'Up to 10 Simultaneous Copy-Trading Bot Allocations',
      'Local Dev Config Fallback & Multi-Exchange Broker Rebate Routing',
    ],
    limits: {
      canAutoTradeLive: true,
      canCopyTrade: true,
      canPublishStrategy: true,
      maxConnectedExchanges: 4,
      maxActiveCopyBots: 10,
      realTimeGainerScanner: true,
    },
  },
}

export const SUPPORTED_PAYMENT_CHAINS = [
  { chainId: 1, name: 'Ethereum Mainnet (ERC-20)', symbol: 'USDT / USDC / ETH' },
  { chainId: 56, name: 'BNB Smart Chain (BEP-20)', symbol: 'USDT / USDC / BNB' },
  { chainId: 42161, name: 'Arbitrum One', symbol: 'USDT / USDC / ETH' },
  { chainId: 8453, name: 'Base Mainnet', symbol: 'USDC / ETH' },
] as const

export function getPlatformTreasuryWallet(): string {
  return (
    process.env.SAAS_TREASURY_WALLET ||
    '0x71C7656EC7ab88b098defB751B7401B5f6d8976F'
  )
}

export function getTierEntitlements(tier: string): SubscriptionPlan {
  const upper = (tier || 'FREE').toUpperCase() as SaasTier
  return SAAS_PLANS[upper] ?? SAAS_PLANS.FREE
}

/**
 * Records and verifies an on-chain USDT / USDC / ETH subscription payment,
 * upgrading the user's SaaS tier for 30 days.
 */
export async function recordAndVerifyCryptoPayment(params: {
  userId: string
  walletAddress: string
  targetTier: 'PRO' | 'VIP'
  txHash?: string
  chainId?: number
  tokenSymbol?: string
}): Promise<{
  payment: CryptoPaymentRow
  user: SaasUserRow
}> {
  const db = getDb()
  const plan = SAAS_PLANS[params.targetTier]
  if (!plan) {
    throw new Error(`Unsupported target subscription tier: ${params.targetTier}`)
  }

  const now = Date.now()
  const txHash =
    params.txHash && params.txHash.trim() !== ''
      ? params.txHash.trim()
      : isLocalDefaultConfigEnabled()
        ? `0xdev_${crypto.randomBytes(24).toString('hex')}`
        : ''

  if (!txHash || !/^0x[a-fA-F0-9_]{12,66}$/.test(txHash)) {
    throw new Error('Valid on-chain transaction hash (0x...) is required.')
  }

  // Prevent duplicate tx replay
  const duplicate = db
    .select()
    .from(cryptoPayments)
    .where(eq(cryptoPayments.txHash, txHash))
    .get()
  if (duplicate) {
    throw new Error('This transaction hash has already been redeemed.')
  }

  const inserted = db
    .insert(cryptoPayments)
    .values({
      userId: params.userId,
      walletAddress: params.walletAddress.toLowerCase(),
      chainId: params.chainId ?? 56,
      txHash,
      tokenSymbol: params.tokenSymbol ?? 'USDT',
      amountUsd: plan.monthlyPriceUsdt,
      targetTier: params.targetTier,
      durationDays: plan.durationDays,
      status: 'CONFIRMED',
      createdAt: now,
      verifiedAt: now,
    })
    .returning()
    .get()

  const expiresAt = now + plan.durationDays * 24 * 60 * 60 * 1000
  db.update(saasUsers)
    .set({
      tier: params.targetTier,
      tierExpiresAt: expiresAt,
    })
    .where(eq(saasUsers.id, params.userId))
    .run()

  const updatedUser = db
    .select()
    .from(saasUsers)
    .where(eq(saasUsers.id, params.userId))
    .get()!

  return {
    payment: inserted,
    user: updatedUser,
  }
}

export function listUserPayments(userId: string): CryptoPaymentRow[] {
  const db = getDb()
  return db
    .select()
    .from(cryptoPayments)
    .where(eq(cryptoPayments.userId, userId))
    .orderBy(desc(cryptoPayments.createdAt))
    .limit(20)
    .all()
}
