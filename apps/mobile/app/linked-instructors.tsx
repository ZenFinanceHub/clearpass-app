import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { supabase } from '@/src/supabase';
import { logFunnelEvent } from '@/src/funnel';
import { Alert } from '@/src/CrossPlatformAlert';
import { useTheme } from '@/src/theme';
import { Colors } from '@/src/constants/theme';
import { Pip } from '@/src/components/Pip';

type RelStatus = 'pending' | 'accepted' | 'rejected' | 'consent_withdrawn';

type Relationship = {
  id: string;
  instructor_id: string;
  learner_id: string | null;
  learner_email: string | null;
  learner_name: string | null;
  status: RelStatus;
  created_at: string;
  invite_code: string | null;
};

type InstructorEntry = {
  rel: Relationship;
  instructorName: string | null;
};

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

// Mirrors apps/instructor-web/lib/instructorName.ts's presentability check —
// duplicated rather than imported, matching that file's own note about not
// crossing the apps/mobile <-> apps/instructor-web boundary. profiles.username
// (and now profiles.display_name) are free-text fields with no format
// validation, so a raw email address is a real possibility either way.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function presentableInstructorName(name: string | null | undefined): string | null {
  const trimmed = name?.trim();
  if (!trimmed) return null;
  if (EMAIL_SHAPE.test(trimmed)) return null;
  return trimmed;
}

function resolveInstructorDisplayName(
  displayName: string | null | undefined,
  username: string | null | undefined
): string | null {
  return presentableInstructorName(displayName) ?? presentableInstructorName(username);
}

function getInitials(name: string): string {
  const p = name.trim().split(/\s+/);
  if (p.length >= 2) return (p[0][0] + p[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export default function LinkedInstructorsScreen() {
  const theme = useTheme();
  const [instructors, setInstructors] = useState<InstructorEntry[]>([]);
  const [loading, setLoading]         = useState(true);

  useEffect(() => { void loadData(); }, []);

  async function loadData() {
    setLoading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace('/auth/signin'); return; }

      const { data: rels } = await supabase
        .from('instructor_relationships')
        .select('*')
        .eq('learner_id', user.id)
        .neq('status', 'rejected');

      const relationships = (rels as Relationship[] | null) ?? [];
      const instructorIds = [...new Set(relationships.map(r => r.instructor_id))];

      let instructorProfiles: { id: string; username: string | null; display_name: string | null }[] = [];
      if (instructorIds.length > 0) {
        const { data: profileRows } = await supabase
          .from('profiles')
          .select('id, username, display_name')
          .in('id', instructorIds);
        instructorProfiles = (profileRows as { id: string; username: string | null; display_name: string | null }[] | null) ?? [];
      }

      setInstructors(relationships.map(rel => {
        const profile = instructorProfiles.find(p => p.id === rel.instructor_id);
        return {
          rel,
          instructorName: resolveInstructorDisplayName(profile?.display_name, profile?.username),
        };
      }));
    } catch {
      // Table likely doesn't exist yet — show empty state
    } finally {
      setLoading(false);
    }
  }

  return (
    <View style={[styles.screen, { backgroundColor: theme.backgroundColor }]}>
      <View style={[styles.header, { backgroundColor: theme.cardColor, borderBottomColor: theme.borderColor }]}>
        <TouchableOpacity onPress={() => router.back()} style={styles.headerBack} activeOpacity={0.7}>
          <Text style={[styles.headerBackArrow, { color: theme.textColor }]}>{'←'}</Text>
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: theme.textColor }]}>{'Linked Instructors'}</Text>
        <View style={styles.headerSpacer} />
      </View>

      {loading ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={Colors.indigo} />
        </View>
      ) : (
        <LearnerModeView instructors={instructors} loading={loading} onRefresh={() => void loadData()} />
      )}
    </View>
  );
}

// ─── LearnerModeView ──────────────────────────────────────────────────────────

