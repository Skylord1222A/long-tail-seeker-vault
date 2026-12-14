// Creates the local key material used for devnet. Never commit keys/.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Keypair } from '@solana/web3.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const keysDir = path.resolve(here, '..', 'keys')
fs.mkdirSync(keysDir, { recursive: true })

function keypairArray(kp) {
  return Array.from(kp.secretKey)
}

const walletFile = path.join(keysDir, 'devnet-wallet.json')
if (!fs.existsSync(walletFile)) {
  const wallet = Keypair.generate()
  fs.writeFileSync(walletFile, JSON.stringify(keypairArray(wallet), null, 2))
  console.log(`created devnet wallet ${wallet.publicKey.toBase58()}`)
} else {
  const wallet = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(walletFile, 'utf8'))))
  console.log(`existing devnet wallet ${wallet.publicKey.toBase58()}`)
}

const programFile = path.join(keysDir, 'program-keypair.json')
if (!fs.existsSync(programFile)) {
  const program = Keypair.generate()
  fs.writeFileSync(programFile, JSON.stringify(keypairArray(program), null, 2))
  console.log(`created program keypair ${program.publicKey.toBase58()}`)
} else {
  const program = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(programFile, 'utf8'))))
  console.log(`existing program keypair ${program.publicKey.toBase58()}`)
}

const whitelistFile = path.join(keysDir, 'whitelist.json')
const whitelistKeysFile = path.join(keysDir, 'whitelist-keypairs.json')
if (!fs.existsSync(whitelistFile)) {
  const whitelist = Array.from({ length: 5 }, () => Keypair.generate())
  fs.writeFileSync(
    whitelistKeysFile,
    JSON.stringify(
      whitelist.map((k) => keypairArray(k)),
      null,
      2,
    ),
  )
  fs.writeFileSync(
    whitelistFile,
    JSON.stringify(
      whitelist.map((k) => k.publicKey.toBase58()),
      null,
      2,
    ),
  )
  console.log('created 5 whitelist keypairs')
} else {
  console.log('existing whitelist')
  console.log(fs.readFileSync(whitelistFile, 'utf8').trim())
}
