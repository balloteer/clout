#![allow(unexpected_cfgs)]

use crate::program::CloutPredictions;
use anchor_lang::{prelude::*, Discriminator};
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

mod math;

use math::{crowd_yes_bps, parimutuel_payout};

declare_id!("A46ZgT3DkV4i7JR3qYA4V53eh8yRAoG6yqDzFLhc4hdV");

const CONFIG_SEED: &[u8] = b"config";
const MARKET_SEED: &[u8] = b"market";
const POSITION_SEED: &[u8] = b"position";
const VAULT_SEED: &[u8] = b"vault";
const VAULT_AUTHORITY_SEED: &[u8] = b"vault-authority";
const MAX_DELAY_SECONDS: u32 = 7 * 24 * 60 * 60;
const MAX_MIN_PARTICIPANTS_PER_SIDE: u32 = 100_000;
const PERMISSIONLESS_VOID_TIMEOUT_SECONDS: i64 = 24 * 60 * 60;
const MAX_STAKE_WHOLE_SKR: u64 = 100;

#[program]
pub mod clout_predictions {
    use super::*;

    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        resolver: Pubkey,
        gatekeeper: Pubkey,
    ) -> Result<()> {
        require!(
            resolver != Pubkey::default(),
            PredictionError::InvalidAuthority
        );
        require!(
            gatekeeper != Pubkey::default(),
            PredictionError::InvalidAuthority
        );
        require!(
            resolver != gatekeeper,
            PredictionError::ConflictingAuthorities
        );

        let config = &mut ctx.accounts.config;
        config.admin = ctx.accounts.admin.key();
        config.resolver = resolver;
        config.gatekeeper = gatekeeper;
        config.skr_mint = ctx.accounts.skr_mint.key();
        config.token_program = ctx.accounts.token_program.key();
        config.market_counter = 0;
        config.bump = ctx.bumps.config;

        emit!(ConfigInitialized {
            config: config.key(),
            admin: config.admin,
            resolver,
            gatekeeper,
            skr_mint: config.skr_mint,
        });
        Ok(())
    }

    pub fn create_market(
        ctx: Context<CreateMarket>,
        market_id: u64,
        args: CreateMarketArgs,
    ) -> Result<()> {
        args.validate(Clock::get()?.unix_timestamp)?;
        require!(
            args.stake_cap <= maximum_stake_units(ctx.accounts.skr_mint.decimals)?,
            PredictionError::StakeCapExceedsProtocolMaximum
        );
        require!(
            market_id == ctx.accounts.config.market_counter,
            PredictionError::InvalidMarketId
        );

        let market_key = ctx.accounts.market.key();
        let config = &mut ctx.accounts.config;
        config.market_counter = config
            .market_counter
            .checked_add(1)
            .ok_or(PredictionError::ArithmeticOverflow)?;

        let market = &mut ctx.accounts.market;
        market.version = 1;
        market.config = config.key();
        market.market_id = market_id;
        market.creator_wallet = args.creator_wallet;
        market.creator_identity_hash = args.creator_identity_hash;
        market.post_hash = args.post_hash;
        market.rules_hash = args.rules_hash;
        market.metric = args.metric;
        market.target = args.target;
        market.backing_threshold = args.backing_threshold;
        market.prediction_close = args.prediction_close;
        market.observation_start = args.observation_start;
        market.observation_end = args.observation_end;
        market.finality_grace_seconds = args.finality_grace_seconds;
        market.challenge_delay_seconds = args.challenge_delay_seconds;
        market.stake_min = args.stake_min;
        market.stake_cap = args.stake_cap;
        market.min_participants_per_side = args.min_participants_per_side;
        market.resolver = config.resolver;
        market.total_yes = 0;
        market.total_no = 0;
        market.participants_yes = 0;
        market.participants_no = 0;
        market.proposed_value = 0;
        market.proposed_at = 0;
        market.evidence_hash = [0; 32];
        market.state = MarketState::Open;
        market.outcome = Outcome::Undecided;
        market.winning_stake_claimed = 0;
        market.payout_claimed = 0;
        market.bump = ctx.bumps.market;
        market.vault_bump = ctx.bumps.vault;
        market.vault_authority_bump = ctx.bumps.vault_authority;

        emit!(MarketCreated {
            market: market_key,
            market_id,
            creator_wallet: market.creator_wallet,
            post_hash: market.post_hash,
            metric: market.metric,
            target: market.target,
            prediction_close: market.prediction_close,
            observation_end: market.observation_end,
        });
        Ok(())
    }

    pub fn place_prediction(
        ctx: Context<PlacePrediction>,
        identity_hash: [u8; 32],
        side: Side,
        amount: u64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        let predictor = ctx.accounts.predictor.key();

        require!(
            market.state == MarketState::Open,
            PredictionError::MarketNotOpen
        );
        require!(
            now < market.prediction_close,
            PredictionError::PredictionWindowClosed
        );
        require!(
            amount >= market.stake_min && amount <= market.stake_cap,
            PredictionError::InvalidStake
        );
        require!(
            identity_hash != [0; 32],
            PredictionError::InvalidIdentityHash
        );
        require!(
            identity_hash != market.creator_identity_hash,
            PredictionError::CreatorCannotPredict
        );
        require!(
            predictor != market.creator_wallet,
            PredictionError::CreatorCannotPredict
        );
        require!(
            predictor != market.resolver,
            PredictionError::ResolverCannotPredict
        );
        require!(
            predictor != ctx.accounts.config.gatekeeper,
            PredictionError::GatekeeperCannotPredict
        );
        require!(
            predictor != ctx.accounts.config.admin,
            PredictionError::AdminCannotPredict
        );
        require!(
            ctx.accounts.predictor_token.amount >= amount,
            PredictionError::InsufficientTokenBalance
        );

        match side {
            Side::Yes => {
                market.total_yes = market
                    .total_yes
                    .checked_add(amount)
                    .ok_or(PredictionError::ArithmeticOverflow)?;
                market.participants_yes = market
                    .participants_yes
                    .checked_add(1)
                    .ok_or(PredictionError::ArithmeticOverflow)?;
            }
            Side::No => {
                market.total_no = market
                    .total_no
                    .checked_add(amount)
                    .ok_or(PredictionError::ArithmeticOverflow)?;
                market.participants_no = market
                    .participants_no
                    .checked_add(1)
                    .ok_or(PredictionError::ArithmeticOverflow)?;
            }
        }
        let entry_yes_bps = crowd_yes_bps(market.total_yes, market.total_no)?;

        let predictor_before = ctx.accounts.predictor_token.amount;
        let vault_before = ctx.accounts.vault.amount;
        token::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.predictor_token.to_account_info(),
                    mint: ctx.accounts.skr_mint.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.predictor.to_account_info(),
                },
            ),
            amount,
            ctx.accounts.skr_mint.decimals,
        )?;
        ctx.accounts.predictor_token.reload()?;
        ctx.accounts.vault.reload()?;
        require!(
            predictor_before.checked_sub(ctx.accounts.predictor_token.amount) == Some(amount),
            PredictionError::TokenTransferMismatch
        );
        require!(
            ctx.accounts.vault.amount.checked_sub(vault_before) == Some(amount),
            PredictionError::TokenTransferMismatch
        );

        let position = &mut ctx.accounts.position;
        position.market = market.key();
        position.owner = predictor;
        position.identity_hash = identity_hash;
        position.side = side;
        position.stake = amount;
        position.claimed = false;
        position.entry_yes_bps = entry_yes_bps;
        position.bump = ctx.bumps.position;

        emit!(PredictionPlaced {
            market: market.key(),
            position: position.key(),
            owner: predictor,
            identity_hash,
            side,
            amount,
            entry_yes_bps,
        });
        Ok(())
    }

    pub fn propose_resolution(
        ctx: Context<ProposeResolution>,
        observed_value: u64,
        evidence_hash: [u8; 32],
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        require!(
            market.state == MarketState::Open,
            PredictionError::InvalidMarketState
        );
        require!(
            now >= market.resolution_available_at()?,
            PredictionError::ResolutionTooEarly
        );
        require!(
            evidence_hash != [0; 32],
            PredictionError::InvalidEvidenceHash
        );

        market.proposed_value = observed_value;
        market.proposed_at = now;
        market.evidence_hash = evidence_hash;
        market.outcome = if observed_value >= market.target {
            Outcome::Yes
        } else {
            Outcome::No
        };
        market.state = MarketState::Proposed;

        emit!(ResolutionProposed {
            market: market.key(),
            observed_value,
            target: market.target,
            outcome: market.outcome,
            evidence_hash,
            proposed_at: now,
        });
        Ok(())
    }

    pub fn finalize_resolution(ctx: Context<FinalizeResolution>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        require!(
            market.state == MarketState::Proposed,
            PredictionError::InvalidMarketState
        );
        require!(
            now >= market.finalization_available_at()?,
            PredictionError::ChallengeWindowOpen
        );

        let under_participated = market.total_yes == 0
            || market.total_no == 0
            || market.participants_yes < market.min_participants_per_side
            || market.participants_no < market.min_participants_per_side;
        if under_participated {
            market.state = MarketState::Void;
            market.outcome = Outcome::Void;
            emit!(MarketVoided {
                market: market.key(),
                evidence_hash: market.evidence_hash,
            });
        } else {
            market.state = MarketState::Finalized;
            emit!(MarketFinalized {
                market: market.key(),
                outcome: market.outcome,
                observed_value: market.proposed_value,
                evidence_hash: market.evidence_hash,
            });
        }
        Ok(())
    }

    pub fn void_market(ctx: Context<VoidMarket>, evidence_hash: [u8; 32]) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        require!(
            market.state == MarketState::Open || market.state == MarketState::Proposed,
            PredictionError::InvalidMarketState
        );
        require!(
            now >= market.prediction_close,
            PredictionError::VoidTooEarly
        );
        require!(
            evidence_hash != [0; 32],
            PredictionError::InvalidEvidenceHash
        );
        let authority = ctx.accounts.authority.key();
        let privileged = authority == ctx.accounts.config.admin || authority == market.resolver;
        if !privileged {
            require!(
                market.state == MarketState::Open,
                PredictionError::InvalidVoidAuthority
            );
            require!(
                now >= market.permissionless_void_available_at()?,
                PredictionError::PermissionlessVoidTooEarly
            );
        }

        market.state = MarketState::Void;
        market.outcome = Outcome::Void;
        market.evidence_hash = evidence_hash;

        emit!(MarketVoided {
            market: market.key(),
            evidence_hash,
        });
        Ok(())
    }

    pub fn claim(ctx: Context<Claim>) -> Result<()> {
        let market = &mut ctx.accounts.market;
        let position = &mut ctx.accounts.position;
        require!(!position.claimed, PredictionError::AlreadyClaimed);

        let (payout, next_winning_stake_claimed, next_payout_claimed) = match market.state {
            MarketState::Finalized => {
                require!(
                    position.side.matches(market.outcome),
                    PredictionError::PositionDidNotWin
                );
                let total_pool = market.total_pool()?;
                let winning_pool = market.winning_pool()?;
                parimutuel_payout(
                    position.stake,
                    total_pool,
                    winning_pool,
                    market.winning_stake_claimed,
                    market.payout_claimed,
                )?
            }
            MarketState::Void => {
                let next_paid = market
                    .payout_claimed
                    .checked_add(position.stake)
                    .ok_or(PredictionError::ArithmeticOverflow)?;
                require!(
                    next_paid <= market.total_pool()?,
                    PredictionError::ClaimAccountingMismatch
                );
                (position.stake, market.winning_stake_claimed, next_paid)
            }
            _ => return err!(PredictionError::MarketNotClaimable),
        };
        require!(
            ctx.accounts.vault.amount >= payout,
            PredictionError::InsufficientVaultBalance
        );

        let vault_before = ctx.accounts.vault.amount;
        let owner_before = ctx.accounts.owner_token.amount;
        let market_key = market.key();
        let bump = [market.vault_authority_bump];
        let signer_seeds: &[&[u8]] = &[VAULT_AUTHORITY_SEED, market_key.as_ref(), &bump];
        token::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.vault.to_account_info(),
                    mint: ctx.accounts.skr_mint.to_account_info(),
                    to: ctx.accounts.owner_token.to_account_info(),
                    authority: ctx.accounts.vault_authority.to_account_info(),
                },
                &[signer_seeds],
            ),
            payout,
            ctx.accounts.skr_mint.decimals,
        )?;
        ctx.accounts.vault.reload()?;
        ctx.accounts.owner_token.reload()?;
        require!(
            vault_before.checked_sub(ctx.accounts.vault.amount) == Some(payout),
            PredictionError::TokenTransferMismatch
        );
        require!(
            ctx.accounts.owner_token.amount.checked_sub(owner_before) == Some(payout),
            PredictionError::TokenTransferMismatch
        );

        position.claimed = true;
        market.winning_stake_claimed = next_winning_stake_claimed;
        market.payout_claimed = next_payout_claimed;

        emit!(PositionClaimed {
            market: market.key(),
            position: position.key(),
            owner: position.owner,
            payout,
            void_refund: market.state == MarketState::Void,
        });
        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        init,
        payer = admin,
        space = Config::DISCRIMINATOR.len().saturating_add(Config::INIT_SPACE),
        seeds = [CONFIG_SEED],
        bump
    )]
    pub config: Account<'info, Config>,
    #[account(
        constraint = program.programdata_address()? == Some(program_data.key())
            @ PredictionError::InvalidProgramData
    )]
    pub program: Program<'info, CloutPredictions>,
    #[account(
        constraint = program_data.upgrade_authority_address == Some(admin.key())
            @ PredictionError::InvalidUpgradeAuthority
    )]
    pub program_data: Account<'info, ProgramData>,
    pub skr_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(market_id: u64)]
