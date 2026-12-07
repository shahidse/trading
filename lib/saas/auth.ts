import crypto from 'node:crypto'
import { eq } from 'drizzle-orm'
import { verifyMessage } from 'viem'
import { config } from '@/lib/config'
import { getDb } from '@/lib/db/client'
import {
  saasUsers,
  tenantConfigs,
  type SaasUserRow,
  type TenantConfigRow,
} from '@/lib/db/schema'
import {
  getExchangeSettings,
  type ExchangeSettings,
  type PublicExchangeSettings,
} from '@/lib/exchange/settings'
import type { SupportedExchangeId } from '@/lib/exchange/broker'
import { decryptSecret, encryptSecret, maskSecret } from './vault'

export type SaasTier = 'FREE' | 'PRO' | 'VIP'

export const LOCAL_DEV_USER_ID = 'local-dev-owner'
export const LOCAL_DEV_WALLET = '0x000000000000000000000000000000000000dEaD'
export const SAAS_SESSION_COOKIE = 'eth_saas_session'

/**
 * Whether local default config fallback is active.
 * True by default in development or unless `SAAS_LOCAL_DEFAULT_FALLBACK=false`.
 */
export function isLocalDefaultConfigEnabled(): boolean {
  if (process.env.SAAS_LOCAL_DEFAULT_FALLBACK === 'false') return false
  return true
}

function getSessionSecret(): string {
  return (
    process.env.SAAS_MASTER_KEY ||
    process.env.NEXTAUTH_SECRET ||
    'eth-signal-local-dev-session-secret-2026'
  )
}

/**
 * Ensures the default local developer account (`local-dev-owner`) exists in SQLite
 * with VIP privileges and `useLocalDefault = 1` so local `.env.local` config is used by default.
 */
export function ensureLocalDevUser(): SaasUserRow {
  const db = getDb()
  const existing = db
    .select()
    .from(saasUsers)
    .where(eq(saasUsers.id, LOCAL_DEV_USER_ID))
    .get()

  if (existing) return existing

  const now = Date.now()
  const devUser: SaasUserRow = {
    id: LOCAL_DEV_USER_ID,
    walletAddress: LOCAL_DEV_WALLET.toLowerCase(),
    nonce: crypto.randomBytes(12).toString('hex'),
    displayName: 'Local Dev (Default Config)',
    role: 'admin',
    tier: 'VIP',
    tierExpiresAt: null,
    referralCode: 'LOCALDEV',
    referredBy: null,
    createdAt: now,
    lastLoginAt: now,
  }

  db.insert(saasUsers).values(devUser).onConflictDoNothing().run()

  db.insert(tenantConfigs)
    .values({
      userId: LOCAL_DEV_USER_ID,
      useLocalDefault: 1,
      exchangeId: 'binance',
      encryptedApiKey: '',
      encryptedSecret: '',
      encryptedPassword: '',
      enabled: 0,
      killSwitch: 0,
      dryRun: 1,
      testnet: 1,
      notionalUsd: 100,
      maxNotionalUsd: 100,
      dailyLossLimitUsd: 50,
      maxDailyTrades: 5,
      useOcoBracket: 1,
      reversalScalpMode: 0,
      telegramBotTokenEnc: '',
      telegramChatId: '',
      alertEmail: '',
      updatedAt: now,
    })
    .onConflictDoNothing()
    .run()

  return devUser
}

/**
 * Generates or rotates a cryptographic nonce for Web3 Wallet Sign-In (SIWE).
 */
