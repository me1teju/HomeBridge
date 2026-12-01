import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { OperatorSelect } from '@/components/OperatorSelect';
import { RechargeCard } from '@/components/RechargeCard';
import { Badge, Button, Card, Field, Message, Page } from '@/components/ui';
import { confirm } from '@/lib/confirm';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';
import {
  CONTACT_FEE,
  feeReversal,
  prettyPhone,
  prettyTokens,
  type Contact,
  type ContactFee,
  type Student,
} from '@/lib/types';

const FEE_UNDO_MINUTES = 5; // must match revert_contact_fee() and set_student_contact() (undo + free number fix)

export default function StudentScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [student, setStudent] = useState<Student | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [fees, setFees] = useState<ContactFee[]>([]);
  const [notFound, setNotFound] = useState(false);

  const load = useCallback(async () => {
    const since = new Date(Date.now() - FEE_UNDO_MINUTES * 60 * 1000).toISOString();
    const [s, c, f] = await Promise.all([
      supabase
        .from('students')
        .select('id, student_code, full_name, balance, is_blocked, blocked_reason, created_at, zone_id')
        .eq('id', id)
        .is('deleted_at', null)
        .maybeSingle(),
      supabase.from('student_contacts').select('*').eq('student_id', id).order('slot'),
      // Contact fees from the last 5 minutes (they can still be undone).
      // Operators get only their own back; super users get everyone's.
      supabase
        .from('contact_fees')
        .select('*, contact_fee_reversals(id, staff_name, created_at)')
        .eq('student_id', id)
        .gte('created_at', since)
        .order('created_at', { ascending: false }),
    ]);
    if (!s.data) return setNotFound(true);
    setStudent(s.data as Student);
    setContacts((c.data ?? []) as Contact[]);
    setFees((f.data ?? []) as ContactFee[]);
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  if (notFound) {
    return (
      <Page>
        <Message text="This student doesn't exist (it may have been deleted)." />
      </Page>
    );
  }
  if (!student) return <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />;

  return (
    <Page>
      <Stack.Screen options={{ title: student.student_code }} />

      {/* Summary */}
      <Card>
        <View style={styles.summary}>
          <View style={{ flex: 1 }}>
            <Text style={styles.code}>{student.student_code}</Text>
            <Text style={styles.name}>{student.full_name}</Text>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={styles.balance}>{prettyTokens(student.balance)}</Text>
            <Text style={styles.balanceLabel}>tokens</Text>
          </View>
        </View>
        {student.is_blocked ? (
          <View style={{ marginTop: 10 }}>
            <Badge text={`Blocked${student.blocked_reason ? ': ' + student.blocked_reason : ''}`} tone="danger" />
          </View>
        ) : null}
        <Button
          title="See recharge and call history"
          variant="secondary"
          onPress={() => router.push({ pathname: '/history', params: { studentId: student.id, code: student.student_code, name: student.full_name },
            })
          }
        />
      </Card>

      <RechargeCard student={student} onChanged={load} />

      <DetailsCard student={student} onSaved={load} />

      <ZoneCard student={student} onSaved={load} />

      <Card title="Contacts (up to 5)">
        <Text style={styles.help}>
          These are the only numbers this student can call. Adding a contact costs {CONTACT_FEE} tokens (changing a
          contact's number counts as a new contact; changing only the name is free).
        </Text>
        <RecentFees fees={fees} onUndone={load} />
        {([1, 2, 3, 4, 5] as const).map((slot) => (
          <ContactSlot
            key={slot}
            studentId={student.id}
            slot={slot}
            contact={contacts.find((c) => c.slot === slot)}
            balance={Number(student.balance)}
            openFee={openFees(fees).find((f) => f.slot === slot)}
            onSaved={load}
          />
        ))}
      </Card>

      <BlockCard student={student} onSaved={load} />
      <DeleteCard student={student} />
    </Page>
  );
}

// ---- Edit ID and name -------------------------------------------------
function DetailsCard({ student, onSaved }: { student: Student; onSaved: () => void }) {
  const [code, setCode] = useState(student.student_code);
  const [name, setName] = useState(student.full_name);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const changed = code.trim() !== student.student_code || name.trim() !== student.full_name;

  async function onSave() {
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.rpc('update_student', {
      p_student_id: student.id,
      p_student_code: code,
      p_full_name: name,
    });
    setBusy(false);
    if (error) return setMsg({ text: error.message, ok: false });
    setMsg({ text: 'Saved.', ok: true });
    onSaved();
  }

  return (
    <Card title="Details">
      <Field
        label="Student ID"
        value={code}
        onChangeText={(t) => setCode(t.toUpperCase())}
        autoCapitalize="characters"
        autoCorrect={false}
        editable={!busy}
      />
      <Field label="Full name" value={name} onChangeText={setName} autoCapitalize="words" editable={!busy} />
      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
      <Button title="Save details" onPress={onSave} disabled={!changed} busy={busy} />
    </Card>
  );
}

// ---- Zone: where the student can log in and who can recharge them ------
// Only super users can move a student; the balance goes along.
function ZoneCard({ student, onSaved }: { student: Student; onSaved: () => void }) {
  const [zoneId, setZoneId] = useState<string | null>(student.zone_id ?? null);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const changed = zoneId !== null && zoneId !== student.zone_id;

  async function onMove() {
    const ok = await confirm(
      `Move ${student.student_code} to another campus?`,
      `The balance (${prettyTokens(student.balance)} tokens) and contacts go along. From now on the student can log in ` +
        "only at the new campus's kiosks, and only the new campus's team can see and recharge them. " +
        'If they are logged in at a kiosk of the old campus, they are logged out.',
      'Move',
    );
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.rpc('super_set_student_zone', { p_student_id: student.id, p_zone_id: zoneId });
    setBusy(false);
    if (error) return setMsg({ text: error.message, ok: false });
    setMsg({ text: 'Moved.', ok: true });
    onSaved();
  }

  return (
    <Card title="Campus">
      <Text style={styles.help}>
        The student can log in only at this campus's kiosks, and only this campus's team can see and recharge them.
      </Text>
      <OperatorSelect label="Campus" value={zoneId} onChange={setZoneId} noneLabel="No campus" operatorsOnly activeOnly />
      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
      <Button title="Move to this campus" onPress={onMove} disabled={!changed} busy={busy} />
    </Card>
  );
}

// ---- One contact slot (1 to 5) -----------------------------------------
function ContactSlot({
  studentId,
  slot,
  contact,
  balance,
  openFee,
  onSaved,
}: {
  studentId: string;
  slot: 1 | 2 | 3 | 4 | 5;
  contact?: Contact;
  balance: number;
  openFee?: ContactFee; // this slot's fee that can still be undone: fixing the number is free
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function startEdit() {
    setName(contact?.contact_name ?? '');
    setPhone(contact ? contact.phone.replace(/^\+91/, '') : '');
    setError(null);
    setEditing(true);
  }

  // The number must be exactly 10 digits (the server checks the same). The box only
  // accepts digits, so counting its length is enough.
  const phoneOk = phone.length === 10;
  const canSave = !!name.trim() && phoneOk;

  async function onSave() {
    if (!canSave || busy) return; // Enter on the keyboard can't skip the check either
    setError(null);
    // A new contact (empty slot or a different number) costs the fee. The server
    // decides and charges; this only warns first.
    const digits = phone.replace(/\D/g, '').slice(-10);
    const isNew = !contact || contact.phone !== `+91${digits}`;
    const freeFix = isNew && !!contact && !!openFee; // fixing a number within 5 minutes is free
    if (isNew && !freeFix) {
      if (balance < CONTACT_FEE) {
        return setError(
          `Not enough tokens. Please recharge before adding a contact (adding a contact costs ${CONTACT_FEE} tokens; the balance is ${prettyTokens(balance)}).`,
        );
      }
      const ok = await confirm(
        contact ? 'Change the number?' : 'Add contact?',
        `${contact ? 'A new number counts as a new contact and costs' : 'Adding a contact costs'} ${CONTACT_FEE} tokens. ` +
          `Balance: ${prettyTokens(balance)} → ${prettyTokens(balance - CONTACT_FEE)} tokens.`,
        `Yes, charge ${CONTACT_FEE} tokens`,
      );
      if (!ok) return;
    }
    setBusy(true);
    const { error } = await supabase.rpc('set_student_contact', {
      p_student_id: studentId,
      p_slot: slot,
      p_contact_name: name,
      p_phone: phone,
    });
    setBusy(false);
    if (error) return setError(error.message);
    setEditing(false);
    onSaved();
  }

  async function onRemove() {
    if (!contact) return;
    const ok = await confirm(
      'Remove contact?',
      `${contact.contact_name} (${prettyPhone(contact.phone)}) will no longer be callable.`,
      'Remove',
    );
    if (!ok) return;
    setBusy(true);
    const { error } = await supabase.rpc('remove_student_contact', { p_student_id: studentId, p_slot: slot });
    setBusy(false);
    if (error) return setError(error.message);
    onSaved();
  }

  return (
    <View style={styles.slot}>
      <Text style={styles.slotLabel}>Contact {slot}</Text>

      {editing ? (
        <>
          <Field label="Name" value={name} onChangeText={setName} placeholder="e.g. Mother" editable={!busy} />
          <Field
            label="Mobile number (10 digits)"
            value={phone}
            onChangeText={(t) => setPhone(t.replace(/\D/g, '').slice(0, 10))} // digits only, max 10
            maxLength={10}
            placeholder="9876543210"
            keyboardType="phone-pad"
            inputMode="tel"
            editable={!busy}
            onSubmitEditing={onSave}
          />
          {phone.length > 0 && !phoneOk ? (
            <Text style={styles.phoneHint}>
              {phone.length} of 10 digits. Enter all 10 digits to save.
            </Text>
          ) : null}
          {contact && openFee ? (
            <Text style={styles.freeFix}>
              Fixing the number is free until{' '}
              {new Date(new Date(openFee.created_at).getTime() + FEE_UNDO_MINUTES * 60 * 1000).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
              .
            </Text>
          ) : null}
          <Message text={error} />
          <View style={styles.rowButtons}>
            <View style={{ flex: 1 }}>
              <Button title="Save" onPress={onSave} busy={busy} disabled={!canSave} />
            </View>
            <View style={{ flex: 1 }}>
              <Button title="Cancel" variant="secondary" onPress={() => setEditing(false)} disabled={busy} />
            </View>
          </View>
        </>
      ) : contact ? (
        <>
          <Text style={styles.contactName}>{contact.contact_name}</Text>
          <Text style={styles.contactPhone}>{prettyPhone(contact.phone)}</Text>
          <Message text={error} />
          <View style={styles.rowButtons}>
            <View style={{ flex: 1 }}>
              <Button title="Edit" variant="secondary" onPress={startEdit} disabled={busy} />
            </View>
            <View style={{ flex: 1 }}>
              <Button title="Remove" variant="danger" onPress={onRemove} busy={busy} />
            </View>
          </View>
        </>
      ) : (
        <>
          <Text style={styles.emptySlot}>Not set</Text>
          <Button title={`+ Add contact ${slot}`} variant="secondary" onPress={startEdit} />
        </>
      )}
    </View>
  );
}

// ---- Contact fees that can still be undone (last 5 minutes) ------------
// Paid fees only (free number fixes belong to their fee), not undone, under 5 minutes old.
function openFees(fees: ContactFee[], now = Date.now()) {
  return fees.filter(
    (f) =>
      f.corrects_fee_id === null &&
      !feeReversal(f) &&
      now - new Date(f.created_at).getTime() < FEE_UNDO_MINUTES * 60 * 1000,
  );
}

function RecentFees({ fees, onUndone }: { fees: ContactFee[]; onUndone: () => void }) {
  const [now, setNow] = useState(Date.now());
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Tick so a fee disappears once its 5 minutes are over.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const open = openFees(fees, now);
  if (open.length === 0) return null;

  // The contact as it is now: the latest free number fix of this fee, or the fee itself.
  const current = (f: ContactFee) => fees.find((c) => c.corrects_fee_id === f.id) ?? f;

  async function onUndo(f: ContactFee) {
    const now = current(f);
    const before = f.previous_phone
      ? `${f.previous_contact_name} (${prettyPhone(f.previous_phone)}) is put back as contact ${f.slot}`
      : `contact ${f.slot} becomes empty`;
    const ok = await confirm(
      'Undo contact fee?',
      `${f.amount} tokens go back to the student. ${now.contact_name} (${prettyPhone(now.phone)}) is removed and ${before}.`,
      'Undo',
    );
    if (!ok) return;
    setBusyId(f.id);
    setError(null);
    const { error } = await supabase.rpc('revert_contact_fee', { p_fee_id: f.id });
    setBusyId(null);
    if (error) return setError(error.message);
    onUndone();
  }

  return (
    <View style={styles.fees}>
      <Text style={styles.feesTitle}>Contact fees you can still undo</Text>
      {open.map((f) => {
        const minsLeft = Math.min(FEE_UNDO_MINUTES, Math.max(
          1,
          Math.ceil((new Date(f.created_at).getTime() + FEE_UNDO_MINUTES * 60 * 1000 - now) / 60000),
        ));
        return (
          <View key={f.id} style={styles.feeRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.feeText}>
                Contact {f.slot}: {current(f).contact_name} · {f.amount} tokens
              </Text>
              {current(f) !== f ? <Text style={styles.feeSub}>Number fixed for free</Text> : null}
              <Text style={styles.feeSub}>
                by {f.staff_name} · undo possible for {minsLeft} more min
              </Text>
            </View>
            <View style={{ width: 90 }}>
              <Button title="Undo" variant="secondary" onPress={() => onUndo(f)} busy={busyId === f.id} />
            </View>
          </View>
        );
      })}
      <Message text={error} />
    </View>
  );
}

// ---- Block / unblock ---------------------------------------------------
function BlockCard({ student, onSaved }: { student: Student; onSaved: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function setBlocked(blocked: boolean) {
    setBusy(true);
    setError(null);
    const { error } = await supabase.rpc('set_student_blocked', {
      p_student_id: student.id,
      p_blocked: blocked,
      p_reason: blocked ? reason : null,
    });
    setBusy(false);
    if (error) return setError(error.message);
    setReason('');
    onSaved();
  }

  return (
    <Card title={student.is_blocked ? 'Blocked' : 'Block this ID'}>
      {student.is_blocked ? (
        <>
          <Text style={styles.help}>
            This ID can't log in at any kiosk.
            {student.blocked_reason ? ` Reason: ${student.blocked_reason}` : ''}
          </Text>
          <Message text={error} />
          <Button title="Unblock" variant="secondary" onPress={() => setBlocked(false)} busy={busy} />
        </>
      ) : (
        <>
          <Text style={styles.help}>For example after a lost ID card. The balance is kept.</Text>
          <Field
            label="Reason (optional)"
            value={reason}
            onChangeText={setReason}
            placeholder="e.g. Lost ID card"
            editable={!busy}
          />
          <Message text={error} />
          <Button title="Block this ID" variant="danger" onPress={() => setBlocked(true)} busy={busy} />
        </>
      )}
    </Card>
  );
}

// ---- Delete --------------------------------------------------------------
function DeleteCard({ student }: { student: Student }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onDelete() {
    const ok = await confirm(
      `Delete ${student.student_code}?`,
      `${student.full_name} will be removed and their ${prettyTokens(student.balance)} unused tokens will be lost. ` +
        'Past recharges and calls stay in the history.',
      'Delete',
    );
    if (!ok) return;
    setBusy(true);
    const { error } = await supabase.rpc('delete_student', { p_student_id: student.id });
    setBusy(false);
    if (error) return setError(error.message);
    router.back();
  }

  return (
    <Card title="Delete student">
      <Text style={styles.help}>Unused tokens are lost. This can't be undone from the app.</Text>
      <Message text={error} />
      <Button title="Delete student" variant="danger" onPress={onDelete} busy={busy} />
    </Card>
  );
}

const styles = StyleSheet.create({
  summary: { flexDirection: 'row', alignItems: 'center' },
  code: { fontSize: 22, fontWeight: '700', color: colors.text },
  name: { fontSize: 15, color: colors.muted, marginTop: 2 },
  balance: { fontSize: 28, fontWeight: '700', color: colors.primary },
  balanceLabel: { fontSize: 12, color: colors.muted },
  help: { fontSize: 14, color: colors.muted, marginBottom: 4 },
  slot: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12, marginTop: 12 },
  slotLabel: { fontSize: 13, fontWeight: '700', color: colors.muted, textTransform: 'uppercase' },
  contactName: { fontSize: 16, fontWeight: '600', color: colors.text, marginTop: 6 },
  contactPhone: { fontSize: 15, color: colors.text, marginTop: 2 },
  emptySlot: { fontSize: 15, color: colors.muted, marginTop: 6, fontStyle: 'italic' },
  rowButtons: { flexDirection: 'row', gap: 10 },
  fees: { backgroundColor: colors.background, borderRadius: 10, padding: 12, marginTop: 10, gap: 8 },
  feesTitle: { fontSize: 13, fontWeight: '700', color: colors.muted, textTransform: 'uppercase' },
  feeRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  feeText: { fontSize: 15, fontWeight: '600', color: colors.text },
  feeSub: { fontSize: 13, color: colors.muted, marginTop: 2 },
  freeFix: { fontSize: 14, color: colors.success, marginBottom: 6 },
  phoneHint: { fontSize: 13, color: colors.danger, marginTop: -6, marginBottom: 6 },
});
