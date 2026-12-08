use anchor_lang::prelude::*;

use crate::PredictionError;

pub(crate) const BPS_DENOMINATOR: u128 = 10_000;

pub(crate) fn crowd_yes_bps(total_yes: u64, total_no: u64) -> Result<u16> {
    let total = total_yes
        .checked_add(total_no)
        .ok_or(PredictionError::ArithmeticOverflow)?;
    require!(total > 0, PredictionError::EmptyPool);

    let numerator = u128::from(total_yes)
        .checked_mul(BPS_DENOMINATOR)
        .ok_or(PredictionError::ArithmeticOverflow)?;
    let bps = numerator
        .checked_div(u128::from(total))
        .ok_or(PredictionError::DivisionByZero)?;
    u16::try_from(bps).map_err(|_| error!(PredictionError::ArithmeticOverflow))
}

pub(crate) fn parimutuel_payout(
    stake: u64,
    total_pool: u64,
    winning_pool: u64,
    winning_stake_claimed: u64,
    payout_claimed: u64,
) -> Result<(u64, u64, u64)> {
    require!(stake > 0, PredictionError::InvalidStake);
    require!(winning_pool > 0, PredictionError::EmptyWinningPool);

    let next_winning_stake_claimed = winning_stake_claimed
        .checked_add(stake)
        .ok_or(PredictionError::ArithmeticOverflow)?;
    require!(
        next_winning_stake_claimed <= winning_pool,
        PredictionError::ClaimAccountingMismatch
    );

    let payout = if next_winning_stake_claimed == winning_pool {
        total_pool
            .checked_sub(payout_claimed)
            .ok_or(PredictionError::ClaimAccountingMismatch)?
    } else {
        let numerator = u128::from(stake)
            .checked_mul(u128::from(total_pool))
            .ok_or(PredictionError::ArithmeticOverflow)?;
        let amount = numerator
            .checked_div(u128::from(winning_pool))
            .ok_or(PredictionError::DivisionByZero)?;
        u64::try_from(amount).map_err(|_| error!(PredictionError::ArithmeticOverflow))?
    };

    let next_payout_claimed = payout_claimed
        .checked_add(payout)
        .ok_or(PredictionError::ArithmeticOverflow)?;
    require!(
        next_payout_claimed <= total_pool,
        PredictionError::ClaimAccountingMismatch
    );

    Ok((payout, next_winning_stake_claimed, next_payout_claimed))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn crowd_split_uses_basis_points() {
        assert_eq!(crowd_yes_bps(3, 1).unwrap(), 7_500);
        assert_eq!(crowd_yes_bps(1, 3).unwrap(), 2_500);
    }

    #[test]
    fn last_winner_receives_rounding_remainder() {
        let (first, first_stake, first_paid) = parimutuel_payout(1, 10, 3, 0, 0).unwrap();
        assert_eq!(first, 3);
        assert_eq!(first_stake, 1);
        assert_eq!(first_paid, 3);

        let (last, last_stake, last_paid) =
            parimutuel_payout(2, 10, 3, first_stake, first_paid).unwrap();
        assert_eq!(last, 7);
        assert_eq!(last_stake, 3);
        assert_eq!(last_paid, 10);
    }

    #[test]
    fn payout_rejects_overclaiming() {
        assert!(parimutuel_payout(2, 10, 3, 2, 6).is_err());
    }
}
