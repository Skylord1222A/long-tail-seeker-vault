import * as SecureStore from 'expo-secure-store'
import { Keypair } from '@solana/web3.js'
import bs58 from 'bs58'

const STORAGE_KEY = 'ltv_owner_secret_key_b58'

/**
 * Demo-only owner key: generated on first launch and kept in SecureStore.
 * This is a devnet burner key, not a wallet the user should deposit real funds into.
 */
export async function loadOrCreateOwner(): Promise<Keypair> {
  const stored = await SecureStore.getItemAsync(STORAGE_KEY)
  if (stored) {
    return Keypair.fromSecretKey(bs58.decode(stored))
  }
  const keypair = Keypair.generate()
  await SecureStore.setItemAsync(STORAGE_KEY, bs58.encode(keypair.secretKey))
  return keypair
}

export async function saveOwner(keypair: Keypair): Promise<void> {
  await SecureStore.setItemAsync(STORAGE_KEY, bs58.encode(keypair.secretKey))
}

export function ownerPrivateKeyBase58(keypair: Keypair): string {
  return bs58.encode(keypair.secretKey)
}

/**
 * Accepts a Solana secret key as base58 (64 bytes, Phantom/Solflare export) or
 * as a 32-byte seed, plus the JSON byte-array form some wallets export.
 */
export function importOwnerFromText(text: string): Keypair {
  const trimmed = text.trim()
  if (!trimmed) {
    throw new Error('Paste a private key first')
  }
  let bytes: Uint8Array
  if (trimmed.startsWith('[')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      throw new Error('That JSON array could not be parsed')
    }
    if (
      !Array.isArray(parsed) ||
      parsed.some((value) => typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 255)
    ) {
      throw new Error('The JSON array must contain bytes between 0 and 255')
    }
    bytes = Uint8Array.from(parsed as number[])
  } else {
    try {
      bytes = bs58.decode(trimmed)
    } catch {
      throw new Error('Not valid base58. Paste the exported private key.')
    }
  }
  if (bytes.length === 64) {
    return Keypair.fromSecretKey(bytes)
  }
  if (bytes.length === 32) {
    return Keypair.fromSeed(bytes)
  }
  throw new Error(`Expected a 64-byte private key (got ${bytes.length} bytes)`)
}