pub struct CreateMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ PredictionError::InvalidAdmin,
        has_one = skr_mint @ PredictionError::InvalidMint,
        has_one = token_program @ PredictionError::InvalidTokenProgram
    )]
    pub config: Account<'info, Config>,
    #[account(
        init,
        payer = admin,
        space = Market::DISCRIMINATOR.len().saturating_add(Market::INIT_SPACE),
        seeds = [MARKET_SEED, config.key().as_ref(), &market_id.to_le_bytes()],
        bump
    )]
    pub market: Account<'info, Market>,
    #[account(
        init,
        payer = admin,
        seeds = [VAULT_SEED, market.key().as_ref()],
        bump,
        token::mint = skr_mint,
        token::authority = vault_authority
    )]
    pub vault: Account<'info, TokenAccount>,
    /// CHECK: This canonical PDA has no data; it can only authorize the market vault through
    /// program-derived signatures produced by this program.
    #[account(
        seeds = [VAULT_AUTHORITY_SEED, market.key().as_ref()],
        bump
    )]
    pub vault_authority: UncheckedAccount<'info>,
    pub skr_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
#[instruction(identity_hash: [u8; 32])]
pub struct PlacePrediction<'info> {
    #[account(mut)]
    pub predictor: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = gatekeeper @ PredictionError::InvalidGatekeeper,
        has_one = skr_mint @ PredictionError::InvalidMint,
        has_one = token_program @ PredictionError::InvalidTokenProgram
    )]
    pub config: Account<'info, Config>,
    #[account(mut)]
    pub gatekeeper: Signer<'info>,
    #[account(
        mut,
        seeds = [MARKET_SEED, config.key().as_ref(), &market.market_id.to_le_bytes()],
        bump = market.bump,
        has_one = config @ PredictionError::InvalidConfig
    )]
    pub market: Account<'info, Market>,
    #[account(
        init,
        payer = gatekeeper,
        space = Position::DISCRIMINATOR.len().saturating_add(Position::INIT_SPACE),
        seeds = [POSITION_SEED, market.key().as_ref(), identity_hash.as_ref()],
        bump
    )]
    pub position: Account<'info, Position>,
    #[account(
        mut,
        token::mint = skr_mint,
        token::authority = predictor
    )]
    pub predictor_token: Account<'info, TokenAccount>,
    #[account(
        mut,
        seeds = [VAULT_SEED, market.key().as_ref()],
        bump = market.vault_bump,
        token::mint = skr_mint,
        token::authority = vault_authority
    )]
    pub vault: Account<'info, TokenAccount>,
    /// CHECK: Canonical no-data PDA validated by seeds and the bump frozen in Market.
    #[account(
        seeds = [VAULT_AUTHORITY_SEED, market.key().as_ref()],
        bump = market.vault_authority_bump
    )]
    pub vault_authority: UncheckedAccount<'info>,
    pub skr_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ProposeResolution<'info> {
    pub resolver: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = resolver @ PredictionError::InvalidResolver
    )]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        seeds = [MARKET_SEED, config.key().as_ref(), &market.market_id.to_le_bytes()],
        bump = market.bump,
        has_one = config @ PredictionError::InvalidConfig,
        has_one = resolver @ PredictionError::InvalidResolver
    )]
    pub market: Account<'info, Market>,
}

