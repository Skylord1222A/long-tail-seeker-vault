import * as SecureStore from 'expo-secure-store'

import type { WalletConnection } from './signer'

const STORAGE_KEY = 'ltv_mwa_wallet_session'

export async function loadStoredWallet(): Promise<WalletConnection | null> {
  const raw = await SecureStore.getItemAsync(STORAGE_KEY)
  if (!raw) {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as Partial<WalletConnection> | null
    if (parsed && typeof parsed.address === 'string' && typeof parsed.authToken === 'string') {
      return { address: parsed.address, authToken: parsed.authToken }
    }
  } catch {
    // Fall through and treat as missing.
  }
  return null
}

export async function saveStoredWallet(wallet: WalletConnection): Promise<void> {
  await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(wallet))
}

export async function clearStoredWallet(): Promise<void> {
  await SecureStore.deleteItemAsync(STORAGE_KEY)
}
