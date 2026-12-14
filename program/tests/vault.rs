use long_tail_seeker_vault::{ADDRESS_COUNT, DISCRIMINATOR, VAULT_LEN};
use solana_program_test::{processor, BanksClientError, ProgramTest, ProgramTestContext};
use solana_sdk::{
    account::Account,
    instruction::{AccountMeta, Instruction, InstructionError},
    native_token::LAMPORTS_PER_SOL,
    pubkey::Pubkey,
    rent::Rent,
    signature::{Keypair, Signer},
    system_instruction, system_program,
    transaction::{Transaction, TransactionError},
};

const VAULT_DISCRIMINATOR_LEN: usize = 8;
const OWNER_OFFSET: usize = 9;
const ADDRESSES_OFFSET: usize = 41;

fn test_program_id() -> Pubkey {
    Pubkey::new_from_array([7u8; 32])
}

struct Env {
    ctx: ProgramTestContext,
    owner: Keypair,
    depositor: Keypair,
    whitelist: [Pubkey; ADDRESS_COUNT],
    sixth: Pubkey,
}

async fn setup() -> Env {
    let owner = Keypair::new();
    let depositor = Keypair::new();
    let whitelist = std::array::from_fn(|_| Keypair::new().pubkey());
    let sixth = Keypair::new().pubkey();

    let mut pt = ProgramTest::new("long_tail_seeker_vault", test_program_id(), None);
    pt.add_program(
        "spl_token",
        spl_token::id(),
        processor!(spl_token::processor::Processor::process),
    );
    pt.add_account(owner.pubkey(), funded(100 * LAMPORTS_PER_SOL));
    pt.add_account(depositor.pubkey(), funded(100 * LAMPORTS_PER_SOL));
    let ctx = pt.start_with_context().await;

    Env {
        ctx,
        owner,
        depositor,
        whitelist,
        sixth,
    }
}

fn funded(lamports: u64) -> Account {
    Account {
        lamports,
        ..Account::default()
    }
}

async fn send(
    ctx: &mut ProgramTestContext,
    ixs: Vec<Instruction>,
    signers: &[&Keypair],
) -> Result<(), BanksClientError> {
    let blockhash = ctx.banks_client.get_latest_blockhash().await.unwrap();
    let payer = signers[0].pubkey();
    let tx = Transaction::new_signed_with_payer(&ixs, Some(&payer), signers, blockhash);
    ctx.banks_client.process_transaction(tx).await
}

fn vault_pda(owner: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[b"vault", owner.as_ref()], &test_program_id()).0
}

fn token_vault_pda(vault: &Pubkey, mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[b"token", vault.as_ref(), mint.as_ref()],
        &test_program_id(),
    )
    .0
}

fn create_vault_ix(owner: &Pubkey, vault: &Pubkey, addrs: &[Pubkey; ADDRESS_COUNT]) -> Instruction {
    let mut data = vec![long_tail_seeker_vault::IX_CREATE_VAULT];
    for addr in addrs {
        data.extend_from_slice(addr.as_ref());
    }
    Instruction {
        program_id: test_program_id(),
        accounts: vec![
            AccountMeta::new(*owner, true),
            AccountMeta::new(*vault, false),
            AccountMeta::new_readonly(system_program::id(), false),
        ],
        data,
    }
}

fn deposit_sol_ix(depositor: &Pubkey, vault: &Pubkey, amount: u64) -> Instruction {
    let mut data = vec![long_tail_seeker_vault::IX_DEPOSIT_SOL];
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction {
        program_id: test_program_id(),
        accounts: vec![
            AccountMeta::new(*depositor, true),
            AccountMeta::new(*vault, false),
            AccountMeta::new_readonly(system_program::id(), false),
        ],
        data,
    }
}

