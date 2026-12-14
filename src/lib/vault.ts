import { Buffer } from "buffer";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import bs58 from "bs58";

export const DEVNET_RPC = "https://api.devnet.solana.com";

export const PROGRAM_ID = new PublicKey(
  "PT9dNpiHMoxqWXSmdwSF63DYv6Q41XDdVwpHnHXwVS7"
);

export const EXPLORER_TX = (signature: string) =>
  `https://explorer.solana.com/tx/${signature}?cluster=devnet`;

export const EXPLORER_ADDRESS = (address: string) =>
  `https://explorer.solana.com/address/${address}?cluster=devnet`;

// Addresses used by the devnet demo run (deployments/devnet.json). The Create
// Vault form must never be seeded with these and must reject them if typed.
export const DEMO_TEST_ADDRESSES = new Set<string>([
  "4CsRW5ycKifZe1qMW4cTxwVZRuMNuWTU98u6eiP3qccx",
  "3KGrsSmAkLDyhh6tSQ5j4ZRPXx35NPwfGi3uiegiyYYS",
  "GNXMFQ7wjHLkAwH8mbrS97fuz46PV29z7JVGLCrg9zvK",
  "H1XvN7vu9RohfzhL9oXr3PtLvpWR9jWCw4Z4yjrC7nhG",
  "7yM1ytZkJezzSgVGVc7mQNZmrMncxfUYA5bMQwbXEXhF",
]);

export const ADDRESS_COUNT = 5;

export function isValidAddress(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  try {
    return bs58.decode(trimmed).length === 32;
  } catch {
    return false;
  }
}

export function normalizeAddress(value: string): string {
  return new PublicKey(value.trim()).toBase58();
}

export function vaultPda(owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), owner.toBuffer()],
    PROGRAM_ID
  )[0];
}

export function createVaultInstruction(
  owner: PublicKey,
  addresses: PublicKey[]
): TransactionInstruction {
  if (addresses.length !== ADDRESS_COUNT) {
    throw new Error(`exactly ${ADDRESS_COUNT} addresses required`);
  }
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: vaultPda(owner), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([
      Buffer.from([0]),
      ...addresses.map((address) => address.toBuffer()),
    ]),
  });
}

export interface AddressValidation {
  errors: (string | null)[];
  normalized: string[] | null;
}

/**
 * Validates the five manually entered withdrawal addresses:
 * each must be a well-formed Solana pubkey, no duplicates, and none may be
 * one of the demo/test addresses from deployments/devnet.json.
 */
export function validateAddresses(inputs: string[]): AddressValidation {
  const errors: (string | null)[] = inputs.map(() => null);
  const seen = new Map<string, number>();

  inputs.forEach((raw, index) => {
    if (errors[index]) {
      return;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      errors[index] = "Enter a Solana address";
      return;
    }
    if (DEMO_TEST_ADDRESSES.has(trimmed)) {
      errors[index] =
        "This is one of the demo test addresses - enter your own address";
      return;
    }
    if (!isValidAddress(trimmed)) {
      errors[index] = "Not a valid Solana address";
      return;
    }
    const normalized = normalizeAddress(trimmed);
    const firstIndex = seen.get(normalized);
    if (firstIndex !== undefined) {
      errors[index] = `Duplicate of address ${firstIndex + 1}`;
      return;
    }
    seen.set(normalized, index);
  });

  if (errors.some((error) => error !== null)) {
    return { errors, normalized: null };
  }
  return {
    errors,
    normalized: inputs.map((raw) => normalizeAddress(raw)),
  };
}

export const SIGNER_ADDRESS_ERROR = "Signer cannot be a withdrawal address";

/**
 * Index of the withdrawal address that equals the active signer, or -1.
 * The vault owner is expected to keep funds, not receive them; a vault whose
 * whitelist includes its own owner would let a single key move funds back to
 * itself, so the app refuses to create one. (On-chain program unchanged.)
 */
export function signerWithdrawalIndex(
  normalized: string[],
  signerAddress: string
): number {
  const signer = normalizeAddress(signerAddress);
  return normalized.findIndex(
    (address) => normalizeAddress(address) === signer
  );
}

export function decodeVaultAddresses(data: Buffer): string[] | null {
  if (data.length !== 201) {
    return null;
  }
  if (Buffer.from("ltvault1", "latin1").compare(Buffer.from(data.subarray(0, 8))) !== 0) {
    return null;
  }
  const addresses: string[] = [];
  for (let index = 0; index < ADDRESS_COUNT; index += 1) {
    const start = 41 + index * 32;
    addresses.push(new PublicKey(data.subarray(start, start + 32)).toBase58());
  }
  return addresses;
}

