#![allow(clippy::arithmetic_side_effects, clippy::panic, clippy::unwrap_used)]

use anchor_lang::{AccountDeserialize, InstructionData, ToAccountMetas};
use clout_predictions::{
    accounts, instruction, Config, CreateMarketArgs, Market, MarketState, Metric, Outcome,
    Position, Side,
};
use litesvm::{types::TransactionMetadata, LiteSVM};
use solana_account::Account;
use solana_clock::Clock;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_loader_v3_interface::{get_program_data_address, state::UpgradeableLoaderState};
use solana_program_option::COption;
use solana_program_pack::Pack;
use solana_sdk_ids::{system_program, sysvar};
use solana_signer::Signer;
use solana_transaction::Transaction;
use spl_token_interface::state::{Account as TokenAccount, AccountState, Mint};
use std::path::PathBuf;
use wincode::{Deserialize, Serialize};

const DECIMALS: u8 = 6;
const ONE_SKR: u64 = 1_000_000;

fn program_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/deploy/clout_predictions.so")
}

fn set_upgrade_authority(svm: &mut LiteSVM, authority: anchor_lang::prelude::Pubkey) {
    let program_data = get_program_data_address(&clout_predictions::ID);
    let mut account = svm.get_account(&program_data).unwrap();
    let metadata_len = UpgradeableLoaderState::size_of_programdata_metadata();
    let metadata = UpgradeableLoaderState::deserialize(&account.data[..metadata_len]).unwrap();
    let slot = match metadata {
        UpgradeableLoaderState::ProgramData { slot, .. } => slot,
        other => panic!("expected ProgramData, got {other:?}"),
    };
    let mut data = UpgradeableLoaderState::serialize(&UpgradeableLoaderState::ProgramData {
        slot,
        upgrade_authority_address: Some(authority),
    })
    .unwrap();
    data.extend_from_slice(&account.data[metadata_len..]);
    account.data = data;
    svm.set_account(program_data, account).unwrap();
}

fn set_clock(svm: &mut LiteSVM, unix_timestamp: i64) {
    let mut clock = svm.get_sysvar::<Clock>();
    clock.unix_timestamp = unix_timestamp;
    svm.set_sysvar(&clock);
}

fn ix(accounts: impl ToAccountMetas, data: impl InstructionData) -> Instruction {
    Instruction {
        program_id: clout_predictions::ID,
        accounts: accounts.to_account_metas(None),
        data: data.data(),
    }
}

#[allow(clippy::result_large_err)]
fn send(
    svm: &mut LiteSVM,
    payer: &Keypair,
    additional_signers: &[&Keypair],
    instruction: Instruction,
) -> litesvm::types::TransactionResult {
    svm.expire_blockhash();
    let mut signers = vec![payer];
    signers.extend_from_slice(additional_signers);
    svm.send_transaction(Transaction::new_signed_with_payer(
        &[instruction],
        Some(&payer.pubkey()),
        &signers,
        svm.latest_blockhash(),
    ))
}

#[allow(clippy::result_large_err)]
fn send_sponsored(
    svm: &mut LiteSVM,
    sponsor: &Keypair,
    owner: &Keypair,
    instruction: Instruction,
) -> litesvm::types::TransactionResult {
    if sponsor.pubkey() == owner.pubkey() {
        send(svm, sponsor, &[], instruction)
    } else {
        send(svm, sponsor, &[owner], instruction)
    }
}

fn assert_compute(meta: &TransactionMetadata, label: &str, upper_bound: u64) {
    eprintln!("{label}: {} CUs", meta.compute_units_consumed);
    assert!(
        meta.compute_units_consumed <= upper_bound,
        "{} CUs exceeds {}",
        meta.compute_units_consumed,
        upper_bound
    );
}

fn anchor_account<T: AccountDeserialize>(
    svm: &LiteSVM,
    address: &anchor_lang::prelude::Pubkey,
) -> T {
    let account = svm.get_account(address).unwrap();
    T::try_deserialize(&mut account.data.as_slice()).unwrap()
}

