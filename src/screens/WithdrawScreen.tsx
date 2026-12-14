import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { PublicKey } from '@solana/web3.js'

import { AssetPicker } from '../components/AssetPicker'
import type { AssetChoice } from '../components/AssetPicker'
import type { TokenHolding } from '../lib/assets'
import {
  assetSymbol,
  formatTokenAmount,
  getSolBalance,
  getTokenAccountAmount,
  getTokenHoldings,
  getVaultRentMinimum,
  sameTokenHoldings,
} from '../lib/assets'
import { ATTRIBUTION, fetchMarketPrices, formatChange, formatNgn, formatUsd } from '../lib/prices'
import type { MarketSnapshot } from '../lib/prices'
import type { Signer } from '../lib/signer'
import { colors, monoFont } from '../theme'
import {
  ActiveVault,
  EXPLORER_TX,
  OnChainFailure,
  associatedTokenAddress,
  createAtaIdempotentInstruction,
  customErrorCode,
  describeProgramError,
  formatSol,
  isValidAddress,
  parseAmount,
  vaultTokenPda,
  withdrawSolInstruction,
  withdrawTokenInstruction,
} from '../lib/vault'

interface WithdrawScreenProps {
  signer: Signer
  vault: ActiveVault
  onVaultChanged: () => Promise<void>
}

interface WithdrawResult {
  signature: string
  label: string
  decimals: number
  amount: number
  before: number
  after: number
  destination: string
  destinationToken: string | null
}

const SOL_KEY = 'sol'