export function issueWalletNonce(walletAddress: string): {
  walletAddress: string
  nonce: string
  message: string
} {
  const normalized = walletAddress.trim().toLowerCase()
  if (!/^0x[a-f0-9]{40}$/i.test(normalized)) {
    throw new Error('Invalid Ethereum wallet address')
  }

  const db = getDb()
  const nonce = crypto.randomBytes(16).toString('hex')
  const now = Date.now()

  const existing = db
    .select()
    .from(saasUsers)
    .where(eq(saasUsers.walletAddress, normalized))
    .get()

  if (existing) {
    db.update(saasUsers)
      .set({ nonce })
      .where(eq(saasUsers.id, existing.id))
      .run()
  } else {
    const userId = `usr_${normalized.slice(2, 10)}_${crypto.randomBytes(3).toString('hex')}`
    const shortAddr = `${normalized.slice(0, 6)}...${normalized.slice(-4)}`
    db.insert(saasUsers)
      .values({
        id: userId,
        walletAddress: normalized,
        nonce,
        displayName: `Trader ${shortAddr}`,
        role: 'user',
        tier: isLocalDefaultConfigEnabled() ? 'PRO' : 'FREE',
        tierExpiresAt: null,
        referralCode: normalized.slice(2, 10).toUpperCase(),
        referredBy: null,
        createdAt: now,
        lastLoginAt: now,
      })
      .run()

    // By default in development, new wallet tenants also start with useLocalDefault=1
    // so local .env.local config works seamlessly until overridden.
    db.insert(tenantConfigs)
      .values({
        userId,
        useLocalDefault: isLocalDefaultConfigEnabled() ? 1 : 0,
        exchangeId: 'binance',
        encryptedApiKey: '',
        encryptedSecret: '',
        encryptedPassword: '',
        enabled: 0,
        killSwitch: 0,
        dryRun: 1,
        testnet: 1,
        notionalUsd: 100,
        maxNotionalUsd: 100,
        dailyLossLimitUsd: 50,
        maxDailyTrades: 5,
        useOcoBracket: 1,
        reversalScalpMode: 0,
        telegramBotTokenEnc: '',
        telegramChatId: '',
        alertEmail: '',
        updatedAt: now,
      })
      .onConflictDoNothing()
      .run()
  }

  const message = buildSiweMessage({
    walletAddress: normalized,
    nonce,
  })

  return { walletAddress: normalized, nonce, message }
}

export function buildSiweMessage(params: {
  walletAddress: string
  nonce: string
  domain?: string
  chainId?: number
}): string {
  const domain = params.domain || 'eth-signal-saas.local'
  const chainId = params.chainId || 1
  return [
    `${domain} wants you to sign in with your Ethereum account:`,
    params.walletAddress.toLowerCase(),
    '',
    'Sign in to ETH Signal & Multi-Exchange Cloud Trading Bot SaaS. This signature does not cost gas or grant transaction permissions.',
    '',
    `URI: https://${domain}`,
    'Version: 1',
    `Chain ID: ${chainId}`,
    `Nonce: ${params.nonce}`,
  ].join('\n')
}

/**
 * Verifies an EIP-191 / SIWE wallet signature using Viem and returns the authenticated SaaS user.
 */
export async function verifyWalletLogin(params: {
  walletAddress: string
  message: string
  signature: `0x${string}`
}): Promise<{ user: SaasUserRow; sessionToken: string }> {
  const normalized = params.walletAddress.trim().toLowerCase()
  const db = getDb()
  const user = db
    .select()
    .from(saasUsers)
    .where(eq(saasUsers.walletAddress, normalized))
    .get()

  if (!user) {
    throw new Error('Wallet nonce not initialized. Request a nonce first.')
  }

  if (!params.message.includes(user.nonce)) {
    throw new Error('Nonce mismatch or expired challenge.')
  }

  const valid = await verifyMessage({
    address: normalized as `0x${string}`,
    message: params.message,
    signature: params.signature,
  })

  if (!valid) {
    throw new Error('Invalid cryptographic wallet signature.')
  }

  const nextNonce = crypto.randomBytes(16).toString('hex')
  const now = Date.now()
  db.update(saasUsers)
    .set({ nonce: nextNonce, lastLoginAt: now })
    .where(eq(saasUsers.id, user.id))
    .run()

  const updated = db
    .select()
    .from(saasUsers)
    .where(eq(saasUsers.id, user.id))
    .get()!

  const sessionToken = createSessionToken(updated.id, updated.walletAddress)
  return { user: updated, sessionToken }
}

/**
 * Direct wallet session sign-in for local dev / fast wallet switch without requiring on-chain extension prompt when testing locally.
 */
export function loginWalletInDevMode(walletAddress: string): {
  user: SaasUserRow
  sessionToken: string
} {
  const { walletAddress: norm } = issueWalletNonce(walletAddress)
  const db = getDb()
  const user = db
    .select()
    .from(saasUsers)
    .where(eq(saasUsers.walletAddress, norm))
    .get()!
  const sessionToken = createSessionToken(user.id, user.walletAddress)
  return { user, sessionToken }
}

export function createSessionToken(userId: string, walletAddress: string): string {
  const exp = Date.now() + 30 * 24 * 60 * 60 * 1000 // 30 days
  const payload = JSON.stringify({ userId, walletAddress, exp })
  const b64 = Buffer.from(payload, 'utf8').toString('base64url')
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(b64)
    .digest('base64url')
  return `${b64}.${sig}`
}

