import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from '@solana/web3.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..')

export const IX = {
  CREATE_VAULT: 0,
  DEPOSIT_SOL: 1,
  WITHDRAW_SOL: 2,
  DEPOSIT_TOKEN: 3,
  WITHDRAW_TOKEN: 4,
}

export const TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')

export function loadProgramId() {
  const file = path.join(here, 'program-id.json')
  if (!fs.existsSync(file)) {
    throw new Error(`missing ${file} - deploy the program first`)
  }
  return new PublicKey(JSON.parse(fs.readFileSync(file, 'utf8')).programId)
}

export function loadWallet(relPath = 'keys/devnet-wallet.json') {
  const file = path.join(repoRoot, relPath)
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, 'utf8'))))
}

export function loadWhitelist(relPath = 'keys/whitelist.json') {
  const file = path.join(repoRoot, relPath)
  return JSON.parse(fs.readFileSync(file, 'utf8')).map((a) => new PublicKey(a))
}

export function vaultPda(programId, owner) {
  return PublicKey.findProgramAddressSync([Buffer.from('vault'), owner.toBuffer()], programId)[0]
}

export function vaultTokenPda(programId, vault, mint) {
  return PublicKey.findProgramAddressSync([Buffer.from('token'), vault.toBuffer(), mint.toBuffer()], programId)[0]
}

export function createVaultIx(programId, owner, whitelist) {
  if (whitelist.length !== 5) {
    throw new Error('exactly 5 whitelist addresses are required')
  }
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: vaultPda(programId, owner), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([Buffer.from([IX.CREATE_VAULT]), ...whitelist.map((a) => a.toBuffer())]),
  })
}

export function depositSolIx(programId, depositor, vault, lamports) {
  const data = Buffer.alloc(9)
  data.writeUInt8(IX.DEPOSIT_SOL, 0)
  data.writeBigUInt64LE(BigInt(lamports), 1)
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: depositor, isSigner: true, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  })
}

export function withdrawSolIx(programId, owner, vault, destination, lamports) {
  const data = Buffer.alloc(9)
  data.writeUInt8(IX.WITHDRAW_SOL, 0)
  data.writeBigUInt64LE(BigInt(lamports), 1)
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  })
}

export function depositTokenIx(programId, depositor, vault, mint, vaultToken, depositorToken, amount) {
  const data = Buffer.alloc(9)
  data.writeUInt8(IX.DEPOSIT_TOKEN, 0)
  data.writeBigUInt64LE(BigInt(amount), 1)
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: depositor, isSigner: true, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: vaultToken, isSigner: false, isWritable: true },
      { pubkey: depositorToken, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  })
}

export function withdrawTokenIx(programId, owner, vault, mint, vaultToken, destinationToken, amount) {
  const data = Buffer.alloc(9)
  data.writeUInt8(IX.WITHDRAW_TOKEN, 0)
  data.writeBigUInt64LE(BigInt(amount), 1)
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: vault, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: vaultToken, isSigner: false, isWritable: true },
      { pubkey: destinationToken, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data,
  })
}

export async function sendTx(connection, payer, ixs, signers = []) {
  const tx = new Transaction()
  for (const ix of ixs) tx.add(ix)
  return sendAndConfirmTransaction(connection, tx, [payer, ...signers], {
    commitment: 'confirmed',
  })
}

/** Sends a transaction that is expected to fail on-chain, and returns its signature. */
export async function sendExpectedFailure(connection, payer, ix) {
  const tx = new Transaction().add(ix)
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed')
  tx.recentBlockhash = blockhash
  tx.feePayer = payer.publicKey
  tx.sign(payer)
  const signature = await connection.sendRawTransaction(tx.serialize(), {
    skipPreflight: true,
    maxRetries: 0,
  })
  let err = null
  try {
    const confirmation = await connection.confirmTransaction(
      { signature, blockhash, lastValidBlockHeight },
      'confirmed',
    )
    err = confirmation.value.err
  } catch (e) {
    // web3.js v1 rejects with the raw TransactionError for failed txs.
    err = e?.value?.err ?? e?.err ?? e?.transactionError ?? e
  }
  return { signature, err }
}

export async function getAccountIfExists(connection, key) {
  return connection.getAccountInfo(key, 'confirmed')
}
