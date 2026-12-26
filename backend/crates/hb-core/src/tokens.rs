//! Tokens are money: `numeric(10,1)` in the database, `Decimal` here, never floats.

use rust_decimal::Decimal;

use crate::AppError;

/// Whether a balance covers one whole minute. A price of zero needs no balance.
pub fn can_pay(balance: Decimal, price: Decimal) -> bool {
    price.is_zero() || balance >= price
}

/// The limits on a call price (SQL `super_set_call_prices`).
pub fn check_call_price(price: Decimal) -> Result<(), AppError> {
    if price < Decimal::ZERO || price > Decimal::ONE_HUNDRED {
        return Err(AppError::Invalid(
            "A price must be between 0 and 100 tokens a minute".to_owned(),
        ));
    }
    if price != price.round_dp(1) {
        return Err(AppError::Invalid(
            "Prices can have at most one decimal (like 2.5)".to_owned(),
        ));
    }
    Ok(())
}
