import { describe, expect, it } from 'vitest'
import { privateKeyToAccount } from 'viem/accounts'
import { decryptSecret, encryptSecret, maskSecret } from '@/lib/saas/vault'
import {
  getActiveSaasUser,
  getPublicTenantVaultConfig,
  issueWalletNonce,
  LOCAL_DEV_USER_ID,
  resolveTenantExchangeSettings,
  saveTenantVaultConfig,
  verifySessionToken,
  verifyWalletLogin,
} from '@/lib/saas/auth'
import {
  getTierEntitlements,
  listUserPayments,
  recordAndVerifyCryptoPayment,
} from '@/lib/saas/billing'
import {
  dispatchCopyTradesForSignal,
  evaluateCopyTradeFanOut,
  listMarketplaceStrategies,
  pauseCopySubscription,
  publishMarketplaceStrategy,
  subscribeToCopyStrategy,
} from '@/lib/saas/marketplace'
import { config } from '@/lib/config'
import { getExchangeSettings } from '@/lib/exchange/settings'

describe('Web3 Multi-Tenant SaaS Engine', () => {
  describe('AES-256-GCM Credential Vault', () => {
    it('encrypts with random IVs and decrypts back to exact plaintext', () => {
      const apiKey = 'binance_live_key_9876543210abcdef'
      const enc1 = encryptSecret(apiKey)
      const enc2 = encryptSecret(apiKey)

      expect(enc1).toContain('enc:v1:')
      expect(enc2).toContain('enc:v1:')
      // Random 12-byte IV ensures two encryptions of the same key differ
      expect(enc1).not.toBe(enc2)

      expect(decryptSecret(enc1)).toBe(apiKey)
      expect(decryptSecret(enc2)).toBe(apiKey)
    })

    it('throws on tampered ciphertext or authentication tag', () => {
      const enc = encryptSecret('super_secret_exchange_key')
      const tampered = enc.slice(0, -4) + 'ffff'
      expect(() => decryptSecret(tampered)).toThrow()
    })

    it('masks secrets safely for browser responses', () => {
      const raw = 'ABCD12345678WXYZ'
      const enc = encryptSecret(raw)
      expect(maskSecret(raw)).toBe('ABCD••••••••WXYZ')
      expect(maskSecret(enc)).toBe('ABCD••••••••WXYZ')
    })
  })

  describe('Default Local Config Fallback for Development', () => {
    it('automatically defaults to local-dev-owner (VIP) and local config when no session cookie is present', () => {
      const { user, isLocalDefaultSession } = getActiveSaasUser(null)
      expect(isLocalDefaultSession).toBe(true)
      expect(user.id).toBe(LOCAL_DEV_USER_ID)
      expect(user.tier).toBe('VIP')

      const localBase = getExchangeSettings()
      const tenantResolved = resolveTenantExchangeSettings(user.id)

      expect(tenantResolved.useLocalDefault).toBe(true)
      expect(tenantResolved.exchangeId).toBe(localBase.exchangeId)
      expect(tenantResolved.notionalUsd).toBe(localBase.notionalUsd)
      expect(tenantResolved.maxNotionalUsd).toBe(localBase.maxNotionalUsd)
    })

    it('allows switching a tenant between local default config and isolated AES-256-GCM vault keys', () => {
      const testWallet = '0x1111222233334444555566667777888899990001'
      issueWalletNonce(testWallet)
      const testAccount = privateKeyToAccount(
        '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
      )
      const challenge = issueWalletNonce(testAccount.address)
      expect(challenge.nonce.length).toBeGreaterThan(10)

      // Save isolated tenant vault credentials
      const userId = `tenant_test_${Date.now()}`
      saveTenantVaultConfig(userId, {
        useLocalDefault: false,
        exchangeId: 'bybit',
        apiKey: 'tenant_bybit_key_12345678',
        secret: 'tenant_bybit_secret_87654321',
        notionalUsd: 250,
        maxNotionalUsd: 500,
        dryRun: true,
        testnet: true,
      })

      const isolated = resolveTenantExchangeSettings(userId)
      expect(isolated.useLocalDefault).toBe(false)
      expect(isolated.exchangeId).toBe('bybit')
      expect(isolated.apiKey).toBe('tenant_bybit_key_12345678')
      expect(isolated.secret).toBe('tenant_bybit_secret_87654321')
      expect(isolated.notionalUsd).toBe(250)

      const publicView = getPublicTenantVaultConfig(userId)
      expect(publicView.apiKeySet).toBe(true)
      expect(publicView.secretSet).toBe(true)
      expect(publicView.keyMasked).toBe('tena••••••••5678')

      // Switch back to local default config
      saveTenantVaultConfig(userId, { useLocalDefault: true })
      const switchedBack = resolveTenantExchangeSettings(userId)
      expect(switchedBack.useLocalDefault).toBe(true)
    })
  })

  describe('SIWE Web3 Wallet Cryptographic Login & Billing', () => {
    it('verifies a real EIP-191 wallet signature via Viem and upgrades subscription tier via USDT payment', async () => {
      const account = privateKeyToAccount(
        '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
      )
      const { message, walletAddress } = issueWalletNonce(account.address)
      const signature = await account.signMessage({ message })

      const { user, sessionToken } = await verifyWalletLogin({
        walletAddress,
        message,
        signature,
      })

      expect(user.walletAddress).toBe(account.address.toLowerCase())
      const verifiedToken = verifySessionToken(sessionToken)
      expect(verifiedToken?.userId).toBe(user.id)

      // Verify USDT Crypto Subscription upgrade to VIP
      const uniqueTxHash = `0x${Date.now().toString(16).padStart(64, 'a')}`
      const paymentResult = await recordAndVerifyCryptoPayment({
        userId: user.id,
        walletAddress: user.walletAddress,
        targetTier: 'VIP',
        txHash: uniqueTxHash,
        chainId: 56,
        tokenSymbol: 'USDT',
      })

      expect(paymentResult.user.tier).toBe('VIP')
      expect(paymentResult.payment.amountUsd).toBe(99)
      expect(getTierEntitlements(paymentResult.user.tier).limits.canPublishStrategy).toBe(true)

      // Reject duplicate txHash replay
      await expect(
        recordAndVerifyCryptoPayment({
          userId: user.id,
          walletAddress: user.walletAddress,
          targetTier: 'VIP',
          txHash: uniqueTxHash,
        }),
      ).rejects.toThrow(/already been redeemed/)

      const history = listUserPayments(user.id)
      expect(history.length).toBeGreaterThanOrEqual(1)
    })
  })

  describe('Strategy & Copy-Trading Marketplace with 7 Safety Guards', () => {
    it('seeds flagship strategies (including CYBER & ONE), supports custom publishing, and evaluates copy-trade fan-out', () => {
      const strategies = listMarketplaceStrategies(LOCAL_DEV_USER_ID)
      expect(strategies.length).toBeGreaterThanOrEqual(4)

      const gainerStrat = strategies.find((s) => s.archetype === 'AI_GAINER')
      expect(gainerStrat).toBeDefined()
      expect(gainerStrat?.targetSymbols).toContain('CYBER/USDT')
      expect(gainerStrat?.targetSymbols).toContain('ONE/USDT')

      // Publish custom strategy
      const published = publishMarketplaceStrategy({
        creatorUserId: LOCAL_DEV_USER_ID,
        creatorName: 'Shahid Quant Lab',
        name: 'Cyber & One Breakout Hunter',
        description: 'High-precision VWAP + RVOL breakout strategy on CYBER and ONE.',
        archetype: 'BREAKOUT',
        targetSymbols: ['CYBER/USDT', 'ONE/USDT'],
        timeframe: '15m',
        monthlyFeeUsdt: 29,
      })

      expect(published.id).toBeGreaterThan(0)
      expect(published.targetSymbols).toEqual(['CYBER/USDT', 'ONE/USDT'])

      // Subscribe to strategy
      const sub = subscribeToCopyStrategy({
        followerUserId: LOCAL_DEV_USER_ID,
        strategyId: published.id,
        allocationUsd: 120,
        maxRiskPerTradePct: 1.5,
        autoExecute: false,
      })
      expect(sub.status).toBe('ACTIVE')
      expect(sub.allocationUsd).toBe(120)

      // Evaluate fan-out across subscribers with 7 guards
      const evaluations = evaluateCopyTradeFanOut({
        strategyId: published.id,
        symbol: 'CYBER/USDT',
        entryPrice: 2.0,
        stopLossPrice: 1.92,
      })

      expect(evaluations.length).toBeGreaterThanOrEqual(1)
      const devEval = evaluations.find((e) => e.followerUserId === LOCAL_DEV_USER_ID)
      expect(devEval).toBeDefined()
      expect(devEval?.useLocalDefault).toBe(true)
      expect(devEval?.recommendedNotionalUsd).toBeGreaterThan(0)

      // Pipeline helper dispatches copy trades across matching strategies for a symbol
      expect(config.saas.localDefaultFallback).toBe(true)
      const signalDispatches = dispatchCopyTradesForSignal({
        symbol: 'CYBER/USDT',
        entryPrice: 2.0,
        stopLossPrice: 1.92,
      })
      expect(signalDispatches.length).toBeGreaterThanOrEqual(1)

      // Pause subscription
      pauseCopySubscription({
        followerUserId: LOCAL_DEV_USER_ID,
        strategyId: published.id,
      })
      const afterPause = evaluateCopyTradeFanOut({
        strategyId: published.id,
        symbol: 'CYBER/USDT',
        entryPrice: 2.0,
        stopLossPrice: 1.92,
      })
      expect(afterPause.find((e) => e.followerUserId === LOCAL_DEV_USER_ID)).toBeUndefined()
    })
  })
})