fn withdraw_sol_ix(owner: &Pubkey, vault: &Pubkey, destination: &Pubkey, amount: u64) -> Instruction {
    let mut data = vec![long_tail_seeker_vault::IX_WITHDRAW_SOL];
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction {
        program_id: test_program_id(),
        accounts: vec![
            AccountMeta::new_readonly(*owner, true),
            AccountMeta::new(*vault, false),
            AccountMeta::new(*destination, false),
            AccountMeta::new_readonly(system_program::id(), false),
        ],
        data,
    }
}

fn deposit_token_ix(
    depositor: &Pubkey,
    vault: &Pubkey,
    mint: &Pubkey,
    vault_token: &Pubkey,
    depositor_token: &Pubkey,
    amount: u64,
) -> Instruction {
    let mut data = vec![long_tail_seeker_vault::IX_DEPOSIT_TOKEN];
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction {
        program_id: test_program_id(),
        accounts: vec![
            AccountMeta::new(*depositor, true),
            AccountMeta::new_readonly(*vault, false),
            AccountMeta::new_readonly(*mint, false),
            AccountMeta::new(*vault_token, false),
            AccountMeta::new(*depositor_token, false),
            AccountMeta::new_readonly(spl_token::id(), false),
            AccountMeta::new_readonly(system_program::id(), false),
        ],
        data,
    }
}

fn withdraw_token_ix(
    owner: &Pubkey,
    vault: &Pubkey,
    mint: &Pubkey,
    vault_token: &Pubkey,
    destination_token: &Pubkey,
    amount: u64,
) -> Instruction {
    let mut data = vec![long_tail_seeker_vault::IX_WITHDRAW_TOKEN];
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction {
        program_id: test_program_id(),
        accounts: vec![
            AccountMeta::new_readonly(*owner, true),
            AccountMeta::new_readonly(*vault, false),
            AccountMeta::new_readonly(*mint, false),
            AccountMeta::new(*vault_token, false),
            AccountMeta::new(*destination_token, false),
            AccountMeta::new_readonly(spl_token::id(), false),
        ],
        data,
    }
}

async fn create_mint(ctx: &mut ProgramTestContext, payer: &Keypair, mint: &Keypair) {
    let rent = Rent::default();
    let ixs = vec![
        system_instruction::create_account(
            &payer.pubkey(),
            &mint.pubkey(),
            rent.minimum_balance(82),
            82,
            &spl_token::id(),
        ),
        spl_token::instruction::initialize_mint2(
            &spl_token::id(),
            &mint.pubkey(),
            &payer.pubkey(),
            None,
            6,
        )
        .unwrap(),
    ];
    send(ctx, ixs, &[payer, mint]).await.unwrap();
}

async fn create_token_account(
    ctx: &mut ProgramTestContext,
    payer: &Keypair,
    account: &Keypair,
    mint: Pubkey,
    authority: Pubkey,
) {
    let rent = Rent::default();
    let ixs = vec![
        system_instruction::create_account(
            &payer.pubkey(),
            &account.pubkey(),
            rent.minimum_balance(165),
            165,
            &spl_token::id(),
        ),
        spl_token::instruction::initialize_account3(
            &spl_token::id(),
            &account.pubkey(),
            &mint,
            &authority,
        )
        .unwrap(),
    ];
    send(ctx, ixs, &[payer, account]).await.unwrap();
}

async fn mint_tokens(
    ctx: &mut ProgramTestContext,
    authority: &Keypair,
    mint: &Pubkey,
    destination: &Pubkey,
    amount: u64,
) {
    let ix = spl_token::instruction::mint_to(
        &spl_token::id(),
        mint,
        destination,
        &authority.pubkey(),
        &[],
        amount,
    )
    .unwrap();
    send(ctx, vec![ix], &[authority]).await.unwrap();
}

fn token_amount(account: &Account) -> u64 {
    u64::from_le_bytes(account.data[64..72].try_into().unwrap())
}

