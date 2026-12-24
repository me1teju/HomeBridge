//! The one way the server changes a student's balance.
//!
//! The `log_balance_change` trigger records every change. It trusts the reason
//! named here and logs any other update as "unexplained".

use rust_decimal::Decimal;
use sqlx::PgConnection;
use uuid::Uuid;

/// Why a balance changed: the values `balance_changes.reason` accepts from the server.
#[derive(Debug, Clone, Copy)]
pub enum BalanceReason {
    Recharge,
    RechargeUndo,
    ContactFee,
    ContactFeeUndo,
    CallMinute,
    StudentDeleted,
}

impl BalanceReason {
    fn as_str(self) -> &'static str {
        match self {
            Self::Recharge => "recharge",
            Self::RechargeUndo => "recharge_undo",
            Self::ContactFee => "contact_fee",
            Self::ContactFeeUndo => "contact_fee_undo",
            Self::CallMinute => "call_minute",
            Self::StudentDeleted => "student_deleted",
        }
    }
}

/// Records who this transaction acts for, for the balance and card logs.
/// It lasts until the transaction ends.
pub async fn set_actor(tx: &mut PgConnection, actor: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("select set_config('app.actor_id', $1, true)")
        .bind(actor.to_string())
        .execute(tx)
        .await?;
    Ok(())
}

/// Adds `delta` (negative to take away) and returns the new balance. Call it
/// inside a transaction. A balance below zero is refused by the database.
pub async fn change_balance(
    tx: &mut PgConnection,
    student: Uuid,
    delta: Decimal,
    reason: BalanceReason,
) -> Result<Decimal, sqlx::Error> {
    set_reason(tx, reason.as_str()).await?;
    let balance = sqlx::query_scalar(
        "update students set balance = balance + $2 where id = $1 returning balance",
    )
    .bind(student)
    .bind(delta)
    .fetch_one(&mut *tx)
    .await?;
    // So a later update in this transaction can't borrow the reason.
    set_reason(tx, "").await?;
    Ok(balance)
}

async fn set_reason(tx: &mut PgConnection, reason: &str) -> Result<(), sqlx::Error> {
    sqlx::query("select set_config('app.balance_reason', $1, true)")
        .bind(reason)
        .execute(tx)
        .await?;
    Ok(())
}