#[derive(Accounts)]
pub struct FinalizeResolution<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        seeds = [MARKET_SEED, config.key().as_ref(), &market.market_id.to_le_bytes()],
        bump = market.bump,
        has_one = config @ PredictionError::InvalidConfig
    )]
    pub market: Account<'info, Market>,
}

#[derive(Accounts)]
pub struct VoidMarket<'info> {
    pub authority: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        seeds = [MARKET_SEED, config.key().as_ref(), &market.market_id.to_le_bytes()],
        bump = market.bump,
        has_one = config @ PredictionError::InvalidConfig
    )]
    pub market: Account<'info, Market>,
}

#[derive(Accounts)]
pub struct Claim<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = skr_mint @ PredictionError::InvalidMint,
        has_one = token_program @ PredictionError::InvalidTokenProgram
    )]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        seeds = [MARKET_SEED, config.key().as_ref(), &market.market_id.to_le_bytes()],
        bump = market.bump,
        has_one = config @ PredictionError::InvalidConfig
    )]
    pub market: Account<'info, Market>,
    #[account(
        mut,
        seeds = [POSITION_SEED, market.key().as_ref(), position.identity_hash.as_ref()],
        bump = position.bump,
        has_one = market @ PredictionError::InvalidMarket,
        has_one = owner @ PredictionError::InvalidPositionOwner
    )]
    pub position: Account<'info, Position>,
    #[account(
        mut,
        token::mint = skr_mint,
        token::authority = owner
    )]
    pub owner_token: Account<'info, TokenAccount>,
    #[account(
        mut,
        seeds = [VAULT_SEED, market.key().as_ref()],
        bump = market.vault_bump,
        token::mint = skr_mint,
        token::authority = vault_authority
    )]
    pub vault: Account<'info, TokenAccount>,
    /// CHECK: Canonical no-data PDA validated by seeds and the bump frozen in Market.
    #[account(
        seeds = [VAULT_AUTHORITY_SEED, market.key().as_ref()],
        bump = market.vault_authority_bump
    )]
    pub vault_authority: UncheckedAccount<'info>,
    pub skr_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub resolver: Pubkey,
    pub gatekeeper: Pubkey,
    pub skr_mint: Pubkey,
    pub token_program: Pubkey,
    pub market_counter: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Market {
    pub version: u8,
    pub config: Pubkey,
    pub market_id: u64,
    pub creator_wallet: Pubkey,
    pub creator_identity_hash: [u8; 32],
    pub post_hash: [u8; 32],
    pub rules_hash: [u8; 32],
    pub metric: Metric,
    pub target: u64,
    pub backing_threshold: u64,
    pub prediction_close: i64,
    pub observation_start: i64,
    pub observation_end: i64,
    pub finality_grace_seconds: u32,
    pub challenge_delay_seconds: u32,
    pub stake_min: u64,
    pub stake_cap: u64,
    pub min_participants_per_side: u32,
    pub resolver: Pubkey,
    pub total_yes: u64,
    pub total_no: u64,
    pub participants_yes: u32,
    pub participants_no: u32,
    pub proposed_value: u64,
    pub proposed_at: i64,
    pub evidence_hash: [u8; 32],
    pub state: MarketState,
    pub outcome: Outcome,
    pub winning_stake_claimed: u64,
    pub payout_claimed: u64,
    pub bump: u8,
    pub vault_bump: u8,
    pub vault_authority_bump: u8,
}

