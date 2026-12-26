// A drop-down to pick a zone (a zone is a staff row with role 'operator').
// Used for: History "Made by" filter, Kiosks filter, assigning a kiosk, moving kiosks.
// Shows "ZONE-01 · Name". Super users appear only when operatorsOnly is false.
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Badge } from '@/components/ui';
import { api } from '@/lib/api';
import { colors } from '@/lib/theme';

// Special value for "kiosks with no zone" in the Kiosks filter.
export const UNASSIGNED = 'unassigned';

type StaffMember = {
  id: string;
  full_name: string;
  role: string;
  is_active: boolean;
  login_id: string | null;
  deleted_at: string | null;
};
type Option = { id: string | null; label: string; inactive?: boolean };

// Active first, then by Campus ID (those without one last), then by name.
function byActiveThenId(a: StaffMember, b: StaffMember) {
  return (
    Number(b.is_active) - Number(a.is_active) ||
    Number(!a.login_id) - Number(!b.login_id) ||
    (a.login_id ?? '').localeCompare(b.login_id ?? '') ||
    a.full_name.localeCompare(b.full_name)
  );
}

export function OperatorSelect({
  label,
  value,
  onChange,
  noneLabel,
  showUnassigned = false,
  operatorsOnly = false,
  activeOnly = false,
  excludeId,
}: {
  label: string; // shown on the left of the box, e.g. "Made by"
  value: string | null; // selected staff id, UNASSIGNED, or null for the first option
  onChange: (id: string | null) => void;
  noneLabel: string; // the first option, e.g. "All zones" or "No zone"
  showUnassigned?: boolean; // add a "No zone" option (value UNASSIGNED)
  operatorsOnly?: boolean; // zones only (leave out super users)
  activeOnly?: boolean; // leave out people who no longer work here
  excludeId?: string; // leave out this person (e.g. the one being deactivated)
}) {
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    api.staff.operators<StaffMember[]>().then(({ data }) => setStaff((data ?? []).sort(byActiveThenId)));
  }, []);

  const options: Option[] = [
    { id: null, label: noneLabel },
    ...(showUnassigned ? [{ id: UNASSIGNED, label: 'No campus' }] : []),
    ...staff
      .filter((s) => (!operatorsOnly || s.role === 'operator') && (!activeOnly || s.is_active) && s.id !== excludeId)
      .map((s) => ({
        id: s.id,
        label:
          s.role === 'super_user'
            ? `${s.full_name} (super user)`
            : s.deleted_at
              ? `${s.full_name} (removed campus)`
              : `${s.login_id} · ${s.full_name}`,
        inactive: !s.is_active && !s.deleted_at,
      })),
  ];
  const current = options.find((o) => o.id === value) ?? options[0];

  function choose(id: string | null) {
    onChange(id);
    setOpen(false);
  }

  return (
    <View>
      {/* The closed box: shows who is selected, tap to open the list */}
      <Pressable onPress={() => setOpen(!open)} style={styles.select}>
        <Text style={styles.selectLabel}>{label}</Text>
        <Text style={styles.selectValue} numberOfLines={1}>
          {current.label}
          {current.inactive ? ' (inactive)' : ''}
        </Text>
        <Text style={styles.selectArrow}>{open ? '▲' : '▼'}</Text>
      </Pressable>

      {open ? (
        <View style={styles.dropdown}>
          {options.map((o, i) => (
            <Pressable
              key={o.id ?? 'none'}
              onPress={() => choose(o.id)}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.option,
                i > 0 && styles.optionBorder,
                (pressed || hovered || o.id === value) && styles.optionActive,
              ]}>
              <Text style={styles.optionText}>{o.label}</Text>
              {o.inactive ? <Badge text="Inactive" /> : null}
              {o.id === value ? <Text style={styles.tick}>✓</Text> : null}
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  select: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: '#fff',
  },
  selectLabel: { fontSize: 14, color: colors.muted },
  selectValue: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.text },
  selectArrow: { fontSize: 12, color: colors.muted },
  dropdown: {
    marginTop: 6,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    backgroundColor: colors.card,
    overflow: 'hidden',
  },
  option: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 12 },
  optionBorder: { borderTopWidth: 1, borderTopColor: colors.border },
  optionActive: { backgroundColor: '#f0f4ff' },
  optionText: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.text },
  tick: { fontSize: 16, fontWeight: '800', color: colors.primary },
});