export interface OnChainFailure extends Error {
  onChainError?: unknown;
  logs?: string[];
  signature?: string;
}

export async function sendCreateVault(
  connection: Connection,
  owner: Keypair,
  addresses: PublicKey[]
): Promise<string> {
  const transaction = new Transaction().add(
    createVaultInstruction(owner.publicKey, addresses)
  );
  const { blockhash, lastValidBlockHeight } =
    await connection.getLatestBlockhash("confirmed");
  transaction.recentBlockhash = blockhash;
  transaction.feePayer = owner.publicKey;
  transaction.sign(owner);

  const signature = await connection.sendRawTransaction(
    transaction.serialize(),
    { maxRetries: 3 }
  );
  return confirmSignature(connection, signature, lastValidBlockHeight);
}

export async function confirmSignature(
  connection: Connection,
  signature: string,
  lastValidBlockHeight: number
): Promise<string> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const status = value[0];
    if (status) {
      if (status.err) {
        const failure: OnChainFailure = new Error(
          "The transaction was rejected on-chain"
        );
        failure.onChainError = status.err;
        throw failure;
      }
      if (
        status.confirmationStatus === "confirmed" ||
        status.confirmationStatus === "finalized"
      ) {
        return signature;
      }
    }
    const blockHeight = await connection.getBlockHeight("confirmed");
    if (blockHeight > lastValidBlockHeight) {
      throw new Error("The transaction expired before it was confirmed");
    }
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
  throw new Error("Timed out waiting for confirmation");
}

export const connection = new Connection(DEVNET_RPC, "confirmed");

export interface ActiveVault {
  address: PublicKey;
  addresses: string[];
}

export const IX_DEPOSIT_SOL = 1;
export const IX_WITHDRAW_SOL = 2;
export const IX_DEPOSIT_TOKEN = 3;
export const IX_WITHDRAW_TOKEN = 4;

export const TOKEN_PROGRAM_ID = new PublicKey(
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
);
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
);
// Circle's devnet USDC mint (classic SPL Token; funded via faucet.circle.com).
export const USDC_MINT = new PublicKey(
  "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"
);
export const USDC_DECIMALS = 6;
export const VAULT_LEN = 201;

export function vaultTokenPda(vault: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("token"), vault.toBuffer(), mint.toBuffer()],
    PROGRAM_ID
  )[0];
}

export function associatedTokenAddress(
  wallet: PublicKey,
  mint: PublicKey
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [wallet.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID
  )[0];
}

export function createAtaInstruction(
  payer: PublicKey,
  wallet: PublicKey,
  mint: PublicKey
): TransactionInstruction {
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: associatedTokenAddress(wallet, mint), isSigner: false, isWritable: true },
      { pubkey: wallet, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([0]),
  });
}

export function createAtaIdempotentInstruction(
  payer: PublicKey,
  wallet: PublicKey,
  mint: PublicKey
): TransactionInstruction {
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: associatedTokenAddress(wallet, mint), isSigner: false, isWritable: true },
      { pubkey: wallet, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

function amountData(tag: number, amount: number): Buffer {
  const data = Buffer.alloc(9);
  data.writeUInt8(tag, 0);
  // u64 little-endian without BigInt (amounts are bounded by MAX_SAFE_INTEGER)
  data.writeUInt32LE(amount % 0x1_0000_0000, 1);
  data.writeUInt32LE(Math.floor(amount / 0x1_0000_0000), 5);
  return data;
}

export function depositSolInstruction(
  depositor: PublicKey,
  vault: PublicKey,
  lamports: number
): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: depositor, isSigner: true, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: amountData(IX_DEPOSIT_SOL, lamports),
  });
}

export function withdrawSolInstruction(
  owner: PublicKey,
  vault: PublicKey,
  destination: PublicKey,
  lamports: number
): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: amountData(IX_WITHDRAW_SOL, lamports),
  });
}

export function depositTokenInstruction(
  depositor: PublicKey,
  vault: PublicKey,
  mint: PublicKey,
  depositorToken: PublicKey,
  amount: number
): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: depositor, isSigner: true, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: vaultTokenPda(vault, mint), isSigner: false, isWritable: true },
      { pubkey: depositorToken, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: amountData(IX_DEPOSIT_TOKEN, amount),
  });
}

