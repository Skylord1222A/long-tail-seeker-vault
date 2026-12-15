# Long-Tail Seeker Vault

**Demo video:** https://youtube.com/shorts/PxoZ4S1Yjxk · **X post:** https://x.com/Dannyart_/status/2132635567036768654 · **APK:** https://expo.dev/artifacts/eas/5PMWHdq3RCSGYhF66sCj01iHkuvjDSZG83_pmAXFzpA.apk · **Repository:** https://github.com/Skylord1222A/long-tail-seeker-vault · **Screenshots:** [Screenshots](#screenshots)

An immutable **5-address withdrawal vault** on Solana: the on-chain program plus an
Expo mobile app (create, deposit/withdraw any SPL token, on-chain history, holdings,
burner-key or Mobile Wallet Adapter signing).

The mobile app is built from the official Solana Mobile template
[`expo-web3js-wallet`](https://github.com/solana-mobile/templates/tree/main/mobile/expo-web3js-wallet)
(scaffolded with `npx solana-mobile@0.7.0 create --template expo-web3js-wallet`;
templates repo HEAD `44efac78c3391a896c84e4521917995bc7f057cf` at scaffold time).
The vault screens and program logic were then ported into that Expo Router structure.

**Devnet only. Test SOL and test SPL tokens. No mainnet, no real money.**

## Problem and customer

A leaked seed phrase or private key drains a wallet in seconds, and nothing on-chain
stops an attacker who already holds that key. Long-Tail Seeker Vault does not pretend
to protect the key; it limits where the money can go. At vault creation the owner
commits to exactly **five permanent withdrawal addresses**. Every withdrawal is
checked on-chain against that list: SOL must go to one of the five pubkeys, tokens
must go to token accounts owned by one of the five wallets, and anything else fails
with `Custom(4) InvalidDestination` and moves no funds. There is no admin, no timelock,
and no instruction that can edit, add to, or replace the list.

**Customer:** the long-tail saver, an everyday holder of SOL or SPL tokens on a phone
(a Seeker or any Android device with a Mobile Wallet Adapter wallet) who wants a
simple savings vault and accepts the trade-off: five pre-committed exits and
immutable rules instead of a custodial or upgradeable scheme.

## Business and distribution

- **Grant-funded first.** This is a devnet-only public good today: no users, no
  revenue. The next milestone is a grant to fund an independent review, burning the
  program upgrade authority, and shipping on mainnet.
- **Optional-fee v2 (v1 immutable).** v1 has no fee mechanism of any kind and its
  vault state can never be modified. Any protocol fee would only ever arrive in a new
  v2 program as an optional fee, never by mutating v1 vaults.
- **Premium / white-label.** Later revenue paths are premium app features (multiple
  vaults, alerts, portfolio export) and white-label vault deployments for
  communities, DAOs and wallets that want fixed-exit vaults under their own brand.
- **Distribution.** Solana Seeker and the Solana dApp Store, plus this public GitHub
  repository.
- **Status:** devnet only, no users and no revenue yet; mainnet is grant-funded and
  not live.

## Guarantees

| Requirement                                                 | How it is enforced on-chain                                                                                                                                                                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `create_vault` stores exactly 5 withdrawal addresses once   | Instruction data length must be exactly `1 + 5 * 32` bytes; the list is written into the vault PDA only inside `create_vault`                                                                                                  |
| No instruction to change / add / remove / replace addresses | The program has exactly five instruction tags; no tag writes the address list except `0` (`create_vault`), and the vault PDA can only be initialized once                                                                      |
| No admin, no timelock                                       | The vault account has no admin/authority field, no config account, no delayed-action state                                                                                                                                     |
| Anyone can deposit SOL                                      | `deposit_sol` performs a plain system transfer from any signer to the vault PDA                                                                                                                                                |
| Anyone can deposit USDC (or any classic SPL token)          | `deposit_token` transfers from the depositor's token account into a PDA-owned token account (authority = vault PDA, created on first deposit)                                                                                  |
| Only the owner can withdraw                                 | `withdraw_sol` / `withdraw_token` require the stored owner to sign                                                                                                                                                             |
| Withdrawal to a 6th address must fail                       | SOL: destination pubkey must byte-equal one of the 5 stored addresses. Tokens: the destination token account's **owner** must be one of the 5 stored wallets. Otherwise the instruction returns `Custom(4) InvalidDestination` |
| Vault stays rent-exempt                                     | SOL withdrawals are rejected if they would drop the vault below the rent-exempt minimum (`Custom(6)`)                                                                                                                          |

## Program ID (devnet)

```
PT9dNpiHMoxqWXSmdwSF63DYv6Q41XDdVwpHnHXwVS7
```

- Explorer: https://explorer.solana.com/address/PT9dNpiHMoxqWXSmdwSF63DYv6Q41XDdVwpHnHXwVS7?cluster=devnet
- Deploy tx: https://explorer.solana.com/tx/4WsHMLgu3skQey8JWV3qayXTXGPiTJLqPGj7gt1MRuEcJrSXVBfiCrem4sPPdnWZMPC6M84rt8EmKixvJwtVJ3GC?cluster=devnet
- Deployed slot 531413290, upgrade authority `HYpznfyM3CJRkDaHZGwiXKgAEi5kkSE2APcr4XSqea24` (see upgrade caveat below)

## Instructions

All amounts are little-endian `u64` in base units (lamports / token base units).

| Tag | Instruction      | Accounts (in order)                                                                                                                                                     | Data                  |
| --- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| 0   | `create_vault`   | `owner` (signer, writable), `vault` (writable PDA `["vault", owner]`), `system_program`                                                                                 | 5 × 32-byte addresses |
| 1   | `deposit_sol`    | `depositor` (signer, writable), `vault` (writable), `system_program`                                                                                                    | `u64`                 |
| 2   | `withdraw_sol`   | `owner` (signer), `vault` (writable), `destination` (writable), `system_program`                                                                                        | `u64`                 |
| 3   | `deposit_token`  | `depositor` (signer, writable), `vault`, `mint`, `vault_token` (writable PDA `["token", vault, mint]`), `depositor_token` (writable), `token_program`, `system_program` | `u64`                 |
| 4   | `withdraw_token` | `owner` (signer), `vault`, `mint`, `vault_token` (writable), `destination_token` (writable), `token_program`                                                            | `u64`                 |

Only the classic SPL Token program (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`) is
accepted, which is the program USDC uses. Token destinations are validated by the
token account's `owner` field, so tokens can only reach token accounts controlled by
one of the five stored wallets.

## Vault state layout (201 bytes, owned by the program)

| Offset | Size | Field                                                        |
| ------ | ---- | ------------------------------------------------------------ |
| 0      | 8    | discriminator `ltvault1`                                     |
| 8      | 1    | PDA bump                                                     |
| 9      | 32   | owner pubkey                                                 |
| 41     | 160  | five withdrawal addresses (32 bytes each, in creation order) |

The address list is written exactly once, in `create_vault`. Every other instruction
only reads it.

## Error codes

| Code | Name                  |
| ---- | --------------------- |
| 0    | `InvalidInstruction`  |
| 1    | `InvalidVault`        |
| 2    | `AlreadyInitialized`  |
| 3    | `Unauthorized`        |
| 4    | `InvalidDestination`  |
| 5    | `DuplicateAddress`    |
| 6    | `InsufficientFunds`   |
| 7    | `InvalidTokenAccount` |

## Tests

Rust integration tests against the SBF build via `solana-program-test`:

```
running 14 tests
test create_vault_stores_exactly_five_addresses ... ok
test create_vault_twice_fails ... ok
test create_vault_rejects_duplicate_addresses ... ok
test deposit_sol_increases_vault_balance ... ok
test withdraw_sol_to_whitelisted_address_succeeds ... ok
test withdraw_sol_to_sixth_address_fails ... ok
test withdraw_sol_by_non_owner_fails ... ok
test withdraw_sol_cannot_drain_rent_exempt_balance ... ok
test unknown_instruction_tag_fails ... ok
test whitelist_unchanged_after_deposit_and_withdraw ... ok
test deposit_token_and_withdraw_to_whitelisted_owner ... ok
test withdraw_token_to_sixth_owner_fails ... ok
test create_vault_works_when_pda_prefunded ... ok
test deposit_token_works_when_vault_token_prefunded ... ok

test result: ok. 14 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out
```

The suite runs the real SPL Token program alongside the vault (a `spl_token.so`
built from `tools/spl-token-program`), so the token legs are genuine CPIs, not mocks.
SBPF note: devnet currently requires SBPFv3 binaries, so the deployed artifact was
rebuilt with `cargo-build-sbf --arch v3` from the Solana 4.5 toolchain
(platform-tools v1.57).

## Devnet transactions

Cluster: devnet. Owner/wallet: `HYpznfyM3CJRkDaHZGwiXKgAEi5kkSE2APcr4XSqea24`
Vault PDA: `DAHyMnJhKhzyMiB1FDK5AQAgyLrScE8ja2mrynB9pWgc` (201 bytes)
Full machine-readable run: [`deployments/devnet.json`](deployments/devnet.json)

| Action                                                                       | Result                                             | Signature (explorer: `https://explorer.solana.com/tx/<sig>?cluster=devnet`)                |
| ---------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| create_vault (5 addresses)                                                   | ok (first pass)                                    | `FRfHX89pJdTZhQJbgJamwYetZYqF4oSaemLVdxjrfHuYRmEPh3B1E4EKgEShBKEJGLaAZr2n5VVKMtfkJ3N4BSg`  |
| deposit_sol 0.05 SOL                                                         | ok (rerun)                                         | `5gfMRRgaLqv29Snv6DCTSxeKTZ8ttL4R7oKrMezStaBDQxnL8jBEPZhyx5RpthkmGbLZniU875gHtZY7cZRAH4qd` |
| withdraw_sol 0.01 → whitelist #0                                             | ok                                                 | `23CvnQ8AaJSbSYG6xZTTRS1mMuDXJW5FnRx4Mhaz9gGe548saQXTVzUYoruxpjEJRXtU5yYK6yJBbmQ2RHcNyYpR` |
| withdraw_sol 1000 lamports → random 6th address                              | **failed on-chain** `Custom(4)` InvalidDestination | `5KTS36fnjsdbWmSZ7gJM7j7sfDfi6hRJwnsfiLzDEqe5g1MQreKqtL8KW2hFqP2SpBvGj1zb1dX2zeDZoENmku9F` |
| deposit_token 10 tUSDC (mint `Fq7XEtfoP7rUtLxg17hNCGXmbUwmRNfcZfVE12Rqib35`) | ok                                                 | `5etLvcVqeZVyc76RrxDywAJB3EAWmFu4geYbRyj3iJv2DFbNgM5TwBu4N3tnV35S1z7jvcA1uYSNxucqBkJn5K43` |
| withdraw_token 4 tUSDC → whitelist #0 ATA                                    | ok                                                 | `33tYwr6QEFADat1M53MoUXXDtuLEwbtAFgWZjt4T4UxXH6uce6sykNpJm8MbVcoENXsUfqWbFzJnMpuuzrJXabbX` |
| withdraw_token 1 tUSDC → 6th owner's ATA                                     | **failed on-chain** `Custom(4)` InvalidDestination | `4TRFjL1PomkvnhT78RR7wknuadhrR7ac6wdHDerryWpphQsuYnKXzHCJyLpLvmZhxYUiRusFNbfEk7GHzbZ3gSrt` |

The create_vault signature is from the first pass; the rerun that produced the
remaining hashes skipped creation because the vault already exists (PDA per owner).
The two "failed as expected" transactions are confirmed on-chain with error
`{"InstructionError":[0,{"Custom":4}]}` — the program rejected the 6th address.

### Live deposit check (2026-12-12)

Two permissionless deposits from the repo devnet wallet into the MWA app vault
(`AF7Dpn…`) were confirmed and then decoded by the app's History module:

| Action                  | Result                                           | Explorer                                                                                                                               |
| ----------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| deposit_sol 0.001 SOL   | ok; vault lamports +1,000,000                    | https://explorer.solana.com/tx/1xgbhRPGjK2mcf342mvwDU25Brwsp31mEMm6U1Fsef2ZkfGxNyGgFXHUm6xT1JBX5iRG1ujeWocgzB2pMFELEF8?cluster=devnet  |
| deposit_token 0.5 tUSDC | ok; created vault token PDA, +500,000 base units | https://explorer.solana.com/tx/3DQR6NB8B6sSsp2oPX3sL4HgXVupNPm6y1FvmaA6grUJn2X9iFk8ZPjJ57FW6CNtPgTkWT9PMwLHYcbFvpGM1mgb?cluster=devnet |

### App-signed 6th-address rejection (MWA)

A withdrawal signed in Phantom over MWA, addressed to a wallet outside the five
stored addresses, was confirmed on-chain with the program's rejection:

- Signature: `4LbPP9h8u5Vr9v97UMYpFEf5cp6ncpV2MDmpz8BMYFxfC5Rq9cmgBjCr6W9TaA5xfgWKH2kSPH3U8xrFk2XXT2eR`
- Explorer: https://explorer.solana.com/tx/4LbPP9h8u5Vr9v97UMYpFEf5cp6ncpV2MDmpz8BMYFxfC5Rq9cmgBjCr6W9TaA5xfgWKH2kSPH3U8xrFk2XXT2eR?cluster=devnet
- On-chain error: `{"InstructionError":[0,{"Custom":4}]}` (`InvalidDestination`)

### Test SPL token (any-token path)

A standard SPL test mint was created on devnet for arbitrary-mint testing:

| Field                                    | Value                                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------ |
| Mint                                     | `F1puJnGXbugZ4FdrVpRRSGscnaNJsY4wpRkAfzeB9rbs`                                             |
| Decimals / supply                        | 6 / 1,000 tokens (entire supply minted once)                                               |
| Holder token account (ATA of `5XLX…QP2`) | `AjEi4uvoQMimBU8dqXLK4mP4HVdkxUw8daHziA93eCs9`                                             |
| Mint tx                                  | `5PKCxoUZzQHEZ7CDM7deuVtrx3AXki76J2jor1YxGc1LpWSgRJJqGHvVVcSD8iWAH5EBayPFdRUsEd3QkZLXDicq` |
| MintTo tx                                | `2XYhpoTYxf8jNs99bmEMbvsyT5Q92YLsuqKkjQH7nG12zyHr2o6HFTAiFjrGujYASd5PrdFfB7y9DSGYDEGkcUx4` |

No token was sent anywhere else. It is a plain SPL mint (no Metaplex metadata), so
wallets show the mint address rather than a FARVIEW/FARV name. The on-chain
deposit/withdraw token legs above were exercised with a separate test SPL mint
(`Fq7X…`); the app itself takes any mint with no allow-list.

## Build, test, deploy

Requires Rust + Solana CLI in WSL/Linux. The scripts default to the 2.2.x toolchain
(fine for building/testing locally); devnet now requires SBPFv3, so the deploy used
Solana CLI 4.4.0 with `cargo-build-sbf --arch v3` (platform-tools v1.57).

```bash
# build the SBF program + run the test suite (14/14)
./scripts/test.sh

# devnet deploy on platforms that require SBPFv3
cargo-build-sbf --arch v3
solana program deploy \
  --url devnet \
  --program-id keys/program-keypair.json \
  --keypair keys/devnet-wallet.json \
  target/deploy/long_tail_seeker_vault.so
```

Local key material (`keys/`) is git-ignored and must never be committed. The
devnet driver lives in `client/`:

```bash
cd client
npm install
node setup-keys.mjs      # wallet, program keypair, 5 whitelist addresses
node devnet-flow.mjs     # create -> deposit -> withdraw -> negative cases
```

## Mobile app (Expo)

The app lives at the repository root (`app/`, `src/`, `components/`) and uses Expo
Router. It was scaffolded from the official
`expo-web3js-wallet` template, then the vault screens were ported in; the template's
theme, router structure, providers, and Expo configuration are retained.

**Create Vault**

- Starts with **five empty inputs** - no defaults, no pre-filled addresses, and the
  five demo addresses from `deployments/devnet.json` are rejected if typed in.
- Validates every entry as a well-formed Solana address (base58, 32 bytes) and
  rejects duplicates across the five slots.
- Rejects the active signer address as any of the five (burner or Mobile Wallet
  Adapter): `Signer cannot be a withdrawal address`. No transaction is sent.
- Shows a review step listing all five normalized addresses with a permanence
  warning; `create_vault` is only sent after the user ticks "I understand these
  are permanent" and confirms.
- If a vault already exists for the active signer, it is shown immediately instead
  of allowing a second `create_vault`. After a wallet-signed create the app re-reads
  the vault PDA from devnet, so the vault appears without restarting or reconnecting.

**Deposit / Withdraw**

- Deposit SOL or **any classic SPL token** held by the active signer (no allow-list
  of mints); withdraw to the five stored addresses (the program rejects anything
  else on-chain). The app derives the vault's token account per mint on demand.
- Before a SOL withdrawal the app shows a USD and NGN estimate from the keyless
  public CoinGecko API (see [Market data](#market-data-coingecko)). Devnet demo only.

**Holdings**

- The Holdings tab (inside the vault) shows SOL and USDC balances held by the vault
  PDA, each with live price, 24h change, USD and NGN value, allocation %, and the
  vault total. Other SPL tokens held by the vault are listed with their balance
  (no market price is claimed for them).
- Includes a QR code of the vault deposit address plus Share and Copy actions.
  Balances are read fresh from devnet; prices come from the one shared CoinGecko
  call and show a last-updated time and "Data by CoinGecko API" attribution.

**History**

- Shows real on-chain deposit and withdraw transactions for the current vault,
  newest first: date/time, type, amount + token (SOL / USDC / other), masked
  from/to address, confirmed/failed status, and the signature with a Solana
  Explorer (devnet) link.
- Read from chain with `getSignaturesForAddress` on the vault PDA plus
  `getParsedTransaction` to decode the vault instruction data. No mock data; an
  empty vault shows "No transactions yet".

**Signing (burner key or Mobile Wallet Adapter)**

- Default: an on-device devnet demo owner keypair stored in `expo-secure-store`
  (burner key, not a real wallet), with a devnet airdrop button for fees.
- Settings → Signing wallet → **Connect Solana Mobile wallet** signs with
  **Phantom / Solflare / Seed Vault** over the Mobile Wallet Adapter (devnet
  chain). Each create/deposit/withdraw is approved in the wallet app.
- The MWA authorization token is saved in secure storage and reauthorized
  automatically on launch. The app only asks to connect again when the wallet
  revokes or expires the token.
- Wallet transactions are signed by the wallet and broadcast by the app, which
  then confirms them on devnet; a wallet-side session error can no longer be
  reported as a failed transaction that actually landed.
- Requires an installed build (not Expo Go) with a wallet app set to devnet.

### How Solana Mobile is used

The app starts from the official
[`expo-web3js-wallet`](https://github.com/solana-mobile/templates/tree/main/mobile/expo-web3js-wallet)
template (`npx solana-mobile@0.7.0 create --template expo-web3js-wallet`). That
template brings Expo SDK 58 / React Native 0.88, Expo Router, `@solana/web3.js` 1.x,
the Wallet UI providers (`@wallet-ui/react-native-web3js`), and the Android
`solana-wallet` intent filter used by Mobile Wallet Adapter.

The vault screens sign in one of two ways through the same `Signer` interface:

- an on-device devnet burner keypair (`expo-secure-store`), or
- Mobile Wallet Adapter via
  `@solana-mobile/mobile-wallet-adapter-protocol-web3js` 3.0.2
  (`transact` / `authorize` / `reauthorize` / `signTransactions`).

For MWA the wallet only signs; the app broadcasts the signed transaction with
`@solana/web3.js` and confirms it on devnet. The app requests the `devnet` chain and
stores the authorization token in secure storage for automatic reauthorization.

### Market data (keyless CoinGecko compliance)

One keyless public call supplies every price in the app:

```
https://api.coingecko.com/api/v3/simple/price
  ?ids=solana,usd-coin&vs_currencies=usd,ngn
  &include_24hr_change=true&include_last_updated_at=true
```

- **No key in the repo or the APK.** The app uses only the public keyless endpoint
  above. The repository and app code contain no CoinGecko key, and the exported
  Hermes bundle inside the release APK was scanned: `simple/price` and
  `Data by CoinGecko API` appear, while `pro-api`, `EXPO_PUBLIC_COINGECKO`, and
  `x-cg-pro-api-key` appear zero times. `.env.example` contains only a warning about
  `EXPO_PUBLIC_*` values.
- **Attribution.** Every screen that shows a price displays **"Data by CoinGecko API"**.
- **90-second cache.** Home, Holdings, and Withdraw share a single in-memory cache;
  the app never makes more than one request per 90 seconds, and manual refresh is
  throttled to the same window. There are no sparklines or extra CoinGecko calls.
- **Stale prices are labelled, never fabricated.** The last good response is persisted
  (`expo-secure-store`) so a cold start can show it. On HTTP 429/failure the app backs
  off (60s, doubling, capped at 5 minutes) and shows the last known price labelled
  **stale** with its fetch time. It never invents a price and never hides the vault
  balances.

**EAS preview APK** (internal distribution):

| Field         | Value                                                                          |
| ------------- | ------------------------------------------------------------------------------ |
| Build ID      | `fe3a3192-a4e7-4b3f-a51a-500317d60243`                                         |
| Artifact file | `builds/Seeker_Vault_Migrated.apk`                                             |
| Download      | https://expo.dev/artifacts/eas/5PMWHdq3RCSGYhF66sCj01iHkuvjDSZG83_pmAXFzpA.apk |
| Version       | 1.0.0                                                                          |
| Package       | `com.longtailseeker.vault`                                                     |
| Signing       | EAS-managed Android keystore (preview profile)                                 |

```bash
npm install
cp .env.example .env   # optional; the app needs no keys or secrets
npx expo start         # Expo Go: burner-key flows only (no MWA native module)
npx eas-cli build --platform android --profile preview   # installable APK
```

### MWA vault on devnet

A vault created from the app with a Mobile Wallet Adapter owner:

- Owner / signer wallet: `5XLXbq5JtNYCXuUzkiVCE4GenmsbGxNoCNzHs9EpWQP2`
- Vault PDA: `AF7DpnX4S6Av9fSBKaPGm5WM7vpNDpERpdsoFLfY1EbA`
- Explorer: https://explorer.solana.com/address/AF7DpnX4S6Av9fSBKaPGm5WM7vpNDpERpdsoFLfY1EbA?cluster=devnet

`create_vault` was signed in Phantom over MWA (sign-only, broadcast by the app) and
landed on-chain; the vault then appeared in the app without a restart.

6th-address rejection with an MWA-signed withdrawal: tested in-app and rejected
on-chain with `Custom(4)` (signature in
[App-signed 6th-address rejection](#app-signed-6th-address-rejection-mwa)).

## Repository layout

```
app/          Expo Router routes (single Vault screen + not-found)
src/          Ported vault app: lib (vault, signer, prices, assets, history), screens
components/   Template UI primitives/providers (retained) and ported vault components
program/      Solana program (native Rust, no framework) + tests/vault.rs suite
tools/        spl-token-program helper crate (builds the SPL Token .so used by tests)
client/       Node.js devnet driver (web3.js v1 + spl-token)
scripts/      build/test and deploy helpers
deployments/  devnet run results (public data only)
```

## Screenshots

Captured on a physical Seeker device running the migrated APK (build `fe3a3192`).

### Vault home: the five permanent withdrawal addresses

![Vault home showing the existing vault, its five permanent whitelist addresses, vault address and live value with CoinGecko attribution](docs/screenshots/create-five.jpg)

Shows the connected Mobile Wallet Adapter signer, the existing vault with its five
permanent withdrawal addresses (1-5, each with Show/Copy), the vault PDA and the live
vault value in USD and NGN with "Data by CoinGecko API" attribution.

### Holdings: keyless prices and deposit QR

![Holdings tab with SOL and USDC balances, USD and NGN values, CoinGecko attribution and the vault deposit QR code](docs/screenshots/holdings-qr.jpg)

Shows total vault value, SOL and USDC allocations with 24h change, the last-updated
time, "Data by CoinGecko API", and the QR code of the vault deposit address (the vault
PDA, not the owner wallet). Prices refresh at most every 90 seconds.

### Confirm withdrawal: whitelisted destination warning

![Confirm withdrawal screen for 0.1 SOL to a whitelisted destination with the five-address warning and live SOL price](docs/screenshots/confirm-withdraw.jpg)

Shows the withdrawal confirmation for 0.1 SOL to whitelist address #2, with the live
SOL price in USD and NGN, and the warning that only the five addresses stored at vault
creation can receive funds: anything else is rejected on-chain with `InvalidDestination`
(`Custom(4)`) and no funds move.

### Real devnet history — failed withdrawals to non-whitelisted destinations

![History tab showing real devnet vault history with failed withdrawals to non-whitelisted destinations, each with a signature and Solana Explorer link](docs/screenshots/history.jpg)

Shows the vault history read live from devnet, newest first. The visible entries are
withdrawals rejected on-chain because the destination is not one of the five permanent
whitelist addresses: each is listed as Failed with its signature and a Solana Explorer
(devnet) link. Nothing in the list is mocked.

## Security notes and limitations

- **Devnet only.** Not audited. Do not reuse with real funds without an independent review.
- The vault owner is a single keypair. There is no recovery, no multisig, no timelock.
  Choosing the owner key is the entire trust model.
- The five addresses are immutable, but they are not validated: a typo or a
  non-controlled address permanently redirects that slot. Double-check them before
  `create_vault`.
- SOL destinations are plain pubkeys. Token destinations must be token accounts whose
  owner is one of the five wallets; the driver derives the associated token account.
- **Immutable vault state, upgradeable program code.** Vault _state_ is immutable:
  the owner and the five withdrawal addresses are written once in `create_vault`, and
  no instruction can change, add to, or replace them. The program _code_ on devnet
  still has an upgrade authority (`HYpznfyM3CJRkDaHZGwiXKgAEi5kkSE2APcr4XSqea24`),
  which could replace the code for future transactions. The upgrade authority is the
  one remaining trust assumption and **must be burned before mainnet**:
  `solana program set-upgrade-authority PT9dNpiHMoxqWXSmdwSF63DYv6Q41XDdVwpHnHXwVS7 --final`
  (irreversible). Until it is burned, treat the deployed program as upgradeable.
- **Classic SPL Token only.** Deposits and withdrawals support only mints owned by the
  classic SPL Token program (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`). Token-2022
  mints are not supported.
- **Other tokens are unpriced.** Holdings shows SOL and USDC market prices from
  CoinGecko; any other SPL token in the vault is shown by balance only, with no
  market price.
- **History can be slow.** The History tab reads `getSignaturesForAddress` and then
  `getParsedTransaction` per transaction from the public devnet RPC, so it can be slow
  or rate-limited. There is a Refresh action; history is never mocked or faked.
- A pre-funded (griefed) vault or token-account PDA is still creatable: the program
  switches to `allocate` + `assign` instead of `create_account`, so deposits cannot
  permanently block vault creation.
- The migrated APK has been installed and exercised on a physical Seeker device;
  on-device testing passed. The devnet proofs above come from the same program and
  the earlier app builds.

## Submission

| Item             | Link / value                                                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Repository       | https://github.com/Skylord1222A/long-tail-seeker-vault                                                                        |
| Program (devnet) | `PT9dNpiHMoxqWXSmdwSF63DYv6Q41XDdVwpHnHXwVS7`                                                                                 |
| Mobile app APK   | https://expo.dev/artifacts/eas/5PMWHdq3RCSGYhF66sCj01iHkuvjDSZG83_pmAXFzpA.apk (build `fe3a3192-a4e7-4b3f-a51a-500317d60243`) |
| Demo video       | https://youtube.com/shorts/PxoZ4S1Yjxk                                                                                        |
| X post           | https://x.com/Dannyart_/status/2132635567036768654                                                                            |
| Network          | Solana **devnet only** — test SOL and test SPL tokens, no mainnet, no real money                                              |

Program tests: 14/14 passing (see [Tests](#tests)).
