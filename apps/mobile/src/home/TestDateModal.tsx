import React, { useEffect, useState } from 'react';
import { Modal, Pressable, TextInput, View } from 'react-native';
import { parseDdMmYyyy, testDateError } from '@/src/testDateRules';
import { useDesignTheme } from '@/src/design';
import { Button, Text } from '@/src/ui';

/** Shared with onboarding and /auth/testdate (D25). Re-exported for existing importers. */
export { parseDdMmYyyy };

/** Test-date editor for the ui_v2 Home: same validation (testDateError) as today. */
export function TestDateModal({ visible, initial, onClose, onSave }: {
  visible: boolean; initial: string | null; onClose: () => void; onSave: (iso: string) => Promise<void>;
}) {
  const { colors, radii, textStyle } = useDesignTheme();
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!visible) return;
    if (initial) {
      const d = new Date(initial);
      setValue(`${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`);
    } else setValue('');
    setError('');
  }, [visible, initial]);

  async function submit() {
    const iso = parseDdMmYyyy(value.trim());
    if (!iso) { setError('Enter a valid date in DD/MM/YYYY format'); return; }
    const rangeError = testDateError(iso, new Date());
    if (rangeError) { setError(rangeError); return; }
    await onSave(iso);
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 24 }} onPress={onClose} accessibilityLabel="Close">
        <Pressable style={{ backgroundColor: colors.bg.card, borderRadius: radii.card, padding: 20, gap: 12, maxWidth: 420, width: '100%', alignSelf: 'center' }} onPress={() => {}}>
          <Text variant="title">{'Your test date'}</Text>
          <Text variant="bodySmall" color="secondary">{'Optional. Add it for a countdown and a plan that fits.'}</Text>
          <Text variant="label" nativeID="testDateLabel">{'Date (DD/MM/YYYY)'}</Text>
          <TextInput
            value={value}
            onChangeText={setValue}
            placeholder="DD/MM/YYYY"
            placeholderTextColor={colors.text.secondary}
            accessibilityLabel="Test date, DD/MM/YYYY"
            accessibilityLabelledBy="testDateLabel"
            keyboardType="numbers-and-punctuation"
            style={[textStyle('body'), {
              color: colors.text.primary, borderWidth: 1.5, borderColor: error ? colors.status.error : colors.border.strong,
              borderRadius: radii.control, paddingHorizontal: 14, minHeight: 48,
            }]}
          />
          {error ? <Text variant="bodySmall" color="error" accessibilityLiveRegion="polite">{error}</Text> : null}
          <View style={{ flexDirection: 'row', gap: 10, justifyContent: 'flex-end' }}>
            <Button label="Cancel" variant="ghost" onPress={onClose} />
            <Button label="Save" onPress={() => void submit()} />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