impl Market {
    pub fn total_pool(&self) -> Result<u64> {
        self.total_yes
            .checked_add(self.total_no)
            .ok_or_else(|| error!(PredictionError::ArithmeticOverflow))
    }

    pub fn winning_pool(&self) -> Result<u64> {
        match self.outcome {
            Outcome::Yes => Ok(self.total_yes),
            Outcome::No => Ok(self.total_no),
            _ => err!(PredictionError::MarketNotClaimable),
        }
    }

    pub fn resolution_available_at(&self) -> Result<i64> {
        self.observation_end
            .checked_add(i64::from(self.finality_grace_seconds))
            .ok_or_else(|| error!(PredictionError::ArithmeticOverflow))
    }

    pub fn finalization_available_at(&self) -> Result<i64> {
        self.proposed_at
            .checked_add(i64::from(self.challenge_delay_seconds))
            .ok_or_else(|| error!(PredictionError::ArithmeticOverflow))
    }

    pub fn permissionless_void_available_at(&self) -> Result<i64> {
        self.resolution_available_at()?
            .checked_add(PERMISSIONLESS_VOID_TIMEOUT_SECONDS)
            .ok_or_else(|| error!(PredictionError::ArithmeticOverflow))
    }
}

fn maximum_stake_units(decimals: u8) -> Result<u64> {
    let scale = 10_u64
        .checked_pow(u32::from(decimals))
        .ok_or(PredictionError::UnsupportedMintDecimals)?;
    MAX_STAKE_WHOLE_SKR
        .checked_mul(scale)
        .ok_or_else(|| error!(PredictionError::UnsupportedMintDecimals))
}