function LearnerModeView({
  instructors,
  loading,
  onRefresh,
}: {
  instructors: InstructorEntry[];
  loading: boolean;
  onRefresh: () => void;
}) {
  const theme = useTheme();
  const [showCodeModal, setShowCodeModal] = useState(false);
  const [enteredCode, setEnteredCode]     = useState('');
  const [linking, setLinking]             = useState(false);
  const [responding, setResponding]       = useState<string | null>(null);

  async function handleAcceptInvite(relId: string) {
    setResponding(relId);
    try {
      const { error: acceptError } = await supabase.from('instructor_relationships').update({ status: 'accepted' }).eq('id', relId);
      if (!acceptError) logFunnelEvent('instructor_link_accepted', { method: 'invite' });
      onRefresh();
    } catch {
      Alert.alert('Error', 'Could not accept invite. Please try again.');
    } finally {
      setResponding(null);
    }
  }

  async function handleDeclineInvite(relId: string) {
    setResponding(relId);
    try {
      await supabase.from('instructor_relationships').delete().eq('id', relId);
      onRefresh();
    } catch {
      Alert.alert('Error', 'Could not decline invite. Please try again.');
    } finally {
      setResponding(null);
    }
  }

  async function handleEnterCode() {
    if (linking) return;
    const code = enteredCode.trim().toUpperCase();
    if (code.length !== 6) {
      Alert.alert('Invalid code', 'Please enter a valid 6-character code.');
      return;
    }
    setLinking(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      const { data: instructorProfile, error } = await supabase
        .from('profiles')
        .select('id, username, display_name')
        .eq('instructor_code', code)
        .eq('account_type', 'instructor')
        .single();

      if (error || !instructorProfile) {
        Alert.alert('Code not found', 'Please check the code and try again.');
        return;
      }

      if (instructorProfile.id === user.id) {
        Alert.alert('That\'s your own code', 'You cannot link to yourself.');
        return;
      }

      const { data: existing } = await supabase
        .from('instructor_relationships')
        .select('id')
        .eq('instructor_id', instructorProfile.id)
        .eq('learner_id', user.id)
        .maybeSingle();

      if (existing) {
        Alert.alert('Already linked', 'You are already linked to this instructor.');
        return;
      }

      const { data: myProfile } = await supabase
        .from('profiles')
        .select('username')
        .eq('id', user.id)
        .maybeSingle();

      const { error: linkError } = await supabase.from('instructor_relationships').insert({
        instructor_id: instructorProfile.id,
        learner_id: user.id,
        learner_name: (myProfile as { username?: string } | null)?.username ?? null,
        status: 'accepted',
        invite_code: code,
      });
      if (!linkError) logFunnelEvent('instructor_link_accepted', { method: 'code' });

      const { display_name, username } = instructorProfile as { display_name?: string | null; username?: string | null };
      const iname = resolveInstructorDisplayName(display_name, username) ?? 'your instructor';
      Alert.alert('Linked!', `You are now linked to ${iname}.`);
      setEnteredCode('');
      setShowCodeModal(false);
      onRefresh();
    } catch {
      Alert.alert('Error', 'Could not link. Please try again.');
    } finally {
      setLinking(false);
    }
  }

  async function handleRemove(relId: string, instructorName: string) {
    Alert.alert(
      'Remove access',
      `${instructorName} will no longer be able to view your progress.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              await supabase.from('instructor_relationships').delete().eq('id', relId);
              onRefresh();
            })();
          },
        },
      ],
    );
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <Text style={[styles.loadingText, { color: theme.subTextColor }]}>{'Loading...'}</Text>
      </View>
    );
  }

  const pendingInvites   = instructors.filter(i => i.rel.status === 'pending');
  // Includes consent_withdrawn — that relationship still exists (sharing is
  // just off), so it belongs here, not nowhere. Re-sharing from here isn't
  // wired up yet; this only stops the relationship from disappearing.
  const acceptedEntries  = instructors.filter(i => i.rel.status === 'accepted' || i.rel.status === 'consent_withdrawn');

  return (
    <ScrollView
      style={[styles.screen, { backgroundColor: theme.backgroundColor }]}
      contentContainerStyle={styles.listContent}
      showsVerticalScrollIndicator={false}
    >
      {pendingInvites.length > 0 && (
        <>
          <Text style={[styles.dashTitle, { color: theme.textColor }]}>{'Instructor Requests'}</Text>
          <Text style={[styles.learnerModeSub, { color: theme.subTextColor }]}>
            {'These instructors want to view your progress. They can only see it once you accept.'}
          </Text>
          {pendingInvites.map(entry => (
            <View key={entry.rel.id} style={[styles.instructorCard, { backgroundColor: theme.cardColor }]}>
              <View style={[styles.avatarCircle, { backgroundColor: Colors.indigo }]}>
                <Text style={styles.avatarText}>
                  {getInitials(entry.instructorName ?? 'IN')}
                </Text>
              </View>
              <View style={styles.learnerMeta}>
                <Text style={[styles.learnerName, { color: theme.textColor }]}>
                  {entry.instructorName ?? 'An instructor'}
                </Text>
                <Text style={[styles.learnerSub, { color: theme.subTextColor }]}>
                  {'Requested '}{formatDate(entry.rel.created_at)}
                </Text>
              </View>
              <TouchableOpacity
                style={styles.removeBtn}
                onPress={() => void handleDeclineInvite(entry.rel.id)}
                activeOpacity={0.75}
                disabled={responding === entry.rel.id}
              >
                <Text style={styles.removeBtnText}>{'Decline'}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.acceptBtn}
                onPress={() => void handleAcceptInvite(entry.rel.id)}
                activeOpacity={0.75}
                disabled={responding === entry.rel.id}
              >
                <Text style={styles.acceptBtnText}>{'Accept'}</Text>
              </TouchableOpacity>
            </View>
          ))}
        </>
      )}

      {/* The screen header already says "Linked Instructors" (UX-R item 13), so
          this section only gets a heading when the requests section sits above it. */}
      {pendingInvites.length > 0 && (
        <Text style={[styles.dashTitle, { color: theme.textColor }]}>{'Currently linked'}</Text>
      )}
      <Text style={[styles.learnerModeSub, { color: theme.subTextColor }]}>
        {'These people can view your progress on ClearPass.'}
      </Text>

      {acceptedEntries.length === 0 ? (
        <View style={[styles.instructorEmpty, { backgroundColor: theme.cardColor }]}>
          <Pip size={64} mood="curious" />
          <Text style={[styles.instructorEmptyTitle, { color: theme.textColor }]}>
            {'No one is monitoring you yet'}
          </Text>
          <Text style={[styles.instructorEmptySub, { color: theme.subTextColor }]}>
            {'Enter an instructor code to allow a parent or instructor to follow your progress.'}
          </Text>
        </View>
      ) : (
        acceptedEntries.map(entry => (
          <View key={entry.rel.id} style={[styles.instructorCard, { backgroundColor: theme.cardColor }]}>
            <View style={[styles.avatarCircle, { backgroundColor: Colors.indigo }]}>
              <Text style={styles.avatarText}>
                {getInitials(entry.instructorName ?? 'IN')}
              </Text>
            </View>
            <View style={styles.learnerMeta}>
              <Text style={[styles.learnerName, { color: theme.textColor }]}>
                {entry.instructorName ?? 'Instructor'}
              </Text>
              <Text style={[styles.learnerSub, { color: theme.subTextColor }]}>
                {entry.rel.status === 'consent_withdrawn'
                  ? '🔒 Progress sharing off'
                  : ('Linked ' + formatDate(entry.rel.created_at))}
              </Text>
            </View>
            <TouchableOpacity
              style={styles.removeBtn}
              onPress={() => void handleRemove(entry.rel.id, entry.instructorName ?? 'Instructor')}
              activeOpacity={0.75}
            >
              <Text style={styles.removeBtnText}>{'Remove'}</Text>
            </TouchableOpacity>
          </View>
        ))
      )}

      <TouchableOpacity
        style={styles.enterCodeBtn}
        onPress={() => setShowCodeModal(true)}
        activeOpacity={0.85}
      >
        <Text style={styles.enterCodeBtnText}>{'Enter Instructor Code'}</Text>
      </TouchableOpacity>

      {/* Enter code modal */}
      <Modal visible={showCodeModal} transparent animationType="fade" onRequestClose={() => setShowCodeModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { backgroundColor: theme.cardColor }]}>
            <Text style={[styles.modalTitle, { color: theme.textColor }]}>{'Enter Instructor Code'}</Text>
            <Text style={[styles.codeLabel, { color: theme.subTextColor }]}>
              {'Ask your instructor or parent for their 6-character code.'}
            </Text>
            <TextInput
              style={[styles.codeInput, { color: theme.textColor }]}
              value={enteredCode}
              onChangeText={v => setEnteredCode(v.toUpperCase().replace(/\s/g, '').slice(0, 6))}
              placeholder="ABC123"
              placeholderTextColor="#9CA3AF"
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={6}
            />
            <TouchableOpacity
              style={[styles.addEmailBtn, (enteredCode.length < 6 || linking) && styles.btnDisabled]}
              onPress={() => void handleEnterCode()}
              activeOpacity={0.85}
              disabled={enteredCode.length < 6 || linking}
            >
              <Text style={styles.addEmailBtnText}>{linking ? 'Linking...' : 'Link Account'}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.modalCancelBtn}
              onPress={() => { setEnteredCode(''); setShowCodeModal(false); }}
              activeOpacity={0.85}
            >
              <Text style={styles.modalCancelText}>{'Cancel'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

// ─── Styles (copied from app/instructor.tsx — both files share the same
// header/card/modal visual language; trimming to only the keys this file
// uses is a safe follow-up cleanup, not required for correctness) ─────────

const styles = StyleSheet.create({
  screen: { flex: 1 },
  loadingContainer: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  loadingText: { fontSize: 14 },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 56,
    paddingBottom: 14,
    paddingHorizontal: 16,
    borderBottomWidth: 0.5,
  },
  headerBack: { width: 32 },
  headerBackArrow: { fontSize: 22 },
  headerTitle: { flex: 1, fontSize: 18, fontWeight: '800', textAlign: 'center' },
  headerSpacer: { width: 32 },

  listContent: { padding: 16, gap: 12, paddingBottom: 48 },
  dashTitle: { fontSize: 18, fontWeight: '800', marginTop: 8 },
  learnerModeSub: { fontSize: 13, marginBottom: 4 },

  instructorCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    padding: 14,
    gap: 12,
  },
  avatarCircle: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#FFFFFF', fontWeight: '800', fontSize: 14 },
  learnerMeta: { flex: 1 },
  learnerName: { fontSize: 15, fontWeight: '700' },
  learnerSub: { fontSize: 12, marginTop: 2 },

  removeBtn: { paddingHorizontal: 10, paddingVertical: 8 },
  removeBtnText: { color: '#EF4444', fontSize: 13, fontWeight: '700' },
  acceptBtn: { borderRadius: 8, backgroundColor: Colors.indigo, paddingHorizontal: 10, paddingVertical: 5 },
  acceptBtnText: { fontSize: 12, fontWeight: '700', color: '#FFFFFF' },

  instructorEmpty: { alignItems: 'center', borderRadius: 16, padding: 24, gap: 8 },
  instructorEmptyTitle: { fontSize: 16, fontWeight: '800' },
  instructorEmptySub: { fontSize: 13, textAlign: 'center' },

  enterCodeBtn: {
    backgroundColor: Colors.indigo,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 8,
  },
  enterCodeBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  modalCard: { width: '100%', borderRadius: 16, padding: 20, gap: 12 },
  modalTitle: { fontSize: 17, fontWeight: '800' },
  codeLabel: { fontSize: 13 },
  codeInput: {
    borderWidth: 1,
    borderColor: '#E5E7EB',
    borderRadius: 12,
    padding: 14,
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: 4,
    textAlign: 'center',
  },
  addEmailBtn: { backgroundColor: Colors.indigo, borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  addEmailBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  btnDisabled: { opacity: 0.5 },
  modalCancelBtn: { alignItems: 'center', paddingVertical: 10 },
  modalCancelText: { fontSize: 14, fontWeight: '600' },
});
