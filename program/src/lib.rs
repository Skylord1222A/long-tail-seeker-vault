//! Long-Tail Seeker Vault
//!
//! An immutable 5-address withdrawal vault.
//!
//! At creation the vault stores exactly five withdrawal addresses. There is no
//! instruction that can add, remove, replace or reorder them afterwards, and no
//! admin, timelock or update path in the vault state. Withdrawals can only be
//! sent to one of those five addresses and only when signed by the vault owner.
//!
//! Accounts
//! --------
//! vault PDA:      seeds = ["vault", owner]
//! token account:  seeds = ["token", vault, mint]  (classic SPL Token only)

use solana_program::{
    account_info::{next_account_info, AccountInfo},
    entrypoint,
    entrypoint::ProgramResult,
    program::{invoke, invoke_signed},
    program_error::ProgramError,
    pubkey::Pubkey,
    rent::Rent,
    system_instruction,
    system_program,
    sysvar::Sysvar,
};

entrypoint!(process_instruction);

pub const DISCRIMINATOR: [u8; 8] = *b"ltvault1";
pub const ADDRESS_COUNT: usize = 5;
pub const ADDRESS_BYTES: usize = 32;
/// 8 discriminator + 1 bump + 32 owner + 5 * 32 addresses
pub const VAULT_LEN: usize = 8 + 1 + 32 + ADDRESS_COUNT * ADDRESS_BYTES;

const OWNER_OFFSET: usize = 9;
const ADDRESSES_OFFSET: usize = 41;

const TOKEN_ACCOUNT_LEN: usize = 165;
const TOKEN_MINT_OFFSET: usize = 0;
const TOKEN_AUTHORITY_OFFSET: usize = 32;
const TOKEN_TRANSFER_TAG: u8 = 3;
const TOKEN_INITIALIZE_ACCOUNT3_TAG: u8 = 18;

pub const IX_CREATE_VAULT: u8 = 0;
pub const IX_DEPOSIT_SOL: u8 = 1;
pub const IX_WITHDRAW_SOL: u8 = 2;
pub const IX_DEPOSIT_TOKEN: u8 = 3;
pub const IX_WITHDRAW_TOKEN: u8 = 4;

pub const TOKEN_PROGRAM_ID: Pubkey =
    solana_program::pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum VaultError {
    InvalidInstruction = 0,
    InvalidVault = 1,
    AlreadyInitialized = 2,
    Unauthorized = 3,
    InvalidDestination = 4,
    DuplicateAddress = 5,
    InsufficientFunds = 6,
    InvalidTokenAccount = 7,
}

impl From<VaultError> for ProgramError {
    fn from(e: VaultError) -> Self {
        ProgramError::Custom(e as u32)
    }
}

fn read_amount(data: &[u8]) -> Result<u64, ProgramError> {
    if data.len() != 8 {
        return Err(VaultError::InvalidInstruction.into());
    }
    let amount = u64::from_le_bytes(data.try_into().unwrap());
    if amount == 0 {
        return Err(ProgramError::InvalidArgument);
    }
    Ok(amount)
}

fn check_vault(account: &AccountInfo, program_id: &Pubkey) -> Result<(), ProgramError> {
    if account.owner != program_id {
        return Err(VaultError::InvalidVault.into());
    }
    let data = account.try_borrow_data()?;
    if data.len() != VAULT_LEN || data[..8] != DISCRIMINATOR {
        return Err(VaultError::InvalidVault.into());
    }
    Ok(())
}

fn stored_owner(data: &[u8]) -> Pubkey {
    let mut raw = [0u8; ADDRESS_BYTES];
    raw.copy_from_slice(&data[OWNER_OFFSET..OWNER_OFFSET + ADDRESS_BYTES]);
    Pubkey::new_from_array(raw)
}

fn stored_addresses(data: &[u8]) -> &[u8] {
    &data[ADDRESSES_OFFSET..ADDRESSES_OFFSET + ADDRESS_COUNT * ADDRESS_BYTES]
}

fn is_whitelisted(data: &[u8], key: &Pubkey) -> bool {
    let key_bytes = key.to_bytes();
    stored_addresses(data)
        .chunks_exact(ADDRESS_BYTES)
        .any(|addr| addr == key_bytes)
}

fn vault_pda(owner: &Pubkey, program_id: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[b"vault", owner.as_ref()], program_id)
}

fn token_vault_pda(vault: &Pubkey, mint: &Pubkey, program_id: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[b"token", vault.as_ref(), mint.as_ref()], program_id)
}

fn token_account_field(data: &[u8], offset: usize) -> Result<&[u8], ProgramError> {
    data.get(offset..offset + 32)
        .ok_or_else(|| VaultError::InvalidTokenAccount.into())
}

