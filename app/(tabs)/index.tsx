import * as ImagePicker from 'expo-image-picker';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Platform,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

type LineItem = {
  name_raw: string;
  quantity: number | null;
  line_subtotal: number | null;
  taxable?: boolean | null;
};

type Receipt = {
  receipt_id: string;
  line_items: LineItem[];
  subtotal_items: number;
  total_tax_reported: number;
  grand_total: number;
  fees?: { type: string; amount: number; tax_amount?: number; taxable?: boolean }[];
  discounts?: { description: string; amount: number; tax_amount?: number; taxable?: boolean }[];
};

type SplitResult = {
  success: boolean;
  receipt_id: string;
  split_id: string;
  shares: Record<string, { item_total: number; tax_total: number; total: number }>;
  total_validation?: { expected: number; computed: number; delta: number };
  errors?: string[];
};

type Stage = 'upload' | 'review' | 'split';

// const API_BASE = 'https://splitz-backend-200950802-054e750f9667.herokuapp.com';
const API_BASE = 'http://localhost:8000';

export default function MobileSplitz() {
  const [stage, setStage] = useState<Stage>('upload');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [itemsImage, setItemsImage] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [chargesImage, setChargesImage] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [people, setPeople] = useState<string[]>(['You']);
  const [newPerson, setNewPerson] = useState('');
  const [assignments, setAssignments] = useState<Record<string, Set<string>>>({});
  const [splitResults, setSplitResults] = useState<SplitResult | null>(null);
  const [editing, setEditing] = useState<Record<string, { quantity?: number; price?: number; taxable?: boolean }>>({});

  useEffect(() => {
    ImagePicker.requestMediaLibraryPermissionsAsync();
  }, []);

  const pickImage = async (kind: 'items' | 'charges') => {
    const res = await ImagePicker.launchImageLibraryAsync({
      allowsMultipleSelection: false,
      mediaTypes: ['images'],
      quality: 0.9,
    });
    if (res.canceled || res.assets.length === 0) return;
    if (kind === 'items') setItemsImage(res.assets[0]);
    else setChargesImage(res.assets[0]);
  };

  const canProcess = itemsImage && chargesImage;

  // Helper to convert image to proper format for FormData
  const uriToBlob = async (uri: string): Promise<Blob> => {
    const response = await fetch(uri);
    return await response.blob();
  };

  const handleProcess = async () => {
    if (!itemsImage || !chargesImage) return;
    setLoading(true);
    setError(null);
    try {
      const form = new FormData();
      
      if (Platform.OS === 'web') {
        // Web: Convert URI to Blob and create File
        const itemsBlob = await uriToBlob(itemsImage.uri);
        const chargesBlob = await uriToBlob(chargesImage.uri);
        
        form.append('items_images', new File([itemsBlob], itemsImage.fileName || 'items.jpg', { 
          type: itemsImage.mimeType || 'image/jpeg' 
        }));
        form.append('charges_image', new File([chargesBlob], chargesImage.fileName || 'charges.jpg', { 
          type: chargesImage.mimeType || 'image/jpeg' 
        }));
      } else {
        // Native: Use React Native format
        form.append('items_images', {
          uri: itemsImage.uri,
          name: itemsImage.fileName || 'items.jpg',
          type: itemsImage.mimeType || 'image/jpeg',
        } as any);
        
        form.append('charges_image', {
          uri: chargesImage.uri,
          name: chargesImage.fileName || 'charges.jpg',
          type: chargesImage.mimeType || 'image/jpeg',
        } as any);
      }

      const resp = await fetch(`${API_BASE}/extract_receipt/extract-receipt`, {
        method: 'POST',
        body: form,
      });

      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData.detail || `Server error: ${resp.status}`);
      }
      const data = await resp.json();
      if (!data.success) throw new Error(data.errors?.join(', ') || 'Extraction failed');
      setReceipt(data.receipt as Receipt);
      setStage('review');
    } catch (e: any) {
      setError(e?.message || 'Upload failed');
    } finally {
      setLoading(false);
    }
  };

  const getDisplayItems = useMemo(() => {
    if (!receipt) return [] as LineItem[];
    return receipt.line_items.map(item => ({
      ...item,
      quantity: editing[item.name_raw]?.quantity ?? item.quantity ?? 0,
      line_subtotal: editing[item.name_raw]?.price ?? item.line_subtotal ?? 0,
      taxable: editing[item.name_raw]?.taxable ?? item.taxable ?? false,
    }));
  }, [receipt, editing]);

  const toggleAssignment = (itemId: string, person: string) => {
    setAssignments(prev => {
      const current = new Set(prev[itemId] ?? []);
      current.has(person) ? current.delete(person) : current.add(person);
      return { ...prev, [itemId]: current };
    });
  };

  const handleCalculateSplit = async () => {
    if (!receipt) return;
    if (people.length === 0) {
      setError('Add at least one person');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const itemSplitRules: any[] = [];
      getDisplayItems.forEach(item => {
        const assignees = people.filter(p => assignments[item.name_raw]?.has(p));
        if (assignees.length === 0) return;
        itemSplitRules.push({
          item_id: item.name_raw,
          split_type: 'EQUAL',
          metadata: { people: assignees },
        });
      });

      const resp = await fetch(`${API_BASE}/receipts/${receipt.receipt_id}/split`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ people, strategy: 'UNEVEN', item_split_rules: itemSplitRules }),
      });
      if (!resp.ok) throw new Error((await resp.json()).detail || 'Split failed');
      const data = (await resp.json()) as SplitResult;
      setSplitResults(data);
      setStage('split');
    } catch (e: any) {
      setError(e?.message || 'Split failed');
    } finally {
      setLoading(false);
    }
  };

  const addPerson = () => {
    const name = newPerson.trim();
    if (!name) return;
    setPeople([...people, name]);
    setNewPerson('');
  };

  const renderUpload = () => (
    <View style={styles.card}>
      <Text style={styles.title}>Upload receipt</Text>
      <Text style={styles.subtitle}>Pick the item images and the charges/totals image.</Text>
      <View style={styles.row}>
        <TouchableOpacity style={styles.button} onPress={() => pickImage('items')}>
          <Text style={styles.buttonText}>{itemsImage ? 'Items image ✓' : 'Pick items image'}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.button} onPress={() => pickImage('charges')}>
          <Text style={styles.buttonText}>{chargesImage ? 'Charges image ✓' : 'Pick charges image'}</Text>
        </TouchableOpacity>
      </View>
      <TouchableOpacity
        disabled={!canProcess || loading}
        style={[styles.primary, (!canProcess || loading) && styles.disabled]}
        onPress={handleProcess}>
        {loading ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Process receipt</Text>}
      </TouchableOpacity>
    </View>
  );

  const renderReview = () => (
    <View style={styles.card}>
      <Text style={styles.title}>Review items</Text>
      <Text style={styles.subtitle}>Adjust price, qty, and tax.</Text>
      <ScrollView style={{ maxHeight: 360 }}>
        {getDisplayItems.map(item => {
          const id = item.name_raw;
          const qty = item.quantity ?? 0;
          const price = item.line_subtotal ?? 0;
          const taxable = item.taxable ?? false;
          return (
            <View key={id} style={styles.itemRow}>
              <Text style={styles.itemName}>{id}</Text>
              <View style={styles.fieldRow}>
                <TextInput
                  style={styles.input}
                  keyboardType="numeric"
                  value={String(qty || '')}
                  placeholder="Qty"
                  onChangeText={t => setEditing(prev => ({ ...prev, [id]: { ...prev[id], quantity: Number(t) || 0 } }))}
                />
                <TextInput
                  style={styles.input}
                  keyboardType="numeric"
                  value={price ? price.toFixed(2) : ''}
                  placeholder="Price"
                  onChangeText={t => setEditing(prev => ({ ...prev, [id]: { ...prev[id], price: Number(t) || 0 } }))}
                />
                <TouchableOpacity
                  style={[styles.pill, taxable ? styles.pillOn : styles.pillOff]}
                  onPress={() => setEditing(prev => ({ ...prev, [id]: { ...prev[id], taxable: !taxable } }))}>
                  <Text style={styles.pillText}>{taxable ? 'Taxed' : 'No tax'}</Text>
                </TouchableOpacity>
              </View>
              <View style={styles.assignmentRow}>
                <Text style={styles.smallLabel}>Assign:</Text>
                <FlatList
                  data={people}
                  horizontal
                  keyExtractor={p => p}
                  renderItem={({ item: person }) => {
                    const active = assignments[id]?.has(person);
                    return (
                      <TouchableOpacity
                        style={[styles.chip, active && styles.chipActive]}
                        onPress={() => toggleAssignment(id, person)}>
                        <Text style={[styles.chipText, active && styles.chipTextActive]}>{person}</Text>
                      </TouchableOpacity>
                    );
                  }}
                  ItemSeparatorComponent={() => <View style={{ width: 8 }} />}
                  showsHorizontalScrollIndicator={false}
                />
              </View>
            </View>
          );
        })}
      </ScrollView>
      <TouchableOpacity style={styles.primary} onPress={() => setStage('split')}>
        <Text style={styles.primaryText}>Continue to Split</Text>
      </TouchableOpacity>
    </View>
  );

  const renderSplit = () => (
    <View style={styles.card}>
      <Text style={styles.title}>Split items</Text>
      <Text style={styles.subtitle}>Add people and calculate.</Text>
      <View style={styles.row}>
        <TextInput
          style={[styles.input, { flex: 1 }]}
          placeholder="Add person"
          value={newPerson}
          onChangeText={setNewPerson}
          onSubmitEditing={addPerson}
        />
        <TouchableOpacity style={styles.button} onPress={addPerson}>
          <Text style={styles.buttonText}>Add</Text>
        </TouchableOpacity>
      </View>
      <FlatList
        data={people}
        keyExtractor={p => p}
        horizontal
        style={{ marginVertical: 8 }}
        renderItem={({ item }) => (
          <View style={styles.personTag}>
            <Text style={styles.personText}>{item}</Text>
          </View>
        )}
        ItemSeparatorComponent={() => <View style={{ width: 8 }} />}
        showsHorizontalScrollIndicator={false}
      />
      <TouchableOpacity
        disabled={loading}
        style={[styles.primary, loading && styles.disabled]}
        onPress={handleCalculateSplit}>
        {loading ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Calculate split</Text>}
      </TouchableOpacity>
      {splitResults && splitResults.success && (
        <View style={styles.results}>
          <Text style={styles.subtitle}>Split results</Text>
          {Object.entries(splitResults.shares).map(([person, share]) => (
            <View key={person} style={styles.resultRow}>
              <Text style={styles.resultName}>{person}</Text>
              <Text style={styles.resultValue}>${share.total.toFixed(2)}</Text>
            </View>
          ))}
          {splitResults.total_validation && (
            <Text style={styles.smallLabel}>
              Validation: expected ${splitResults.total_validation.expected.toFixed(2)} · computed ${splitResults.total_validation.computed.toFixed(2)}
            </Text>
          )}
        </View>
      )}
    </View>
  );

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={styles.header}>Splitz Mobile</Text>
        <Text style={styles.subtitle}>Upload, review, and split receipts on the go.</Text>
        {error && (
          <View style={styles.error}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}
        {stage === 'upload' && renderUpload()}
        {stage === 'review' && renderReview()}
        {stage === 'split' && renderSplit()}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f6f7fb' },
  container: { padding: 16, gap: 12 },
  header: { fontSize: 24, fontWeight: '700', color: '#0f172a' },
  subtitle: { color: '#475569', marginBottom: 8 },
  card: { backgroundColor: '#fff', borderRadius: 14, padding: 14, gap: 10, elevation: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  button: { paddingVertical: 10, paddingHorizontal: 14, backgroundColor: '#e2e8f0', borderRadius: 10 },
  buttonText: { color: '#0f172a', fontWeight: '600' },
  primary: { backgroundColor: '#2563eb', padding: 14, borderRadius: 12, alignItems: 'center' },
  primaryText: { color: '#fff', fontWeight: '700' },
  disabled: { opacity: 0.6 },
  title: { fontSize: 18, fontWeight: '700', color: '#0f172a' },
  itemRow: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#e2e8f0', gap: 8 },
  itemName: { fontWeight: '700', color: '#0f172a' },
  fieldRow: { flexDirection: 'row', gap: 8 },
  input: { borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 10, padding: 10, minWidth: 80 },
  pill: { paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10 },
  pillOn: { backgroundColor: '#dbeafe' },
  pillOff: { backgroundColor: '#f1f5f9' },
  pillText: { color: '#0f172a', fontWeight: '600' },
  assignmentRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  smallLabel: { color: '#475569', fontSize: 12 },
  chip: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 16, borderWidth: 1, borderColor: '#cbd5e1' },
  chipActive: { backgroundColor: '#2563eb', borderColor: '#2563eb' },
  chipText: { color: '#0f172a', fontWeight: '600' },
  chipTextActive: { color: '#fff' },
  personTag: { backgroundColor: '#e2e8f0', paddingVertical: 8, paddingHorizontal: 12, borderRadius: 12 },
  personText: { fontWeight: '600', color: '#0f172a' },
  results: { marginTop: 12, padding: 12, backgroundColor: '#f8fafc', borderRadius: 10, gap: 8 },
  resultRow: { flexDirection: 'row', justifyContent: 'space-between' },
  resultName: { fontWeight: '700', color: '#0f172a' },
  resultValue: { fontWeight: '700', color: '#16a34a' },
  error: { backgroundColor: '#fee2e2', padding: 12, borderRadius: 10 },
  errorText: { color: '#b91c1c' },
});
