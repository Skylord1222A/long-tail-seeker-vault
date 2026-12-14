import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { PublicKey } from '@solana/web3.js'

import { AssetPicker } from '../components/AssetPicker'
import type { AssetChoice } from '../components/AssetPicker'
import { CopyButton } from '../components/CopyButton'
import type { TokenHolding } from '../lib/assets'
import {
  assetSymbol,
  formatTokenAmount,
  getSolBalance,
  getTokenAccountAmount,
  getTokenHoldings,
  sameTokenHoldings,
} from '../lib/assets'
import type { Signer } from '../lib/signer'
import { colors, monoFont } from '../theme'
import {
  ActiveVault,
  EXPLORER_TX,
  USDC_MINT,
  depositSolInstruction,
  depositTokenInstruction,
  describeProgramError,
  formatSol,
  parseAmount,
  vaultTokenPda,
} from '../lib/vault'

interface DepositScreenProps {
  signer: Signer
  vault: ActiveVault
  onVaultChanged: () => Promise<void>
}

interface DepositResult {
  signature: string
  label: string
  decimals: number
  amount: number
  before: number
  after: number
}

const SOL_KEY = 'sol'

export function DepositScreen({ signer, vault, onVaultChanged }: DepositScreenProps) {
  const [selected, setSelected] = useState<string>(SOL_KEY)
  const [vaultSol, setVaultSol] = useState<number | null>(null)
  const [ownerSol, setOwnerSol] = useState<number | null>(null)
  const [vaultTokens, setVaultTokens] = useState<TokenHolding[] | null>(null)
  const [ownerTokens, setOwnerTokens] = useState<TokenHolding[] | null>(null)
  const [balancesBusy, setBalancesBusy] = useState(false)
  const [balancesError, setBalancesError] = useState<string | null>(null)

  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<DepositResult | null>(null)

  const ownerKey = signer.publicKey.toBase58()
  const vaultKey = vault.address.toBase58()
  const lastLoadKey = useRef<string | null>(null)

  const loadBalances = useCallback(
    async (force = false) => {
      setBalancesBusy(true)
      setBalancesError(null)
      try {
        const [vaultLamports, ownerLamports, vaultTokenList, ownerTokenList] = await Promise.all([
          getSolBalance(vault.address, force),
          getSolBalance(signer.publicKey, force),
          getTokenHoldings(vault.address, force),
          getTokenHoldings(signer.publicKey, force),
        ])
        const spendable = ownerTokenList.filter((token) => token.amount > 0)
        const canonicalVaultTokens = vaultTokenList.filter(
          (token) => vaultTokenPda(vault.address, new PublicKey(token.mint)).toBase58() === token.account,
        )
        setVaultSol((current) => (current === vaultLamports ? current : vaultLamports))
        setOwnerSol((current) => (current === ownerLamports ? current : ownerLamports))
        setVaultTokens((current) => (sameTokenHoldings(current, canonicalVaultTokens) ? current : canonicalVaultTokens))
        setOwnerTokens((current) => (sameTokenHoldings(current, spendable) ? current : spendable))
        setSelected((current) =>
          current !== SOL_KEY && !spendable.some((token) => token.mint === current) ? SOL_KEY : current,
        )
      } catch (balancesFailure) {
        setBalancesError(balancesFailure instanceof Error ? balancesFailure.message : String(balancesFailure))
      } finally {
        setBalancesBusy(false)
      }
    },
    [signer.publicKey, vault.address],
  )

  useEffect(() => {
    const key = `${ownerKey}:${vaultKey}`
    if (lastLoadKey.current === key) {
      return
    }
    lastLoadKey.current = key
    // Fresh from RPC on mount; the asset cache must not serve a stale balance.
    loadBalances(true).catch(() => undefined)
  }, [loadBalances, ownerKey, vaultKey])

  const selectedToken = useMemo(
    () => (selected === SOL_KEY ? null : (ownerTokens?.find((token) => token.mint === selected) ?? null)),
    [ownerTokens, selected],
  )

  const label = selected === SOL_KEY ? 'SOL' : selectedToken ? assetSymbol(selectedToken.mint) : 'token'
  const decimals = selected === SOL_KEY ? 9 : (selectedToken?.decimals ?? 0)
  const ownerBalance = selected === SOL_KEY ? ownerSol : (selectedToken?.amount ?? null)
  const vaultBalance =
    selected === SOL_KEY ? vaultSol : (vaultTokens?.find((token) => token.mint === selected)?.amount ?? 0)

  const amountUnits = useMemo(() => parseAmount(amount, decimals), [amount, decimals])

  const assetOptions = useMemo<AssetChoice[]>(() => {
    const options: AssetChoice[] = [
      {
        key: SOL_KEY,
        label: 'SOL',
        balance: ownerSol === null ? '...' : `${formatSol(ownerSol)} SOL`,
      },
    ]
    for (const token of ownerTokens ?? []) {
      const symbol = assetSymbol(token.mint)
      options.push({
        key: token.mint,
        label: symbol,
        balance: `${formatTokenAmount(token.amount, token.decimals)} ${symbol}`,
      })
    }
    return options
  }, [ownerSol, ownerTokens])

  function selectAsset(key: string) {
    setSelected(key)
    setAmount('')
    setError(null)
    setResult(null)
  }

  async function handleDeposit() {
    if (busy) {
      return
    }
    if (selected !== SOL_KEY && !selectedToken) {
      setError('That token is not in this wallet. Pick another asset.')
      return
    }
    if (amountUnits === null) {
      setError(`Enter a valid ${label} amount (up to ${decimals} decimals)`)
      return
    }
    if (ownerBalance === null) {
      setError('Your balance is still loading. Tap Refresh balances and try again.')
      return
    }
    if (selected !== SOL_KEY && amountUnits > ownerBalance) {
      setError(`You only hold ${formatTokenAmount(ownerBalance, decimals)} ${label}.`)
      return
    }
    if (selected === SOL_KEY && amountUnits + 5_000 > ownerBalance) {
      setError(`Not enough SOL on this device (${formatSol(ownerBalance)} available, keep a little for the fee)`)
      return
    }
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      let signature: string
      let before: number
      let after: number
      let resultLabel = label
      let resultDecimals = decimals
      if (selected === SOL_KEY) {
        before = await getSolBalance(vault.address, true)
        signature = await signer.signAndSend([depositSolInstruction(signer.publicKey, vault.address, amountUnits)])
        after = await getSolBalance(vault.address, true)
      } else {
        const mint = new PublicKey(selected)
        const vaultToken = vaultTokenPda(vault.address, mint)
        before = await getTokenAccountAmount(vaultToken)
        signature = await signer.signAndSend([
          depositTokenInstruction(
            signer.publicKey,
            vault.address,
            mint,
            new PublicKey(selectedToken!.account),
            amountUnits,
          ),
        ])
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
      })
      setAmount('')
      await loadBalances(true)
      await onVaultChanged()
    } catch (depositFailure) {
      setError(describeProgramError(depositFailure))
      await loadBalances(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <View>
      <View style={styles.card}>
        <Text style={styles.cardLabel}>Vault balances</Text>
        <View style={styles.row}>
          <Text style={[styles.mono, styles.flexText]}>{vault.address.toBase58()}</Text>
          <CopyButton value={vault.address.toBase58()} />
        </View>
        <Text style={styles.bigBalance}>{vaultSol === null ? '...' : `${formatSol(vaultSol)} SOL`}</Text>
        {vaultTokens === null ? (
          <Text style={styles.cardMeta}>Loading vault tokens...</Text>
        ) : vaultTokens.length === 0 ? (
          <Text style={styles.cardMeta}>No SPL tokens in the vault yet.</Text>
        ) : (
          vaultTokens.map((token) => (
            <Text key={token.mint} style={styles.tokenRow}>
              {assetSymbol(token.mint)}: {formatTokenAmount(token.amount, token.decimals)}
            </Text>
          ))
        )}
        {balancesBusy ? <ActivityIndicator color={colors.accent} size="small" /> : null}
        {balancesError ? <Text style={styles.errorText}>Balances unavailable: {balancesError}</Text> : null}
        <Pressable onPress={() => loadBalances(true)} disabled={balancesBusy} style={styles.refreshButton}>
          <Text style={styles.refreshText}>Refresh balances</Text>
        </Pressable>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardLabel}>Deposit asset</Text>
        <Text style={styles.cardMeta}>
          Anyone may fund the vault. Balances load once and refresh only when you tap or after a transaction.
        </Text>
        <AssetPicker options={assetOptions} selected={selected} onSelect={selectAsset} />
        <Text style={styles.cardMeta}>
          You hold: {ownerBalance === null ? '...' : `${formatTokenAmount(ownerBalance, decimals)} ${label}`}
        </Text>
        <Text style={styles.cardMeta}>
          Vault holds: {vaultBalance === null ? '...' : `${formatTokenAmount(vaultBalance, decimals)} ${label}`}
        </Text>
        {selected !== SOL_KEY ? (
          <Text style={styles.cardMeta}>
            The first deposit of a token creates the vault&apos;s token account; the depositor pays ~0.002 SOL rent.
          </Text>
        ) : null}
        <Text style={styles.cardMeta}>
          Need test USDC? Get it at{' '}
          <Text style={styles.link} onPress={() => Linking.openURL('https://faucet.circle.com/')}>
            faucet.circle.com
          </Text>{' '}
          (select Solana devnet), then pick {assetSymbol(USDC_MINT.toBase58())} here.
        </Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardLabel}>Deposit {label}</Text>
        <TextInput
          value={amount}
          onChangeText={setAmount}
          placeholder={`Amount in ${label}, up to ${decimals} decimals`}
          placeholderTextColor="#5c6a57"
          keyboardType="decimal-pad"
          style={styles.input}
        />
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        <Pressable
          onPress={handleDeposit}
          disabled={busy}
          style={({ pressed }) => [styles.primaryButton, (busy || pressed) && styles.pressed]}
        >
          {busy ? (
            <ActivityIndicator color={colors.accentText} size="small" />
          ) : (
            <Text style={styles.primaryText}>
              Deposit {amountUnits === null ? label : `${formatTokenAmount(amountUnits, decimals)} ${label}`}
            </Text>
          )}
        </Pressable>
        {result ? (
          <View style={styles.resultBox}>
            <Text style={styles.resultTitle}>Deposit confirmed</Text>
            <Text style={styles.cardMeta}>
              Deposited {formatTokenAmount(result.amount, result.decimals)} {result.label}
            </Text>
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
  row: { flexDirection: 'row', alignItems: 'flex-start' },
  flexText: { flex: 1 },
  bigBalance: {
    color: colors.text,
    fontSize: 24,
    fontWeight: '700',
    marginTop: 4,
    marginBottom: 2,
  },
  tokenRow: {
    color: colors.mono,
    fontFamily: monoFont,
    fontSize: 13,
    marginBottom: 4,
  },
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
  },
  primaryButton: {
    backgroundColor: colors.accent,
    borderRadius: 12,
    alignItems: 'center',
    paddingVertical: 13,
    marginTop: 10,
  },
  primaryText: { color: colors.accentText, fontWeight: '700', fontSize: 15 },
  pressed: { opacity: 0.8 },
  refreshButton: { alignSelf: 'flex-start', paddingVertical: 4 },
  refreshText: { color: colors.accent, fontSize: 12, fontWeight: '600' },
  errorText: { color: colors.danger, fontSize: 12, marginTop: 6, lineHeight: 17 },
  link: { color: colors.accent, fontSize: 13, fontWeight: '600', marginTop: 6 },
  resultBox: {
    borderWidth: 1,
    borderColor: colors.cardBorder,
    backgroundColor: colors.inputBg,
    borderRadius: 10,
    padding: 12,
    marginTop: 12,
  },
  resultTitle: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 6,
  },
})