export function withdrawTokenInstruction(
  owner: PublicKey,
  vault: PublicKey,
  mint: PublicKey,
  destinationToken: PublicKey,
  amount: number
): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: vault, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: vaultTokenPda(vault, mint), isSigner: false, isWritable: true },
      { pubkey: destinationToken, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: amountData(IX_WITHDRAW_TOKEN, amount),
  });
}

export async function sendSignedInstructions(
  connection: Connection,
  signer: Keypair,
  instructions: TransactionInstruction[],
  options?: { skipPreflight?: boolean }
): Promise<string> {
  const transaction = new Transaction().add(...instructions);
  const { blockhash, lastValidBlockHeight } =
    await connection.getLatestBlockhash("confirmed");
  transaction.recentBlockhash = blockhash;
  transaction.feePayer = signer.publicKey;
  transaction.sign(signer);
  const signature = await connection.sendRawTransaction(transaction.serialize(), {
    maxRetries: 3,
    skipPreflight: options?.skipPreflight === true,
  });
  try {
    return await confirmSignature(connection, signature, lastValidBlockHeight);
  } catch (error) {
    if (error instanceof Error) {
      (error as OnChainFailure).signature = signature;
    }
    throw error;
  }
}

export interface ExpectedFailure {
  signature: string;
  error: unknown | null;
}

/**
 * Sends a transaction with skipPreflight so a program rejection lands on-chain
 * and produces a real signature. error === null means it unexpectedly passed.
 */
export async function sendExpectedOnChainFailure(
  connection: Connection,
  signer: Keypair,
  instruction: TransactionInstruction
): Promise<ExpectedFailure> {
  const transaction = new Transaction().add(instruction);
  const { blockhash, lastValidBlockHeight } =
    await connection.getLatestBlockhash("confirmed");
  transaction.recentBlockhash = blockhash;
  transaction.feePayer = signer.publicKey;
  transaction.sign(signer);
  const signature = await connection.sendRawTransaction(transaction.serialize(), {
    skipPreflight: true,
    maxRetries: 0,
  });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const status = value[0];
    if (status) {
      if (status.err) {
        return { signature, error: status.err };
      }
      if (
        status.confirmationStatus === "confirmed" ||
        status.confirmationStatus === "finalized"
      ) {
        return { signature, error: null };
      }
    }
    const blockHeight = await connection.getBlockHeight("confirmed");
    if (blockHeight > lastValidBlockHeight) {
      throw new Error("The probe transaction expired before it landed");
    }
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
  throw new Error("Timed out waiting for the probe transaction");
}

export function parseAmount(value: string, decimals: number): number | null {
  const trimmed = value.trim().replace(/,/g, "");
  if (!/^(\d+(\.\d+)?|\.\d+)$/.test(trimmed)) {
    return null;
  }
  const [whole, frac = ""] = trimmed.split(".");
  if (frac.length > decimals) {
    return null;
  }
  const units =
    BigInt(whole || "0") * 10n ** BigInt(decimals) +
    BigInt(frac.padEnd(decimals, "0") || "0");
  if (units <= 0n || units > BigInt(Number.MAX_SAFE_INTEGER)) {
    return null;
  }
  return Number(units);
}

export function formatBaseUnits(units: number, decimals: number): string {
  const fixed = (units / 10 ** decimals).toFixed(decimals);
  return fixed.replace(/\.?0+$/, "") || "0";
}

export function formatSol(lamports: number): string {
  return formatBaseUnits(lamports, 9);
}

export function customErrorCode(error: unknown): number | null {
  const parsed = error as
    | { InstructionError?: [number, { Custom?: number }] }
    | null
    | undefined;
  const custom = parsed?.InstructionError?.[1]?.Custom;
  return typeof custom === "number" ? custom : null;
}

const PROGRAM_ERROR_TEXT: Record<number, string> = {
  0: "Invalid instruction",
  1: "Invalid vault",
  2: "Already initialized",
  3: "Unauthorized",
  4: "Invalid destination",
  5: "Duplicate address",
  6: "Insufficient funds",
  7: "Invalid token account",
};

export function describeProgramError(error: unknown): string {
  const failure = error as Partial<OnChainFailure> | null | undefined;
  const code = customErrorCode(failure?.onChainError);
  if (code !== null) {
    return `${PROGRAM_ERROR_TEXT[code] ?? "Program error"} (Custom(${code}))`;
  }
  return error instanceof Error ? error.message : String(error);
}
