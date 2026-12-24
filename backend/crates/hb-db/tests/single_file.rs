//! `database/homebridge-postgres.sql` must be the migrations the server has.
//! If this fails, run `python3 scripts/build-database-sql.py`.

use sqlx::SqlSafeStr as _;

#[test]
fn the_single_file_database_matches_the_migrations() {
    let single = include_str!("../../../../database/homebridge-postgres.sql");
    for migration in hb_db::MIGRATOR.iter() {
        assert!(
            single.contains(migration.sql.clone().into_sql_str().as_str()),
            "migration {} is missing or out of date",
            migration.version
        );
        assert!(
            single.contains(&hex::encode(&migration.checksum)),
            "migration {} has another checksum",
            migration.version
        );
    }
}