pub fn process_instruction(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    data: &[u8],
) -> ProgramResult {
    let (&tag, rest) = data.split_first().ok_or(VaultError::InvalidInstruction)?;
    match tag {
        IX_CREATE_VAULT => create_vault(program_id, accounts, rest),
        IX_DEPOSIT_SOL => deposit_sol(program_id, accounts, rest),
        IX_WITHDRAW_SOL => withdraw_sol(program_id, accounts, rest),
        IX_DEPOSIT_TOKEN => deposit_token(program_id, accounts, rest),
        IX_WITHDRAW_TOKEN => withdraw_token(program_id, accounts, rest),
        _ => Err(VaultError::InvalidInstruction.into()),
    }
}

/// accounts: [owner(signer, w), vault(w), system_program]
/// data: five 32-byte addresses, in order
fn create_vault(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    if data.len() != ADDRESS_COUNT * ADDRESS_BYTES {
        return Err(VaultError::InvalidInstruction.into());
    }
    let ai = &mut accounts.iter();
    let owner = next_account_info(ai)?;
    let vault = next_account_info(ai)?;
    let system_program_ai = next_account_info(ai)?;

    if !owner.is_signer {
        return Err(VaultError::Unauthorized.into());
    }
    if system_program_ai.key != &system_program::id() {
        return Err(ProgramError::IncorrectProgramId);
    }

    let (expected_vault, bump) = vault_pda(owner.key, program_id);
    if expected_vault != *vault.key {
        return Err(VaultError::InvalidVault.into());
    }
    if !vault.data_is_empty() {
        return Err(VaultError::AlreadyInitialized.into());
    }
    if vault.owner != &system_program::id() {
        return Err(VaultError::InvalidVault.into());
    }

    for i in 0..ADDRESS_COUNT {
        for j in (i + 1)..ADDRESS_COUNT {
            let a = &data[i * ADDRESS_BYTES..(i + 1) * ADDRESS_BYTES];
            let b = &data[j * ADDRESS_BYTES..(j + 1) * ADDRESS_BYTES];
            if a == b {
                return Err(VaultError::DuplicateAddress.into());
            }
        }
    }

    let seeds: &[&[u8]] = &[b"vault", owner.key.as_ref(), &[bump]];
    let rent_min = Rent::get()?.minimum_balance(VAULT_LEN);
    if vault.lamports() == 0 {
        let ix = system_instruction::create_account(
            owner.key,
            vault.key,
            rent_min,
            VAULT_LEN as u64,
            program_id,
        );
        invoke_signed(
            &ix,
            &[owner.clone(), vault.clone(), system_program_ai.clone()],
            &[seeds],
        )?;
    } else {
        // Someone pre-funded the PDA before creation; allocate/assign instead of
        // create so the vault is still usable and the lamports are not lost.
        if vault.lamports() < rent_min {
            return Err(VaultError::InsufficientFunds.into());
        }
        let allocate = system_instruction::allocate(vault.key, VAULT_LEN as u64);
        invoke_signed(&allocate, &[vault.clone()], &[seeds])?;
        let assign = system_instruction::assign(vault.key, program_id);
        invoke_signed(&assign, &[vault.clone()], &[seeds])?;
    }

    let mut vault_data = vault.try_borrow_mut_data()?;
    vault_data[..8].copy_from_slice(&DISCRIMINATOR);
    vault_data[8] = bump;
    vault_data[OWNER_OFFSET..OWNER_OFFSET + ADDRESS_BYTES].copy_from_slice(owner.key.as_ref());
    vault_data[ADDRESSES_OFFSET..VAULT_LEN].copy_from_slice(data);
    Ok(())
}

/// accounts: [depositor(signer, w), vault(w), system_program]
fn deposit_sol(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let amount = read_amount(data)?;
    let ai = &mut accounts.iter();
    let depositor = next_account_info(ai)?;
    let vault = next_account_info(ai)?;
    let system_program_ai = next_account_info(ai)?;

    if !depositor.is_signer {
        return Err(VaultError::Unauthorized.into());
    }
    if system_program_ai.key != &system_program::id() {
        return Err(ProgramError::IncorrectProgramId);
    }
    check_vault(vault, program_id)?;

    let ix = system_instruction::transfer(depositor.key, vault.key, amount);
    invoke(
        &ix,
        &[
            depositor.clone(),
            vault.clone(),
            system_program_ai.clone(),
        ],
    )?;
    Ok(())
}

