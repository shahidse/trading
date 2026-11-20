import crypto from 'node:crypto'

const ALGORITHM = 'aes-256-gcm'
const IV_LENGTH = 12
const AUTH_TAG_LENGTH = 16
const ENVELOPE_PREFIX = 'enc:v1:'

/**
 * Derive a deterministic 32-byte master key from `SAAS_MASTER_KEY` or fall back
 * to a local development key so local runs work with zero configuration.
 */
function getMasterKey(): Buffer {
  const rawSecret =
    process.env.SAAS_MASTER_KEY ||
    process.env.NEXTAUTH_SECRET ||
    'eth-signal-local-dev-master-vault-key-2026'
  return crypto.createHash('sha256').update(rawSecret, 'utf8').digest()
}

/**
 * Encrypts a plaintext credential using AES-256-GCM with a random 12-byte IV.
 * Output format: `enc:v1:<ivHex>:<authTagHex>:<ciphertextHex>`
 */
export function encryptSecret(plaintext: string): string {
  if (!plaintext) return ''
  if (plaintext.startsWith(ENVELOPE_PREFIX)) return plaintext

  const key = getMasterKey()
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  })

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const authTag = cipher.getAuthTag()

  return `${ENVELOPE_PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`
}

/**
 * Decrypts an AES-256-GCM envelope back into plaintext.
 * If the string is not encrypted (e.g., local dev fallback), returns it safely.
 */
export function decryptSecret(envelope: string | null | undefined): string {
  if (!envelope) return ''
  if (!envelope.startsWith(ENVELOPE_PREFIX)) return envelope

  const payload = envelope.slice(ENVELOPE_PREFIX.length)
  const parts = payload.split(':')
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted credential envelope')
  }

  const [ivHex, authTagHex, cipherHex] = parts
  const iv = Buffer.from(ivHex, 'hex')
  const authTag = Buffer.from(authTagHex, 'hex')
  const ciphertext = Buffer.from(cipherHex, 'hex')

  if (iv.length !== IV_LENGTH || authTag.length !== AUTH_TAG_LENGTH) {
    throw new Error('Invalid IV or AuthTag length in credential envelope')
  }

  const key = getMasterKey()
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  })
  decipher.setAuthTag(authTag)

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  return decrypted.toString('utf8')
}

/**
 * Masks an API key or secret so it is never leaked to the browser.
 * Example: `abcd1234efgh5678` -> `abcd••••••••5678`
 */
export function maskSecret(secret: string | null | undefined): string {
  if (!secret) return ''
  const plain = secret.startsWith(ENVELOPE_PREFIX)
    ? (() => {
        try {
          return decryptSecret(secret)
        } catch {
          return ''
        }
      })()
    : secret
  if (!plain) return ''
  if (plain.length <= 8) return '••••••••'
  return `${plain.slice(0, 4)}••••••••${plain.slice(-4)}`
}
