# Shared by the export and the import: the numbers that must be identical on
# both sides. Prints one query (on one line, for \copy) giving name,value rows.
manifest_sql() { # table names
  local t parts=()
  for t in "$@"; do parts+=("select 'rows in $t' as name, count(*)::text as value from public.$t"); done
  for t in students.balance calls.tokens_charged call_charges.tokens recharges.amount \
    recharge_reversals.amount contact_fees.amount contact_fee_reversals.amount; do
    parts+=("select 'total of $t', coalesce(sum(${t#*.}), 0)::text from public.${t%.*}")
  done
  local IFS=$'\001'
  local joined="${parts[*]}"
  echo "${joined//$'\001'/ union all }"
}