/// accounts: [owner(signer), vault(w), destination(w), system_program]
fn withdraw_sol(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let amount = read_amount(data)?;
    let ai = &mut accounts.iter();
    let owner = next_account_info(ai)?;
    let vault = next_account_info(ai)?;
    let destination = next_account_info(ai)?;
    let system_program_ai = next_account_info(ai)?;

    if !owner.is_signer {
        return Err(VaultError::Unauthorized.into());
    }
    if system_program_ai.key != &system_program::id() {
        return Err(ProgramError::IncorrectProgramId);
    }
    check_vault(vault, program_id)?;

    {
        let vault_data = vault.try_borrow_data()?;
        if stored_owner(&vault_data) != *owner.key {
            return Err(VaultError::Unauthorized.into());
        }
        if !is_whitelisted(&vault_data, destination.key) {
            return Err(VaultError::InvalidDestination.into());
        }
    }

    if destination.key == vault.key {
        return Err(VaultError::InvalidDestination.into());
    }

    let rent_min = Rent::get()?.minimum_balance(VAULT_LEN);
    if vault.lamports() < amount.checked_add(rent_min).ok_or(ProgramError::ArithmeticOverflow)? {
        return Err(VaultError::InsufficientFunds.into());
    }

    let (expected_vault, _bump) = vault_pda(owner.key, program_id);
    if expected_vault != *vault.key {
        return Err(VaultError::InvalidVault.into());
    }

    // The system program refuses transfers that debit accounts holding data, so
    // move lamports directly instead of CPI-ing into System (we own the vault).
    let vault_lamports = vault
        .lamports()
        .checked_sub(amount)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    **vault.try_borrow_mut_lamports()? = vault_lamports;
    **destination.try_borrow_mut_lamports()? = destination
        .lamports()
        .checked_add(amount)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    Ok(())
}

/// accounts: [depositor(signer, w), vault, mint, vault_token(w), depositor_token(w),
///            token_program, system_program]
fn deposit_token(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let amount = read_amount(data)?;
    let ai = &mut accounts.iter();
    let depositor = next_account_info(ai)?;
    let vault = next_account_info(ai)?;
    let mint = next_account_info(ai)?;
    let vault_token = next_account_info(ai)?;
    let depositor_token = next_account_info(ai)?;
    let token_program = next_account_info(ai)?;
    let system_program_ai = next_account_info(ai)?;

    if !depositor.is_signer {
        return Err(VaultError::Unauthorized.into());
    }
    if token_program.key != &TOKEN_PROGRAM_ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    if system_program_ai.key != &system_program::id() {
        return Err(ProgramError::IncorrectProgramId);
    }
    if mint.owner != token_program.key {
        return Err(VaultError::InvalidTokenAccount.into());
    }
    check_vault(vault, program_id)?;

    let (expected_token_vault, bump) = token_vault_pda(vault.key, mint.key, program_id);
    if expected_token_vault != *vault_token.key {
        return Err(VaultError::InvalidTokenAccount.into());
    }

    if vault_token.data_is_empty() {
        if vault_token.owner != &system_program::id() {
            return Err(VaultError::InvalidTokenAccount.into());
        }
        let seeds: &[&[u8]] = &[b"token", vault.key.as_ref(), mint.key.as_ref(), &[bump]];
        let rent_min = Rent::get()?.minimum_balance(TOKEN_ACCOUNT_LEN);
        if vault_token.lamports() == 0 {
            let create_ix = system_instruction::create_account(
                depositor.key,
                vault_token.key,
                rent_min,
                TOKEN_ACCOUNT_LEN as u64,
                token_program.key,
            );
            invoke_signed(
                &create_ix,
                &[
                    depositor.clone(),
                    vault_token.clone(),
                    system_program_ai.clone(),
                ],
                &[seeds],
            )?;
        } else {
            if vault_token.lamports() < rent_min {
                return Err(VaultError::InsufficientFunds.into());
            }
            let allocate = system_instruction::allocate(vault_token.key, TOKEN_ACCOUNT_LEN as u64);
            invoke_signed(&allocate, &[vault_token.clone()], &[seeds])?;
            let assign = system_instruction::assign(vault_token.key, token_program.key);
            invoke_signed(&assign, &[vault_token.clone()], &[seeds])?;
        }

        let mut init_data = Vec::with_capacity(33);
        init_data.push(TOKEN_INITIALIZE_ACCOUNT3_TAG);
        init_data.extend_from_slice(vault.key.as_ref());
        let init_ix = solana_program::instruction::Instruction {
            program_id: TOKEN_PROGRAM_ID,
            accounts: vec![
                solana_program::instruction::AccountMeta::new(*vault_token.key, false),
                solana_program::instruction::AccountMeta::new_readonly(*mint.key, false),
            ],
            data: init_data,
        };
        invoke(&init_ix, &[vault_token.clone(), mint.clone()])?;
    } else {
        validate_token_vault(vault_token, mint.key, vault.key)?;
    }

    let mut transfer_data = Vec::with_capacity(9);
    transfer_data.push(TOKEN_TRANSFER_TAG);
    transfer_data.extend_from_slice(&amount.to_le_bytes());
    let transfer_ix = solana_program::instruction::Instruction {
        program_id: TOKEN_PROGRAM_ID,
        accounts: vec![
            solana_program::instruction::AccountMeta::new(*depositor_token.key, false),
            solana_program::instruction::AccountMeta::new(*vault_token.key, false),
            solana_program::instruction::AccountMeta::new_readonly(*depositor.key, true),
        ],
        data: transfer_data,
    };
    invoke(
        &transfer_ix,
        &[
            depositor_token.clone(),
            vault_token.clone(),
            depositor.clone(),
        ],
    )?;
    Ok(())
}

