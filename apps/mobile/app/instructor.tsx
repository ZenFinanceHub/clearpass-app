import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Modal,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { Alert } from '@/src/CrossPlatformAlert';
import { supabase } from '@/src/supabase';
import { logFunnelEvent } from '@/src/funnel';
import { getAccessToken } from '@/src/getAccessToken';
import { createFreshUserProgress, loadUserProgress } from '@/src/storage';
import { getProxyUrl } from '@/src/proxyUrl';
import {
  calculateReadiness,
  MockTestResult,
  TopicCategory,
  UserProgress,
} from '@clearpass/core';
import { TOPIC_SHORT_LABELS, topicMasteryRows } from '@/src/topicLabels';
import { learnerReadiness } from '@/src/readinessData';
import { AWAITING_SYNC_TEXT, readinessAvailability } from '@/src/readinessAvailability';
import { readinessCopy, pick } from '@/src/readinessCopy';
import { uiV2 } from '@/src/uiFlags';
import { useTheme } from '@/src/theme';
import { Colors } from '@/src/constants/theme';
import { INSTRUCTOR_PAYOUT_WORST_CASE_MINOR, formatMinor } from '../server/lib/earnings';
import { Pip } from '@/src/components/Pip';
import { generateInstructorCode, generateReferralCode } from '@/src/accountCodes';

// ─── Types ────────────────────────────────────────────────────────────────────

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

type LearnerEntry = {
  rel: Relationship;
  progress: UserProgress | null;
  username: string | null;
  lastNoteDate: string | null;
};

type LessonNote = {
  id: string;
  instructor_id: string;
  learner_id: string;
  note: string;
  created_at: string;
  lesson_date: string | null;
};

type EarningEntry = {
  id: string;
  learner_id: string;
  amount: number;
  status: string;
  created_at: string;
};

type ConnectStatus = 'not_started' | 'pending' | 'onboarded' | 'restricted';

type ConnectAccountRow = {
  stripe_account_id: string | null;
  status: ConnectStatus;
  payouts_enabled: boolean;
};

type PayoutEntry = {
  id: string;
  amount: number;
  status: 'processing' | 'paid' | 'failed';
  failure_reason: string | null;
  created_at: string;
};

// Matches GET/POST /api/instructor/verification's response shape (proxy.js)
// — mirrors instructor-web's VerificationCard.tsx.
type LicenceType = 'adi' | 'pdi';
type VerificationStatus = 'loading' | 'none' | 'pending' | 'verified' | 'rejected';
type VerificationData = {
  status: VerificationStatus;
  licenceType: LicenceType | null;
  submittedAt: string | null;
  reviewNote: string | null;
};

// Matches GET /api/instructor/payout-proof's response shape.
type PayoutProofStatus = 'loading' | 'none' | 'pending_review' | 'approved' | 'rejected';
type PayoutProofData = {
  status: PayoutProofStatus;
  reviewNote: string | null;
};

// ─── Constants ────────────────────────────────────────────────────────────────