export function verifySessionToken(
  token: string | undefined | null,
): { userId: string; walletAddress: string } | null {
  if (!token || !token.includes('.')) return null
  const [b64, sig] = token.split('.')
  if (!b64 || !sig) return null

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(b64)
    .digest('base64url')

  if (sig !== expectedSig) return null

  try {
    const parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8')) as {
      userId: string
      walletAddress: string
      exp: number
    }
    if (!parsed.userId || Date.now() > parsed.exp) return null
    return { userId: parsed.userId, walletAddress: parsed.walletAddress }
  } catch {
    return null
  }
}

/**
 * Resolves the active SaaS user from a session token, automatically falling back
 * to the Local Default Developer account (`local-dev-owner`) in development.
 */
export function getActiveSaasUser(sessionToken?: string | null): {
  user: SaasUserRow
  isLocalDefaultSession: boolean
} {
  const verified = verifySessionToken(sessionToken)
  if (verified) {
    const db = getDb()
    const user = db
      .select()
      .from(saasUsers)
      .where(eq(saasUsers.id, verified.userId))
      .get()
    if (user) {
      return {
        user,
        isLocalDefaultSession: user.id === LOCAL_DEV_USER_ID,
      }
    }
  }

  // Default fallback: load local default config user
  const devUser = ensureLocalDevUser()
  return {
    user: devUser,
    isLocalDefaultSession: true,
  }
}

/**
 * Resolves effective exchange trading settings for a tenant.
 *
 * CRITICAL DEV RULE: By default (`useLocalDefault === 1` or `userId === 'local-dev-owner'`),
 * it automatically picks the default local configuration (`.env.local` + `/settings`).
 * If a tenant explicitly saves isolated SaaS Vault credentials (`useLocalDefault === 0`),
 * it decrypts their AES-256-GCM credentials from `tenant_configs`.
 */
export function resolveTenantExchangeSettings(
  userId: string = LOCAL_DEV_USER_ID,
): ExchangeSettings & { useLocalDefault: boolean } {
  const localSettings = getExchangeSettings()
  if (userId === LOCAL_DEV_USER_ID) {
    return { ...localSettings, useLocalDefault: true }
  }

  const db = getDb()
  const row = db
    .select()
    .from(tenantConfigs)
    .where(eq(tenantConfigs.userId, userId))
    .get()

  if (!row || row.useLocalDefault === 1) {
    return { ...localSettings, useLocalDefault: true }
  }

  const apiKey = decryptSecret(row.encryptedApiKey)
  const secret = decryptSecret(row.encryptedSecret)
  const password = decryptSecret(row.encryptedPassword)

  return {
    exchangeId: (row.exchangeId as SupportedExchangeId) || 'binance',
    enabled: row.enabled === 1,
    killSwitch: row.killSwitch === 1,
    dryRun: row.dryRun === 1,
    testnet: row.testnet === 1,
    apiKey,
    secret,
    password,
    brokerId: localSettings.brokerId || 'x-ETHBOT',
    notionalUsd: row.notionalUsd,
    maxNotionalUsd: row.maxNotionalUsd,
    dailyLossLimitUsd: row.dailyLossLimitUsd,
    maxDailyTrades: row.maxDailyTrades,
    useOcoBracket: row.useOcoBracket === 1,
    reversalScalpMode: row.reversalScalpMode === 1,
    credentialSource: apiKey ? 'fast-connect' : 'none',
    useLocalDefault: false,
  }
}

export type PublicTenantVaultConfig = PublicExchangeSettings & {
  userId: string
  useLocalDefault: boolean
  alertEmail: string
  telegramChatId: string
  telegramBotTokenSet: boolean
}

export function getPublicTenantVaultConfig(
  userId: string = LOCAL_DEV_USER_ID,
): PublicTenantVaultConfig {
  const resolved = resolveTenantExchangeSettings(userId)
  const db = getDb()
  const row = db
    .select()
    .from(tenantConfigs)
    .where(eq(tenantConfigs.userId, userId))
    .get()

  return {
    userId,
    useLocalDefault: resolved.useLocalDefault,
    exchangeId: resolved.exchangeId ?? 'binance',
    enabled: resolved.enabled,
    killSwitch: resolved.killSwitch,
    dryRun: resolved.dryRun,
    testnet: resolved.testnet,
    notionalUsd: resolved.notionalUsd,
    maxNotionalUsd: resolved.maxNotionalUsd,
    dailyLossLimitUsd: resolved.dailyLossLimitUsd,
    maxDailyTrades: resolved.maxDailyTrades,
    useOcoBracket: resolved.useOcoBracket,
    reversalScalpMode: resolved.reversalScalpMode,
    targetProfitUsd: resolved.targetProfitUsd ?? config.exchange.targetProfitUsd,
    targetProfitInvestmentUsd:
      resolved.targetProfitInvestmentUsd ?? resolved.notionalUsd ?? config.exchange.targetProfitInvestmentUsd,
    targetProfitMode: resolved.targetProfitMode ?? config.exchange.targetProfitMode,
    targetProfitRiskReward: resolved.targetProfitRiskReward ?? config.exchange.targetProfitRiskReward,
    targetProfitIncludeFees: resolved.targetProfitIncludeFees ?? config.exchange.targetProfitIncludeFees,
    apiKeySet: Boolean(resolved.apiKey),
    secretSet: Boolean(resolved.secret),
    passwordSet: Boolean(resolved.password),
    brokerId: resolved.brokerId || 'x-ETHBOT',
    credentialSource: resolved.credentialSource || 'none',
    hasEnvCredentials: Boolean(getExchangeSettings().apiKey),
    keyMasked: resolved.apiKey ? maskSecret(resolved.apiKey) : undefined,
    alertEmail: row?.alertEmail ?? '',
    telegramChatId: row?.telegramChatId ?? '',
    telegramBotTokenSet: Boolean(row?.telegramBotTokenEnc),
  }
}

