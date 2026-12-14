import { Buffer } from 'buffer'
import bs58 from 'bs58'
import { Keypair, PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js'

import type { Connection } from '@solana/web3.js'

import { OnChainFailure, confirmSignature, sendSignedInstructions } from './vault'
import { clearStoredWallet, loadStoredWallet, saveStoredWallet } from './walletStore'

export interface Signer {
  kind: 'burner' | 'mwa'
  publicKey: PublicKey
  signAndSend(instructions: TransactionInstruction[], options?: { skipPreflight?: boolean }): Promise<string>
}

export interface WalletConnection {
  address: string
  authToken: string
}

const APP_IDENTITY = {
  name: 'Long-Tail Seeker Vault',
  uri: 'https://github.com/Skylord1222A/long-tail-seeker-vault',
  icon: 'favicon.png',
}

type MwaModule = typeof import('@solana-mobile/mobile-wallet-adapter-protocol-web3js')

let mwaModule: Promise<MwaModule> | null = null

// The wallet can rotate its auth token on any reauthorize. Keep the freshest
// token here so a signing call never reuses a token the wallet just replaced.
let activeAuthToken: string | null = null

let walletInvalidHandler: (() => void) | null = null

/** Thrown at launch only when the saved authorization is genuinely dead. */
export class WalletSessionExpiredError extends Error {}

export function setWalletInvalidHandler(handler: (() => void) | null): void {
  walletInvalidHandler = handler
}

function loadMwa(): Promise<MwaModule> {
  if (!mwaModule) {
    // Loaded lazily so Expo Go keeps working for the burner-key flows; the
    // native module only exists in a development build / APK.
    mwaModule = import('@solana-mobile/mobile-wallet-adapter-protocol-web3js')
  }
  return mwaModule
}

function decodeAccountAddress(address: string): PublicKey {
  const bytes = Buffer.from(address, 'base64')
  if (bytes.length === 32) {
    return new PublicKey(bytes)
  }
  return new PublicKey(address)
}

function errorText(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error)
  }
  const code = (error as { code?: unknown }).code
  return `${typeof code === 'string' ? code : ''} ${error.name} ${error.message}`
}

export function isWalletCancellation(error: unknown): boolean {
  return /cancellationexception|session\s+(?:is\s+)?closed|error_session_closed|error_association_cancelled|was cancelled|is cancelled/i.test(
    errorText(error),
  )
}

export function isAuthFailure(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  // -1 is the MWA protocol's ERROR_AUTHORIZATION_FAILED.
  return (
    code === -1 ||
    /authorization failed|not authorized|unauthori[sz]ed|token.*(?:expired|revoked)/i.test(errorText(error))
  )
}

/**
 * Wallets surface interop failures as raw Kotlin/Java exceptions (for example
 * java.util.concurrent.CancellationException) that mean nothing to the user.
 * Keep on-chain failures intact and rewrite session failures into plain text.
 */
function normalizeWalletError(error: unknown): Error {
  if (isWalletCancellation(error)) {
    return new Error(
      'The wallet closed the session before the app received a result. If you approved the transaction it may still have landed - the app re-checks devnet.',
    )
  }
  return error instanceof Error ? error : new Error(String(error))
}

function attachSignature(error: unknown, signature: string): void {
  if (error && typeof error === 'object') {
    ;(error as OnChainFailure).signature = signature
  }
}

async function persistWallet(wallet: WalletConnection): Promise<void> {
  try {
    await saveStoredWallet(wallet)
  } catch {
    // Persistence is best-effort; the session still works until the app exits.
  }
}

export function burnerSigner(connection: Connection, keypair: Keypair): Signer {
  return {
    kind: 'burner',
    publicKey: keypair.publicKey,
    signAndSend: (instructions, options) => sendSignedInstructions(connection, keypair, instructions, options),
  }
}

