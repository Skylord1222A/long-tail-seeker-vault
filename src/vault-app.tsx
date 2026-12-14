import './lib/polyfills'

import { StatusBar } from 'expo-status-bar'
import { useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  AppState,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'

import { CopyButton } from './components/CopyButton'
import { importOwnerFromText, loadOrCreateOwner, ownerPrivateKeyBase58, saveOwner } from './lib/owner'
import {
  burnerSigner,
  connectMobileWallet,
  disconnectMobileWallet,
  mobileWalletSigner,
  restoreMobileWallet,
  setWalletInvalidHandler,
} from './lib/signer'
import { WalletSessionExpiredError, type Signer, type WalletConnection } from './lib/signer'
import {
  ActiveVault,
  ADDRESS_COUNT,
  EXPLORER_ADDRESS,
  EXPLORER_TX,
  OnChainFailure,
  SIGNER_ADDRESS_ERROR,
  USDC_MINT,
  confirmSignature,
  connection,
  createVaultInstruction,
  customErrorCode,
  decodeVaultAddresses,
  describeProgramError,
  signerWithdrawalIndex,
  validateAddresses,
  vaultPda,
} from './lib/vault'
import { DepositScreen } from './screens/DepositScreen'
import { HistoryScreen } from './screens/HistoryScreen'
import { HoldingsScreen } from './screens/HoldingsScreen'
import { WithdrawScreen } from './screens/WithdrawScreen'
import { getSolBalance, getTokenHoldings } from './lib/assets'
import { ATTRIBUTION, fetchMarketPrices, formatChange, formatNgn, formatUsd } from './lib/prices'
import type { MarketSnapshot } from './lib/prices'

type Step = 'form' | 'review' | 'done'

const SCREENS = [
  { id: 'create', label: 'Create' },
  { id: 'holdings', label: 'Holdings' },
  { id: 'deposit', label: 'Deposit' },
  { id: 'withdraw', label: 'Withdraw' },
  { id: 'history', label: 'History' },
  { id: 'settings', label: 'Settings' },
] as const

type Screen = (typeof SCREENS)[number]['id']

function MaskedAddressRow({ address, index }: { address: string; index: number }) {
  const [revealed, setRevealed] = useState(false)
  return (
    <View style={styles.storedRow}>
      <Text style={styles.storedIndex}>{index + 1}.</Text>
      <Text style={[styles.mono, styles.storedAddress]}>
        {revealed ? address : `${address.slice(0, 4)}...${address.slice(-4)}`}
      </Text>
      <Pressable onPress={() => setRevealed((current) => !current)} style={styles.showButton}>
        <Text style={styles.showButtonText}>{revealed ? 'Hide' : 'Show'}</Text>
      </Pressable>
      <CopyButton value={address} />
    </View>
  )
}

export default function App() {
  const [screen, setScreen] = useState<Screen>('create')
  const [settingsPage, setSettingsPage] = useState<'menu' | 'backup'>('menu')
  const [revealKey, setRevealKey] = useState(false)
  const [owner, setOwner] = useState<Keypair | null>(null)
  const [balance, setBalance] = useState<number | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [airdropBusy, setAirdropBusy] = useState(false)
  const [vault, setVault] = useState<ActiveVault | null>(null)
  const [importText, setImportText] = useState('')
  const [importError, setImportError] = useState<string | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const [wallet, setWallet] = useState<WalletConnection | null>(null)
  const [walletBusy, setWalletBusy] = useState(false)
  const [walletRestoring, setWalletRestoring] = useState(false)
  const [walletError, setWalletError] = useState<string | null>(null)
  const [balanceBusy, setBalanceBusy] = useState(false)

  const [inputs, setInputs] = useState<string[]>(Array.from({ length: ADDRESS_COUNT }, () => ''))
  const [showErrors, setShowErrors] = useState(false)
  const [step, setStep] = useState<Step>('form')
  const [understood, setUnderstood] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const [signature, setSignature] = useState<string | null>(null)
  const [existingVault, setExistingVault] = useState<{
    address: string
    stored: string[] | null
  } | null>(null)
  const [homeMarket, setHomeMarket] = useState<MarketSnapshot | null>(null)
  const [homeBalances, setHomeBalances] = useState<{
    sol: number
    usdc: number
  } | null>(null)

  const validation = useMemo(() => validateAddresses(inputs), [inputs])

  const signer = useMemo<Signer | null>(() => {
    if (wallet) {
      return mobileWalletSigner(connection, wallet)
    }
    if (owner) {
      return burnerSigner(connection, owner)
    }
    return null
  }, [owner, wallet])

  const signerIndex = useMemo(() => {
    if (!validation.normalized || !signer) {
      return -1
    }
    return signerWithdrawalIndex(validation.normalized, signer.publicKey.toBase58())
  }, [validation.normalized, signer])
  const formValid = validation.normalized !== null && signerIndex < 0

  useEffect(() => {
    if (!signer) {
      return
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- this effect intentionally resets form state when the connected signer changes
    setExistingVault(null)
    setVault(null)
    setBalance(null)
    setStep('form')
    setShowErrors(false)
    setSignature(null)
    setSendError(null)
    refreshBalance(signer.publicKey)
    refreshVaultState(signer.publicKey)
  }, [signer])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const keypair = await loadOrCreateOwner()
        if (cancelled) {
          return
        }
        setOwner(keypair)
      } catch (error) {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : String(error))
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    setWalletInvalidHandler(() => {
      setWallet(null)
      setWalletError('Wallet authorization expired. Connect the wallet again in Settings.')
    })
    return () => setWalletInvalidHandler(null)
  }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setWalletRestoring(true)
      try {
        const restored = await restoreMobileWallet()
        if (!cancelled && restored) {
          setWallet(restored)
          setWalletError(null)
        }
      } catch (error) {
        // Only a revoked/expired token deserves a prompt; a missing wallet app
        // or a dismissed sheet just falls back to the burner key silently.
        if (!cancelled && error instanceof WalletSessionExpiredError) {
          setWalletError(error.message)
        }
      } finally {
        if (!cancelled) {
          setWalletRestoring(false)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!signer) {
      return
    }
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refreshBalance(signer.publicKey)
        refreshVaultState(signer.publicKey)
      }
    })
    return () => subscription.remove()
  }, [signer])

  const existingVaultAddress = existingVault?.address ?? null
  useEffect(() => {
    if (!existingVaultAddress) {
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        const address = new PublicKey(existingVaultAddress)
        const [market, lamports, tokens] = await Promise.all([
          fetchMarketPrices(),
          getSolBalance(address, true),
          getTokenHoldings(address, true),
        ])
        if (cancelled) {
          return
        }
        const usdc = tokens.find((token) => token.mint === USDC_MINT.toBase58())
        setHomeMarket(market)
        setHomeBalances({
          sol: lamports,
          usdc: usdc ? usdc.amount / 10 ** usdc.decimals : 0,
        })
      } catch {
        // The market card stays empty; balances remain available in Holdings.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [existingVaultAddress])

  async function refreshVaultState(ownerKey: PublicKey) {
    const address = vaultPda(ownerKey)
    try {
      const account = await connection.getAccountInfo(address, 'confirmed')
      if (!account) {
        setExistingVault(null)
        setVault(null)
        return
      }
      const stored = decodeVaultAddresses(account.data)
      setExistingVault({ address: address.toBase58(), stored })
      setVault(stored ? { address, addresses: stored } : null)
    } catch {
      // Keep the previous view; the next refresh will retry.
    }
  }

  async function refreshBalance(ownerKey: PublicKey) {
    setBalanceBusy(true)
    try {
      // Always read fresh from the RPC; no cache, no polling.
      const lamports = await connection.getBalance(ownerKey, 'confirmed')
      setBalance(lamports / LAMPORTS_PER_SOL)
    } catch {
      setBalance(null)
    } finally {
      setBalanceBusy(false)
    }
  }

  /**
   * The wallet can report a session error after it has already signed (and in
   * some wallets broadcast) the transaction. Poll devnet for the vault account
   * so a landed create_vault is never reported as a failure.
   */
  async function findCreatedVault(ownerKey: PublicKey): Promise<string | null> {
    const address = vaultPda(ownerKey)
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        const account = await connection.getAccountInfo(address, 'confirmed')
        if (account) {
          const signatures = await connection.getSignaturesForAddress(address, { limit: 1 }).catch(() => [])
          return signatures[0]?.signature ?? ''
        }
      } catch {
        // Retry below.
      }
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
    return null
  }

  async function handleAirdrop() {
    if (!signer || airdropBusy) {
      return
    }
    setAirdropBusy(true)
    setSendError(null)
    try {
      const before = await connection.getBalance(signer.publicKey, 'confirmed')
      const sig = await connection.requestAirdrop(signer.publicKey, LAMPORTS_PER_SOL)
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const now = await connection.getBalance(signer.publicKey, 'confirmed')
        if (now > before) {
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 750))
      }
      await confirmSignature(connection, sig, await connection.getBlockHeight('confirmed')).catch(() => undefined)
      await refreshBalance(signer.publicKey)
    } catch {
      setSendError(
        `Devnet airdrop failed (rate limits are common). Fund ${signer.publicKey
          .toBase58()
          .slice(0, 4)}...${signer.publicKey.toBase58().slice(-4)} from a faucet instead.`,
      )
    } finally {
      setAirdropBusy(false)
    }
  }

  function updateInput(index: number, value: string) {
    setInputs((current) => current.map((item, i) => (i === index ? value : item)))
  }

  async function handleImportOwner() {
    if (importBusy) {
      return
    }
    setImportBusy(true)
    setImportError(null)
    try {
      const imported = importOwnerFromText(importText)
      await saveOwner(imported)
      await disconnectMobileWallet()
      setOwner(imported)
      setWallet(null)
      setWalletError(null)
      setInputs(Array.from({ length: ADDRESS_COUNT }, () => ''))
      setShowErrors(false)
      setStep('form')
      setUnderstood(false)
      setSendError(null)
      setSignature(null)
      setImportText('')
      setRevealKey(false)
      setSettingsPage('menu')
      setScreen('create')
    } catch (error) {
      setImportError(error instanceof Error ? error.message : String(error))
    } finally {
      setImportBusy(false)
    }
  }

  async function handleConnectWallet() {
    if (walletBusy) {
      return
    }
    setWalletBusy(true)
    setWalletError(null)
    try {
      const connected = await connectMobileWallet()
      setWallet(connected)
      setWalletError(null)
      setScreen('create')
    } catch (error) {
      setWalletError(error instanceof Error ? error.message : String(error))
    } finally {
      setWalletBusy(false)
    }
  }

  async function handleDisconnectWallet() {
    await disconnectMobileWallet()
    setWallet(null)
    setWalletError(null)
    setScreen('create')
  }

  function goToReview() {
    setShowErrors(true)
    if (!formValid) {
      return
    }
    setSendError(null)
    setUnderstood(false)
    setStep('review')
  }

  async function confirmCreate() {
    if (!owner || !signer || !validation.normalized || sending || !understood) {
      return
    }
    if (signerIndex >= 0) {
      setSendError(SIGNER_ADDRESS_ERROR)
      return
    }
    setSending(true)
    setSendError(null)
    try {
      const addresses = validation.normalized.map((value) => new PublicKey(value))
      const sig = await signer.signAndSend([createVaultInstruction(signer.publicKey, addresses)])
      setSignature(sig)
      setStep('done')
      refreshBalance(signer.publicKey)
      await refreshVaultState(signer.publicKey)
    } catch (error) {
      // The wallet may throw after the transaction landed (for example
      // CancellationException once the wallet app closes). Check devnet before
      // reporting a failure so a created vault shows up immediately.
      const landedSignature = await findCreatedVault(signer.publicKey)
      if (landedSignature !== null) {
        if (landedSignature) {
          setSignature(landedSignature)
        }
        setStep('done')
        setSendError(null)
        await refreshBalance(signer.publicKey)
        await refreshVaultState(signer.publicKey)
        return
      }
      const code = customErrorCode((error as OnChainFailure).onChainError)
      const message = error instanceof Error ? error.message : 'The transaction failed'
      if (code === 2 || (typeof message === 'string' && message.toLowerCase().includes('already in use'))) {
        setSendError('A vault already exists for this owner. Only one vault per owner can ever be created.')
        await refreshVaultState(signer.publicKey)
      } else {
        setSendError(describeProgramError(error))
      }
    } finally {
      setSending(false)
    }
  }

  if (loadError) {
    return (
      <View style={styles.centered}>
        <Text style={styles.errorTitle}>Could not start the app</Text>
        <Text style={styles.errorText}>{loadError}</Text>
        <StatusBar style="light" />
      </View>
    )
  }

  if (!owner || !signer) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color="#8bd17c" size="large" />
        <Text style={styles.loadingText}>Preparing devnet demo wallet...</Text>
        <StatusBar style="light" />
      </View>
    )
  }

  const ownerShort = `${owner.publicKey.toBase58().slice(0, 6)}...${owner.publicKey.toBase58().slice(-6)}`
  const ownerKeyText = ownerPrivateKeyBase58(owner)
  const signerKindLabel = signer.kind === 'mwa' ? 'Solana Mobile wallet' : 'on-device burner key'
  const signerShort = `${signer.publicKey.toBase58().slice(0, 6)}...${signer.publicKey.toBase58().slice(-6)}`
  const screenTitle =
    screen === 'create'
      ? 'Create Vault'
      : screen === 'deposit'
        ? 'Deposit'
        : screen === 'withdraw'
          ? 'Withdraw'
          : screen === 'history'
            ? 'History'
            : screen === 'holdings'
              ? 'Holdings'
              : settingsPage === 'backup'
                ? 'Owner key backup'
                : 'Settings'

  const homePrices = homeMarket?.prices ?? null
  const homeSolUsd = homeBalances && homePrices ? (homeBalances.sol / 1e9) * homePrices.sol.usd : null
  const homeUsdcUsd = homeBalances && homePrices ? homeBalances.usdc * homePrices.usdc.usd : null
  const homeTotalUsd = homeSolUsd !== null && homeUsdcUsd !== null ? homeSolUsd + homeUsdcUsd : null
  const homeTotalNgn =
    homeBalances && homePrices?.sol.ngn != null && homePrices?.usdc.ngn != null
      ? (homeBalances.sol / 1e9) * homePrices.sol.ngn + homeBalances.usdc * homePrices.usdc.ngn
      : null

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <StatusBar style="light" />
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.headerRow}>
          <Text style={styles.title}>{screenTitle}</Text>
          <View style={styles.chip}>
            <Text style={styles.chipText}>DEVNET</Text>
          </View>
        </View>
        <View style={styles.tabs}>
          {(vault ? SCREENS : SCREENS.filter((item) => item.id !== 'holdings')).map((item) => (
            <Pressable
              key={item.id}
              onPress={() => {
                setScreen(item.id)
                if (item.id !== 'settings') {
                  setSettingsPage('menu')
                  setRevealKey(false)
                }
              }}
              style={[styles.tab, screen === item.id && styles.tabActive]}
            >
              <Text style={[styles.tabText, screen === item.id && styles.tabTextActive]}>{item.label}</Text>
            </Pressable>
          ))}
        </View>
        {screen === 'create' ? (
          <>
            <Text style={styles.subtitle}>
              An immutable 5-address withdrawal vault. The five addresses are written into the vault once and can never
              be changed, added to, removed or replaced.
            </Text>

            <View style={styles.card}>
              <Text style={styles.cardLabel}>Vault owner (active signer)</Text>
              <View style={styles.ownerRow}>
                <Text style={[styles.mono, styles.ownerAddress]}>{signer.publicKey.toBase58()}</Text>
                <CopyButton value={signer.publicKey.toBase58()} />
              </View>
              <View style={styles.balanceRow}>
                <Text style={[styles.cardMeta, styles.balanceText]}>
                  {balance === null ? 'Balance unavailable' : `${balance.toFixed(4)} SOL`}
                  {'  '}· signs create_vault · {signerKindLabel}
                </Text>
                <Pressable
                  onPress={() => refreshBalance(signer.publicKey)}
                  disabled={balanceBusy}
                  style={styles.refreshButton}
                >
                  <Text style={styles.refreshText}>{balanceBusy ? 'Refreshing...' : 'Refresh'}</Text>
                </Pressable>
              </View>
              <Pressable
                onPress={handleAirdrop}
                disabled={airdropBusy}
                style={({ pressed }) => [styles.airdropButton, (pressed || airdropBusy) && styles.pressed]}
              >
                {airdropBusy ? (
                  <ActivityIndicator color="#0f1a0c" size="small" />
                ) : (
                  <Text style={styles.airdropText}>Get 1 devnet SOL</Text>
                )}
              </Pressable>
              <Text style={styles.cardMeta}>
                {signer.kind === 'mwa'
                  ? 'The connected wallet approves each transaction in its own app. The vault is owned by that wallet address.'
                  : 'Owner key backup and import are in Settings, so the key never appears on this screen.'}
              </Text>
            </View>

            {existingVault ? (
              <View style={styles.card}>
                <Text style={styles.existingTitle}>A vault already exists for this owner</Text>
                <Text style={styles.cardMeta}>
                  Vault: <Text style={styles.mono}>{existingVault.address}</Text>
                </Text>
                {existingVault.stored ? (
                  existingVault.stored.map((address, index) => (
                    <MaskedAddressRow key={address} address={address} index={index} />
                  ))
                ) : (
                  <Text style={styles.cardMeta}>Could not decode the stored addresses.</Text>
                )}
                <Pressable onPress={() => Linking.openURL(EXPLORER_ADDRESS(existingVault.address))}>
                  <Text style={styles.link}>Open vault on explorer</Text>
                </Pressable>
                <View style={styles.marketBox}>
                  <Text style={styles.cardLabel}>Vault value</Text>
                  <Text style={styles.marketTotal}>{homeTotalUsd === null ? '-' : formatUsd(homeTotalUsd)}</Text>
                  <Text style={styles.cardMeta}>
                    {homeTotalNgn === null ? 'NGN unavailable' : formatNgn(homeTotalNgn)}
                  </Text>
                  {homePrices ? (
                    <>
                      <Text style={styles.cardMeta}>
                        SOL {formatUsd(homePrices.sol.usd)} · 24h {formatChange(homePrices.sol.usd24h)}
                      </Text>
                      <Text style={styles.cardMeta}>
                        USDC {formatUsd(homePrices.usdc.usd)} · 24h {formatChange(homePrices.usdc.usd24h)}
                      </Text>
                      <Text style={styles.cardMeta}>
                        {homePrices.stale ? 'Stale · ' : ''}Updated{' '}
                        {new Date(homePrices.fetchedAt).toLocaleTimeString()}
                      </Text>
                    </>
                  ) : (
                    <Text style={styles.cardMeta}>
                      {homeMarket?.error ? `Price unavailable: ${homeMarket.error}` : 'Price unavailable'}
                    </Text>
                  )}
                  <Text style={styles.attribution}>{ATTRIBUTION}</Text>
                  <Pressable onPress={() => setScreen('holdings')}>
                    <Text style={styles.link}>View holdings</Text>
                  </Pressable>
                </View>
                {signature ? (
                  <>
                    <Text style={styles.cardMeta}>Created by transaction</Text>
                    <Text style={styles.mono}>{signature}</Text>
                    <Pressable onPress={() => Linking.openURL(EXPLORER_TX(signature))}>
                      <Text style={styles.link}>Open transaction on explorer</Text>
                    </Pressable>
                  </>
                ) : null}
              </View>
            ) : step === 'form' ? (
              <View style={styles.card}>
                <Text style={styles.cardLabel}>Withdrawal addresses</Text>
                <Text style={styles.cardMeta}>
                  Enter all five yourself. All must be different valid Solana addresses. Demo test addresses are
                  rejected.
                </Text>
                {inputs.map((value, index) => {
                  const error = showErrors
                    ? index === signerIndex
                      ? SIGNER_ADDRESS_ERROR
                      : validation.errors[index]
                    : null
                  return (
                    <View key={index} style={styles.inputBlock}>
                      <Text style={styles.inputLabel}>Address {index + 1}</Text>
                      <TextInput
                        value={value}
                        onChangeText={(text) => updateInput(index, text)}
                        placeholder={`Paste withdrawal address ${index + 1}`}
                        placeholderTextColor="#5c6a57"
                        autoCapitalize="none"
                        autoCorrect={false}
                        spellCheck={false}
                        style={[styles.input, error ? styles.inputError : null]}
                      />
                      {error ? <Text style={styles.fieldError}>{error}</Text> : null}
                    </View>
                  )
                })}
                <Pressable
                  onPress={goToReview}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    !formValid && styles.primaryDisabled,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.primaryText}>Review & confirm</Text>
                </Pressable>
                {showErrors && !formValid ? (
                  <Text style={styles.fieldError}>Fix the highlighted fields to continue.</Text>
                ) : null}
              </View>
            ) : step === 'review' && validation.normalized ? (
              <View style={styles.card}>
                <Text style={styles.cardLabel}>Confirm these five addresses</Text>
                {validation.normalized.map((address, index) => (
                  <View key={address} style={styles.reviewRow}>
                    <Text style={styles.reviewIndex}>{index + 1}</Text>
                    <Text style={[styles.mono, styles.reviewAddress]}>{address}</Text>
                    <CopyButton value={address} />
                  </View>
                ))}
                <View style={styles.warningBox}>
                  <Text style={styles.warningText}>
                    This is permanent. The vault has no instruction to change, add, remove or replace these addresses -
                    not even by you.
                  </Text>
                </View>
                <Pressable onPress={() => setUnderstood((current) => !current)} style={styles.checkboxRow}>
                  <View style={[styles.checkbox, understood && styles.checkboxChecked]}>
                    {understood ? <Text style={styles.checkboxMark}>✓</Text> : null}
                  </View>
                  <Text style={styles.checkboxLabel}>
                    I checked all five addresses and understand they are permanent.
                  </Text>
                </Pressable>
                {sendError ? <Text style={styles.fieldError}>{sendError}</Text> : null}
                <Pressable
                  onPress={confirmCreate}
                  disabled={!understood || sending}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    (!understood || sending) && styles.primaryDisabled,
                    pressed && styles.pressed,
                  ]}
                >
                  {sending ? (
                    <ActivityIndicator color="#0f1a0c" size="small" />
                  ) : (
                    <Text style={styles.primaryText}>Create vault on devnet</Text>
                  )}
                </Pressable>
                <Pressable onPress={() => setStep('form')} disabled={sending} style={styles.secondaryButton}>
                  <Text style={styles.secondaryText}>Back to edit addresses</Text>
                </Pressable>
              </View>
            ) : step === 'done' && signature ? (
              <>
                <View style={styles.card}>
                  <Text style={styles.successTitle}>Vault created</Text>
                  <Text style={styles.cardMeta}>Transaction signature</Text>
                  <Text style={styles.mono}>{signature}</Text>
                  <Text style={styles.cardMeta}>Vault address</Text>
                  <Text style={styles.mono}>{vaultPda(signer.publicKey).toBase58()}</Text>
                  <Pressable onPress={() => Linking.openURL(EXPLORER_TX(signature))}>
                    <Text style={styles.link}>Open transaction on explorer</Text>
                  </Pressable>
                </View>
              </>
            ) : null}
          </>
        ) : screen === 'holdings' ? (
          vault ? (
            <HoldingsScreen vault={vault} />
          ) : (
            <View style={styles.card}>
              <Text style={styles.cardMeta}>
                Create a vault first; holdings appear here once the vault exists on devnet.
              </Text>
            </View>
          )
        ) : screen === 'settings' ? (
          settingsPage === 'backup' ? (
            <>
              <View style={styles.card}>
                <Text style={styles.backupTitle}>Backup owner key</Text>
                <Text style={styles.backupWarning}>
                  Write this down and keep it safe. Anyone with this key can withdraw from your vault. Never share it.
                </Text>
                {signer.kind === 'mwa' ? (
                  <Text style={styles.cardMeta}>
                    A mobile wallet is connected. This burner key cannot withdraw from a vault owned by that wallet.
                  </Text>
                ) : null}
                <Text style={[styles.mono, styles.backupKey]}>
                  {revealKey ? ownerKeyText : `${ownerKeyText.slice(0, 4)}${'•'.repeat(16)}${ownerKeyText.slice(-4)}`}
                </Text>
                <View style={styles.keyButtons}>
                  <Pressable onPress={() => setRevealKey((current) => !current)} style={styles.showButton}>
                    <Text style={styles.showButtonText}>{revealKey ? 'Hide' : 'Reveal'}</Text>
                  </Pressable>
                  <CopyButton value={ownerKeyText} label="Copy private key" />
                </View>
                <Text style={styles.cardMeta}>
                  The full key stays hidden until you tap Reveal. Keep this screen closed during screen recordings.
                </Text>
                <Pressable
                  onPress={() => {
                    setRevealKey(false)
                    setSettingsPage('menu')
                  }}
                >
                  <Text style={styles.link}>Back to Settings</Text>
                </Pressable>
              </View>

              <View style={styles.card}>
                <Text style={styles.cardLabel}>Import owner key</Text>
                <Text style={styles.cardMeta}>
                  Paste an exported Solana private key (base58 or JSON byte array). Importing replaces the key kept on
                  this device and loads that key&apos;s vault if one exists. Back up the current key first if it owns a
                  vault, or you will lose access to that vault on this device.
                </Text>
                <TextInput
                  value={importText}
                  onChangeText={setImportText}
                  placeholder="Owner private key"
                  placeholderTextColor="#5c6a57"
                  autoCapitalize="none"
                  autoCorrect={false}
                  spellCheck={false}
                  multiline
                  style={[styles.input, styles.importInput]}
                />
                {importError ? <Text style={styles.fieldError}>{importError}</Text> : null}
                <Pressable
                  onPress={handleImportOwner}
                  disabled={importBusy}
                  style={({ pressed }) => [styles.primaryButton, (importBusy || pressed) && styles.pressed]}
                >
                  {importBusy ? (
                    <ActivityIndicator color="#0f1a0c" size="small" />
                  ) : (
                    <Text style={styles.primaryText}>Import owner key</Text>
                  )}
                </Pressable>
              </View>
            </>
          ) : (
            <>
              <View style={styles.card}>
                <Text style={styles.cardLabel}>Signing wallet</Text>
                <Text style={styles.cardMeta}>
                  Create, deposit and withdraw sign with the active signer. The on-device burner key always works;
                  connect a Solana Mobile wallet to sign with your own wallet instead (MWA).
                </Text>
                <Text style={styles.cardMeta}>
                  Active: {signerKindLabel} · {signerShort}
                </Text>
                {walletRestoring ? (
                  <View style={styles.walletRestoringRow}>
                    <ActivityIndicator color="#8bd17c" size="small" />
                    <Text style={styles.cardMeta}>Restoring saved wallet...</Text>
                  </View>
                ) : wallet ? (
                  <Pressable
                    onPress={handleDisconnectWallet}
                    style={({ pressed }) => [styles.walletButton, pressed && styles.pressed]}
                  >
                    <Text style={styles.walletButtonText}>Disconnect wallet</Text>
                  </Pressable>
                ) : (
                  <Pressable
                    onPress={handleConnectWallet}
                    disabled={walletBusy}
                    style={({ pressed }) => [styles.walletButton, (walletBusy || pressed) && styles.pressed]}
                  >
                    {walletBusy ? (
                      <ActivityIndicator color="#8bd17c" size="small" />
                    ) : (
                      <Text style={styles.walletButtonText}>Connect Solana Mobile wallet</Text>
                    )}
                  </Pressable>
                )}
                {walletError ? <Text style={styles.fieldError}>{walletError}</Text> : null}
                <Text style={styles.cardMeta}>
                  Needs a Solana wallet app (Phantom, Solflare, Seed Vault) on this phone, set to devnet, in an
                  installed build - not Expo Go.
                </Text>
              </View>

              <View style={styles.card}>
                <Text style={styles.cardLabel}>Settings</Text>
                <Text style={styles.cardMeta}>
                  Owner key backup and import live here. The private key never appears on the main Create Vault screen.
                </Text>
                <Pressable
                  onPress={() => {
                    setRevealKey(false)
                    setSettingsPage('backup')
                  }}
                  style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
                >
                  <Text style={styles.primaryText}>Open owner key backup</Text>
                </Pressable>
              </View>
            </>
          )
        ) : !vault ? (
          <View style={styles.card}>
            <Text style={styles.cardLabel}>No vault on this owner key yet</Text>
            <Text style={styles.cardMeta}>
              Deposits and withdrawals use the vault owned by this device&apos;s key. Create it first.
            </Text>
            <Pressable
              onPress={() => setScreen('create')}
              style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
            >
              <Text style={styles.primaryText}>Go to Create Vault</Text>
            </Pressable>
          </View>
        ) : screen === 'deposit' ? (
          <DepositScreen signer={signer} vault={vault} onVaultChanged={() => refreshVaultState(signer.publicKey)} />
        ) : screen === 'withdraw' ? (
          <WithdrawScreen signer={signer} vault={vault} onVaultChanged={() => refreshVaultState(signer.publicKey)} />
        ) : (
          <HistoryScreen vault={vault} />
        )}

        <Text style={styles.footer}>
          Devnet only. Test SOL, no real money. Signer: {signerShort} (
          {signer.kind === 'mwa' ? 'mobile wallet' : 'burner key'}). Burner owner: {ownerShort}
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0d140b' },
  scroll: { padding: 20, paddingTop: 64, paddingBottom: 48 },
  centered: {
    flex: 1,
    backgroundColor: '#0d140b',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  loadingText: { color: '#9db797', marginTop: 16 },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: { color: '#f2f7ee', fontSize: 30, fontWeight: '700' },
  tabs: {
    flexDirection: 'row',
    marginTop: 14,
    marginBottom: 4,
    backgroundColor: '#101a0d',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#26351f',
    padding: 4,
  },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: 9 },
  tabActive: { backgroundColor: '#243d1f' },
  tabText: { color: '#8fa489', fontSize: 13, fontWeight: '600' },
  tabTextActive: { color: '#e7efe2' },
  chip: {
    backgroundColor: '#243d1f',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  chipText: { color: '#8bd17c', fontSize: 11, fontWeight: '700', letterSpacing: 1 },
  subtitle: { color: '#9db797', marginTop: 8, marginBottom: 20, lineHeight: 20 },
  card: {
    backgroundColor: '#162013',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#26351f',
    padding: 16,
    marginBottom: 16,
  },
  cardLabel: { color: '#e7efe2', fontSize: 16, fontWeight: '600', marginBottom: 8 },
  cardMeta: { color: '#8fa489', fontSize: 13, marginBottom: 8, lineHeight: 18 },
  mono: {
    color: '#d7e6d1',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 6,
  },
  airdropButton: {
    alignSelf: 'flex-start',
    backgroundColor: '#8bd17c',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    marginTop: 4,
  },
  airdropText: { color: '#0f1a0c', fontWeight: '700', fontSize: 13 },
  existingTitle: { color: '#f0c64d', fontSize: 16, fontWeight: '700', marginBottom: 8 },
  marketBox: {
    borderTopWidth: 1,
    borderTopColor: '#26351f',
    marginTop: 12,
    paddingTop: 12,
  },
  marketTotal: {
    color: '#f2f7ee',
    fontSize: 26,
    fontWeight: '700',
    marginBottom: 2,
  },
  attribution: { color: '#8fa489', fontSize: 11, marginTop: 8 },
  storedRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 6 },
  storedIndex: { color: '#9db797', fontSize: 13, width: 22 },
  storedAddress: { flex: 1, marginBottom: 0 },
  showButton: {
    borderWidth: 1,
    borderColor: '#2c3d25',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginRight: 8,
  },
  showButtonText: { color: '#8bd17c', fontSize: 12, fontWeight: '600' },
  inputBlock: { marginBottom: 12 },
  inputLabel: { color: '#a9bfa2', fontSize: 12, marginBottom: 6, fontWeight: '600' },
  input: {
    backgroundColor: '#0f170c',
    borderWidth: 1,
    borderColor: '#2c3d25',
    borderRadius: 10,
    color: '#f2f7ee',
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 13,
  },
  inputError: { borderColor: '#d96b5f' },
  fieldError: { color: '#d96b5f', fontSize: 12, marginTop: 6 },
  primaryButton: {
    backgroundColor: '#8bd17c',
    borderRadius: 12,
    alignItems: 'center',
    paddingVertical: 14,
    marginTop: 8,
  },
  primaryDisabled: { opacity: 0.4 },
  primaryText: { color: '#0f1a0c', fontWeight: '700', fontSize: 15 },
  pressed: { opacity: 0.8 },
  secondaryButton: { alignItems: 'center', paddingVertical: 12 },
  secondaryText: { color: '#8fa489', fontSize: 13 },
  reviewRow: { flexDirection: 'row', marginBottom: 8, alignItems: 'flex-start' },
  reviewIndex: {
    color: '#8bd17c',
    fontWeight: '700',
    width: 22,
    fontSize: 13,
    marginTop: 1,
  },
  reviewAddress: { flex: 1 },
  ownerRow: { flexDirection: 'row', alignItems: 'flex-start' },
  ownerAddress: { flex: 1 },
  importInput: { minHeight: 64, marginTop: 4 },
  keyButtons: { flexDirection: 'row', alignItems: 'center', marginTop: 8 },
  walletButton: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderColor: '#8bd17c',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 9,
    marginTop: 4,
  },
  walletButtonText: { color: '#8bd17c', fontSize: 13, fontWeight: '700' },
  walletRestoringRow: { flexDirection: 'row', alignItems: 'center', marginTop: 4 },
  balanceRow: { flexDirection: 'row', alignItems: 'flex-start' },
  balanceText: { flex: 1 },
  refreshButton: { paddingVertical: 2, paddingHorizontal: 6 },
  refreshText: { color: '#8bd17c', fontSize: 12, fontWeight: '600' },
  backupTitle: { color: '#f0c64d', fontSize: 16, fontWeight: '700', marginBottom: 8 },
  backupWarning: { color: '#f0c64d', fontSize: 13, lineHeight: 19, marginBottom: 10 },
  backupKey: { color: '#f2f7ee', fontSize: 12, lineHeight: 18 },
  warningBox: {
    backgroundColor: '#2a2410',
    borderColor: '#6b5a1f',
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginTop: 10,
    marginBottom: 12,
  },
  warningText: { color: '#f0c64d', fontSize: 13, lineHeight: 19 },
  checkboxRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 8 },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: '#5c6a57',
    marginRight: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxChecked: { backgroundColor: '#8bd17c', borderColor: '#8bd17c' },
  checkboxMark: { color: '#0f1a0c', fontWeight: '700', fontSize: 13 },
  checkboxLabel: { color: '#c6d7c0', fontSize: 13, flex: 1, lineHeight: 18 },
  successTitle: { color: '#8bd17c', fontSize: 18, fontWeight: '700', marginBottom: 10 },
  link: { color: '#8bd17c', fontSize: 13, fontWeight: '600', marginTop: 6 },
  errorTitle: { color: '#d96b5f', fontSize: 18, fontWeight: '700', marginBottom: 8 },
  errorText: { color: '#9db797', textAlign: 'center' },
  footer: { color: '#5c6a57', fontSize: 11, textAlign: 'center', marginTop: 8 },
})