fn assert_custom_error(result: Result<(), BanksClientError>, code: u32) {
    match result {
        Err(BanksClientError::TransactionError(TransactionError::InstructionError(
            0,
            InstructionError::Custom(actual),
        ))) => assert_eq!(actual, code, "unexpected custom error code"),
        other => panic!("expected custom error {code}, got {other:?}"),
    }
}

async fn get_account(ctx: &mut ProgramTestContext, key: Pubkey) -> Option<Account> {
    ctx.banks_client.get_account(key).await.unwrap()
}

async fn created_vault(ctx: &mut ProgramTestContext, owner: &Keypair, addrs: &[Pubkey; 5]) -> Pubkey {
    let vault = vault_pda(&owner.pubkey());
    send(ctx, vec![create_vault_ix(&owner.pubkey(), &vault, addrs)], &[owner])
        .await
        .unwrap();
    vault
}

#[tokio::test]
async fn create_vault_stores_exactly_five_addresses() {
    let Env {
        mut ctx,
        owner,
        whitelist,
        ..
    } = setup().await;
    let vault = created_vault(&mut ctx, &owner, &whitelist).await;

    let account = get_account(&mut ctx, vault).await.expect("vault exists");
    assert_eq!(account.owner, test_program_id());
    assert_eq!(account.data.len(), VAULT_LEN);
    assert_eq!(&account.data[..VAULT_DISCRIMINATOR_LEN], &DISCRIMINATOR);
    assert_eq!(
        &account.data[OWNER_OFFSET..OWNER_OFFSET + 32],
        owner.pubkey().as_ref()
    );
    for (i, addr) in whitelist.iter().enumerate() {
        let start = ADDRESSES_OFFSET + i * 32;
        assert_eq!(&account.data[start..start + 32], addr.as_ref());
    }
    assert_eq!(account.data.len(), ADDRESSES_OFFSET + 5 * 32);
}

#[tokio::test]
async fn create_vault_twice_fails() {
    let Env {
        mut ctx,
        owner,
        whitelist,
        ..
    } = setup().await;
    let vault = created_vault(&mut ctx, &owner, &whitelist).await;

    let again = send(
        &mut ctx,
        vec![create_vault_ix(&owner.pubkey(), &vault, &whitelist)],
        &[&owner],
    )
    .await;
    assert_custom_error(again, 2); // AlreadyInitialized
}

#[tokio::test]
async fn create_vault_rejects_duplicate_addresses() {
    let Env {
        mut ctx, owner, ..
    } = setup().await;
    let mut addrs = std::array::from_fn(|_| Keypair::new().pubkey());
    addrs[4] = addrs[0];
    let vault = vault_pda(&owner.pubkey());
    let result = send(
        &mut ctx,
        vec![create_vault_ix(&owner.pubkey(), &vault, &addrs)],
        &[&owner],
    )
    .await;
    assert_custom_error(result, 5); // DuplicateAddress
}

#[tokio::test]
async fn deposit_sol_increases_vault_balance() {
    let Env {
        mut ctx,
        owner,
        depositor,
        whitelist,
        ..
    } = setup().await;
    let vault = created_vault(&mut ctx, &owner, &whitelist).await;
    let before = get_account(&mut ctx, vault).await.unwrap().lamports;

    send(
        &mut ctx,
        vec![deposit_sol_ix(&depositor.pubkey(), &vault, LAMPORTS_PER_SOL)],
        &[&depositor],
    )
    .await
    .unwrap();

    let after = get_account(&mut ctx, vault).await.unwrap().lamports;
    assert_eq!(after - before, LAMPORTS_PER_SOL);
}