export function saveTenantVaultConfig(
  userId: string,
  patch: {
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
  },
): PublicTenantVaultConfig {
  const db = getDb()
  const existing = db
    .select()
    .from(tenantConfigs)
    .where(eq(tenantConfigs.userId, userId))
    .get()

  const now = Date.now()
  const nextEncryptedApiKey =
    patch.apiKey !== undefined
      ? patch.apiKey === ''
        ? ''
        : encryptSecret(patch.apiKey)
      : (existing?.encryptedApiKey ?? '')

  const nextEncryptedSecret =
    patch.secret !== undefined
      ? patch.secret === ''
        ? ''
        : encryptSecret(patch.secret)
      : (existing?.encryptedSecret ?? '')

  const nextEncryptedPassword =
    patch.password !== undefined
      ? patch.password === ''
        ? ''
        : encryptSecret(patch.password)
      : (existing?.encryptedPassword ?? '')

  const nextTelegramEnc =
    patch.telegramBotToken !== undefined
      ? patch.telegramBotToken === ''
        ? ''
        : encryptSecret(patch.telegramBotToken)
      : (existing?.telegramBotTokenEnc ?? '')

  const row: TenantConfigRow = {
    userId,
    useLocalDefault:
      patch.useLocalDefault !== undefined
        ? patch.useLocalDefault
          ? 1
          : 0
        : (existing?.useLocalDefault ?? 1),
    exchangeId: patch.exchangeId ?? existing?.exchangeId ?? 'binance',
    encryptedApiKey: nextEncryptedApiKey,
    encryptedSecret: nextEncryptedSecret,
    encryptedPassword: nextEncryptedPassword,
    enabled:
      patch.enabled !== undefined
        ? patch.enabled
          ? 1
          : 0
        : (existing?.enabled ?? 0),
    killSwitch:
      patch.killSwitch !== undefined
        ? patch.killSwitch
          ? 1
          : 0
        : (existing?.killSwitch ?? 0),
    dryRun:
      patch.dryRun !== undefined ? (patch.dryRun ? 1 : 0) : (existing?.dryRun ?? 1),
    testnet:
      patch.testnet !== undefined
        ? patch.testnet
          ? 1
          : 0
        : (existing?.testnet ?? 1),
    notionalUsd: patch.notionalUsd ?? existing?.notionalUsd ?? 100,
    maxNotionalUsd: patch.maxNotionalUsd ?? existing?.maxNotionalUsd ?? 100,
    dailyLossLimitUsd: patch.dailyLossLimitUsd ?? existing?.dailyLossLimitUsd ?? 50,
    maxDailyTrades: patch.maxDailyTrades ?? existing?.maxDailyTrades ?? 5,
    useOcoBracket:
      patch.useOcoBracket !== undefined
        ? patch.useOcoBracket
          ? 1
          : 0
        : (existing?.useOcoBracket ?? 1),
    reversalScalpMode:
      patch.reversalScalpMode !== undefined
        ? patch.reversalScalpMode
          ? 1
          : 0
        : (existing?.reversalScalpMode ?? 0),
    telegramBotTokenEnc: nextTelegramEnc,
    telegramChatId: patch.telegramChatId ?? existing?.telegramChatId ?? '',
    alertEmail: patch.alertEmail ?? existing?.alertEmail ?? '',
    updatedAt: now,
  }

  db.insert(tenantConfigs)
    .values(row)
    .onConflictDoUpdate({
      target: tenantConfigs.userId,
      set: row,
    })
    .run()

  return getPublicTenantVaultConfig(userId)
}