/// accounts: [owner(signer), vault, mint, vault_token(w), destination_token(w), token_program]
fn withdraw_token(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let amount = read_amount(data)?;
    let ai = &mut accounts.iter();
    let owner = next_account_info(ai)?;
    let vault = next_account_info(ai)?;
    let mint = next_account_info(ai)?;
    let vault_token = next_account_info(ai)?;
    let destination_token = next_account_info(ai)?;
    let token_program = next_account_info(ai)?;

    if !owner.is_signer {
        return Err(VaultError::Unauthorized.into());
    }
    if token_program.key != &TOKEN_PROGRAM_ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    check_vault(vault, program_id)?;

    let vault_bump = {
        let vault_data = vault.try_borrow_data()?;
        if stored_owner(&vault_data) != *owner.key {
            return Err(VaultError::Unauthorized.into());
        }
        vault_data[8]
    };

    let (expected_token_vault, _bump) = token_vault_pda(vault.key, mint.key, program_id);
    if expected_token_vault != *vault_token.key {
        return Err(VaultError::InvalidTokenAccount.into());
    }
    validate_token_vault(vault_token, mint.key, vault.key)?;

    if destination_token.owner != token_program.key {
        return Err(VaultError::InvalidTokenAccount.into());
    }
    {
        let vault_data = vault.try_borrow_data()?;
        let destination_data = destination_token.try_borrow_data()?;
        if destination_data.len() < TOKEN_ACCOUNT_LEN {
            return Err(VaultError::InvalidTokenAccount.into());
        }
        if token_account_field(&destination_data, TOKEN_MINT_OFFSET)? != mint.key.as_ref() {
            return Err(VaultError::InvalidTokenAccount.into());
        }
        let beneficiary = Pubkey::new_from_array(
            token_account_field(&destination_data, TOKEN_AUTHORITY_OFFSET)?
                .try_into()
                .unwrap(),
        );
        if !is_whitelisted(&vault_data, &beneficiary) {
            return Err(VaultError::InvalidDestination.into());
        }
    }

    let mut transfer_data = Vec::with_capacity(9);
    transfer_data.push(TOKEN_TRANSFER_TAG);
    transfer_data.extend_from_slice(&amount.to_le_bytes());
    let transfer_ix = solana_program::instruction::Instruction {
        program_id: TOKEN_PROGRAM_ID,
        accounts: vec![
            solana_program::instruction::AccountMeta::new(*vault_token.key, false),
            solana_program::instruction::AccountMeta::new(*destination_token.key, false),
            solana_program::instruction::AccountMeta::new_readonly(*vault.key, true),
        ],
        data: transfer_data,
    };
    invoke_signed(
        &transfer_ix,
        &[
            vault_token.clone(),
            destination_token.clone(),
            vault.clone(),
        ],
        &[&[b"vault", owner.key.as_ref(), &[vault_bump]]],
    )?;
    Ok(())
}

fn validate_token_vault(
    vault_token: &AccountInfo,
    mint: &Pubkey,
    vault: &Pubkey,
) -> ProgramResult {
    if vault_token.owner != &TOKEN_PROGRAM_ID {
        return Err(VaultError::InvalidTokenAccount.into());
    }
    let data = vault_token.try_borrow_data()?;
    if data.len() < TOKEN_ACCOUNT_LEN {
        return Err(VaultError::InvalidTokenAccount.into());
    }
    if token_account_field(&data, TOKEN_MINT_OFFSET)? != mint.as_ref() {
        return Err(VaultError::InvalidTokenAccount.into());
    }
    if token_account_field(&data, TOKEN_AUTHORITY_OFFSET)? != vault.as_ref() {
        return Err(VaultError::InvalidTokenAccount.into());
    }
    Ok(())
}