#[tokio::test]
async fn withdraw_sol_to_whitelisted_address_succeeds() {
    let Env {
        mut ctx,
        owner,
        depositor,
        whitelist,
        ..
    } = setup().await;
    let vault = created_vault(&mut ctx, &owner, &whitelist).await;
    send(
        &mut ctx,
        vec![deposit_sol_ix(&depositor.pubkey(), &vault, 2 * LAMPORTS_PER_SOL)],
        &[&depositor],
    )
    .await
    .unwrap();

    let destination = whitelist[2];
    let vault_before = get_account(&mut ctx, vault).await.unwrap().lamports;
    send(
        &mut ctx,
        vec![withdraw_sol_ix(
            &owner.pubkey(),
            &vault,
            &destination,
            LAMPORTS_PER_SOL / 2,
        )],
        &[&owner],
    )
    .await
    .unwrap();

    let destination_account = get_account(&mut ctx, destination).await.unwrap();
    assert_eq!(destination_account.lamports, LAMPORTS_PER_SOL / 2);
    let vault_after = get_account(&mut ctx, vault).await.unwrap().lamports;
    assert_eq!(vault_before - vault_after, LAMPORTS_PER_SOL / 2);
}

#[tokio::test]
async fn withdraw_sol_to_sixth_address_fails() {
    let Env {
        mut ctx,
        owner,
        depositor,
        whitelist,
        sixth,
    } = setup().await;
    let vault = created_vault(&mut ctx, &owner, &whitelist).await;
    send(
        &mut ctx,
        vec![deposit_sol_ix(&depositor.pubkey(), &vault, LAMPORTS_PER_SOL)],
        &[&depositor],
    )
    .await
    .unwrap();

    let result = send(
        &mut ctx,
        vec![withdraw_sol_ix(
            &owner.pubkey(),
            &vault,
            &sixth,
            LAMPORTS_PER_SOL / 10,
        )],
        &[&owner],
    )
    .await;

    assert_custom_error(result, 4); // InvalidDestination
    assert!(get_account(&mut ctx, sixth).await.is_none());
}

#[tokio::test]
async fn withdraw_sol_by_non_owner_fails() {
    let Env {
        mut ctx,
        owner,
        depositor,
        whitelist,
        ..
    } = setup().await;
    let vault = created_vault(&mut ctx, &owner, &whitelist).await;
    send(
        &mut ctx,
        vec![deposit_sol_ix(&depositor.pubkey(), &vault, LAMPORTS_PER_SOL)],
        &[&depositor],
    )
    .await
    .unwrap();

    // Depositor signs, but the stored owner is the real owner.
    let result = send(
        &mut ctx,
        vec![withdraw_sol_ix(
            &depositor.pubkey(),
            &vault,
            &whitelist[0],
            LAMPORTS_PER_SOL / 10,
        )],
        &[&depositor],
    )
    .await;

    assert_custom_error(result, 3); // Unauthorized
}

#[tokio::test]
async fn withdraw_sol_cannot_drain_rent_exempt_balance() {
    let Env {
        mut ctx,
        owner,
        depositor,
        whitelist,
        ..
    } = setup().await;
    let vault = created_vault(&mut ctx, &owner, &whitelist).await;
    send(
        &mut ctx,
        vec![deposit_sol_ix(&depositor.pubkey(), &vault, LAMPORTS_PER_SOL)],
        &[&depositor],
    )
    .await
    .unwrap();

    let result = send(
        &mut ctx,
        vec![withdraw_sol_ix(
            &owner.pubkey(),
            &vault,
            &whitelist[0],
            LAMPORTS_PER_SOL + 1,
        )],
        &[&owner],
    )
    .await;

    assert_custom_error(result, 6); // InsufficientFunds
}

#[tokio::test]
async fn unknown_instruction_tag_fails() {
    let Env {
        mut ctx, owner, ..
    } = setup().await;
    let ix = Instruction {
        program_id: test_program_id(),
        accounts: vec![],
        data: vec![9],
    };
    let result = send(&mut ctx, vec![ix], &[&owner]).await;
    assert_custom_error(result, 0); // InvalidInstruction
}

