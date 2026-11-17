// Phase 2 "done" test: create a student and a recharge through the server.
// Run from the HomeBridge folder:
//   node --env-file=.env scripts/phase2-test.mjs
//
// Needs in .env: EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
//                TEST_ADMIN_EMAIL, TEST_ADMIN_PASSWORD

const URL = process.env.EXPO_PUBLIC_SUPABASE_URL;
const KEY = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const EMAIL = process.env.TEST_ADMIN_EMAIL;
const PASSWORD = process.env.TEST_ADMIN_PASSWORD;

let passed = 0;
let failed = 0;
const ok = (msg) => { passed++; console.log('  PASS  ' + msg); };
const bad = (msg) => { failed++; console.log('  FAIL  ' + msg); };

if (!URL || !KEY || !EMAIL || !PASSWORD) {
  console.log('Missing values in .env (need Supabase URL/key and TEST_ADMIN_EMAIL/TEST_ADMIN_PASSWORD).');
  process.exit(1);
}

async function call(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(URL + path, {
    method,
    headers: {
      apikey: KEY,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, ok: res.ok, data };
}

console.log('\n1. Log in as admin');
const login = await call('/auth/v1/token?grant_type=password', {
  method: 'POST',
  body: { email: EMAIL, password: PASSWORD },
});
if (!login.ok) {
  console.log('  Could not log in:', login.data.msg || login.data.error_description || login.data);
  process.exit(1);
}
const token = login.data.access_token;
ok('logged in as ' + EMAIL);

console.log('\n2. Create a test student');
const code = 'TEST-' + String(Date.now()).slice(-5);
const created = await call('/rest/v1/rpc/create_student', {
  method: 'POST', token,
  body: { p_student_code: code, p_full_name: 'Test Student' },
});
if (!created.ok) { bad('create_student: ' + (created.data.message || JSON.stringify(created.data))); process.exit(1); }
const student = created.data;
ok(`created ${student.student_code} with balance ${student.balance}`);

console.log('\n3. Recharge 100 tokens');
const r1 = await call('/rest/v1/rpc/recharge_student', {
  method: 'POST', token, body: { p_student_code: code, p_amount: 100 },
});
r1.ok && Number(r1.data.new_balance) === 100
  ? ok(`recharged by ${r1.data.staff_name}, new balance ${r1.data.new_balance}`)
  : bad('recharge 100: ' + JSON.stringify(r1.data));

console.log('\n4. Recharge 50 more');
const r2 = await call('/rest/v1/rpc/recharge_student', {
  method: 'POST', token, body: { p_student_code: code.toLowerCase(), p_amount: 50 },
});
r2.ok && Number(r2.data.new_balance) === 150
  ? ok(`new balance ${r2.data.new_balance} (lower-case ID also worked)`)
  : bad('recharge 50: ' + JSON.stringify(r2.data));

console.log('\n5. Try to recharge 75 (must be refused)');
const r3 = await call('/rest/v1/rpc/recharge_student', {
  method: 'POST', token, body: { p_student_code: code, p_amount: 75 },
});
!r3.ok ? ok('refused: ' + r3.data.message) : bad('75 was accepted!');

console.log('\n6. Try to change the balance directly (must be refused)');
const hack = await call(`/rest/v1/students?id=eq.${student.id}`, {
  method: 'PATCH', token, body: { balance: 99999 },
});
!hack.ok ? ok('refused: ' + (hack.data.message || hack.status)) : bad('direct balance change was allowed!');

console.log('\n7. Try to read students while logged out (must see nothing)');
const anon = await call('/rest/v1/students?select=student_code,balance');
!anon.ok || (Array.isArray(anon.data) && anon.data.length === 0)
  ? ok('logged-out visitor sees nothing')
  : bad('logged-out visitor could read students!');

console.log('\n8. Add a contact with a messy phone number');
const contact = await call('/rest/v1/rpc/set_student_contact', {
  method: 'POST', token,
  body: { p_student_id: student.id, p_slot: 1, p_contact_name: 'Test Parent', p_phone: '98765 43210' },
});
contact.ok && contact.data.phone === '+919876543210'
  ? ok('saved as ' + contact.data.phone)
  : bad('set contact: ' + JSON.stringify(contact.data));

// Adding a contact costs 50 tokens (contact fee, 2026-11-16): 150 - 50 = 100.
console.log('\n9. Read back balance and recharge log');
const check = await call(`/rest/v1/students?id=eq.${student.id}&select=balance`, { token });
const log = await call(`/rest/v1/recharges?student_id=eq.${student.id}&select=amount,new_balance,staff_name&order=id`, { token });
Number(check.data[0]?.balance) === 100 ? ok('balance is 100 (150 minus the 50-token contact fee)') : bad('balance is ' + JSON.stringify(check.data));
log.data.length === 2 ? ok('recharge log has 2 entries: ' + log.data.map((r) => `+${r.amount}→${r.new_balance}`).join(', '))
  : bad('recharge log: ' + JSON.stringify(log.data));

console.log('\n10. Undo the 50 recharge');
const undo = await call('/rest/v1/rpc/revert_recharge', {
  method: 'POST', token, body: { p_recharge_id: r2.data.id, p_reason: 'test' },
});
undo.ok && Number(undo.data.new_balance) === 50
  ? ok('undone by ' + undo.data.staff_name + ', balance back to 50')
  : bad('undo: ' + JSON.stringify(undo.data));

console.log('\n11. Try to undo the same recharge again (must be refused)');
const undo2 = await call('/rest/v1/rpc/revert_recharge', {
  method: 'POST', token, body: { p_recharge_id: r2.data.id },
});
!undo2.ok ? ok('refused: ' + undo2.data.message) : bad('second undo was accepted!');

console.log(`\nResult: ${passed} passed, ${failed} failed`);
console.log(`Test student ${code} is left in the database so you can see it in Table Editor.\n`);
process.exit(failed ? 1 : 0);