export function WithdrawScreen({ signer, vault, onVaultChanged }: WithdrawScreenProps) {
  const [selected, setSelected] = useState<string>(SOL_KEY)
  const [vaultSol, setVaultSol] = useState<number | null>(null)
  const [vaultTokens, setVaultTokens] = useState<TokenHolding[] | null>(null)
  const [rentMin, setRentMin] = useState<number | null>(null)
  const [assetsBusy, setAssetsBusy] = useState(false)
  const [assetsError, setAssetsError] = useState<string | null>(null)

  const [destination, setDestination] = useState('')
  const [amount, setAmount] = useState('')
  const [stage, setStage] = useState<'form' | 'confirm'>('form')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [failedSignature, setFailedSignature] = useState<string | null>(null)
  const [result, setResult] = useState<WithdrawResult | null>(null)

  const [market, setMarket] = useState<MarketSnapshot | null>(null)
  const [priceBusy, setPriceBusy] = useState(false)

  const vaultKey = vault.address.toBase58()
  const lastLoadKey = useRef<string | null>(null)

  const loadAssets = useCallback(
    async (force = false) => {
      setAssetsBusy(true)
      setAssetsError(null)
      try {
        const [lamports, tokens, rent] = await Promise.all([
          getSolBalance(vault.address, force),
          getTokenHoldings(vault.address, force),
          getVaultRentMinimum(),
        ])
        const canonical = tokens.filter(
          (token) => vaultTokenPda(vault.address, new PublicKey(token.mint)).toBase58() === token.account,
        )
        setVaultSol((current) => (current === lamports ? current : lamports))
        setVaultTokens((current) => (sameTokenHoldings(current, canonical) ? current : canonical))
        setRentMin((current) => (current === rent ? current : rent))
        setSelected((current) =>
          current !== SOL_KEY && !canonical.some((token) => token.mint === current) ? SOL_KEY : current,
        )
      } catch (assetsFailure) {
        setAssetsError(assetsFailure instanceof Error ? assetsFailure.message : String(assetsFailure))
      } finally {
        setAssetsBusy(false)
      }
    },
    [vault.address],
  )

  const loadPrice = useCallback(async (force = false) => {
    setPriceBusy(true)
    try {
      setMarket(await fetchMarketPrices(force))
    } finally {
      setPriceBusy(false)
    }
  }, [])

  const price = market?.prices?.sol ?? null
  const priceError = market?.error ?? null

  useEffect(() => {
    if (lastLoadKey.current === vaultKey) {
      return
    }
    lastLoadKey.current = vaultKey
    // Fresh from RPC on mount; the asset cache must not serve a stale balance.
    loadAssets(true).catch(() => undefined)
  }, [loadAssets, vaultKey])

  useEffect(() => {
    const timer = setTimeout(() => {
      loadPrice(false).catch(() => undefined)
    }, 0)
    return () => clearTimeout(timer)
  }, [loadPrice])

  const selectedToken = useMemo(
    () => (selected === SOL_KEY ? null : (vaultTokens?.find((token) => token.mint === selected) ?? null)),
    [selected, vaultTokens],
  )

  const label = selected === SOL_KEY ? 'SOL' : selectedToken ? assetSymbol(selectedToken.mint) : 'token'
  const decimals = selected === SOL_KEY ? 9 : (selectedToken?.decimals ?? 0)
  const balanceUnits = selected === SOL_KEY ? vaultSol : (selectedToken?.amount ?? null)
  const availableUnits =
    selected === SOL_KEY
      ? vaultSol !== null && rentMin !== null
        ? Math.max(0, vaultSol - rentMin)
        : null
      : balanceUnits

  const amountUnits = useMemo(() => parseAmount(amount, decimals), [amount, decimals])
  const destinationValid = isValidAddress(destination)

  const solAmountUnits = selected === SOL_KEY ? amountUnits : null
  const usdEstimate = price && solAmountUnits !== null ? (solAmountUnits / 1e9) * price.usd : null
  const ngnEstimate = price && price.ngn !== null && solAmountUnits !== null ? (solAmountUnits / 1e9) * price.ngn : null

  const assetOptions = useMemo<AssetChoice[]>(() => {
    const options: AssetChoice[] = [
      {
        key: SOL_KEY,
        label: 'SOL',
        balance: vaultSol === null ? '...' : `${formatSol(vaultSol)} SOL`,
      },
    ]
    for (const token of vaultTokens ?? []) {
      const symbol = assetSymbol(token.mint)
      options.push({
        key: token.mint,
        label: symbol,
        balance: `${formatTokenAmount(token.amount, token.decimals)} ${symbol}`,
      })
    }
    return options
  }, [vaultSol, vaultTokens])

  const destinationTokenAccount = useMemo(() => {
    if (!selectedToken || !destinationValid) {
      return null
    }
    return associatedTokenAddress(new PublicKey(destination.trim()), new PublicKey(selectedToken.mint)).toBase58()
  }, [destination, destinationValid, selectedToken])

  function selectAsset(key: string) {
    setSelected(key)
    setAmount('')
    setError(null)
    setFailedSignature(null)
    setStage('form')
  }

  function goToConfirm() {
    setError(null)
    setFailedSignature(null)
    if (vaultTokens === null) {
      setError('Vault assets are still loading. Tap Refresh assets and try again.')
      return
    }
    if (selected !== SOL_KEY && !selectedToken) {
      setError('That token is no longer in the vault. Pick another asset.')
      return
    }
    if (!destination.trim()) {
      setError('Paste the destination address first')
      return
    }
    if (!destinationValid) {
      setError('Not a valid Solana address')
      return
    }
    if (amountUnits === null) {
      setError(`Enter a valid ${label} amount (up to ${decimals} decimals)`)
      return
    }
    if (availableUnits === null) {
      setError('The vault balance is still loading. Tap Refresh assets and try again.')
      return
    }
    if (availableUnits === 0) {
      setError(`The vault holds no ${label} right now.`)
      return
    }
    if (amountUnits > availableUnits) {
      setError(
        selected === SOL_KEY
          ? `Amount exceeds what can be withdrawn (${formatSol(
              availableUnits,
            )} SOL available, the vault keeps its rent-exempt balance)`
          : `Amount exceeds the vault's ${label} balance (${formatTokenAmount(availableUnits, decimals)} ${label})`,
      )
      return
    }
    setStage('confirm')
  }

  async function confirmWithdraw() {
    if (busy) {
      return
    }
    const target = destination.trim()
    if (!destinationValid) {
      setError('Not a valid Solana address')
      return
    }
    if (amountUnits === null) {
      setError(`Enter a valid ${label} amount (up to ${decimals} decimals)`)
      return
    }
    if (selected !== SOL_KEY && !selectedToken) {
      setError('That token is no longer in the vault. Pick another asset.')
      return
    }
    setBusy(true)
    setError(null)
    setFailedSignature(null)
    try {
      let signature: string
      let before: number
      let after: number
      let destinationToken: string | null = null
      let resultLabel = label
      let resultDecimals = decimals
      if (selected === SOL_KEY) {
        before = await getSolBalance(vault.address, true)
        signature = await signer.signAndSend(
          [withdrawSolInstruction(signer.publicKey, vault.address, new PublicKey(target), amountUnits)],
          { skipPreflight: true },
        )
        after = await getSolBalance(vault.address, true)
      } else {
        const mint = new PublicKey(selected)
        const vaultToken = vaultTokenPda(vault.address, mint)
        destinationToken = associatedTokenAddress(new PublicKey(target), mint).toBase58()
        before = await getTokenAccountAmount(vaultToken)
        signature = await signer.signAndSend(
          [
            // Idempotent: creates the destination token account only if needed.
            // If the destination is not whitelisted the whole tx rolls back.
            createAtaIdempotentInstruction(signer.publicKey, new PublicKey(target), mint),
            withdrawTokenInstruction(
              signer.publicKey,
              vault.address,
              mint,
              new PublicKey(destinationToken),
              amountUnits,
            ),
          ],
          { skipPreflight: true },
        )
        after = await getTokenAccountAmount(vaultToken)
        resultLabel = assetSymbol(selected)
        resultDecimals = selectedToken?.decimals ?? decimals
      }
      setResult({
        signature,
        label: resultLabel,
        decimals: resultDecimals,
        amount: amountUnits,
        before,
        after,
        destination: target,
        destinationToken,
      })
      setStage('form')
      setAmount('')
      setDestination('')
      await loadAssets(true)
      await onVaultChanged()
    } catch (withdrawFailure) {
      const failure = withdrawFailure as OnChainFailure
      if (failure.signature) {
        setFailedSignature(failure.signature)
      }
      const code = customErrorCode(failure.onChainError)
      if (code === 4) {
        setError(
          'Rejected on-chain: Invalid destination (Custom(4)). Only the five addresses stored at vault creation can receive funds.',
        )
      } else {
        setError(describeProgramError(withdrawFailure))
      }
      await loadAssets(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <View>
      <View style={styles.card}>
        <Text style={styles.cardLabel}>Vault assets</Text>
        <Text style={styles.cardMeta}>
          Pick any asset the vault holds. Balances load once and refresh only when you tap or after a transaction.
        </Text>
        <AssetPicker options={assetOptions} selected={selected} onSelect={selectAsset} />
        {assetsBusy ? <ActivityIndicator color={colors.accent} size="small" /> : null}
        {assetsError ? <Text style={styles.errorText}>Balance unavailable: {assetsError}</Text> : null}
        <Pressable onPress={() => loadAssets(true)} disabled={assetsBusy} style={styles.refreshButton}>
          <Text style={styles.refreshText}>Refresh assets</Text>
        </Pressable>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardLabel}>SOL price</Text>
        {price ? (
          <>
            <Text style={styles.priceLine}>
              {formatUsd(price.usd)} · {price.ngn === null ? 'NGN unavailable' : formatNgn(price.ngn)}
            </Text>
            <Text style={styles.cardMeta}>
              24h {formatChange(price.usd24h)}
              {market?.prices ? ` · fetched ${new Date(market.prices.fetchedAt).toLocaleTimeString()}` : ''}
            </Text>
            <Text style={styles.cardMeta}>
              {market?.prices?.stale ? 'Stale price · ' : ''}
              {ATTRIBUTION}
            </Text>
          </>
        ) : priceBusy ? (
          <ActivityIndicator color={colors.accent} size="small" />
        ) : (
          <Text style={styles.cardMeta}>{priceError ? `Price unavailable: ${priceError}` : 'Price unavailable'}</Text>
        )}
        {selected === SOL_KEY && amountUnits !== null && price ? (
          <Text style={styles.estimate}>
            {formatSol(amountUnits)} SOL ≈ {usdEstimate === null ? '-' : formatUsd(usdEstimate)}
            {ngnEstimate === null ? '' : ` · ${formatNgn(ngnEstimate)}`}
          </Text>
        ) : (
          <Text style={styles.cardMeta}>
            {selected === SOL_KEY
              ? 'Enter an amount to see the USD/NGN estimate.'
              : 'Fiat estimates are shown for SOL withdrawals.'}
          </Text>
        )}
        <Pressable onPress={() => loadPrice(true)} disabled={priceBusy} style={styles.refreshButton}>
          <Text style={styles.refreshText}>Refresh price</Text>
        </Pressable>
      </View>

      {stage === 'form' ? (
        <View style={styles.card}>
          <Text style={styles.cardLabel}>Withdraw {label}</Text>
          <Text style={styles.cardMeta}>
            {selected === SOL_KEY
              ? 'Paste the destination address. The app checks only the format; the vault program checks it on-chain, and only one of the five stored addresses can receive funds.'
              : `The destination wallet receives ${label} through its associated token account. The program only accepts it if that wallet is one of the five stored addresses.`}
          </Text>
          <Text style={styles.cardMeta}>
            {balanceUnits === null
              ? `Vault ${label} balance loading...`
              : selected === SOL_KEY
                ? `Vault holds ${formatSol(balanceUnits)} SOL. Withdrawable: ${formatSol(
                    availableUnits ?? 0,
                  )} SOL (rent-exempt reserve stays).`
                : `Vault holds ${formatTokenAmount(balanceUnits, decimals)} ${label}.`}
          </Text>
          <TextInput
            value={destination}
            onChangeText={setDestination}
            placeholder="Paste destination address"
            placeholderTextColor="#5c6a57"
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            style={styles.input}
          />
          {destination.trim() && !destinationValid ? (
            <Text style={styles.errorText}>Not a valid Solana address</Text>
          ) : null}
          <TextInput
            value={amount}
            onChangeText={setAmount}
            placeholder={`Amount in ${label}, up to ${decimals} decimals`}
            placeholderTextColor="#5c6a57"
            keyboardType="decimal-pad"
            style={styles.input}
          />
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          <Pressable onPress={goToConfirm} style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}>
            <Text style={styles.primaryText}>Review withdrawal</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.card}>
          <Text style={styles.cardLabel}>Confirm withdrawal</Text>
          <Text style={styles.cardMeta}>Asset</Text>
          <Text style={styles.confirmAmount}>{label}</Text>
          <Text style={styles.cardMeta}>Destination</Text>
          <Text style={styles.mono}>{destination.trim()}</Text>
          {destinationTokenAccount ? (
            <>
              <Text style={styles.cardMeta}>Destination token account</Text>
              <Text style={styles.mono}>{destinationTokenAccount}</Text>
            </>
          ) : null}
          <Text style={styles.cardMeta}>Amount</Text>
          <Text style={styles.confirmAmount}>
            {amountUnits === null ? '-' : `${formatTokenAmount(amountUnits, decimals)} ${label}`}
          </Text>
          {selected === SOL_KEY ? (
            <Text style={styles.cardMeta}>
              {price
                ? `≈ ${usdEstimate === null ? '-' : formatUsd(usdEstimate)}${
                    ngnEstimate === null ? '' : ` · ${formatNgn(ngnEstimate)}`
                  } at ${formatUsd(price.usd)}/SOL`
                : 'CoinGecko price unavailable right now'}
            </Text>
          ) : null}
          <View style={styles.warningBox}>
            <Text style={styles.warningText}>
              Only the five addresses stored at vault creation can receive withdrawals. If this is any other address,
              the program rejects it on-chain with InvalidDestination and no funds move (only the network fee is spent).
            </Text>
          </View>
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          {failedSignature ? (
            <View style={styles.resultBox}>
              <Text style={styles.cardMeta}>Rejected transaction signature</Text>
              <Text style={styles.mono}>{failedSignature}</Text>
              <Pressable onPress={() => Linking.openURL(EXPLORER_TX(failedSignature))}>
                <Text style={styles.link}>Open failed transaction on explorer</Text>
              </Pressable>
            </View>
          ) : null}
          <Pressable
            onPress={confirmWithdraw}
            disabled={busy}
            style={({ pressed }) => [styles.primaryButton, (busy || pressed) && styles.pressed]}
          >
            {busy ? (
              <ActivityIndicator color={colors.accentText} size="small" />
            ) : (
              <Text style={styles.primaryText}>
                Withdraw {amountUnits === null ? label : `${formatTokenAmount(amountUnits, decimals)} ${label}`}
              </Text>
            )}
          </Pressable>
          <Pressable onPress={() => setStage('form')} disabled={busy} style={styles.secondaryButton}>
            <Text style={styles.secondaryText}>Back to edit</Text>
          </Pressable>
        </View>
      )}

      {result ? (
        <View style={styles.card}>
          <Text style={styles.resultTitle}>Withdrawal confirmed</Text>
          <Text style={styles.cardMeta}>
            Sent {formatTokenAmount(result.amount, result.decimals)} {result.label} to:
          </Text>
          <Text style={styles.mono}>{result.destination}</Text>
          {result.destinationToken ? (
            <>
              <Text style={styles.cardMeta}>Destination token account</Text>
              <Text style={styles.mono}>{result.destinationToken}</Text>
            </>
          ) : null}
          <Text style={styles.cardMeta}>
            Vault {result.label} before: {formatTokenAmount(result.before, result.decimals)} · after:{' '}
            {formatTokenAmount(result.after, result.decimals)}
          </Text>
          <Text style={styles.mono}>{result.signature}</Text>
          <Pressable onPress={() => Linking.openURL(EXPLORER_TX(result.signature))}>
            <Text style={styles.link}>Open transaction on explorer</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    padding: 16,
    marginBottom: 16,
  },
  cardLabel: { color: colors.text, fontSize: 16, fontWeight: '600', marginBottom: 8 },
  cardMeta: { color: colors.meta, fontSize: 13, marginBottom: 8, lineHeight: 18 },
  mono: {
    color: colors.mono,
    fontFamily: monoFont,
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 6,
  },
  refreshButton: { alignSelf: 'flex-start', paddingVertical: 4 },
  refreshText: { color: colors.accent, fontSize: 12, fontWeight: '600' },
  priceLine: { color: colors.text, fontSize: 20, fontWeight: '700', marginBottom: 4 },
  estimate: { color: colors.accent, fontSize: 14, fontWeight: '600', marginTop: 4 },
  input: {
    backgroundColor: colors.inputBg,
    borderWidth: 1,
    borderColor: colors.inputBorder,
    borderRadius: 10,
    color: colors.text,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontFamily: monoFont,
    fontSize: 13,
    marginTop: 4,
    marginBottom: 4,
  },
  primaryButton: {
    backgroundColor: colors.accent,
    borderRadius: 12,
    alignItems: 'center',
    paddingVertical: 13,
    marginTop: 10,
  },
  primaryText: { color: colors.accentText, fontWeight: '700', fontSize: 15 },
  secondaryButton: { alignItems: 'center', paddingVertical: 12 },
  secondaryText: { color: colors.meta, fontSize: 13 },
  pressed: { opacity: 0.8 },
  errorText: { color: colors.danger, fontSize: 12, marginTop: 6, lineHeight: 17 },
  warningBox: {
    backgroundColor: colors.warnBox,
    borderColor: colors.warnBorder,
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginTop: 8,
    marginBottom: 4,
  },
  warningText: { color: colors.warn, fontSize: 13, lineHeight: 19 },
  confirmAmount: { color: colors.text, fontSize: 22, fontWeight: '700', marginBottom: 6 },
  resultTitle: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 6,
  },
  resultBox: {
    borderWidth: 1,
    borderColor: colors.cardBorder,
    backgroundColor: colors.inputBg,
    borderRadius: 10,
    padding: 12,
    marginTop: 12,
  },
  link: { color: colors.accent, fontSize: 13, fontWeight: '600', marginTop: 6 },
})