#[tokio::test]
async fn whitelist_unchanged_after_deposit_and_withdraw() {
    let Env {
        mut ctx,
        owner,
        depositor,
        whitelist,
        ..
    } = setup().await;
    let vault = created_vault(&mut ctx, &owner, &whitelist).await;
    let original = get_account(&mut ctx, vault).await.unwrap().data;

    send(
        &mut ctx,
        vec![deposit_sol_ix(&depositor.pubkey(), &vault, 2 * LAMPORTS_PER_SOL)],
        &[&depositor],
    )
    .await
    .unwrap();
    send(
        &mut ctx,
        vec![withdraw_sol_ix(
            &owner.pubkey(),
            &vault,
            &whitelist[1],
            LAMPORTS_PER_SOL / 4,
        )],
        &[&owner],
    )
    .await
    .unwrap();

    let current = get_account(&mut ctx, vault).await.unwrap().data;
    assert_eq!(original, current, "vault state must not change after activity");

    // The only instruction that writes the address list is create_vault, and it
    // can only run once per vault.
    let recreate = send(
        &mut ctx,
        vec![create_vault_ix(&owner.pubkey(), &vault, &whitelist)],
        &[&owner],
    )
    .await;
    assert_custom_error(recreate, 2);
}

#[tokio::test]
async fn deposit_token_and_withdraw_to_whitelisted_owner() {
    let Env {
        mut ctx,
        owner,
        depositor,
        whitelist,
        ..
    } = setup().await;
    let vault = created_vault(&mut ctx, &owner, &whitelist).await;

    let mint = Keypair::new();
    create_mint(&mut ctx, &owner, &mint).await;

    let depositor_token = Keypair::new();
    create_token_account(
        &mut ctx,
        &owner,
        &depositor_token,
        mint.pubkey(),
        depositor.pubkey(),
    )
    .await;
    mint_tokens(
        &mut ctx,
        &owner,
        &mint.pubkey(),
        &depositor_token.pubkey(),
        100_000_000, // 100 tokens, 6 decimals
    )
    .await;

    let vault_token = token_vault_pda(&vault, &mint.pubkey());
    send(
        &mut ctx,
        vec![deposit_token_ix(
            &depositor.pubkey(),
            &vault,
            &mint.pubkey(),
            &vault_token,
            &depositor_token.pubkey(),
            40_000_000,
        )],
        &[&depositor],
    )
    .await
    .unwrap();

    let vault_token_account = get_account(&mut ctx, vault_token).await.expect("vault token account");
    assert_eq!(token_amount(&vault_token_account), 40_000_000);
    assert_eq!(
        &vault_token_account.data[32..64],
        vault.as_ref(),
        "token authority must be the vault PDA"
    );

    let destination_token = Keypair::new();
    create_token_account(
        &mut ctx,
        &owner,
        &destination_token,
        mint.pubkey(),
        whitelist[3],
    )
    .await;

    send(
        &mut ctx,
        vec![withdraw_token_ix(
            &owner.pubkey(),
            &vault,
            &mint.pubkey(),
            &vault_token,
            &destination_token.pubkey(),
            25_000_000,
        )],
        &[&owner],
    )
    .await
    .unwrap();

    let destination_account = get_account(&mut ctx, destination_token.pubkey()).await.unwrap();
    assert_eq!(token_amount(&destination_account), 25_000_000);
    let vault_token_account = get_account(&mut ctx, vault_token).await.unwrap();
    assert_eq!(token_amount(&vault_token_account), 15_000_000);
}

