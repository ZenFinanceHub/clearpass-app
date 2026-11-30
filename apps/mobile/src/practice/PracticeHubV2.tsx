import React from 'react';
import { Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OfflineBanner } from '@/src/components/OfflineBanner';
import { useDesignTheme } from '@/src/design';
import { contentMaxWidth } from '@/src/design/tokens';
import { Badge, Button, Card, Icon, Text, type IconName } from '@/src/ui';

/**
 * ClearPass 2.0 (ui_v2) Practice hub, UX-R item 11. Presentation only: the
 * same four modes and handlers as the flag-off StartView in
 * app/(tabs)/practice.tsx (Start Practice, Weak Spots, Speed Round, Battle
 * Mode). No new gating; the free allowance line and the weak-spot threshold
 * (5) are unchanged.
 */
export interface PracticeHubProps {
  onStart: () => void;
  onBattle: () => void;
  onSpeedRound: () => void;
  onWeakSpot: () => void;
  weakSpotCount: number;
  dueCount: number;
  /** Free plan: "N of 10 free questions left today". Null for Pro. */
  allowanceLabel?: string | null;
}

/** Weak Spots unlocks at 5 missed questions (unchanged rule). */
export const WEAK_SPOT_MIN = 5;

function ModeRow({ icon, title, subtitle, detail, onPress, disabledNote, badge, testID }: {
  icon: IconName; title: string; subtitle: string; detail?: string; onPress: () => void;
  disabledNote?: string | null; badge?: string | null; testID: string;
}) {
  const { colors, radii } = useDesignTheme();
  const disabled = !!disabledNote;
  return (
    <Pressable
      onPress={disabled ? undefined : onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={`${title}${badge ? `, ${badge}` : ''}. ${disabledNote ?? subtitle}`}
      accessibilityState={{ disabled }}
      testID={testID}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 72,
        paddingHorizontal: 14, paddingVertical: 12, borderRadius: radii.card,
        backgroundColor: hovered && !disabled ? colors.bg.subtle : colors.bg.card,
        borderWidth: 1, borderColor: colors.border.default,
        opacity: pressed ? 0.85 : 1, flex: 1,
      })}
    >
      <View style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg.brandSubtle }}>
        <Icon name={icon} size={22} color={disabled ? colors.text.secondary : colors.text.brand} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Text variant="bodyStrong" weight={700} color={disabled ? 'secondary' : 'primary'}>{title}</Text>
          {badge && !disabled ? <Badge label={badge} tone="neutral" /> : null}
        </View>
        {/* secondaryOnTint: rows tint to bg.subtle on hover. */}
        <Text variant="bodySmall" color="secondaryOnTint">{disabledNote ?? subtitle}</Text>
        {detail && !disabled ? <Text variant="caption" color="secondaryOnTint">{detail}</Text> : null}
      </View>
      {!disabled ? <Icon name="chevron-forward" size={18} color={colors.text.secondary} /> : null}
    </Pressable>
  );
}

export function PracticeHubV2({ onStart, onBattle, onSpeedRound, onWeakSpot, weakSpotCount, dueCount, allowanceLabel }: PracticeHubProps) {
  const { colors, space } = useDesignTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const wide = width >= 720;
  const hasWeakSpots = weakSpotCount >= WEAK_SPOT_MIN;
  const locked = !!allowanceLabel && allowanceLabel.startsWith('0 ');

  return (
    <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: colors.bg.canvas }}>
      <OfflineBanner />
      <ScrollView testID="practice-hub-v2" contentContainerStyle={{ paddingBottom: space.xl }}>
        <View style={{ width: '100%', maxWidth: contentMaxWidth, alignSelf: 'center', paddingHorizontal: wide ? space.xxl : space.md, paddingTop: wide ? space.xl : space.md, gap: space.md }}>
          <View>
            <Text variant={wide ? 'display' : 'title'} weight={700}>Practice</Text>
            <Text variant="body" color="secondary">Adaptive questions based on your progress</Text>
          </View>

          <Card testID="practice-start-card">
            <View style={{ gap: 12 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <Icon name="school-outline" size={24} color={colors.text.brand} />
                <Text variant="heading" weight={700}>Practise now</Text>
                {dueCount > 0 ? (
                  <Badge label={`${dueCount} question${dueCount === 1 ? '' : 's'} due today`} tone="brand" icon="refresh" />
                ) : null}
              </View>
              <Text variant="body" color="secondary">
                {"A short session picked for you: reviews that are due, then the topics you need most."}
              </Text>
              <Button label="Start Practice" onPress={onStart} icon="arrow-forward" testID="practice-start" />
              {allowanceLabel ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  {locked ? <Icon name="lock-closed" size={14} color={colors.text.secondary} /> : null}
                  <Text variant="bodySmall" color="secondary" testID="practice-allowance">
                    {locked ? `Locked: ${allowanceLabel}. Pro is unlimited.` : allowanceLabel}
                  </Text>
                </View>
              ) : null}
            </View>
          </Card>

          <Text variant="heading" weight={700} style={{ marginTop: 4 }}>More ways to practise</Text>
          <View style={{ gap: 10 }}>
            <ModeRow
              icon="alert-circle-outline"
              title="Weak Spots"
              badge={hasWeakSpots ? `${weakSpotCount} to clear` : null}
              subtitle="Questions you keep getting wrong: drill until cleared"
              detail="15 XP per weak spot cleared"
              disabledNote={hasWeakSpots ? null : 'Keep practising: your weak spots appear after a few sessions'}
              onPress={onWeakSpot}
              testID="practice-mode-weak-spots"
            />
            <ModeRow
              icon="timer-outline"
              title="Speed Round"
              subtitle="10 questions, 90-second countdown"
              detail="5 XP per correct answer, plus 10 XP if you finish all 10 in under 60s"
              onPress={onSpeedRound}
              testID="practice-mode-speed-round"
            />
            <ModeRow
              icon="flash-outline"
              title="Battle Mode"
              subtitle="Race through your 3 weakest topics"
              detail="Build combos for bonus points"
              onPress={onBattle}
              testID="practice-mode-battle"
            />
          </View>
        </View>
      </ScrollView>
    </View>
  );
}
