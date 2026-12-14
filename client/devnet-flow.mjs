// End-to-end devnet walkthrough for long-tail-seeker-vault.
// Requires: keys/devnet-wallet.json (funded), keys/whitelist.json (5 addresses),
// client/program-id.json (written after deploy).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'
import { createMint, getAccount, getOrCreateAssociatedTokenAccount, mintTo } from '@solana/spl-token'
import {
  createVaultIx,
  depositSolIx,
  depositTokenIx,
  getAccountIfExists,
  loadProgramId,
  loadWallet,
  loadWhitelist,
  sendExpectedFailure,
  sendTx,
  vaultPda,
  vaultTokenPda,
  withdrawSolIx,
  withdrawTokenIx,
} from './vault-client.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..')
const rpcUrl = process.env.RPC_URL ?? 'https://api.devnet.solana.com'
const connection = new Connection(rpcUrl, 'confirmed')

const programId = loadProgramId()
const wallet = loadWallet()
const whitelist = loadWhitelist()
const vault = vaultPda(programId, wallet.publicKey)

const results = {
  cluster: 'devnet',
  rpc: rpcUrl,
  programId: programId.toBase58(),
  owner: wallet.publicKey.toBase58(),
  whitelist: whitelist.map((a) => a.toBase58()),
  vault: vault.toBase58(),
  transactions: {},
}

console.log(`program: ${programId.toBase58()}`)
console.log(`owner:   ${wallet.publicKey.toBase58()}`)
console.log(`vault:   ${vault.toBase58()}`)

const existing = await getAccountIfExists(connection, vault)
if (!existing) {
  const signature = await sendTx(connection, wallet, [createVaultIx(programId, wallet.publicKey, whitelist)])
  results.transactions.createVault = { signature, status: 'ok' }
  console.log(`create_vault            ok  ${signature}`)
} else {
  results.transactions.createVault = { status: 'skipped (vault already exists)' }
  console.log('create_vault            skipped (vault already exists)')
}

{
  const signature = await sendTx(connection, wallet, [
    depositSolIx(programId, wallet.publicKey, vault, Math.round(0.05 * LAMPORTS_PER_SOL)),
  ])
  results.transactions.depositSol = { signature, status: 'ok', lamports: Math.round(0.05 * LAMPORTS_PER_SOL) }
  console.log(`deposit_sol 0.05 SOL    ok  ${signature}`)
}

{
  const signature = await sendTx(connection, wallet, [
    withdrawSolIx(programId, wallet.publicKey, vault, whitelist[0], Math.round(0.01 * LAMPORTS_PER_SOL)),
  ])
  results.transactions.withdrawSolWhitelisted = {
    signature,
    status: 'ok',
    destination: whitelist[0].toBase58(),
    lamports: Math.round(0.01 * LAMPORTS_PER_SOL),
  }
  console.log(`withdraw_sol -> #0      ok  ${signature}`)
}

{
  const sixth = Keypair.generate().publicKey
  const { signature, err } = await sendExpectedFailure(
    connection,
    wallet,
    withdrawSolIx(programId, wallet.publicKey, vault, sixth, 1000),
  )
  results.transactions.withdrawSolSixthAddress = {
    signature,
    destination: sixth.toBase58(),
    status: 'failed as expected',
    error: err,
  }
  console.log(`withdraw_sol -> 6th     failed as expected  ${signature}`)
  console.log(`  on-chain error: ${JSON.stringify(err)}`)
}

// SPL token leg (same code path USDC uses: classic SPL Token program).
const mintFile = path.join(repoRoot, 'keys', 'test-mint.json')
let mint
if (fs.existsSync(mintFile)) {
  mint = new PublicKey(JSON.parse(fs.readFileSync(mintFile, 'utf8')).mint)
} else {
  mint = await createMint(connection, wallet, wallet.publicKey, null, 6)
  fs.writeFileSync(mintFile, JSON.stringify({ mint: mint.toBase58() }, null, 2))
}
results.testMint = mint.toBase58()
console.log(`test mint (6 decimals): ${mint.toBase58()}`)

const walletAta = await getOrCreateAssociatedTokenAccount(connection, wallet, mint, wallet.publicKey)
await mintTo(connection, wallet, mint, walletAta.address, wallet, 100_000_000)
console.log('minted 100 tUSDC to owner ATA')

const vaultToken = vaultTokenPda(programId, vault, mint)
{
  const signature = await sendTx(connection, wallet, [
    depositTokenIx(programId, wallet.publicKey, vault, mint, vaultToken, walletAta.address, 10_000_000),
  ])
  results.transactions.depositToken = {
    signature,
    status: 'ok',
    amount: '10.000000',
    mint: mint.toBase58(),
    vaultTokenAccount: vaultToken.toBase58(),
  }
  console.log(`deposit_token 10 tUSDC  ok  ${signature}`)
}

{
  const beneficiaryAta = await getOrCreateAssociatedTokenAccount(connection, wallet, mint, whitelist[0])
  const signature = await sendTx(connection, wallet, [
    withdrawTokenIx(programId, wallet.publicKey, vault, mint, vaultToken, beneficiaryAta.address, 4_000_000),
  ])
  const beneficiaryBalance = await getAccount(connection, beneficiaryAta.address)
  results.transactions.withdrawTokenWhitelisted = {
    signature,
    status: 'ok',
    amount: '4.000000',
    destinationTokenAccount: beneficiaryAta.address.toBase58(),
    beneficiary: whitelist[0].toBase58(),
    beneficiaryBalance: beneficiaryBalance.amount.toString(),
  }
  console.log(`withdraw_token -> #0    ok  ${signature}`)
}

{
  const sixth = Keypair.generate().publicKey
  const sixthAta = await getOrCreateAssociatedTokenAccount(connection, wallet, mint, sixth)
  const { signature, err } = await sendExpectedFailure(
    connection,
    wallet,
    withdrawTokenIx(programId, wallet.publicKey, vault, mint, vaultToken, sixthAta.address, 1_000_000),
  )
  results.transactions.withdrawTokenSixthOwner = {
    signature,
    status: 'failed as expected',
    destinationTokenAccount: sixthAta.address.toBase58(),
    beneficiary: sixth.toBase58(),
    error: err,
  }
  console.log(`withdraw_token -> 6th   failed as expected  ${signature}`)
  console.log(`  on-chain error: ${JSON.stringify(err)}`)
}

const vaultAccount = await getAccountIfExists(connection, vault)
results.vaultState = {
  lamports: vaultAccount.lamports,
  dataLength: vaultAccount.data.length,
  dataHex: vaultAccount.data.toString('hex'),
}

const outDir = path.join(repoRoot, 'deployments')
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'devnet.json'), JSON.stringify(results, null, 2))
console.log('\nwrote deployments/devnet.json')