#[tokio::test]
async fn withdraw_token_to_sixth_owner_fails() {
    let Env {
        mut ctx,
        owner,
        depositor,
        whitelist,
        sixth,
    } = setup().await;
    let vault = created_vault(&mut ctx, &owner, &whitelist).await;

    let mint = Keypair::new();
    create_mint(&mut ctx, &owner, &mint).await;

    let depositor_token = Keypair::new();
    create_token_account(
        &mut ctx,
        &owner,
        &depositor_token,
        mint.pubkey(),
        depositor.pubkey(),
    )
    .await;
    mint_tokens(
        &mut ctx,
        &owner,
        &mint.pubkey(),
        &depositor_token.pubkey(),
        10_000_000,
    )
    .await;

    let vault_token = token_vault_pda(&vault, &mint.pubkey());
    send(
        &mut ctx,
        vec![deposit_token_ix(
            &depositor.pubkey(),
            &vault,
            &mint.pubkey(),
            &vault_token,
            &depositor_token.pubkey(),
            10_000_000,
        )],
        &[&depositor],
    )
    .await
    .unwrap();

    let sixth_token = Keypair::new();
    create_token_account(
        &mut ctx,
        &owner,
        &sixth_token,
        mint.pubkey(),
        sixth,
    )
    .await;

    let result = send(
        &mut ctx,
        vec![withdraw_token_ix(
            &owner.pubkey(),
            &vault,
            &mint.pubkey(),
            &vault_token,
            &sixth_token.pubkey(),
            1_000_000,
        )],
        &[&owner],
    )
    .await;

    assert_custom_error(result, 4); // InvalidDestination
    let sixth_account = get_account(&mut ctx, sixth_token.pubkey()).await.unwrap();
    assert_eq!(token_amount(&sixth_account), 0);
}

#[tokio::test]
async fn create_vault_works_when_pda_prefunded() {
    let owner = Keypair::new();
    let whitelist = std::array::from_fn(|_| Keypair::new().pubkey());
    let vault = vault_pda(&owner.pubkey());

    let mut pt = ProgramTest::new("long_tail_seeker_vault", test_program_id(), None);
    pt.add_account(owner.pubkey(), funded(100 * LAMPORTS_PER_SOL));
    pt.add_account(
        vault,
        funded(Rent::default().minimum_balance(VAULT_LEN) + 5000),
    );
    let mut ctx = pt.start_with_context().await;

    send(
        &mut ctx,
        vec![create_vault_ix(&owner.pubkey(), &vault, &whitelist)],
        &[&owner],
    )
    .await
    .expect("pre-funded PDA must still be creatable");

    let account = get_account(&mut ctx, vault).await.unwrap();
    assert_eq!(account.owner, test_program_id());
    assert_eq!(account.data.len(), VAULT_LEN);
    assert!(
        account.lamports >= Rent::default().minimum_balance(VAULT_LEN) + 5000,
        "pre-funded lamports must be preserved"
    );
}

#[tokio::test]
async fn deposit_token_works_when_vault_token_prefunded() {
    let Env {
        mut ctx,
        owner,
        depositor,
        whitelist,
        ..
    } = setup().await;
    let vault = created_vault(&mut ctx, &owner, &whitelist).await;

    let mint = Keypair::new();
    create_mint(&mut ctx, &owner, &mint).await;
    let depositor_token = Keypair::new();
    create_token_account(
        &mut ctx,
        &owner,
        &depositor_token,
        mint.pubkey(),
        depositor.pubkey(),
    )
    .await;
    mint_tokens(
        &mut ctx,
        &owner,
        &mint.pubkey(),
        &depositor_token.pubkey(),
        5_000_000,
    )
    .await;

    let vault_token = token_vault_pda(&vault, &mint.pubkey());
    let rent_min = Rent::default().minimum_balance(165);
    send(
        &mut ctx,
        vec![system_instruction::transfer(
            &owner.pubkey(),
            &vault_token,
            rent_min,
        )],
        &[&owner],
    )
    .await
    .unwrap();

    send(
        &mut ctx,
        vec![deposit_token_ix(
            &depositor.pubkey(),
            &vault,
            &mint.pubkey(),
            &vault_token,
            &depositor_token.pubkey(),
            5_000_000,
        )],
        &[&depositor],
    )
    .await
    .expect("pre-funded token PDA must still be initializable");

    let vault_token_account = get_account(&mut ctx, vault_token).await.unwrap();
    assert_eq!(vault_token_account.owner, spl_token::id());
    assert_eq!(token_amount(&vault_token_account), 5_000_000);
}