fn put_mint(
    svm: &mut LiteSVM,
    mint: anchor_lang::prelude::Pubkey,
    authority: anchor_lang::prelude::Pubkey,
) {
    let mut data = vec![0; Mint::LEN];
    Mint::pack(
        Mint {
            mint_authority: COption::Some(authority),
            supply: 1_000_000 * ONE_SKR,
            decimals: DECIMALS,
            is_initialized: true,
            freeze_authority: COption::None,
        },
        &mut data,
    )
    .unwrap();
    svm.set_account(
        mint,
        Account {
            lamports: svm.minimum_balance_for_rent_exemption(data.len()),
            data,
            owner: spl_token_interface::ID,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
}

fn put_token_account(
    svm: &mut LiteSVM,
    address: anchor_lang::prelude::Pubkey,
    mint: anchor_lang::prelude::Pubkey,
    owner: anchor_lang::prelude::Pubkey,
    amount: u64,
) {
    let mut data = vec![0; TokenAccount::LEN];
    TokenAccount::pack(
        TokenAccount {
            mint,
            owner,
            amount,
            delegate: COption::None,
            state: AccountState::Initialized,
            is_native: COption::None,
            delegated_amount: 0,
            close_authority: COption::None,
        },
        &mut data,
    )
    .unwrap();
    svm.set_account(
        address,
        Account {
            lamports: svm.minimum_balance_for_rent_exemption(data.len()),
            data,
            owner: spl_token_interface::ID,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
}

fn token_balance(svm: &LiteSVM, address: &anchor_lang::prelude::Pubkey) -> u64 {
    let account = svm.get_account(address).unwrap();
    TokenAccount::unpack(&account.data).unwrap().amount
}

fn config_pda() -> anchor_lang::prelude::Pubkey {
    anchor_lang::prelude::Pubkey::find_program_address(&[b"config"], &clout_predictions::ID).0
}

fn market_pda(market_id: u64) -> anchor_lang::prelude::Pubkey {
    anchor_lang::prelude::Pubkey::find_program_address(
        &[b"market", config_pda().as_ref(), &market_id.to_le_bytes()],
        &clout_predictions::ID,
    )
    .0
}

fn vault_pda(market: &anchor_lang::prelude::Pubkey) -> anchor_lang::prelude::Pubkey {
    anchor_lang::prelude::Pubkey::find_program_address(
        &[b"vault", market.as_ref()],
        &clout_predictions::ID,
    )
    .0
}

fn vault_authority_pda(market: &anchor_lang::prelude::Pubkey) -> anchor_lang::prelude::Pubkey {
    anchor_lang::prelude::Pubkey::find_program_address(
        &[b"vault-authority", market.as_ref()],
        &clout_predictions::ID,
    )
    .0
}

fn position_pda(
    market: &anchor_lang::prelude::Pubkey,
    identity: &[u8; 32],
) -> anchor_lang::prelude::Pubkey {
    anchor_lang::prelude::Pubkey::find_program_address(
        &[b"position", market.as_ref(), identity],
        &clout_predictions::ID,
    )
    .0
}

fn create_args(
    creator: anchor_lang::prelude::Pubkey,
    creator_identity_hash: [u8; 32],
    prediction_close: i64,
) -> CreateMarketArgs {
    CreateMarketArgs {
        creator_wallet: creator,
        creator_identity_hash,
        post_hash: [7; 32],
        rules_hash: [8; 32],
        metric: Metric::UniqueLikers,
        target: 100,
        backing_threshold: 0,
        prediction_close,
        observation_start: prediction_close,
        observation_end: prediction_close + 100,
        finality_grace_seconds: 10,
        challenge_delay_seconds: 10,
        stake_min: 10 * ONE_SKR,
        stake_cap: 100 * ONE_SKR,
        min_participants_per_side: 1,
    }
}

fn create_market_ix(
    admin: anchor_lang::prelude::Pubkey,
    mint: anchor_lang::prelude::Pubkey,
    market_id: u64,
    args: CreateMarketArgs,
) -> Instruction {
    let market = market_pda(market_id);
    ix(
        accounts::CreateMarket {
            admin,
            config: config_pda(),
            market,
            vault: vault_pda(&market),
            vault_authority: vault_authority_pda(&market),
            skr_mint: mint,
            token_program: spl_token_interface::ID,
            system_program: system_program::ID,
            rent: sysvar::rent::ID,
        },
        instruction::CreateMarket { market_id, args },
    )
}

#[allow(clippy::too_many_arguments)]
fn place_ix(
    predictor: anchor_lang::prelude::Pubkey,
    gatekeeper: anchor_lang::prelude::Pubkey,
    mint: anchor_lang::prelude::Pubkey,
    market: anchor_lang::prelude::Pubkey,
    predictor_token: anchor_lang::prelude::Pubkey,
    identity_hash: [u8; 32],
    side: Side,
    amount: u64,
) -> Instruction {
    ix(
        accounts::PlacePrediction {
            predictor,
            config: config_pda(),
            gatekeeper,
            market,
            position: position_pda(&market, &identity_hash),
            predictor_token,
            vault: vault_pda(&market),
            vault_authority: vault_authority_pda(&market),
            skr_mint: mint,
            token_program: spl_token_interface::ID,
            system_program: system_program::ID,
        },
        instruction::PlacePrediction {
            identity_hash,
            side,
            amount,
        },
    )
}

fn claim_ix(
    owner: anchor_lang::prelude::Pubkey,
    mint: anchor_lang::prelude::Pubkey,
    market: anchor_lang::prelude::Pubkey,
    owner_token: anchor_lang::prelude::Pubkey,
    identity_hash: [u8; 32],
) -> Instruction {
    ix(
        accounts::Claim {
            owner,
            config: config_pda(),
            market,
            position: position_pda(&market, &identity_hash),
            owner_token,
            vault: vault_pda(&market),
            vault_authority: vault_authority_pda(&market),
            skr_mint: mint,
            token_program: spl_token_interface::ID,
        },
        instruction::Claim {},
    )
}

#[test]
fn prediction_lifecycle_enforces_identity_phases_settlement_and_liveness() {
    let mut svm = LiteSVM::new();
    svm.add_program_from_file(clout_predictions::ID, program_path())
        .unwrap();

    let admin = Keypair::new();
    let resolver = Keypair::new();
    let gatekeeper = Keypair::new();
    let creator = Keypair::new();
    let yes_user = Keypair::new();
    let no_user = Keypair::new();
    let outsider = Keypair::new();
    let mint = Keypair::new().pubkey();
    let yes_token = Keypair::new().pubkey();
    let no_token = Keypair::new().pubkey();
    let outsider_token = Keypair::new().pubkey();
    let creator_token = Keypair::new().pubkey();
    let resolver_token = Keypair::new().pubkey();
    let gatekeeper_token = Keypair::new().pubkey();

    for signer in [&admin, &resolver, &gatekeeper, &creator, &outsider] {
        svm.airdrop(&signer.pubkey(), 10_000_000_000).unwrap();
    }
    set_upgrade_authority(&mut svm, admin.pubkey());
    put_mint(&mut svm, mint, admin.pubkey());
    for (token, owner) in [
        (yes_token, yes_user.pubkey()),
        (no_token, no_user.pubkey()),
        (outsider_token, outsider.pubkey()),
        (creator_token, creator.pubkey()),
        (resolver_token, resolver.pubkey()),
        (gatekeeper_token, gatekeeper.pubkey()),
    ] {
        put_token_account(&mut svm, token, mint, owner, 200 * ONE_SKR);
    }
    set_clock(&mut svm, 1_000);

    let initialize = ix(
        accounts::InitializeConfig {
            admin: admin.pubkey(),
            config: config_pda(),
            program: clout_predictions::ID,
            program_data: get_program_data_address(&clout_predictions::ID),
            skr_mint: mint,
            token_program: spl_token_interface::ID,
            system_program: system_program::ID,
        },
        instruction::InitializeConfig {
            resolver: resolver.pubkey(),
            gatekeeper: gatekeeper.pubkey(),
        },
    );
    let meta = send(&mut svm, &admin, &[], initialize).unwrap();
    assert_compute(&meta, "initialize_config", 100_000);
    let config: Config = anchor_account(&svm, &config_pda());
    assert_eq!(config.market_counter, 0);
    assert_eq!(config.skr_mint, mint);

    let mut excessive = create_args(creator.pubkey(), [9; 32], 1_100);
    excessive.stake_cap = 100 * ONE_SKR + 1;
    assert!(send(
        &mut svm,
        &admin,
        &[],
        create_market_ix(admin.pubkey(), mint, 0, excessive)
    )
    .is_err());
    let meta = send(
        &mut svm,
        &admin,
        &[],
        create_market_ix(
            admin.pubkey(),
            mint,
            0,
            create_args(creator.pubkey(), [9; 32], 1_100),
        ),
    )
    .unwrap();
    assert_compute(&meta, "create_market", 200_000);
    let market0 = market_pda(0);

    for (predictor, token, identity, amount) in [
        (&yes_user, yes_token, [11; 32], 9 * ONE_SKR),
        (&yes_user, yes_token, [12; 32], 100 * ONE_SKR + 1),
        (&creator, creator_token, [9; 32], 10 * ONE_SKR),
        (&resolver, resolver_token, [13; 32], 10 * ONE_SKR),
        (&gatekeeper, gatekeeper_token, [14; 32], 10 * ONE_SKR),
    ] {
        assert!(send_sponsored(
            &mut svm,
            &gatekeeper,
            predictor,
            place_ix(
                predictor.pubkey(),
                gatekeeper.pubkey(),
                mint,
                market0,
                token,
                identity,
                Side::Yes,
                amount,
            ),
        )
        .is_err());
    }

    let mut missing_gatekeeper = place_ix(
        yes_user.pubkey(),
        gatekeeper.pubkey(),
        mint,
        market0,
        yes_token,
        [15; 32],
        Side::Yes,
        10 * ONE_SKR,
    );
    missing_gatekeeper.accounts[2].is_signer = false;
    assert!(send(&mut svm, &admin, &[&yes_user], missing_gatekeeper).is_err());

    let yes_identity = [1; 32];
    let no_identity = [2; 32];
    assert_eq!(svm.get_balance(&yes_user.pubkey()).unwrap_or(0), 0);
    let meta = send_sponsored(
        &mut svm,
        &gatekeeper,
        &yes_user,
        place_ix(
            yes_user.pubkey(),
            gatekeeper.pubkey(),
            mint,
            market0,
            yes_token,
            yes_identity,
            Side::Yes,
            30 * ONE_SKR,
        ),
    )
    .unwrap();
    assert_compute(&meta, "place_prediction", 150_000);
    send_sponsored(
        &mut svm,
        &gatekeeper,
        &no_user,
        place_ix(
            no_user.pubkey(),
            gatekeeper.pubkey(),
            mint,
            market0,
            no_token,
            no_identity,
            Side::No,
            20 * ONE_SKR,
        ),
    )
    .unwrap();
    assert_eq!(svm.get_balance(&yes_user.pubkey()).unwrap_or(0), 0);
    assert_eq!(svm.get_balance(&no_user.pubkey()).unwrap_or(0), 0);
    assert_eq!(token_balance(&svm, &vault_pda(&market0)), 50 * ONE_SKR);
    let position: Position = anchor_account(&svm, &position_pda(&market0, &yes_identity));
    assert_eq!(position.owner, yes_user.pubkey());
    assert!(position.side == Side::Yes);

    assert!(send_sponsored(
        &mut svm,
        &gatekeeper,
        &outsider,
        place_ix(
            outsider.pubkey(),
            gatekeeper.pubkey(),
            mint,
            market0,
            outsider_token,
            yes_identity,
            Side::No,
            10 * ONE_SKR,
        ),
    )
    .is_err());
    set_clock(&mut svm, 1_100);
    assert!(send_sponsored(
        &mut svm,
        &gatekeeper,
        &outsider,
        place_ix(
            outsider.pubkey(),
            gatekeeper.pubkey(),
            mint,
            market0,
            outsider_token,
            [3; 32],
            Side::No,
            10 * ONE_SKR,
        ),
    )
    .is_err());

    let propose = |observed_value| {
        ix(
            accounts::ProposeResolution {
                resolver: resolver.pubkey(),
                config: config_pda(),
                market: market0,
            },
            instruction::ProposeResolution {
                observed_value,
                evidence_hash: [4; 32],
            },
        )
    };
    set_clock(&mut svm, 1_209);
    assert!(send(&mut svm, &resolver, &[], propose(100)).is_err());
    set_clock(&mut svm, 1_210);
    send(&mut svm, &resolver, &[], propose(100)).unwrap();
    let market: Market = anchor_account(&svm, &market0);
    assert!(market.state == MarketState::Proposed);
    assert!(market.outcome == Outcome::Yes);

    let finalize = ix(
        accounts::FinalizeResolution {
            config: config_pda(),
            market: market0,
        },
        instruction::FinalizeResolution {},
    );
    set_clock(&mut svm, 1_219);
    assert!(send(&mut svm, &outsider, &[], finalize.clone()).is_err());
    set_clock(&mut svm, 1_220);
    send(&mut svm, &outsider, &[], finalize).unwrap();
    let market: Market = anchor_account(&svm, &market0);
    assert!(market.state == MarketState::Finalized);

    assert!(send_sponsored(
        &mut svm,
        &gatekeeper,
        &no_user,
        claim_ix(no_user.pubkey(), mint, market0, no_token, no_identity),
    )
    .is_err());
    let meta = send_sponsored(
        &mut svm,
        &gatekeeper,
        &yes_user,
        claim_ix(yes_user.pubkey(), mint, market0, yes_token, yes_identity),
    )
    .unwrap();
    assert_eq!(svm.get_balance(&yes_user.pubkey()).unwrap_or(0), 0);
    assert_compute(&meta, "claim", 100_000);
    assert_eq!(token_balance(&svm, &yes_token), 220 * ONE_SKR);
    assert_eq!(token_balance(&svm, &vault_pda(&market0)), 0);
    assert!(send_sponsored(
        &mut svm,
        &gatekeeper,
        &yes_user,
        claim_ix(yes_user.pubkey(), mint, market0, yes_token, yes_identity),
    )
    .is_err());

    // One-sided participation is auto-voided after a normal proposal and refunds exactly.
    let market1 = market_pda(1);
    send(
        &mut svm,
        &admin,
        &[],
        create_market_ix(
            admin.pubkey(),
            mint,
            1,
            create_args(creator.pubkey(), [9; 32], 1_230),
        ),
    )
    .unwrap();
    let void_identity = [5; 32];
    send_sponsored(
        &mut svm,
        &gatekeeper,
        &yes_user,
        place_ix(
            yes_user.pubkey(),
            gatekeeper.pubkey(),
            mint,
            market1,
            yes_token,
            void_identity,
            Side::Yes,
            10 * ONE_SKR,
        ),
    )
    .unwrap();
    set_clock(&mut svm, 1_340);
    send(
        &mut svm,
        &resolver,
        &[],
        ix(
            accounts::ProposeResolution {
                resolver: resolver.pubkey(),
                config: config_pda(),
                market: market1,
            },
            instruction::ProposeResolution {
                observed_value: 100,
                evidence_hash: [6; 32],
            },
        ),
    )
    .unwrap();
    set_clock(&mut svm, 1_350);
    send(
        &mut svm,
        &outsider,
        &[],
        ix(
            accounts::FinalizeResolution {
                config: config_pda(),
                market: market1,
            },
            instruction::FinalizeResolution {},
        ),
    )
    .unwrap();
    let market: Market = anchor_account(&svm, &market1);
    assert!(market.state == MarketState::Void);
    let before_refund = token_balance(&svm, &yes_token);
    send_sponsored(
        &mut svm,
        &gatekeeper,
        &yes_user,
        claim_ix(yes_user.pubkey(), mint, market1, yes_token, void_identity),
    )
    .unwrap();
    assert_eq!(
        token_balance(&svm, &yes_token),
        before_refund + 10 * ONE_SKR
    );

    // An abandoned OPEN market cannot lock its vault forever.
    let market2 = market_pda(2);
    send(
        &mut svm,
        &admin,
        &[],
        create_market_ix(
            admin.pubkey(),
            mint,
            2,
            create_args(creator.pubkey(), [9; 32], 1_360),
        ),
    )
    .unwrap();
    let timeout_identity = [7; 32];
    send_sponsored(
        &mut svm,
        &gatekeeper,
        &no_user,
        place_ix(
            no_user.pubkey(),
            gatekeeper.pubkey(),
            mint,
            market2,
            no_token,
            timeout_identity,
            Side::No,
            10 * ONE_SKR,
        ),
    )
    .unwrap();
    let void = || {
        ix(
            accounts::VoidMarket {
                authority: outsider.pubkey(),
                config: config_pda(),
                market: market2,
            },
            instruction::VoidMarket {
                evidence_hash: [10; 32],
            },
        )
    };
    set_clock(&mut svm, 1_360);
    assert!(send(&mut svm, &outsider, &[], void()).is_err());
    set_clock(&mut svm, 1_460 + 10 + 86_400);
    send(&mut svm, &outsider, &[], void()).unwrap();
    let market: Market = anchor_account(&svm, &market2);
    assert!(market.state == MarketState::Void);
    let before_refund = token_balance(&svm, &no_token);
    send_sponsored(
        &mut svm,
        &gatekeeper,
        &no_user,
        claim_ix(no_user.pubkey(), mint, market2, no_token, timeout_identity),
    )
    .unwrap();
    assert_eq!(token_balance(&svm, &no_token), before_refund + 10 * ONE_SKR);
}
