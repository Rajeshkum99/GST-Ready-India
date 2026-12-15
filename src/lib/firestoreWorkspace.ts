import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import blueprint from '../../firebase-blueprint.json';
import { db, handleFirestoreError, OperationType } from './firebase.ts';

const GSTIN_PATTERN = /^([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])?$/;
const LANG_PATTERN = /^[a-z]{2,3}(-[A-Z]{2})?$/;

const DOC_PROPS = blueprint.entities.DocAnalysisNote.properties;
const NOTE_PROPS = blueprint.entities.ComplianceNote.properties;
const PROFILE_PROPS = blueprint.entities.UserPrivateProfile.properties;

export type ComplianceNoteCategory = 'CIRCULAR' | 'DECISION' | 'GENERAL' | 'TRANSLATION';
export type ComplianceNoteStatus = 'OPEN' | 'ARCHIVED';

export interface SavedDocAnalysisRecord {
  id: string;
  ownerId: string;
  fileName: string;
  mimeType: string;
  gstin: string;
  summary: string;
  keyPoints: string[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SavedComplianceNoteRecord {
  id: string;
  ownerId: string;
  gstin: string;
  title: string;
  category: ComplianceNoteCategory;
  body: string;
  verdict: string;
  status: ComplianceNoteStatus;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface UserPrivateProfileRecord {
  ownerId: string;
  email: string;
  displayName: string;
  preferredTargetLanguage: string;
}

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  return cleaned || `item_${Date.now().toString(36)}`;
}

function sanitizeGstin(raw: string | null | undefined): string {
  const clean = (raw ?? '').trim().toUpperCase().slice(0, 15);
  return GSTIN_PATTERN.test(clean) ? clean : '';
}

function timestampToMs(val: unknown): number {
  if (val instanceof Timestamp) {
    return val.toMillis();
  }
  return Date.now();
}

export async function syncUserPrivateProfile(
  user: User,
  preferredTargetLanguage?: string,
): Promise<UserPrivateProfileRecord> {
  const path = `users/${user.uid}/private/profile`;
  const ref = doc(db, 'users', user.uid, 'private', 'profile');
  const langCandidate = (preferredTargetLanguage ?? 'hi').trim();
  const safeLang = LANG_PATTERN.test(langCandidate)
    ? langCandidate.slice(0, PROFILE_PROPS.preferredTargetLanguage.maxLength)
    : 'hi';

  const safeEmail = (user.email ?? `${user.uid}@firebase.local`)
    .trim()
    .slice(0, PROFILE_PROPS.email.maxLength);
  const safeDisplayName = (user.displayName ?? safeEmail.split('@')[0] ?? 'Workspace User')
    .trim()
    .slice(0, PROFILE_PROPS.displayName.maxLength);

  let existingSnap;
  try {
    existingSnap = await getDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  try {
    if (existingSnap.exists()) {
      const existingData = existingSnap.data();
      const targetLang = preferredTargetLanguage
        ? safeLang
        : typeof existingData.preferredTargetLanguage === 'string' &&
            LANG_PATTERN.test(existingData.preferredTargetLanguage)
          ? existingData.preferredTargetLanguage
          : 'hi';

      await updateDoc(ref, {
        email: safeEmail,
        displayName: safeDisplayName,
        preferredTargetLanguage: targetLang,
        updatedAt: serverTimestamp(),
      });

      return {
        ownerId: user.uid,
        email: safeEmail,
        displayName: safeDisplayName,
        preferredTargetLanguage: targetLang,
      };
    }

    await setDoc(ref, {
      ownerId: user.uid,
      email: safeEmail,
      displayName: safeDisplayName,
      preferredTargetLanguage: safeLang,
      updatedAt: serverTimestamp(),
    });

    return {
      ownerId: user.uid,
      email: safeEmail,
      displayName: safeDisplayName,
      preferredTargetLanguage: safeLang,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function listDocAnalysisNotes(uid: string): Promise<SavedDocAnalysisRecord[]> {
  const path = `users/${uid}/docAnalyses`;
  try {
    const q = query(
      collection(db, 'users', uid, 'docAnalyses'),
      where('ownerId', '==', uid),
      limit(25),
    );
    const snap = await getDocs(q);
    const rows: SavedDocAnalysisRecord[] = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId ?? uid),
        fileName: String(data.fileName ?? ''),
        mimeType: String(data.mimeType ?? ''),
        gstin: String(data.gstin ?? ''),
        summary: String(data.summary ?? ''),
        keyPoints: Array.isArray(data.keyPoints)
          ? data.keyPoints.map((x) => String(x)).slice(0, 20)
          : [],
        createdAtMs: timestampToMs(data.createdAt),
        updatedAtMs: timestampToMs(data.updatedAt),
      };
    });
    return rows.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveDocAnalysisNote(
  uid: string,
  input: {
    fileName: string;
    mimeType: string;
    gstin?: string;
    summary: string;
    keyPoints: string[];
  },
): Promise<SavedDocAnalysisRecord> {
  const id = sanitizeId(`doc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
  const path = `users/${uid}/docAnalyses/${id}`;
  const payload = {
    ownerId: uid,
    fileName: (input.fileName.trim() || 'Document').slice(0, DOC_PROPS.fileName.maxLength),
    mimeType: (input.mimeType.trim() || 'application/octet-stream').slice(0, DOC_PROPS.mimeType.maxLength),
    gstin: sanitizeGstin(input.gstin),
    summary: (input.summary.trim() || 'Analyzed document').slice(0, DOC_PROPS.summary.maxLength),
    keyPoints: input.keyPoints
      .map((p) => p.trim().slice(0, 300))
      .filter((p) => p.length > 0)
      .slice(0, 20),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'users', uid, 'docAnalyses', id), payload);
    const now = Date.now();
    return {
      id,
      ownerId: uid,
      fileName: payload.fileName,
      mimeType: payload.mimeType,
      gstin: payload.gstin,
      summary: payload.summary,
      keyPoints: payload.keyPoints,
      createdAtMs: now,
      updatedAtMs: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteDocAnalysisNote(uid: string, id: string): Promise<void> {
  const safeId = sanitizeId(id);
  const path = `users/${uid}/docAnalyses/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'docAnalyses', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listComplianceNotes(uid: string): Promise<SavedComplianceNoteRecord[]> {
  const path = `users/${uid}/complianceNotes`;
  try {
    const q = query(
      collection(db, 'users', uid, 'complianceNotes'),
      where('ownerId', '==', uid),
      limit(50),
    );
    const snap = await getDocs(q);
    const rows: SavedComplianceNoteRecord[] = snap.docs.map((d) => {
      const data = d.data();
      const cat = String(data.category ?? 'GENERAL');
      const validCat: ComplianceNoteCategory =
        cat === 'CIRCULAR' || cat === 'DECISION' || cat === 'TRANSLATION' ? cat : 'GENERAL';
      const status: ComplianceNoteStatus = data.status === 'ARCHIVED' ? 'ARCHIVED' : 'OPEN';
      return {
        id: d.id,
        ownerId: String(data.ownerId ?? uid),
        gstin: String(data.gstin ?? ''),
        title: String(data.title ?? ''),
        category: validCat,
        body: String(data.body ?? ''),
        verdict: String(data.verdict ?? ''),
        status,
        createdAtMs: timestampToMs(data.createdAt),
        updatedAtMs: timestampToMs(data.updatedAt),
      };
    });
    return rows.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveComplianceNote(
  uid: string,
  input: {
    gstin?: string;
    title: string;
    category: ComplianceNoteCategory;
    body: string;
    verdict?: string;
  },
): Promise<SavedComplianceNoteRecord> {
  const id = sanitizeId(`note_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
  const path = `users/${uid}/complianceNotes/${id}`;
  const payload = {
    ownerId: uid,
    gstin: sanitizeGstin(input.gstin),
    title: (input.title.trim() || 'Compliance Note').slice(0, NOTE_PROPS.title.maxLength),
    category: input.category,
    body: (input.body.trim() || 'Note content').slice(0, NOTE_PROPS.body.maxLength),
    verdict: (input.verdict ?? '').trim().slice(0, NOTE_PROPS.verdict.maxLength),
    status: 'OPEN' as const,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'users', uid, 'complianceNotes', id), payload);
    const now = Date.now();
    return {
      id,
      ownerId: uid,
      gstin: payload.gstin,
      title: payload.title,
      category: payload.category,
      body: payload.body,
      verdict: payload.verdict,
      status: 'OPEN',
      createdAtMs: now,
      updatedAtMs: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function archiveComplianceNote(uid: string, id: string): Promise<void> {
  const safeId = sanitizeId(id);
  const path = `users/${uid}/complianceNotes/${safeId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'complianceNotes', safeId), {
      status: 'ARCHIVED',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteComplianceNote(uid: string, id: string): Promise<void> {
  const safeId = sanitizeId(id);
  const path = `users/${uid}/complianceNotes/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'complianceNotes', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