export function mobileWalletSigner(connection: Connection, wallet: WalletConnection): Signer {
  const publicKey = new PublicKey(wallet.address)
  return {
    kind: 'mwa',
    publicKey,
    async signAndSend(instructions, options) {
      const { transact } = await loadMwa()
      const transaction = new Transaction().add(...instructions)
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed')
      transaction.recentBlockhash = blockhash
      transaction.feePayer = publicKey

      // Sign only; the app broadcasts the transaction itself. Wallets that
      // broadcast on their own can report CancellationException even though the
      // transaction landed, leaving the app with a failure and no signature.
      let signed: Transaction
      try {
        signed = await transact(async (mobileWallet) => {
          const authorization = await mobileWallet.reauthorize({
            auth_token: activeAuthToken ?? wallet.authToken,
            identity: APP_IDENTITY,
          })
          if (authorization.auth_token) {
            activeAuthToken = authorization.auth_token
            await persistWallet({
              address: publicKey.toBase58(),
              authToken: authorization.auth_token,
            })
          }
          const signedTransactions = await mobileWallet.signTransactions({
            transactions: [transaction],
          })
          const result = signedTransactions[0]
          if (!result) {
            throw new Error('The wallet returned no signed transaction')
          }
          return result
        })
      } catch (error) {
        if (isAuthFailure(error)) {
          activeAuthToken = null
          await clearStoredWallet().catch(() => undefined)
          walletInvalidHandler?.()
          throw new Error('Wallet authorization expired. Connect the wallet again in Settings.')
        }
        throw normalizeWalletError(error)
      }

      const signatureBytes = signed.signatures.find((entry) => entry?.signature)?.signature
      if (!signatureBytes) {
        throw new Error('The wallet did not sign the transaction')
      }
      const signature = bs58.encode(signatureBytes)

      try {
        await connection.sendRawTransaction(signed.serialize(), {
          maxRetries: 3,
          skipPreflight: options?.skipPreflight === true,
        })
      } catch (sendError) {
        const statuses = await connection.getSignatureStatuses([signature]).catch(() => null)
        if (!statuses?.value?.[0]) {
          attachSignature(sendError, signature)
          throw sendError instanceof Error ? sendError : new Error(String(sendError))
        }
      }

      try {
        await confirmSignature(connection, signature, lastValidBlockHeight)
      } catch (confirmError) {
        attachSignature(confirmError, signature)
        throw confirmError
      }
      return signature
    },
  }
}

export async function connectMobileWallet(): Promise<WalletConnection> {
  const { transact } = await loadMwa()
  let authorization
  try {
    authorization = await transact((wallet) => wallet.authorize({ chain: 'devnet', identity: APP_IDENTITY }))
  } catch (error) {
    throw normalizeWalletError(error)
  }
  const account = authorization.accounts[0]
  if (!account) {
    throw new Error('The wallet did not share an account')
  }
  const connected: WalletConnection = {
    address: decodeAccountAddress(account.address).toBase58(),
    authToken: authorization.auth_token,
  }
  activeAuthToken = connected.authToken
  await persistWallet(connected)
  return connected
}

/**
 * Restores a saved authorization at launch. Wallets reauthorize silently while
 * the token is valid, so the user does not have to tap Connect on every open.
 * Returns null when there is nothing saved. Throws only when the wallet
 * revoked/expired the authorization (the stored session is cleared first).
 */
export async function restoreMobileWallet(): Promise<WalletConnection | null> {
  const stored = await loadStoredWallet()
  if (!stored) {
    return null
  }
  activeAuthToken = stored.authToken
  const { transact } = await loadMwa()

  let authorization
  try {
    authorization = await transact((wallet) =>
      wallet.reauthorize({
        auth_token: stored.authToken,
        identity: APP_IDENTITY,
      }),
    )
  } catch (error) {
    if (isAuthFailure(error)) {
      activeAuthToken = null
      await clearStoredWallet().catch(() => undefined)
      throw new WalletSessionExpiredError('Wallet authorization expired. Connect the wallet again in Settings.')
    }
    // Any other failure (wallet app missing, user dismissed the prompt) is
    // transient: keep the stored token so the next launch can try again.
    throw normalizeWalletError(error)
  }

  const account = authorization.accounts[0]
  if (!account) {
    throw new Error('The wallet did not share an account')
  }
  const restored: WalletConnection = {
    address: decodeAccountAddress(account.address).toBase58(),
    authToken: authorization.auth_token ?? stored.authToken,
  }
  activeAuthToken = restored.authToken
  await persistWallet(restored)
  return restored
}

export async function disconnectMobileWallet(): Promise<void> {
  activeAuthToken = null
  await clearStoredWallet().catch(() => undefined)
}