#[account]
#[derive(InitSpace)]
pub struct Position {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub identity_hash: [u8; 32],
    pub side: Side,
    pub stake: u64,
    pub claimed: bool,
    pub entry_yes_bps: u16,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, InitSpace, PartialEq, Eq)]
pub enum Metric {
    Momentum,
    UniqueLikers,
    UniqueCommenters,
    QualifiedBackers,
}

impl Metric {
    fn includes_backing(self) -> bool {
        self == Self::Momentum || self == Self::QualifiedBackers
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, InitSpace, PartialEq, Eq)]
pub enum Side {
    Yes,
    No,
}

impl Side {
    fn matches(self, outcome: Outcome) -> bool {
        matches!(
            (self, outcome),
            (Self::Yes, Outcome::Yes) | (Self::No, Outcome::No)
        )
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, InitSpace, PartialEq, Eq)]
pub enum MarketState {
    Open,
    Proposed,
    Finalized,
    Void,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, InitSpace, PartialEq, Eq)]
pub enum Outcome {
    Undecided,
    Yes,
    No,
    Void,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct CreateMarketArgs {
    pub creator_wallet: Pubkey,
    pub creator_identity_hash: [u8; 32],
    pub post_hash: [u8; 32],
    pub rules_hash: [u8; 32],
    pub metric: Metric,
    pub target: u64,
    pub backing_threshold: u64,
    pub prediction_close: i64,
    pub observation_start: i64,
    pub observation_end: i64,
    pub finality_grace_seconds: u32,
    pub challenge_delay_seconds: u32,
    pub stake_min: u64,
    pub stake_cap: u64,
    pub min_participants_per_side: u32,
}

impl CreateMarketArgs {
    fn validate(&self, now: i64) -> Result<()> {
        require!(
            self.creator_wallet != Pubkey::default(),
            PredictionError::InvalidCreator
        );
        require!(
            self.creator_identity_hash != [0; 32],
            PredictionError::InvalidIdentityHash
        );
        require!(self.post_hash != [0; 32], PredictionError::InvalidPostHash);
        require!(
            self.rules_hash != [0; 32],
            PredictionError::InvalidRulesHash
        );
        require!(self.target > 0, PredictionError::InvalidTarget);
        require!(
            self.metric.includes_backing() == (self.backing_threshold > 0),
            PredictionError::InvalidBackingThreshold
        );
        require!(
            now < self.prediction_close,
            PredictionError::InvalidTimeWindow
        );
        require!(
            self.prediction_close <= self.observation_start,
            PredictionError::InvalidTimeWindow
        );
        require!(
            self.observation_start < self.observation_end,
            PredictionError::InvalidTimeWindow
        );
        require!(
            self.finality_grace_seconds > 0 && self.finality_grace_seconds <= MAX_DELAY_SECONDS,
            PredictionError::InvalidFinalityGrace
        );
        require!(
            self.challenge_delay_seconds > 0 && self.challenge_delay_seconds <= MAX_DELAY_SECONDS,
            PredictionError::InvalidChallengeDelay
        );
        require!(
            self.stake_min > 0 && self.stake_min <= self.stake_cap,
            PredictionError::InvalidStakeBounds
        );
        require!(
            self.min_participants_per_side > 0
                && self.min_participants_per_side <= MAX_MIN_PARTICIPANTS_PER_SIDE,
            PredictionError::InvalidMinimumParticipants
        );
        self.observation_end
            .checked_add(i64::from(self.finality_grace_seconds))
            .ok_or(PredictionError::ArithmeticOverflow)?;
        Ok(())
    }
}

#[event]
pub struct ConfigInitialized {
    pub config: Pubkey,
    pub admin: Pubkey,
    pub resolver: Pubkey,
    pub gatekeeper: Pubkey,
    pub skr_mint: Pubkey,
}

#[event]
pub struct MarketCreated {
    pub market: Pubkey,
    pub market_id: u64,
    pub creator_wallet: Pubkey,
    pub post_hash: [u8; 32],
    pub metric: Metric,
    pub target: u64,
    pub prediction_close: i64,
    pub observation_end: i64,
}

#[event]
pub struct PredictionPlaced {
    pub market: Pubkey,
    pub position: Pubkey,
    pub owner: Pubkey,
    pub identity_hash: [u8; 32],
    pub side: Side,
    pub amount: u64,
    pub entry_yes_bps: u16,
}

#[event]
pub struct ResolutionProposed {
    pub market: Pubkey,
    pub observed_value: u64,
    pub target: u64,
    pub outcome: Outcome,
    pub evidence_hash: [u8; 32],
    pub proposed_at: i64,
}

#[event]
pub struct MarketFinalized {
    pub market: Pubkey,
    pub outcome: Outcome,
    pub observed_value: u64,
    pub evidence_hash: [u8; 32],
}

#[event]
pub struct MarketVoided {
    pub market: Pubkey,
    pub evidence_hash: [u8; 32],
}

#[event]
pub struct PositionClaimed {
    pub market: Pubkey,
    pub position: Pubkey,
    pub owner: Pubkey,
    pub payout: u64,
    pub void_refund: bool,
}

#[error_code]
pub enum PredictionError {
    #[msg("Arithmetic overflow or underflow.")]
    ArithmeticOverflow,
    #[msg("Division by zero.")]
    DivisionByZero,
    #[msg("The configured authority is invalid.")]
    InvalidAuthority,
    #[msg("The program-data account does not belong to this deployed program.")]
    InvalidProgramData,
    #[msg("Only the deployed program's upgrade authority can initialize config.")]
    InvalidUpgradeAuthority,
    #[msg("Resolver and gatekeeper must be distinct.")]
    ConflictingAuthorities,
    #[msg("The admin account is invalid.")]
    InvalidAdmin,
    #[msg("The resolver account is invalid.")]
    InvalidResolver,
    #[msg("The gatekeeper account is invalid.")]
    InvalidGatekeeper,
    #[msg("The config account is invalid.")]
    InvalidConfig,
    #[msg("The market account is invalid.")]
    InvalidMarket,
    #[msg("The market identifier is not the next config counter.")]
    InvalidMarketId,
    #[msg("The configured SKR mint is invalid.")]
    InvalidMint,
    #[msg("Only the standard SPL Token program is accepted.")]
    InvalidTokenProgram,
    #[msg("The market creator is invalid.")]
    InvalidCreator,
    #[msg("The SGT identity hash is invalid.")]
    InvalidIdentityHash,
    #[msg("The post hash is invalid.")]
    InvalidPostHash,
    #[msg("The rules hash is invalid.")]
    InvalidRulesHash,
    #[msg("The resolution evidence hash is invalid.")]
    InvalidEvidenceHash,
    #[msg("The market target must be positive.")]
    InvalidTarget,
    #[msg("Backing threshold must be positive exactly when the metric uses backing.")]
    InvalidBackingThreshold,
    #[msg("The market time windows are invalid.")]
    InvalidTimeWindow,
    #[msg("The finality grace period is invalid.")]
    InvalidFinalityGrace,
    #[msg("The challenge delay is invalid.")]
    InvalidChallengeDelay,
    #[msg("The frozen prediction stake bounds are invalid.")]
    InvalidStakeBounds,
    #[msg("The stake cap exceeds the protocol-wide maximum of 100 SKR.")]
    StakeCapExceedsProtocolMaximum,
    #[msg("The configured Test SKR mint uses unsupported decimals.")]
    UnsupportedMintDecimals,
    #[msg("The minimum participants per side is invalid.")]
    InvalidMinimumParticipants,
    #[msg("The market is not open.")]
    MarketNotOpen,
    #[msg("The market is in the wrong state for this instruction.")]
    InvalidMarketState,
    #[msg("The prediction window is closed.")]
    PredictionWindowClosed,
    #[msg("The prediction stake is outside the allowed range.")]
    InvalidStake,
    #[msg("The token account does not hold enough SKR.")]
    InsufficientTokenBalance,
    #[msg("The program-observed token transfer did not match the requested amount.")]
    TokenTransferMismatch,
    #[msg("The post creator cannot predict on this market.")]
    CreatorCannotPredict,
    #[msg("The resolver cannot predict on this market.")]
    ResolverCannotPredict,
    #[msg("The gatekeeper cannot predict on this market.")]
    GatekeeperCannotPredict,
    #[msg("The config admin cannot predict on this market.")]
    AdminCannotPredict,
    #[msg("The resolver must wait until the observation and finality-grace windows end.")]
    ResolutionTooEarly,
    #[msg("The challenge window is still open.")]
    ChallengeWindowOpen,
    #[msg("The market cannot be voided before predictions close.")]
    VoidTooEarly,
    #[msg("Only the admin or resolver may void before the permissionless timeout.")]
    PermissionlessVoidTooEarly,
    #[msg("This signer cannot void the market.")]
    InvalidVoidAuthority,
    #[msg("This position was already claimed.")]
    AlreadyClaimed,
    #[msg("This position is not on the winning side.")]
    PositionDidNotWin,
    #[msg("The market is not claimable.")]
    MarketNotClaimable,
    #[msg("The winning pool is empty.")]
    EmptyWinningPool,
    #[msg("The market pool is empty.")]
    EmptyPool,
    #[msg("Claim accounting is inconsistent with the frozen market totals.")]
    ClaimAccountingMismatch,
    #[msg("The market vault cannot cover this claim.")]
    InsufficientVaultBalance,
    #[msg("The position owner is invalid.")]
    InvalidPositionOwner,
}