const TOPIC_LABELS = TOPIC_SHORT_LABELS as Record<TopicCategory, string>;

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getInitials(name: string): string {
  const p = name.trim().split(/\s+/);
  if (p.length >= 2) return (p[0][0] + p[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

function probColor(pct: number): string {
  if (pct >= 70) return '#22C55E';
  if (pct >= 50) return '#F59E0B';
  return '#EF4444';
}

function barColor(pct: number): string {
  if (pct >= 80) return '#22C55E';
  if (pct >= 50) return '#F59E0B';
  return '#EF4444';
}

// Compares by percentage (r.score / (r.total ?? 50)), not raw score, so a
// 25-question Quick Mock doesn't lose to — or unfairly beat — a 50-question
// Standard Mock just because its raw score happens to be smaller or larger.
// Ties prefer the more recent result.
function bestMock(history: MockTestResult[]): MockTestResult | null {
  if (!history.length) return null;
  return history.reduce((best, r) => {
    const rPct = r.score / (r.total ?? 50);
    const bestPct = best.score / (best.total ?? 50);
    if (rPct > bestPct) return r;
    if (rPct === bestPct && new Date(r.takenAt).getTime() > new Date(best.takenAt).getTime()) return r;
    return best;
  });
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

function formatLastNote(iso: string): string {
  // Clamp to 0 so clock skew or a timestamp landing slightly in the future
  // (e.g. seeded/synced data, timezone edge cases) never shows a negative count.
  const days = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

function formatLastActive(iso: string): string {
  // Clamp to 0 so clock skew or a timestamp landing slightly in the future
  // (e.g. seeded/synced data, timezone edge cases) never shows a negative count.
  const days = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
  if (days === 0) return 'Active today';
  if (days === 1) return 'Active yesterday';
  return `Active ${days} days ago`;
}

function activityDots(progress: UserProgress): boolean[] {
  const now = new Date();
  const mockDates = new Set(progress.mockTestHistory.map(t => new Date(t.takenAt).toDateString()));
  const lastDate  = new Date(progress.lastStudied).toDateString();
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(now);
    d.setDate(d.getDate() - (6 - i));
    const ds = d.toDateString();
    return ds === lastDate || mockDates.has(ds);
  });
}

function payoutButtonLabel(pending: number, connectStatus: ConnectAccountRow | null, requesting: boolean): string {
  if (pending < 10) return 'Request Payout';
  if (requesting) return connectStatus?.status === 'onboarded' && connectStatus.payouts_enabled ? 'Sending...' : 'Opening Stripe...';
  if (!connectStatus || connectStatus.status === 'not_started') return 'Set Up Payouts';
  if (connectStatus.status === 'pending') return 'Finish Stripe Setup';
  if (connectStatus.status === 'restricted') return 'Update Stripe Details';
  return 'Request Payout';
}

const PROXY_URL = getProxyUrl();

// Payout UI (Stripe Connect onboarding, payout requests, payout history).
// Switched on 4 Nov 2026 once live Connect setup was finished: identity
// verified, Marketplace model, and a live "Connected accounts" webhook for
// account.updated feeding /api/stripe/connect-webhook. A first payout still
// needs an approved ADI certificate or trainee licence (payout-proof).
const PAYOUT_FEATURES_LIVE = true;

// ─── LearnerCard ──────────────────────────────────────────────────────────────

function LearnerCard({ data, onPress }: { data: LearnerEntry; onPress: () => void }) {
  const theme    = useTheme();
  const { rel, progress, username } = data;
  const name     = username ?? rel.learner_name ?? rel.learner_email ?? 'Learner';
  const initials = getInitials(name);
  // Progress is null for this pupil either way — a brand-new pupil who
  // hasn't studied yet, or one who turned sharing off, look identical from
  // user_progress's RLS-blocked read alone. rel.status is what tells them
  // apart, so the UI has to key off that rather than progress being absent.
  const sharingOff = rel.status === 'consent_withdrawn';
  // Same figure the pupil sees on Home and Progress (UX-R round 2, Task 2).
  const readiness = progress ? learnerReadiness(progress).value : 0;
  const awaitingSync = !!progress && readinessAvailability(progress) === 'awaiting-sync'; // D28
  const color     = awaitingSync ? theme.subTextColor : probColor(readiness);
  const streak    = progress?.studyStreakDays ?? 0;
  const totalQ    = progress?.totalQuestionsAnswered ?? 0;
  const best      = progress ? bestMock(progress.mockTestHistory) : null;
  const weakTopics = progress ? calculateReadiness(progress).weakTopics.slice(0, 2) : [];
  const lastActive = sharingOff ? 'Progress sharing is off' : (progress ? formatLastActive(progress.lastStudied) : 'No activity yet');

  return (
    <TouchableOpacity
      style={[styles.learnerCard, { backgroundColor: theme.cardColor }]}
      onPress={onPress}
      activeOpacity={0.85}
    >
      <View style={styles.learnerCardTop}>
        <View style={[styles.avatarCircle, { backgroundColor: Colors.indigo }]}>
          <Text style={styles.avatarText}>{initials}</Text>
        </View>
        <View style={styles.learnerMeta}>
          <Text style={[styles.learnerName, { color: theme.textColor }]} numberOfLines={1}>{name}</Text>
          <Text style={[styles.learnerSub,  { color: theme.subTextColor }]}>{awaitingSync && !sharingOff ? AWAITING_SYNC_TEXT : lastActive}</Text>
        </View>
        {sharingOff ? (
          <View style={[styles.probBadge, { borderColor: theme.subTextColor }]}>
            <Text style={styles.probBadgeText}>{'🔒'}</Text>
          </View>
        ) : (
          <View style={[styles.probBadge, { borderColor: color }]}>
            <Text style={[styles.probBadgeText, { color }]} testID="instructor-card-readiness" accessibilityLabel={awaitingSync ? AWAITING_SYNC_TEXT : undefined}>{awaitingSync ? '…' : `${readiness}%`}</Text>
          </View>
        )}
      </View>

      {!sharingOff && (
        <View style={styles.learnerStats}>
          <Text style={[styles.statChip, { color: theme.subTextColor }]}>{'🔥 '}{streak}{'d'}</Text>
          <Text style={[styles.statChip, { color: theme.subTextColor }]}>{'📝 '}{totalQ}{' q'}</Text>
          {best && (
            <Text style={[styles.statChip, { color: theme.subTextColor }]}>{'🏆 '}{best.score}{'/'}{best.total ?? 50}</Text>
          )}
        </View>
      )}

      {!sharingOff && weakTopics.length > 0 && (
        <View style={styles.weakRow}>
          {weakTopics.map(cat => (
            <View key={cat} style={styles.weakBadge}>
              <Text style={styles.weakBadgeText}>{TOPIC_LABELS[cat]}</Text>
            </View>
          ))}
        </View>
      )}

      <View style={styles.learnerCardFooter}>
        <Text style={styles.learnerCardChevron}>{'View details  >'}</Text>
        {data.lastNoteDate && (
          <Text style={[styles.lastNoteText, { color: theme.subTextColor }]}>
            {'Last note: '}{formatLastNote(data.lastNoteDate)}
          </Text>
        )}
      </View>
    </TouchableOpacity>
  );
}

// ─── LearnerDetailView ────────────────────────────────────────────────────────

function LearnerDetailView({
  data,
  onBack,
}: {
  data: LearnerEntry;
  onBack: () => void;
}) {
  const theme    = useTheme();
  const { rel, progress, username } = data;
  const name     = username ?? rel.learner_name ?? rel.learner_email ?? 'Learner';
  const initials = getInitials(name);
  // See the matching comment in LearnerCard — progress reads null either
  // way (brand-new pupil vs. sharing turned off), so every section below
  // that depends on it is keyed off rel.status instead.
  const sharingOff = rel.status === 'consent_withdrawn';
  // Same figure the pupil sees on Home and Progress (UX-R round 2, Task 2).
  const readiness = progress ? learnerReadiness(progress).value : 0;
  const awaitingSync = !!progress && readinessAvailability(progress) === 'awaiting-sync'; // D28
  const color     = awaitingSync ? theme.subTextColor : probColor(readiness);
  const streak    = progress?.studyStreakDays ?? 0;
  const totalQ    = progress?.totalQuestionsAnswered ?? 0;
  const mocks     = progress?.mockTestHistory ?? [];
  const best      = bestMock(mocks);
  const dots      = progress ? activityDots(progress) : Array(7).fill(false);
  const recentMocks = [...mocks].sort((a, b) => new Date(b.takenAt).getTime() - new Date(a.takenAt).getTime()).slice(0, 8);
  const today     = new Date();

  return (
    <ScrollView
      style={[styles.screen, { backgroundColor: theme.backgroundColor }]}
      contentContainerStyle={styles.detailContent}
      showsVerticalScrollIndicator={false}
    >
      {/* Back row */}
      <TouchableOpacity style={styles.backRow} onPress={onBack} activeOpacity={0.7}>
        <Text style={[styles.backArrow, { color: theme.textColor }]}>{'←'}</Text>
        <Text style={[styles.backLabel, { color: theme.subTextColor }]}>{'Your Learners'}</Text>
      </TouchableOpacity>

      {/* Learner header */}
      <View style={styles.detailHeader}>
        <View style={[styles.avatarCircleLg, { backgroundColor: Colors.indigo }]}>
          <Text style={styles.avatarTextLg}>{initials}</Text>
        </View>
        <Text style={[styles.detailName, { color: theme.textColor }]}>{name}</Text>
        <Text style={[styles.detailSub, { color: theme.subTextColor }]}>
          {sharingOff ? 'Progress sharing is off' : (progress ? formatLastActive(progress.lastStudied) : 'No activity recorded')}
        </Text>
      </View>

      {sharingOff ? (
        <View style={[styles.section, { backgroundColor: theme.cardColor }]}>
          <Text style={{ fontSize: 14, color: theme.subTextColor, lineHeight: 20 }}>
            {'🔒 '}{name}{' has turned off progress sharing. You can still see their lesson notes below, but not their scores or activity.'}
          </Text>
        </View>
      ) : (
        <>
          {/* Pass probability */}
          <View style={[styles.probCard, { backgroundColor: theme.cardColor }]}>
            <Text style={styles.probCardLabel}>{pick(readinessCopy.progress.cardTitle, uiV2)}</Text>
            <View style={[styles.probCircle, { borderColor: color }]}>
              {awaitingSync ? (
                <Text style={[styles.probCircleSub, { color: theme.subTextColor, textAlign: 'center', paddingHorizontal: 8 }]} testID="pupil-detail-readiness">{AWAITING_SYNC_TEXT}</Text>
              ) : (
                <>
                  <Text style={[styles.probCircleValue, { color }]} testID="pupil-detail-readiness">{readiness}{'%'}</Text>
                  <Text style={[styles.probCircleSub, { color: theme.subTextColor }]}>
                    {readiness >= 80 ? 'Test Ready' : readiness >= 50 ? 'Getting There' : 'Needs Work'}
                  </Text>
                </>
              )}
            </View>
          </View>

          {/* Stats grid */}
          <View style={styles.statsGrid}>
            {[
              { emoji: '📝', value: String(totalQ), label: 'Questions' },
              { emoji: '📋', value: String(mocks.length), label: 'Mocks Taken' },
              { emoji: '🏆', value: best ? `${best.score}/${best.total ?? 50}` : '—', label: 'Best Score' },
              { emoji: '🔥', value: String(streak), label: 'Day Streak' },
            ].map(s => (
              <View key={s.label} style={[styles.statCard, { backgroundColor: theme.cardColor }]}>
                <Text style={styles.statCardEmoji}>{s.emoji}</Text>
                <Text style={[styles.statCardValue, { color: theme.textColor }]}>{s.value}</Text>
                <Text style={[styles.statCardLabel, { color: theme.subTextColor }]}>{s.label}</Text>
              </View>
            ))}
          </View>

          {/* Activity dots */}
          <View style={[styles.section, { backgroundColor: theme.cardColor }]}>
            <Text style={styles.sectionTitle}>{'LAST 7 DAYS'}</Text>
            <View style={styles.dotsRow}>
              {dots.map((active, i) => {
                const d = new Date(today);
                d.setDate(d.getDate() - (6 - i));
                return (
                  <View key={i} style={styles.dotCol}>
                    <View style={[styles.dot, active ? styles.dotActive : styles.dotInactive]} />
                    <Text style={[styles.dotLabel, { color: theme.subTextColor }]}>
                      {['S','M','T','W','T','F','S'][d.getDay()]}
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>

          {/* Topic breakdown */}
          <View style={[styles.section, { backgroundColor: theme.cardColor }]}>
            <Text style={styles.sectionTitle}>{'TOPIC MASTERY'}</Text>
            {topicMasteryRows(progress?.topicScores, TOPIC_SHORT_LABELS).map(({ key: cat, label, pct }) => {
              const color = barColor(pct);
              return (
                <View key={cat} style={styles.topicRow} testID={`pupil-topic-${cat}`}>
                  <View style={styles.topicLabelRow}>
                    <Text style={[styles.topicName, { color: theme.textColor }]}>{label}</Text>
                    <Text style={[styles.topicPct, { color }]}>{pct}{'%'}</Text>
                  </View>
                  <View style={styles.barTrack}>
                    <View style={[styles.barFill, { width: `${pct}%` as any, backgroundColor: color }]} />
                  </View>
                </View>
              );
            })}
          </View>

          {/* Mock test history */}
          {recentMocks.length > 0 && (
            <View style={[styles.section, { backgroundColor: theme.cardColor }]}>
              <Text style={styles.sectionTitle}>{'MOCK TEST HISTORY'}</Text>
              {recentMocks.map(r => (
                <View key={r.id} style={styles.mockRow}>
                  <View style={styles.mockRowLeft}>
                    <Text style={[styles.mockDate, { color: theme.textColor }]}>{formatDate(r.takenAt)}</Text>
                    <Text style={[styles.mockScore, { color: theme.subTextColor }]}>{r.score}{' / '}{r.total ?? 50}</Text>
                    {r.pauseCount !== undefined && r.pauseCount > 0 && (
                      <Text style={[styles.mockScore, { color: theme.subTextColor }]}>{'Paused '}{r.pauseCount}{'×'}</Text>
                    )}
                  </View>
                  <View style={[styles.mockBadge, { backgroundColor: r.passed ? '#F0FDF4' : '#FEF2F2', borderColor: r.passed ? '#22C55E' : '#EF4444' }]}>
                    <Text style={[styles.mockBadgeText, { color: r.passed ? '#22C55E' : '#EF4444' }]}>
                      {r.passed ? 'PASS' : 'FAIL'}
                    </Text>
                  </View>
                </View>
              ))}
            </View>
          )}
        </>
      )}

      {/* Actions */}
      <Text style={{ fontSize: 12, color: '#9CA3AF', textAlign: 'center', marginTop: 4 }}>
        {'Coming in full release'}
      </Text>

      {/* Lesson Notes */}
      {rel.learner_id && (
        <LessonNotesSection learnerId={rel.learner_id} />
      )}
    </ScrollView>
  );
}

// ─── AddNoteModal ─────────────────────────────────────────────────────────────

function AddNoteModal({
  visible,
  instructorId,
  learnerId,
  onClose,
  onSaved,
}: {
  visible: boolean;
  instructorId: string;
  learnerId: string;
  onClose: () => void;
  onSaved: (note: LessonNote) => void;
}) {
  const theme = useTheme();
  const today = new Date().toISOString().split('T')[0];
  const [lessonDate, setLessonDate] = useState(today);
  const [noteText, setNoteText] = useState('');
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    if (!noteText.trim() || saving) return;
    setSaving(true);
    try {
      const { data, error } = await supabase
        .from('instructor_lesson_notes')
        .insert({
          instructor_id: instructorId,
          learner_id: learnerId,
          note: noteText.trim(),
          lesson_date: lessonDate || null,
        })
        .select()
        .single();
      if (error) throw error;
      onSaved(data as LessonNote);
      setNoteText('');
      setLessonDate(today);
      onClose();
    } catch {
      Alert.alert('Error', 'Could not save note. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalOverlay}>
        <View style={[styles.modalCard, { backgroundColor: theme.cardColor }]}>
          <Text style={[styles.modalTitle, { color: theme.textColor }]}>{'Add Lesson Note'}</Text>

          <Text style={[styles.codeLabel, { color: theme.subTextColor }]}>{'Lesson Date (YYYY-MM-DD)'}</Text>
          <TextInput
            style={[styles.emailInput, { color: theme.textColor, borderColor: '#E5E7EB' }]}
            value={lessonDate}
            onChangeText={setLessonDate}
            placeholder="2026-06-04"
            placeholderTextColor="#9CA3AF"
            autoCapitalize="none"
            autoCorrect={false}
            editable={!saving}
          />

          <Text style={[styles.codeLabel, { color: theme.subTextColor }]}>{'Notes'}</Text>
          <TextInput
            style={[styles.noteTextArea, { color: theme.textColor, borderColor: noteText.trim().length > 0 ? Colors.indigo : '#E5E7EB' }]}
            value={noteText}
            onChangeText={setNoteText}
            placeholder="Add your lesson notes here..."
            placeholderTextColor="#9CA3AF"
            multiline
            numberOfLines={5}
            textAlignVertical="top"
            editable={!saving}
            maxLength={2000}
          />

          <TouchableOpacity
            style={[styles.addEmailBtn, (noteText.trim().length === 0 || saving) && styles.btnDisabled]}
            onPress={() => void handleSave()}
            activeOpacity={0.85}
            disabled={noteText.trim().length === 0 || saving}
          >
            <Text style={styles.addEmailBtnText}>{saving ? 'Saving...' : 'Save Note'}</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.modalCancelBtn} onPress={onClose} activeOpacity={0.85} disabled={saving}>
            <Text style={styles.modalCancelText}>{'Cancel'}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

// ─── LessonNotesSection ───────────────────────────────────────────────────────

function LessonNotesSection({ learnerId }: { learnerId: string }) {
  const theme = useTheme();
  const [notes, setNotes] = useState<LessonNote[]>([]);
  const [loadingNotes, setLoadingNotes] = useState(true);
  const [showAddNote, setShowAddNote] = useState(false);
  const [instructorId, setInstructorId] = useState<string | null>(null);

  useEffect(() => {
    void loadNotes();
  }, []);

  async function loadNotes() {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setLoadingNotes(false); return; }
      setInstructorId(user.id);
      const { data } = await supabase
        .from('instructor_lesson_notes')
        .select('*')
        .eq('instructor_id', user.id)
        .eq('learner_id', learnerId)
        .order('created_at', { ascending: false });
      setNotes((data as LessonNote[] | null) ?? []);
    } catch {
      setNotes([]);
    } finally {
      setLoadingNotes(false);
    }
  }

  return (
    <View style={[styles.section, { backgroundColor: theme.cardColor }]}>
      <View style={styles.notesSectionHeader}>
        <Text style={styles.sectionTitle}>{'LESSON NOTES'}</Text>
        <TouchableOpacity style={styles.addNoteBtn} onPress={() => setShowAddNote(true)} activeOpacity={0.85}>
          <Text style={styles.addNoteBtnText}>{'+ Add Note'}</Text>
        </TouchableOpacity>
      </View>

      {loadingNotes ? (
        <Text style={[styles.notesEmptyText, { color: theme.subTextColor }]}>{'Loading...'}</Text>
      ) : notes.length === 0 ? (
        <Text style={[styles.notesEmptyText, { color: theme.subTextColor }]}>
          {'No notes yet. Tap + Add Note to record your first lesson note.'}
        </Text>
      ) : (
        notes.map((note, i) => (
          <View
            key={note.id}
            style={[styles.noteRow, i < notes.length - 1 && { borderBottomWidth: 0.5, borderBottomColor: theme.borderColor }]}
          >
            <Text style={[styles.noteDate, { color: theme.subTextColor }]}>
              {note.lesson_date ? formatDate(note.lesson_date + 'T00:00:00') : formatDate(note.created_at)}
            </Text>
            <Text style={[styles.noteBody, { color: theme.textColor }]}>{note.note}</Text>
          </View>
        ))
      )}

      {instructorId !== null && (
        <AddNoteModal
          visible={showAddNote}
          instructorId={instructorId}
          learnerId={learnerId}
          onClose={() => setShowAddNote(false)}
          onSaved={(note) => {
            setNotes(prev => [note, ...prev]);
            setShowAddNote(false);
          }}
        />
      )}
    </View>
  );
}

// ─── AddLearnerModal ──────────────────────────────────────────────────────────

function AddLearnerModal({
  visible,
  instructorCode,
  onClose,
  onAdded,
}: {
  visible: boolean;
  instructorCode: string | null;
  onClose: () => void;
  onAdded: () => void;
}) {
  const theme   = useTheme();
  const [tab, setTab]       = useState<'code' | 'email'>('code');
  const [email, setEmail]   = useState('');
  const [saving, setSaving] = useState(false);

  async function handleAddByEmail() {
    const trimmed = email.trim().toLowerCase();
    if (!trimmed || saving) return;
    setSaving(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { error: inviteError } = await supabase.from('instructor_relationships').insert({
        instructor_id: user.id,
        learner_email: trimmed,
        status: 'pending',
        invite_code: instructorCode,
      });
      if (!inviteError) logFunnelEvent('instructor_invite_sent', { method: 'email' });
      Alert.alert(
        'Invite created',
        `Ask ${trimmed} to open ClearPass, go to Settings → Linked Instructors, and enter your code: ${instructorCode ?? ''}`,
      );
      setEmail('');
      onAdded();
      onClose();
    } catch {
      Alert.alert('Error', 'Could not create invite. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalOverlay}>
        <View style={[styles.modalCard, { backgroundColor: theme.cardColor }]}>
          <Text style={[styles.modalTitle, { color: theme.textColor }]}>{'Add Learner'}</Text>

          {/* Tab toggle */}
          <View style={styles.modalTabRow}>
            <TouchableOpacity
              style={[styles.modalTab, tab === 'code' && styles.modalTabActive]}
              onPress={() => setTab('code')}
              activeOpacity={0.8}
            >
              <Text style={[styles.modalTabText, tab === 'code' && styles.modalTabTextActive]}>{'Your Code'}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.modalTab, tab === 'email' && styles.modalTabActive]}
              onPress={() => setTab('email')}
              activeOpacity={0.8}
            >
              <Text style={[styles.modalTabText, tab === 'email' && styles.modalTabTextActive]}>{'By Email'}</Text>
            </TouchableOpacity>
          </View>

          {tab === 'code' ? (
            <View style={styles.codeDisplay}>
              <Text style={[styles.codeLabel, { color: theme.subTextColor }]}>
                {'Share this code with your learner'}
              </Text>
              <View style={styles.codeBox}>
                <Text style={styles.codeText}>{instructorCode ?? '——————'}</Text>
              </View>
              <Text style={[styles.codeHint, { color: theme.subTextColor }]}>
                {'They enter it in Settings → Linked Instructors → Enter Code'}
              </Text>
            </View>
          ) : (
            <View style={styles.emailEntry}>
              <Text style={[styles.emailLabel, { color: theme.subTextColor }]}>
                {"Enter the learner's email address"}
              </Text>
              <TextInput
                style={[styles.emailInput, { color: theme.textColor, borderColor: email.includes('@') ? Colors.indigo : '#E5E7EB' }]}
                value={email}
                onChangeText={setEmail}
                placeholder="learner@example.com"
                placeholderTextColor="#9CA3AF"
                autoCapitalize="none"
                keyboardType="email-address"
                autoCorrect={false}
                editable={!saving}
              />
              <TouchableOpacity
                style={[styles.addEmailBtn, (!email.includes('@') || saving) && styles.btnDisabled]}
                onPress={() => void handleAddByEmail()}
                activeOpacity={0.85}
                disabled={!email.includes('@') || saving}
              >
                <Text style={styles.addEmailBtnText}>{saving ? 'Saving...' : 'Send Invite'}</Text>
              </TouchableOpacity>
            </View>
          )}

          <TouchableOpacity style={styles.modalCancelBtn} onPress={onClose} activeOpacity={0.85}>
            <Text style={styles.modalCancelText}>{'Close'}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

// ─── ReferralSection ─────────────────────────────────────────────────────────

function ReferralSection({
  referralCode,
  onCopy,
  onShare,
}: {
  referralCode: string;
  onCopy: () => void;
  onShare: () => void;
}) {
  const theme = useTheme();
  const link = `getclearpass.co.uk/start?ref=${referralCode}`;
  return (
    <View style={[styles.refSection, { backgroundColor: theme.cardColor }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 4 }}>
        <Pip size={40} mood="teaching" />
        <View style={{ flex: 1 }}>
          <Text style={[styles.refSectionTitle, { color: theme.textColor }]}>{'Share Your Referral Link'}</Text>
          <Text style={[styles.refSectionSub, { color: theme.subTextColor }]}>
            {`Earn ${formatMinor(INSTRUCTOR_PAYOUT_WORST_CASE_MINOR)} for every pupil who upgrades using your referral`}
          </Text>
        </View>
      </View>
      <View style={styles.refLinkBox}>
        <Text style={styles.refLinkText}>{link}</Text>
      </View>
      <View style={styles.refBtnRow}>
        <TouchableOpacity style={styles.refCopyBtn} onPress={onCopy} activeOpacity={0.85}>
          <Text style={styles.refCopyBtnText}>{'Copy Link'}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.refShareBtn} onPress={onShare} activeOpacity={0.85}>
          <Text style={styles.refShareBtnText}>{'Share'}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

// ─── VerificationCard ─────────────────────────────────────────────────────────
// Mirrors apps/instructor-web/components/VerificationCard.tsx — same copy,
// same endpoint, same declaration-gated submit. Manual verification:
// evidence is a self-declared ADI or trainee (PDI) licence number; a fresh,
// non-duplicate submission auto-verifies instantly (Pro grants right away
// server-side), a duplicate number or a resubmission after rejection needs
// a human. Always rendered (not gated behind PAYOUT_FEATURES_LIVE) — Pro
// itself doesn't depend on Stripe Connect being ready, only payouts do.

function licenceTypeLabel(licenceType: LicenceType | null): string {
  return licenceType === 'pdi' ? 'trainee (PDI)' : 'ADI';
}

function VerificationCard({ data, onRefresh }: { data: VerificationData; onRefresh: () => void }) {
  const theme = useTheme();
  const [editing, setEditing]           = useState(false);
  const [licenceType, setLicenceType]   = useState<LicenceType>('adi');
  const [licenceNumber, setLicenceNumber] = useState('');
  const [declaration, setDeclaration]   = useState(false);
  const [submitting, setSubmitting]     = useState(false);
  const [error, setError]               = useState('');

  useEffect(() => {
    if (data.licenceType) setLicenceType(data.licenceType);
  }, [data.licenceType]);

  async function handleSubmit() {
    setError('');
    setSubmitting(true);
    try {
      const token = await getAccessToken();
      if (!token) {
        setError('Please sign in again.');
        return;
      }
      const res = await fetch(`${PROXY_URL}/api/instructor/verification`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ licenceType, licenceNumber, declaration }),
      });
      const body = await res.json();
      if (!res.ok) {
        const messages: Record<string, string> = {
          declaration_required: 'Please confirm the declaration below before submitting.',
          invalid_licence_number_characters: 'Licence numbers can only contain letters, digits, spaces and hyphens.',
          licence_number_required: 'Please enter your licence number.',
          licence_number_too_short: 'That licence number looks too short — please check and try again.',
          licence_number_too_long: 'That licence number looks too long — please check and try again.',
        };
        setError(messages[body.error] ?? 'Could not submit. Please try again.');
        return;
      }

      setEditing(false);
      setLicenceNumber('');
      setDeclaration(false);

      // Server already granted Pro synchronously when this auto-verifies
      // (grantInstructorProForUser runs inside the same request) — pull the
      // fresh value into the local cache so it shows immediately, same
      // pattern payment-success.tsx uses after a Stripe purchase, just
      // without that screen's polling loop since there's no webhook delay
      // to wait out here.
      if (body.status === 'verified') {
        void loadUserProgress();
      }
      onRefresh();
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  }

  if (data.status === 'loading') return null;

  if (data.status === 'verified') {
    return (
      <View style={styles.verifiedBadgeRow}>
        <Text style={styles.verifiedBadgeText}>{"You're verified, free Pro is on ✓"}</Text>
      </View>
    );
  }

  const showForm = data.status === 'none' || editing;

  return (
    <View style={[styles.earningsSection, { backgroundColor: theme.cardColor }]}>
      {data.status === 'pending' && !editing && (
        <>
          <Text style={[styles.earningsSectionTitle, { color: theme.textColor }]}>
            {'We need to check a couple of details'}
          </Text>
          <Text style={[styles.payoutMinText, { color: theme.subTextColor }]}>{"We'll be in touch."}</Text>
          <Text style={[styles.payoutMinText, { color: theme.subTextColor }]}>
            {`Submitted: ${licenceTypeLabel(data.licenceType)} licence${data.submittedAt ? ` on ${formatDate(data.submittedAt)}` : ''}`}
          </Text>
          <TouchableOpacity onPress={() => setEditing(true)} activeOpacity={0.7}>
            <Text style={styles.correctItText}>{'Correct it'}</Text>
          </TouchableOpacity>
        </>
      )}

      {data.status === 'rejected' && !editing && (
        <>
          <Text style={[styles.earningsSectionTitle, { color: theme.textColor }]}>
            {"We couldn't verify that number"}
          </Text>
          {data.reviewNote && (
            <Text style={[styles.payoutMinText, { color: theme.subTextColor }]}>{data.reviewNote}</Text>
          )}
          <TouchableOpacity style={styles.payoutBtn} onPress={() => setEditing(true)} activeOpacity={0.85}>
            <Text style={styles.payoutBtnText}>{'Try again'}</Text>
          </TouchableOpacity>
        </>
      )}

      {showForm && (
        <>
          <Text style={[styles.earningsSectionTitle, { color: theme.textColor }]}>
            {data.status === 'none' ? 'Get free Pro: add your ADI or trainee licence number' : 'Resubmit your licence number'}
          </Text>
          <View style={styles.licenceTypeRow}>
            <TouchableOpacity
              style={[styles.licenceTypeChip, licenceType === 'adi' && styles.licenceTypeChipSelected]}
              onPress={() => setLicenceType('adi')}
              activeOpacity={0.85}
            >
              <Text style={[styles.licenceTypeChipText, licenceType === 'adi' && styles.licenceTypeChipTextSelected]}>
                {'ADI'}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.licenceTypeChip, licenceType === 'pdi' && styles.licenceTypeChipSelected]}
              onPress={() => setLicenceType('pdi')}
              activeOpacity={0.85}
            >
              <Text style={[styles.licenceTypeChipText, licenceType === 'pdi' && styles.licenceTypeChipTextSelected]}>
                {'Trainee (PDI)'}
              </Text>
            </TouchableOpacity>
          </View>
          <TextInput
            style={[styles.licenceNumberInput, { color: theme.textColor, borderColor: '#E5E7EB' }]}
            placeholder="Licence number"
            placeholderTextColor={theme.subTextColor}
            value={licenceNumber}
            onChangeText={(t) => { setLicenceNumber(t); setError(''); }}
            autoCapitalize="characters"
            autoCorrect={false}
          />
          <TouchableOpacity
            style={styles.declarationRow}
            onPress={() => setDeclaration(d => !d)}
            activeOpacity={0.7}
          >
            <View style={[styles.checkbox, declaration && styles.checkboxChecked]}>
              {declaration && <Text style={styles.checkboxTick}>{'✓'}</Text>}
            </View>
            <Text style={[styles.declarationText, { color: theme.subTextColor }]}>
              {"I confirm I'm a DVSA-registered ADI or trainee instructor (PDI). We may remove free Pro if we can't confirm this."}
            </Text>
          </TouchableOpacity>
          {error.length > 0 && <Text style={styles.verificationErrorText}>{error}</Text>}
          <TouchableOpacity
            style={[styles.payoutBtn, (submitting || !declaration || !licenceNumber) && styles.btnDisabled]}
            onPress={() => void handleSubmit()}
            activeOpacity={0.85}
            disabled={submitting || !declaration || !licenceNumber}
          >
            {submitting
              ? <ActivityIndicator color="#FFFFFF" size="small" />
              : <Text style={styles.payoutBtnText}>{'Submit'}</Text>}
          </TouchableOpacity>
          {editing && (
            <TouchableOpacity onPress={() => setEditing(false)} activeOpacity={0.7}>
              <Text style={styles.correctItText}>{'Cancel'}</Text>
            </TouchableOpacity>
          )}
        </>
      )}
    </View>
  );
}

// ─── PayoutProofCard ──────────────────────────────────────────────────────────
// Required before an instructor's first payout — see POST/GET
// /api/instructor/payout-proof. The 1.1.2 native binaries this OTA runs on
// have neither expo-image-picker nor expo-document-picker linked (checked
// against package.json at the 1.1.2 EAS build commits: not present), and an
// OTA update can only ship new JS, never a new native module — so this
// deliberately never tries an in-app upload. Upload only happens on the web
// dashboard, where instructor-web's own PayoutProofCard handles it; this is
// read/status-only plus a link out.

function PayoutProofCard({ data }: { data: PayoutProofData }) {
  const theme = useTheme();

  if (data.status === 'loading') return null;

  if (data.status === 'approved') {
    return (
      <View style={styles.verifiedBadgeRow}>
        <Text style={styles.verifiedBadgeText}>{'Payouts unlocked ✓'}</Text>
      </View>
    );
  }

  if (data.status === 'pending_review') {
    return (
      <View style={[styles.earningsSection, { backgroundColor: theme.cardColor }]}>
        <Text style={[styles.earningsSectionTitle, { color: theme.textColor }]}>
          {"Thanks, we're checking your document"}
        </Text>
        <Text style={[styles.payoutMinText, { color: theme.subTextColor }]}>
          {"We'll let you know once payouts are unlocked."}
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.earningsSection, { backgroundColor: theme.cardColor }]}>
      <Text style={[styles.earningsSectionTitle, { color: theme.textColor }]}>{'Unlock payouts'}</Text>
      <Text style={[styles.payoutMinText, { color: theme.subTextColor }]}>
        {'Upload a photo of your ADI certificate or trainee licence on your web dashboard.'}
      </Text>
      {data.status === 'rejected' && data.reviewNote && (
        <Text style={[styles.payoutMinText, { color: theme.subTextColor }]}>{data.reviewNote}</Text>
      )}
      <TouchableOpacity
        style={styles.payoutBtn}
        onPress={() => void Linking.openURL('https://instructors.getclearpass.co.uk')}
        activeOpacity={0.85}
      >
        <Text style={styles.payoutBtnText}>{'Upload on your web dashboard'}</Text>
      </TouchableOpacity>
    </View>
  );
}

// ─── EarningsSection ──────────────────────────────────────────────────────────

function EarningsSection({
  earnings,
  connectStatus,
  verified,
  proofApproved,
  onRefresh,
}: {
  earnings: EarningEntry[];
  connectStatus: ConnectAccountRow | null;
  verified: boolean;
  proofApproved: boolean;
  onRefresh: () => void;
}) {
  const theme = useTheme();
  const [requesting, setRequesting] = useState(false);

  const total   = earnings.reduce((s, e) => s + Number(e.amount), 0);
  const pending = earnings.filter(e => e.status === 'pending').reduce((s, e) => s + Number(e.amount), 0);
  const payoutsUnlocked = verified && proofApproved;

  async function handlePayout() {
    if (pending < 10) {
      Alert.alert('Not enough yet', 'Minimum payout is £10 — keep referring to unlock your payout!');
      return;
    }
    if (!payoutsUnlocked) {
      Alert.alert('Not unlocked yet', "Payouts unlock once you're verified and your certificate is approved");
      return;
    }
    setRequesting(true);
    try {
      const token = await getAccessToken();
      if (!token) {
        Alert.alert('Error', 'Please sign in again.');
        return;
      }

      const isOnboarded = connectStatus?.status === 'onboarded' && connectStatus.payouts_enabled;

      if (!isOnboarded) {
        const res = await fetch(`${PROXY_URL}/api/instructor/connect/onboarding-link`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        if (res.ok && data.url) {
          await Linking.openURL(data.url);
        } else {
          Alert.alert('Error', 'Could not start Stripe setup. Please try again.');
        }
        return;
      }

      const res = await fetch(`${PROXY_URL}/api/instructor/payout-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (res.ok) {
        Alert.alert('Payout sent!', `£${Number(data.amount).toFixed(2)} is on its way to your bank account.`);
        onRefresh();
      } else if (data.error === 'not_onboarded') {
        Alert.alert('Setup incomplete', 'Please finish setting up your Stripe account to receive payouts.');
        onRefresh();
      } else if (data.error === 'below_minimum') {
        Alert.alert('Not enough yet', 'Minimum payout is £10 — keep referring to unlock your payout!');
      } else if (data.error === 'transfer_ambiguous') {
        Alert.alert('Payout unconfirmed', data.detail || 'We could not confirm this payout. Please contact support before trying again.');
        onRefresh();
      } else if (data.error === 'not_verified' || data.error === 'proof_required') {
        // The server's own message is the accurate one here (which of the
        // two conditions is missing) — a generic fallback would be actively
        // wrong, not just vague.
        Alert.alert('Payouts locked', data.message || "Payouts unlock once you're verified and your certificate is approved");
        onRefresh();
      } else {
        Alert.alert('Payout failed', data.detail || 'Please try again in a moment.');
      }
    } catch {
      Alert.alert('Error', 'Could not process payout. Please try again.');
    } finally {
      setRequesting(false);
    }
  }

  return (
    <View style={[styles.earningsSection, { backgroundColor: theme.cardColor }]}>
      <Text style={[styles.earningsSectionTitle, { color: theme.textColor }]}>{'Your Earnings'}</Text>
      <View style={styles.earningsStatsRow}>
        <View style={styles.earningStat}>
          <Text style={[styles.earningStatVal, { color: theme.textColor }]}>{`£${total.toFixed(2)}`}</Text>
          <Text style={[styles.earningStatLabel, { color: theme.subTextColor }]}>{'Total earned'}</Text>
        </View>
        <View style={styles.earningStat}>
          <Text style={[styles.earningStatVal, { color: theme.textColor }]}>{`£${pending.toFixed(2)}`}</Text>
          <Text style={[styles.earningStatLabel, { color: theme.subTextColor }]}>{'Pending payout'}</Text>
        </View>
        <View style={styles.earningStat}>
          <Text style={[styles.earningStatVal, { color: theme.textColor }]}>{String(earnings.length)}</Text>
          <Text style={[styles.earningStatLabel, { color: theme.subTextColor }]}>{'Converted'}</Text>
        </View>
      </View>
      {earnings.length === 0 ? (
        <Text style={[styles.earningsEmptyText, { color: theme.subTextColor }]}>
          {'No conversions yet — share your referral link to start earning'}
        </Text>
      ) : (
        earnings.map((e, idx) => (
          <View key={e.id} style={styles.earningRow}>
            <View>
              <Text style={[styles.earningDate, { color: theme.textColor }]}>{formatDate(e.created_at)}</Text>
              <Text style={[styles.earningDesc, { color: theme.subTextColor }]}>{`Learner ${idx + 1} converted to Pro`}</Text>
            </View>
            <Text style={styles.earningAmount}>{`£${Number(e.amount).toFixed(2)}`}</Text>
          </View>
        ))
      )}
      <TouchableOpacity
        style={[styles.payoutBtn, requesting && styles.btnDisabled]}
        onPress={() => void handlePayout()}
        activeOpacity={0.85}
        disabled={requesting}
      >
        <Text style={styles.payoutBtnText}>{payoutButtonLabel(pending, connectStatus, requesting)}</Text>
      </TouchableOpacity>
      {pending < 10 ? (
        <Text style={[styles.payoutMinText, { color: theme.subTextColor }]}>{'Minimum payout is £10'}</Text>
      ) : !payoutsUnlocked ? (
        <Text style={[styles.payoutMinText, { color: theme.subTextColor }]}>
          {"Payouts unlock once you're verified and your certificate is approved"}
        </Text>
      ) : connectStatus?.status === 'restricted' ? (
        <Text style={[styles.payoutMinText, { color: theme.subTextColor }]}>
          {'Stripe needs more information before you can be paid — tap above to update your details.'}
        </Text>
      ) : null}
    </View>
  );
}

// ─── PayoutHistorySection ─────────────────────────────────────────────────────

function PayoutHistorySection({ payouts }: { payouts: PayoutEntry[] }) {
  const theme = useTheme();
  if (payouts.length === 0) return null;

  const statusLabel: Record<PayoutEntry['status'], string> = {
    processing: 'Processing',
    paid: 'Paid',
    failed: 'Failed',
  };
  const statusColor: Record<PayoutEntry['status'], string> = {
    processing: '#F59E0B',
    paid: '#22C55E',
    failed: '#EF4444',
  };

  return (
    <View style={[styles.earningsSection, { backgroundColor: theme.cardColor }]}>
      <Text style={[styles.earningsSectionTitle, { color: theme.textColor }]}>{'Payout History'}</Text>
      {payouts.map(p => (
        <View key={p.id} style={styles.earningRow}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.earningDate, { color: theme.textColor }]}>{formatDate(p.created_at)}</Text>
            {p.status === 'failed' && p.failure_reason && (
              <Text style={[styles.payoutFailureText, { color: theme.subTextColor }]} numberOfLines={2}>
                {p.failure_reason}
              </Text>
            )}
          </View>
          <View style={styles.payoutHistoryRight}>
            <Text style={styles.earningAmount}>{`£${Number(p.amount).toFixed(2)}`}</Text>
            <View style={[styles.payoutStatusBadge, { borderColor: statusColor[p.status] }]}>
              <Text style={[styles.payoutStatusText, { color: statusColor[p.status] }]}>{statusLabel[p.status]}</Text>
            </View>
          </View>
        </View>
      ))}
    </View>
  );
}

// ─── InstructorCodeCard ─────────────────────────────────────────────────────
// Shared between the empty-learners and with-learners views, so the code is
// visible regardless of learner count rather than only before the first one
// is added — previously duplicated per-branch state in this file, so this is
// pulled out rather than becoming a fourth copy.

function InstructorCodeCard({ code }: { code: string }) {
  const theme = useTheme();
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    await Clipboard.setStringAsync(code);
    logFunnelEvent('instructor_invite_sent', { method: 'copy_code' });
    // Inline feedback rather than Alert.alert: this screen is part of the
    // static web export, and Alert is a no-op on react-native-web — the
    // same reasoning already applied to paywall.tsx's notice text.
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <TouchableOpacity
      style={[styles.codeCardLarge, { backgroundColor: theme.cardColor }]}
      onPress={() => void handleCopy()}
      activeOpacity={0.85}
    >
      <Text style={[styles.codeCardLabel, { color: theme.subTextColor }]}>{'YOUR CODE'}</Text>
      <Text style={styles.codeCardValue}>{code}</Text>
      <Text style={[styles.codeCardHint, { color: theme.subTextColor }]}>
        {copied ? 'Copied!' : 'Tap to copy'}
      </Text>
    </TouchableOpacity>
  );
}

// ─── AccountSection ───────────────────────────────────────────────────────────
// Self-service instructor -> learner switch. The reverse (learner ->
// instructor) is deliberately NOT offered here — choose-account-type.tsx at
// signup is enough, and a switch INTO instructor is a free-Pro path that
// needs its own design pass, not a quick addition alongside this one.

function AccountSection({ acceptedLearnerCount }: { acceptedLearnerCount: number }) {
  const theme = useTheme();
  const [showConfirm, setShowConfirm] = useState(false);
  const [switching, setSwitching]     = useState(false);

  async function handleConfirmSwitch() {
    setSwitching(true);
    try {
      const token = await getAccessToken();
      if (!token) {
        Alert.alert('Error', 'Please sign in again.');
        return;
      }

      const res = await fetch(`${PROXY_URL}/api/instructor/switch-to-learner`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      });
      const data = await res.json();

      if (res.ok && data.switched) {
        setShowConfirm(false);
        router.replace('/(tabs)/home');
        return;
      }

      if (data.error === 'has_linked_learners') {
        const count = data.acceptedCount ?? acceptedLearnerCount;
        Alert.alert(
          'Unlink your learners first',
          `You still have ${count} learner${count === 1 ? '' : 's'} linked to your account. Contact support@getclearpass.co.uk to unlink them before switching to a learner account.`,
        );
      } else {
        Alert.alert('Could not switch', 'Please try again in a moment.');
      }
    } catch {
      Alert.alert('Error', 'Could not switch accounts. Please try again.');
    } finally {
      setSwitching(false);
    }
  }

  return (
    <View style={[styles.earningsSection, { backgroundColor: theme.cardColor }]}>
      <Text style={[styles.earningsSectionTitle, { color: theme.textColor }]}>{'Account'}</Text>
      <TouchableOpacity
        style={styles.switchToLearnerBtn}
        onPress={() => setShowConfirm(true)}
        activeOpacity={0.85}
      >
        <Text style={styles.switchToLearnerBtnText}>{'Switch to Learner Account'}</Text>
      </TouchableOpacity>

      <Modal visible={showConfirm} transparent animationType="fade" onRequestClose={() => setShowConfirm(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { backgroundColor: theme.cardColor }]}>
            <Text style={[styles.modalTitle, { color: theme.textColor }]}>{'Switch to a learner account?'}</Text>
            <Text style={[styles.modalBodyText, { color: theme.subTextColor }]}>
              {"You'll lose access to the instructor dashboard and your free Pro access. You'll keep your practice history, but from then on you'd need to pay for Pro like any other learner."}
            </Text>
            {acceptedLearnerCount > 0 && (
              <Text style={styles.modalWarningText}>
                {`You currently have ${acceptedLearnerCount} learner${acceptedLearnerCount === 1 ? '' : 's'} linked — you'll need to unlink them first.`}
              </Text>
            )}
            <TouchableOpacity
              style={[styles.modalConfirmDangerBtn, switching && styles.btnDisabled]}
              onPress={() => void handleConfirmSwitch()}
              activeOpacity={0.85}
              disabled={switching}
            >
              {switching
                ? <ActivityIndicator color="#FFFFFF" size="small" />
                : <Text style={styles.modalConfirmDangerBtnText}>{'Switch to Learner'}</Text>}
            </TouchableOpacity>
            <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setShowConfirm(false)} activeOpacity={0.85} disabled={switching}>
              <Text style={styles.modalCancelText}>{'Cancel'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

// ─── InstructorDashboard ──────────────────────────────────────────────────────

function InstructorDashboard({
  learners,
  instructorCode,
  referralCode,
  earnings,
  connectStatus,
  payouts,
  verification,
  payoutProof,
  loading,
  onRefresh,
}: {
  learners: LearnerEntry[];
  instructorCode: string | null;
  referralCode: string | null;
  earnings: EarningEntry[];
  connectStatus: ConnectAccountRow | null;
  payouts: PayoutEntry[];
  verification: VerificationData;
  payoutProof: PayoutProofData;
  loading: boolean;
  onRefresh: () => void;
}) {
  const theme = useTheme();
  const [selectedLearner, setSelectedLearner] = useState<LearnerEntry | null>(null);
  const [showAdd, setShowAdd]                 = useState(false);

  async function handleCopyLink() {
    if (!referralCode) return;
    await Clipboard.setStringAsync(`https://getclearpass.co.uk/start?ref=${referralCode}`);
    logFunnelEvent('referral_shared', { method: 'copy', surface: 'instructor' });
    Alert.alert('Copied!', 'Referral link copied to clipboard.');
  }

  async function handleShareLink() {
    if (!referralCode) return;
    const shared = await Share.share({
      message: `I recommend ClearPass for your theory test revision. Use my link for the UK's smartest theory test app: getclearpass.co.uk/start?ref=${referralCode}`,
    });
    if (shared.action === Share.sharedAction) logFunnelEvent('referral_shared', { method: 'share', surface: 'instructor' });
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <Text style={[styles.loadingText, { color: theme.subTextColor }]}>{'Loading...'}</Text>
      </View>
    );
  }

  if (selectedLearner) {
    return (
      <LearnerDetailView
        data={selectedLearner}
        onBack={() => setSelectedLearner(null)}
      />
    );
  }

  if (learners.length === 0) {
    return (
      <ScrollView contentContainerStyle={styles.emptyState}>
        <Pip size={72} mood="happy" />
        <Text style={[styles.emptyTitle, { color: theme.textColor }]}>{'No learners yet'}</Text>
        <Text style={[styles.emptySub, { color: theme.subTextColor }]}>
          {'Share your instructor code with a learner to get started.'}
        </Text>
        {instructorCode && <InstructorCodeCard code={instructorCode} />}
        <VerificationCard data={verification} onRefresh={onRefresh} />
        <TouchableOpacity
          style={styles.addLearnerBtn}
          onPress={() => setShowAdd(true)}
          activeOpacity={0.85}
        >
          <Text style={styles.addLearnerBtnText}>{'Add Learner by Email'}</Text>
        </TouchableOpacity>
        {PAYOUT_FEATURES_LIVE && referralCode && (
          <ReferralSection
            referralCode={referralCode}
            onCopy={() => void handleCopyLink()}
            onShare={() => void handleShareLink()}
          />
        )}
        {PAYOUT_FEATURES_LIVE && verification.status === 'verified' && (
          <PayoutProofCard data={payoutProof} />
        )}
        {PAYOUT_FEATURES_LIVE && (
          <EarningsSection
            earnings={earnings}
            connectStatus={connectStatus}
            verified={verification.status === 'verified'}
            proofApproved={payoutProof.status === 'approved'}
            onRefresh={onRefresh}
          />
        )}
        {PAYOUT_FEATURES_LIVE && <PayoutHistorySection payouts={payouts} />}
        <AccountSection acceptedLearnerCount={learners.length} />
        <AddLearnerModal
          visible={showAdd}
          instructorCode={instructorCode}
          onClose={() => setShowAdd(false)}
          onAdded={onRefresh}
        />
      </ScrollView>
    );
  }

  return (
    <ScrollView
      style={[styles.screen, { backgroundColor: theme.backgroundColor }]}
      contentContainerStyle={styles.listContent}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.dashHeader}>
        <Text style={[styles.dashTitle, { color: theme.textColor }]}>{'Your Learners'}</Text>
        <TouchableOpacity
          style={styles.addBtn}
          onPress={() => setShowAdd(true)}
          activeOpacity={0.85}
        >
          <Text style={styles.addBtnText}>{'+ Add'}</Text>
        </TouchableOpacity>
      </View>

      {instructorCode && <InstructorCodeCard code={instructorCode} />}
      <VerificationCard data={verification} onRefresh={onRefresh} />

      {learners.map(entry => (
        <LearnerCard key={entry.rel.id} data={entry} onPress={() => setSelectedLearner(entry)} />
      ))}

      {PAYOUT_FEATURES_LIVE && referralCode && (
        <ReferralSection
          referralCode={referralCode}
          onCopy={() => void handleCopyLink()}
          onShare={() => void handleShareLink()}
        />
      )}
      {PAYOUT_FEATURES_LIVE && verification.status === 'verified' && (
        <PayoutProofCard data={payoutProof} />
      )}
      {PAYOUT_FEATURES_LIVE && (
        <EarningsSection
          earnings={earnings}
          connectStatus={connectStatus}
          verified={verification.status === 'verified'}
          proofApproved={payoutProof.status === 'approved'}
          onRefresh={onRefresh}
        />
      )}
      {PAYOUT_FEATURES_LIVE && <PayoutHistorySection payouts={payouts} />}
      <AccountSection acceptedLearnerCount={learners.length} />

      <AddLearnerModal
        visible={showAdd}
        instructorCode={instructorCode}
        onClose={() => setShowAdd(false)}
        onAdded={onRefresh}
      />
    </ScrollView>
  );
}

// ─── InstructorScreen ─────────────────────────────────────────────────────────

export default function InstructorScreen() {
  const theme = useTheme();

  const [learners,       setLearners]       = useState<LearnerEntry[]>([]);
  const [instructorCode, setInstructorCode] = useState<string | null>(null);
  const [referralCode,   setReferralCode]   = useState<string | null>(null);
  const [earnings,       setEarnings]       = useState<EarningEntry[]>([]);
  const [connectStatus,  setConnectStatus]  = useState<ConnectAccountRow | null>(null);
  const [payouts,        setPayouts]        = useState<PayoutEntry[]>([]);
  const [verification,   setVerification]   = useState<VerificationData>({
    status: 'loading', licenceType: null, submittedAt: null, reviewNote: null,
  });
  const [payoutProof,    setPayoutProof]    = useState<PayoutProofData>({ status: 'loading', reviewNote: null });
  const [loading,        setLoading]        = useState(true);

  useEffect(() => { void loadData(); }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') void loadData();
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadData() {
    setLoading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace('/auth/signin'); return; }

      const { data: profile } = await supabase
        .from('profiles')
        .select('id, instructor_code, referral_code, username')
        .eq('id', user.id)
        .single();

      const uname = (profile as { username?: string } | null)?.username ?? '';

      let code = (profile as { instructor_code?: string } | null)?.instructor_code ?? null;
      if (!code) {
        // Defensive fallback only — accounts created after this plan ships
        // get their instructor_code from choose-account-type.tsx at signup.
        // This covers pre-split accounts backfilled in Task 2 that somehow
        // lack one.
        code = generateInstructorCode();
        await supabase.from('profiles').upsert({ id: user.id, instructor_code: code });
      }
      setInstructorCode(code);

      let refCode = (profile as { referral_code?: string } | null)?.referral_code ?? null;
      if (!refCode && uname) {
        refCode = generateReferralCode(uname);
        await supabase.from('profiles').update({ referral_code: refCode }).eq('id', user.id);
      }
      setReferralCode(refCode);

      const { data: earningsData } = await supabase
        .from('instructor_earnings')
        .select('*')
        .eq('instructor_id', user.id)
        .order('created_at', { ascending: false });
      setEarnings((earningsData as EarningEntry[] | null) ?? []);

      const { data: connectRow } = await supabase
        .from('instructor_connect_accounts')
        .select('stripe_account_id, status, payouts_enabled')
        .eq('instructor_id', user.id)
        .maybeSingle();
      setConnectStatus((connectRow as ConnectAccountRow | null) ?? null);

      const { data: payoutRows } = await supabase
        .from('payouts')
        .select('*')
        .eq('instructor_id', user.id)
        .order('created_at', { ascending: false });
      setPayouts((payoutRows as PayoutEntry[] | null) ?? []);

      // Neither instructor_verification_requests nor instructor_payout_
      // proofs has any RLS policy — service-role only, same as
      // instructor-web — so these go through the Railway API with the
      // caller's own Bearer token, not a direct Supabase query.
      const authToken = await getAccessToken();
      if (authToken) {
        try {
          const res = await fetch(`${PROXY_URL}/api/instructor/verification`, {
            headers: { Authorization: `Bearer ${authToken}` },
          });
          if (res.ok) {
            const body = await res.json();
            setVerification({
              status: body.status,
              licenceType: body.licenceType,
              submittedAt: body.submittedAt,
              reviewNote: body.reviewNote,
            });
          }
        } catch {}

        try {
          const res = await fetch(`${PROXY_URL}/api/instructor/payout-proof`, {
            headers: { Authorization: `Bearer ${authToken}` },
          });
          if (res.ok) {
            const body = await res.json();
            setPayoutProof({ status: body.status, reviewNote: body.reviewNote });
          }
        } catch {}
      }

      const { data: rels } = await supabase
        .from('instructor_relationships')
        .select('*')
        .eq('instructor_id', user.id)
        .neq('status', 'rejected');

      // Includes 'consent_withdrawn' alongside 'accepted' — that pupil still
      // exists and is still a real link, they just turned progress sharing
      // off (RLS then blocks the user_progress read below for them, so
      // pd/progress ends up null the same way it does for a genuinely
      // brand-new pupil who hasn't studied yet — LearnerCard/LearnerDetailView
      // tell the two apart via rel.status, not via progress being present).
      const visiblePupils = (rels as Relationship[] | null)?.filter(
        r => (r.status === 'accepted' || r.status === 'consent_withdrawn') && r.learner_id
      ) ?? [];

      if (visiblePupils.length > 0) {
        const learnerIds = visiblePupils.map(r => r.learner_id!);

        const [{ data: progressRows }, { data: profileRows }] = await Promise.all([
          supabase.from('user_progress').select('id, progress').in('id', learnerIds),
          supabase.from('profiles').select('id, username').in('id', learnerIds),
        ]);

        let lastNoteDates: Map<string, string> = new Map();
        try {
          const { data: notesData } = await supabase
            .from('instructor_lesson_notes')
            .select('learner_id, created_at')
            .eq('instructor_id', user.id)
            .order('created_at', { ascending: false });
          for (const n of (notesData as { learner_id: string; created_at: string }[] | null) ?? []) {
            if (n.learner_id && !lastNoteDates.has(n.learner_id)) {
              lastNoteDates.set(n.learner_id, n.created_at);
            }
          }
        } catch {}

        const entries: LearnerEntry[] = visiblePupils.map(rel => {
          const pd  = (progressRows as { id: string; progress: unknown }[] | null)?.find(p => p.id === rel.learner_id);
          const pf  = (profileRows  as { id: string; username: string }[] | null)?.find(p => p.id === rel.learner_id);
          const raw = pd?.progress as Partial<UserProgress> | undefined;
          const progress = raw ? ({ ...createFreshUserProgress(), ...raw } as UserProgress) : null;
          return {
            rel,
            progress,
            username: pf?.username ?? null,
            lastNoteDate: rel.learner_id ? (lastNoteDates.get(rel.learner_id) ?? null) : null,
          };
        });
        setLearners(entries);
      } else {
        setLearners([]);
      }
    } catch {
      // Table likely doesn't exist yet — show empty state
    } finally {
      setLoading(false);
    }
  }

  async function handleSignOut() {
    await supabase.auth.signOut();
    router.replace('/auth/signin');
  }

  return (
    <View style={[styles.screen, { backgroundColor: theme.backgroundColor }]}>
      <View style={[styles.header, { backgroundColor: theme.cardColor, borderBottomColor: theme.borderColor }]}>
        <View style={styles.headerBack} />
        <Text style={[styles.headerTitle, { color: theme.textColor }]}>{'Instructor Dashboard'}</Text>
        <TouchableOpacity onPress={() => void handleSignOut()} style={styles.headerSignOut} activeOpacity={0.7}>
          <Text style={styles.headerSignOutText}>{'Sign Out'}</Text>
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={Colors.indigo} />
        </View>
      ) : (
        <InstructorDashboard
          learners={learners}
          instructorCode={instructorCode}
          referralCode={referralCode}
          earnings={earnings}
          connectStatus={connectStatus}
          payouts={payouts}
          verification={verification}
          payoutProof={payoutProof}
          loading={loading}
          onRefresh={() => void loadData()}
        />
      )}
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  screen: { flex: 1 },
  loadingContainer: { flex: 1, alignItems: 'center', justifyContent: 'center' },

  // Header
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 56,
    paddingBottom: 14,
    paddingHorizontal: 16,
    borderBottomWidth: 0.5,
  },
  headerBack:      { padding: 4, marginRight: 8 },
  headerBackArrow: { fontSize: 22, fontWeight: '600', lineHeight: 26 },
  headerTitle:     { flex: 1, fontSize: 18, fontWeight: '800', textAlign: 'center' },
  headerSpacer:    { width: 34 },
  headerSignOut:      { paddingHorizontal: 8, paddingVertical: 4 },
  headerSignOutText:  { color: '#EF4444', fontSize: 14, fontWeight: '700' },

  // Shared layout
  center:      { flex: 1, alignItems: 'center', justifyContent: 'center' },
  loadingText: { fontSize: 15 },
  listContent: { padding: 16, paddingBottom: 48, gap: 12 },
  detailContent: { padding: 20, paddingBottom: 60, gap: 16 },

  // Learner card
  learnerCard: {
    borderRadius: 16,
    padding: 16,
    gap: 10,
    borderWidth: 0.5,
    borderColor: '#E5E7EB',
  },
  learnerCardTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatarCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  avatarText: { fontSize: 16, fontWeight: '700', color: '#FFFFFF' },
  learnerMeta: { flex: 1, gap: 2 },
  learnerName: { fontSize: 15, fontWeight: '700' },
  learnerSub:  { fontSize: 12 },
  probBadge: {
    borderRadius: 10,
    borderWidth: 1.5,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  probBadgeText: { fontSize: 15, fontWeight: '800' },
  learnerStats: { flexDirection: 'row', gap: 16 },
  statChip: { fontSize: 13, fontWeight: '600' },
  weakRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  weakBadge: {
    backgroundColor: '#FEF3C7',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: '#F59E0B',
  },
  weakBadgeText: { fontSize: 11, fontWeight: '700', color: '#92400E' },
  learnerCardChevron: { fontSize: 12, color: Colors.indigo, fontWeight: '700' },
  learnerCardFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  lastNoteText: { fontSize: 11, fontWeight: '500', fontStyle: 'italic' },

  // Detail view
  backRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  backArrow: { fontSize: 20, fontWeight: '600' },
  backLabel: { fontSize: 14, fontWeight: '500' },
  detailHeader: { alignItems: 'center', gap: 6 },
  avatarCircleLg: {
    width: 80,
    height: 80,
    borderRadius: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarTextLg: { fontSize: 28, fontWeight: '700', color: '#FFFFFF' },
  detailName: { fontSize: 22, fontWeight: '800' },
  detailSub:  { fontSize: 13 },

  // Pass probability circle
  probCard: {
    borderRadius: 16,
    padding: 20,
    alignItems: 'center',
    borderWidth: 0.5,
    borderColor: '#E5E7EB',
    gap: 12,
  },
  probCardLabel: { fontSize: 11, fontWeight: '800', color: '#6B7280', letterSpacing: 1.5 },
  probCircle: {
    width: 140,
    height: 140,
    borderRadius: 70,
    borderWidth: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  probCircleValue: { fontSize: 36, fontWeight: '900' },
  probCircleSub:   { fontSize: 12, fontWeight: '600' },

  // Stats grid
  statsGrid: { flexDirection: 'row', gap: 10 },
  statCard: {
    flex: 1,
    borderRadius: 12,
    padding: 12,
    alignItems: 'center',
    gap: 4,
    borderWidth: 0.5,
    borderColor: '#E5E7EB',
  },
  statCardEmoji: { fontSize: 22 },
  statCardValue: { fontSize: 18, fontWeight: '800' },
  statCardLabel: { fontSize: 10, fontWeight: '600', textAlign: 'center' },

  // Activity dots
  section: {
    borderRadius: 16,
    padding: 16,
    gap: 12,
    borderWidth: 0.5,
    borderColor: '#E5E7EB',
  },
  sectionTitle: { fontSize: 11, fontWeight: '800', color: '#6B7280', letterSpacing: 1.5 },
  dotsRow: { flexDirection: 'row', justifyContent: 'space-between' },
  dotCol:  { alignItems: 'center', gap: 4 },
  dot: { width: 28, height: 28, borderRadius: 14 },
  dotActive:   { backgroundColor: Colors.indigo },
  dotInactive: { backgroundColor: '#E5E7EB' },
  dotLabel: { fontSize: 11, fontWeight: '600' },

  // Topic bars
  topicRow: { gap: 4 },
  topicLabelRow: { flexDirection: 'row', justifyContent: 'space-between' },
  topicName: { fontSize: 13, fontWeight: '500', flex: 1 },
  topicPct:  { fontSize: 13, fontWeight: '700' },
  barTrack: { height: 5, backgroundColor: '#F3F4F6', borderRadius: 3, overflow: 'hidden' },
  barFill:  { height: 5, borderRadius: 3 },

  // Mock history
  mockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 6,
    borderBottomWidth: 0.5,
    borderBottomColor: '#F3F4F6',
  },
  mockRowLeft: { gap: 2 },
  mockDate:    { fontSize: 14, fontWeight: '600' },
  mockScore:   { fontSize: 12 },
  mockBadge: {
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderWidth: 1,
  },
  mockBadgeText: { fontSize: 11, fontWeight: '800' },

  // Action buttons
  encourageBtn: {
    backgroundColor: Colors.indigo,
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
  },
  encourageBtnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  emailSummaryBtn: {
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: Colors.indigo,
  },
  emailSummaryBtnText: { color: Colors.indigo, fontSize: 16, fontWeight: '700' },

  // Empty state (instructor)
  emptyState: { alignItems: 'center', padding: 32, gap: 12 },
  emptyEmoji: { fontSize: 72, marginBottom: 8 },
  emptyTitle: { fontSize: 20, fontWeight: '800', textAlign: 'center' },
  emptySub:   { fontSize: 14, textAlign: 'center', lineHeight: 22 },
  codeCardLarge: {
    borderRadius: 16,
    padding: 24,
    alignItems: 'center',
    borderWidth: 2,
    borderColor: Colors.indigo,
    marginTop: 8,
    width: '100%',
  },
  codeCardLabel: { fontSize: 11, fontWeight: '800', letterSpacing: 1.5, marginBottom: 8 },
  codeCardValue: { fontSize: 40, fontWeight: '900', color: Colors.indigo, letterSpacing: 8 },
  codeCardHint: { fontSize: 12, textAlign: 'center', lineHeight: 18, marginTop: 8 },
  addLearnerBtn: {
    backgroundColor: Colors.indigo,
    borderRadius: 14,
    paddingVertical: 16,
    paddingHorizontal: 32,
    alignItems: 'center',
    marginTop: 8,
    width: '100%',
  },
  addLearnerBtnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },

  // Dashboard header
  dashHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  dashTitle:  { fontSize: 22, fontWeight: '800' },
  addBtn: {
    backgroundColor: Colors.indigo,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  addBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },

  // Learner mode
  learnerModeSub: { fontSize: 14, lineHeight: 20, marginTop: -4 },
  instructorCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    padding: 14,
    gap: 12,
    borderWidth: 0.5,
    borderColor: '#E5E7EB',
  },
  instructorEmpty: {
    borderRadius: 16,
    padding: 24,
    alignItems: 'center',
    gap: 8,
    borderWidth: 0.5,
    borderColor: '#E5E7EB',
  },
  instructorEmptyEmoji: { fontSize: 40 },
  instructorEmptyTitle: { fontSize: 16, fontWeight: '700', textAlign: 'center' },
  instructorEmptySub:   { fontSize: 13, textAlign: 'center', lineHeight: 20 },
  removeBtn: {
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: '#EF4444',
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  removeBtnText: { fontSize: 12, fontWeight: '700', color: '#EF4444' },
  acceptBtn: {
    borderRadius: 8,
    backgroundColor: Colors.indigo,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  acceptBtnText: { fontSize: 12, fontWeight: '700', color: '#FFFFFF' },
  enterCodeBtn: {
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: Colors.indigo,
    marginTop: 4,
  },
  enterCodeBtnText: { color: Colors.indigo, fontSize: 16, fontWeight: '700' },

  // Modals
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    borderRadius: 20,
    padding: 24,
    width: '100%',
    gap: 14,
    borderWidth: 0.5,
    borderColor: '#E5E7EB',
  },
  modalTitle: { fontSize: 20, fontWeight: '800' },
  modalBodyText: { fontSize: 14, lineHeight: 20 },
  modalWarningText: { fontSize: 13, lineHeight: 18, fontWeight: '600', color: '#EF4444' },
  modalConfirmDangerBtn: {
    backgroundColor: '#EF4444',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  modalConfirmDangerBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  modalTabRow: { flexDirection: 'row', borderRadius: 10, overflow: 'hidden', borderWidth: 1, borderColor: '#E5E7EB' },
  modalTab: { flex: 1, paddingVertical: 10, alignItems: 'center', backgroundColor: '#F9FAFB' },
  modalTabActive: { backgroundColor: Colors.indigo },
  modalTabText: { fontSize: 14, fontWeight: '600', color: '#6B7280' },
  modalTabTextActive: { color: '#FFFFFF' },
  codeDisplay: { alignItems: 'center', gap: 10 },
  codeLabel: { fontSize: 13, textAlign: 'center' },
  codeBox: {
    backgroundColor: '#F0FDFA',
    borderRadius: 12,
    paddingVertical: 16,
    paddingHorizontal: 24,
    borderWidth: 2,
    borderColor: Colors.indigo,
  },
  codeText: { fontSize: 32, fontWeight: '900', color: Colors.indigo, letterSpacing: 6 },
  codeHint: { fontSize: 12, textAlign: 'center', lineHeight: 18 },
  emailEntry: { gap: 10 },
  emailLabel: { fontSize: 13 },
  emailInput: {
    backgroundColor: '#F3F4F6',
    borderRadius: 10,
    borderWidth: 1.5,
    fontSize: 15,
    fontWeight: '500',
    padding: 13,
  },
  codeInput: {
    backgroundColor: '#F3F4F6',
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#E5E7EB',
    fontSize: 28,
    fontWeight: '800',
    padding: 14,
    textAlign: 'center',
    letterSpacing: 6,
  },
  addEmailBtn: {
    backgroundColor: Colors.indigo,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  addEmailBtnText:  { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  btnDisabled: { opacity: 0.45 },

  // Lesson notes
  notesSectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  addNoteBtn: {
    backgroundColor: Colors.indigo,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  addNoteBtnText: { fontSize: 12, fontWeight: '700', color: '#FFFFFF' },
  notesEmptyText: { fontSize: 13, fontStyle: 'italic', paddingVertical: 8 },
  noteRow: { paddingVertical: 10, gap: 4 },
  noteDate: { fontSize: 11, fontWeight: '600' },
  noteBody: { fontSize: 14, lineHeight: 20 },
  noteTextArea: {
    backgroundColor: '#F3F4F6',
    borderRadius: 10,
    borderWidth: 1.5,
    fontSize: 15,
    padding: 12,
    minHeight: 120,
  },

  modalCancelBtn: {
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  modalCancelText: { fontSize: 15, fontWeight: '600', color: '#6B7280' },

  // Referral section
  refSection: {
    borderRadius: 16,
    padding: 18,
    gap: 12,
    borderWidth: 0.5,
    borderColor: '#E5E7EB',
  },
  refSectionTitle: { fontSize: 16, fontWeight: '800' },
  refSectionSub:   { fontSize: 13 },
  refLinkBox: {
    backgroundColor: '#F0FDFA',
    borderRadius: 10,
    padding: 14,
    borderWidth: 1.5,
    borderColor: Colors.indigo,
  },
  refLinkText: { fontSize: 14, fontWeight: '700', color: Colors.indigo },
  refBtnRow: { flexDirection: 'row', gap: 10 },
  refCopyBtn: {
    flex: 1,
    backgroundColor: Colors.indigo,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  refCopyBtnText:  { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  refShareBtn: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: Colors.indigo,
  },
  refShareBtnText: { color: Colors.indigo, fontSize: 14, fontWeight: '700' },

  // Earnings section
  earningsSection: {
    borderRadius: 16,
    padding: 18,
    gap: 14,
    borderWidth: 0.5,
    borderColor: '#E5E7EB',
  },
  earningsSectionTitle: { fontSize: 16, fontWeight: '800' },
  earningsStatsRow:     { flexDirection: 'row', justifyContent: 'space-between' },
  earningStat:          { alignItems: 'center', flex: 1 },
  earningStatVal:       { fontSize: 20, fontWeight: '900' },
  earningStatLabel:     { fontSize: 11, fontWeight: '600', textAlign: 'center', marginTop: 2 },
  earningsEmptyText:    { fontSize: 13, textAlign: 'center', lineHeight: 20 },
  earningRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    borderBottomWidth: 0.5,
    borderBottomColor: '#F3F4F6',
  },
  earningDate:   { fontSize: 13, fontWeight: '600' },
  earningDesc:   { fontSize: 12, marginTop: 2 },
  earningAmount: { fontSize: 15, fontWeight: '800', color: Colors.indigo },
  payoutBtn: {
    backgroundColor: Colors.indigo,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  payoutBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  payoutMinText: { fontSize: 12, textAlign: 'center' },

  // Verification / payout-proof cards
  verifiedBadgeRow: {
    alignSelf: 'flex-start',
    backgroundColor: '#064E3B',
    borderRadius: 999,
    paddingVertical: 6,
    paddingHorizontal: 14,
  },
  verifiedBadgeText: { color: '#34D399', fontSize: 13, fontWeight: '700' },
  correctItText: { color: Colors.indigo, fontSize: 13, fontWeight: '700' },
  licenceTypeRow: { flexDirection: 'row', gap: 10 },
  licenceTypeChip: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#E5E7EB',
    paddingVertical: 10,
    alignItems: 'center',
  },
  licenceTypeChipSelected: { borderColor: Colors.indigo, backgroundColor: '#EEF2FF' },
  licenceTypeChipText: { fontSize: 14, fontWeight: '700', color: '#6B7280' },
  licenceTypeChipTextSelected: { color: Colors.indigo },
  licenceNumberInput: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  declarationRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: '#9CA3AF',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  checkboxChecked: { backgroundColor: Colors.indigo, borderColor: Colors.indigo },
  checkboxTick: { color: '#FFFFFF', fontSize: 13, fontWeight: '900' },
  declarationText: { flex: 1, fontSize: 12, lineHeight: 17 },
  verificationErrorText: { color: '#EF4444', fontSize: 13, fontWeight: '600' },

  switchToLearnerBtn: {
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#EF4444',
  },
  switchToLearnerBtnText: { color: '#EF4444', fontSize: 15, fontWeight: '700' },
  payoutHistoryRight:  { alignItems: 'flex-end', gap: 4 },
  payoutStatusBadge: {
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  payoutStatusText:  { fontSize: 11, fontWeight: '700' },
  payoutFailureText: { fontSize: 11, marginTop: 2, maxWidth: 200 },

  // Email summary modal
  summaryMeta: { fontSize: 13 },
  summaryBody: { gap: 10 },
  summaryLearnerName: { fontSize: 17, fontWeight: '800' },
  summaryRow: { flexDirection: 'row', justifyContent: 'space-between' },
  summaryKey: { fontSize: 14 },
  summaryVal: { fontSize: 14, fontWeight: '700' },
  summaryEncourage: { borderRadius: 10, padding: 14, marginTop: 4 },
  summaryEncourageText: { fontSize: 14, lineHeight: 22, color: Colors.indigo, fontStyle: 'italic' },
  sendSummaryBtn: {
    backgroundColor: Colors.indigo,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  sendSummaryBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
});
