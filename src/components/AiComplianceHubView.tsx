import { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Archive,
  BookmarkCheck,
  CheckCircle2,
  ExternalLink,
  FileSpreadsheet,
  Globe,
  Loader2,
  Mic,
  MicOff,
  Scale,
  Search,
  Send,
  Trash2,
  Upload,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import {
  archiveComplianceNote,
  deleteComplianceNote,
  deleteDocAnalysisNote,
  listComplianceNotes,
  listDocAnalysisNotes,
  saveComplianceNote,
  saveDocAnalysisNote,
  syncUserPrivateProfile,
  type SavedComplianceNoteRecord,
  type SavedDocAnalysisRecord,
} from '../lib/firestoreWorkspace.ts';
import type { GstinProfile } from '../types/gst.ts';

type HubSubTab = 'docs' | 'search' | 'decisions' | 'translate' | 'notes';

interface DocumentAnalysisPayload {
  fileName: string;
  mimeType: string;
  documentType: string;
  title: string;
  summary: string;
  keyPoints: string[];
  extractedFields: { label: string; value: string }[];
  complianceRisks: string[];
}

interface SemanticMatchItem {
  id: string;
  kind: 'INVOICE' | 'HSN_GUIDE' | 'COMPLIANCE_RULE';
  title: string;
  subtitle: string;
  text: string;
  score: number;
}

interface CircularSearchPayload {
  query: string;
  answer: string;
  sources: { title: string; uri: string }[];
}

interface DecisionEvalPayload {
  isBusinessInput: { probability: number; confidence: number; passed: boolean };
  sec175Blocked: { probability: number; confidence: number; flagged: boolean };
  rcmApplicable: { probability: number; confidence: number; flagged: boolean };
  recommendedBucket: {
    choice: string;
    confidence: number;
    probabilities: Record<string, number>;
  };
  auditRisk: {
    score: number;
    normalized: number;
    topLabel: string;
    confidence: number;
    probabilities: Record<string, number>;
  };
}

interface PresetVoiceItem {
  id: string;
  displayName: string;
  gender: string;
  languageCode: string;
}

const TARGET_LANGUAGES = [
  { code: 'hi', label: 'Hindi (हिन्दी)' },
  { code: 'en', label: 'English' },
  { code: 'ta', label: 'Tamil (தமிழ்)' },
  { code: 'te', label: 'Telugu (తెలుగు)' },
  { code: 'kn', label: 'Kannada (ಕನ್ನಡ)' },
  { code: 'ml', label: 'Malayalam (മലയാളം)' },
  { code: 'mr', label: 'Marathi (मराठी)' },
  { code: 'gu', label: 'Gujarati (ગુજરાતી)' },
  { code: 'bn', label: 'Bengali (বাংলা)' },
  { code: 'pa', label: 'Punjabi (ਪੰਜਾਬੀ)' },
  { code: 'es', label: 'Spanish (Español)' },
  { code: 'fr', label: 'French (Français)' },
  { code: 'de', label: 'German (Deutsch)' },
  { code: 'ja', label: 'Japanese (日本語)' },
];

function pcmFloat32ToBase64(float32: Float32Array): string {
  const int16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i += 1) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(int16.buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToInt16Pcm(base64: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  const float32 = new Float32Array(new ArrayBuffer(int16.length * 4));
  for (let i = 0; i < int16.length; i += 1) {
    float32[i] = int16[i] / 32768;
  }
  return float32;
}

export function AiComplianceHubView(props: {
  profile: GstinProfile;
  user: User | null;
  onSignIn: () => void;
}) {
  const { profile, user, onSignIn } = props;
  const [subTab, setSubTab] = useState<HubSubTab>('docs');

  // Firestore workspace state
  const [savedAnalyses, setSavedAnalyses] = useState<SavedDocAnalysisRecord[]>([]);
  const [savedNotes, setSavedNotes] = useState<SavedComplianceNoteRecord[]>([]);
  const [firestoreError, setFirestoreError] = useState<string | null>(null);
  const [isLoadingNotes, setIsLoadingNotes] = useState(false);

  // 1. Document Analyzer state
  const [docFile, setDocFile] = useState<File | null>(null);
  const [docFocus, setDocFocus] = useState('');
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [docAnalysis, setDocAnalysis] = useState<DocumentAnalysisPayload | null>(null);
  const [docSavedFlag, setDocSavedFlag] = useState(false);
  const [docQuestion, setDocQuestion] = useState('');
  const [docQaLoading, setDocQaLoading] = useState(false);
  const [docQaHistory, setDocQaHistory] = useState<{ q: string; a: string }[]>([]);

  // 2. Semantic Search + Circular Grounding state
  const [semQuery, setSemQuery] = useState('');
  const [semScope, setSemScope] = useState<'ALL' | 'INVOICES' | 'KNOWLEDGE'>('ALL');
  const [semMediaFile, setSemMediaFile] = useState<File | null>(null);
  const [semLoading, setSemLoading] = useState(false);
  const [semError, setSemError] = useState<string | null>(null);
  const [semMatches, setSemMatches] = useState<SemanticMatchItem[]>([]);
  const [semDims, setSemDims] = useState<number>(0);

  const [circQuery, setCircQuery] = useState('');
  const [circLoading, setCircLoading] = useState(false);
  const [circError, setCircError] = useState<string | null>(null);
  const [circResult, setCircResult] = useState<CircularSearchPayload | null>(null);

  // 3. Decisions API state
  const [decDesc, setDecDesc] = useState('');
  const [decVendor, setDecVendor] = useState('');
  const [decHsn, setDecHsn] = useState('');
  const [decAmount, setDecAmount] = useState('');
  const [decAttachment, setDecAttachment] = useState<File | null>(null);
  const [decLoading, setDecLoading] = useState(false);
  const [decError, setDecError] = useState<string | null>(null);
  const [decResult, setDecResult] = useState<DecisionEvalPayload | null>(null);

  // 4. Live Speech-to-Speech Translation state
  const [targetLang, setTargetLang] = useState('hi');
  const [selectedVoice, setSelectedVoice] = useState('MIRROR');
  const [presetVoices, setPresetVoices] = useState<PresetVoiceItem[]>([]);
  const [isTranslating, setIsTranslating] = useState(false);
  const [translateStatus, setTranslateStatus] = useState<'idle' | 'connecting' | 'live'>('idle');
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [inputTranscript, setInputTranscript] = useState('');
  const [outputTranscript, setOutputTranscript] = useState('');

  // Manual Note form
  const [noteTitle, setNoteTitle] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [noteSaving, setNoteSaving] = useState(false);

  // Refs for Live Translation WebSocket & WebAudio
  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

  const loadWorkspaceCollections = async (uid: string) => {
    setIsLoadingNotes(true);
    setFirestoreError(null);
    try {
      const [docs, notes] = await Promise.all([
        listDocAnalysisNotes(uid),
        listComplianceNotes(uid),
      ]);
      setSavedAnalyses(docs);
      setSavedNotes(notes);
    } catch (err: unknown) {
      setFirestoreError(err instanceof Error ? err.message : 'Unable to load saved workspace records.');
    } finally {
      setIsLoadingNotes(false);
    }
  };

  useEffect(() => {
    if (!user) {
      setSavedAnalyses([]);
      setSavedNotes([]);
      return;
    }
    void syncUserPrivateProfile(user)
      .then((prof) => {
        if (prof.preferredTargetLanguage) {
          setTargetLang(prof.preferredTargetLanguage);
        }
      })
      .catch(() => {});
    void loadWorkspaceCollections(user.uid);
  }, [user?.uid]);

  useEffect(() => {
    if (subTab !== 'translate' || !user || presetVoices.length > 0) return;
    let cancelled = false;
    void authFetch('/api/ai/live-translate/voices')
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && data.ok && Array.isArray(data.voices)) {
          setPresetVoices(data.voices);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [subTab, user?.uid]);

  const stopLiveTranslation = () => {
    try {
      processorRef.current?.disconnect();
    } catch {}
    processorRef.current = null;

    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }

    if (inputCtxRef.current) {
      void inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
    }

    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {}
    }
    activeSourcesRef.current.clear();

    if (outputCtxRef.current) {
      void outputCtxRef.current.close().catch(() => {});
      outputCtxRef.current = null;
    }

    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {}
      wsRef.current = null;
    }

    nextStartTimeRef.current = 0;
    setIsTranslating(false);
    setTranslateStatus('idle');
  };

  useEffect(() => {
    return () => {
      stopLiveTranslation();
    };
  }, []);

  if (!user) {
    return (
      <section className="glass-panel rounded-xl p-8 text-center space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">Sign in to use AI Compliance Copilot</h2>
        <p className="text-sm text-slate-600 max-w-lg mx-auto">
          Analyze PDF, Word, Excel, and PowerPoint files, run multimodal ledger matching, verify ITC eligibility, search live CBIC circulars, and translate client calls in real time.
        </p>
        <button
          type="button"
          onClick={onSignIn}
          className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 cursor-pointer"
        >
          Sign in with Google
        </button>
      </section>
    );
  }

  const handleAnalyzeDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!docFile) {
      setDocError('Select a .pdf, .docx, .xlsx, or .pptx file first.');
      return;
    }
    setDocLoading(true);
    setDocError(null);
    setDocSavedFlag(false);
    setDocQaHistory([]);
    try {
      const form = new FormData();
      form.append('file', docFile);
      if (profile.gstin) form.append('gstin', profile.gstin);
      if (docFocus.trim()) form.append('focusPrompt', docFocus.trim());

      const res = await authFetch('/api/ai/docs/analyze', {
        method: 'POST',
        body: form,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Document analysis failed.');
      }
      setDocAnalysis(data.analysis);
    } catch (err: unknown) {
      setDocError(err instanceof Error ? err.message : 'Unable to analyze document.');
    } finally {
      setDocLoading(false);
    }
  };

  const handleAskDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!docFile || !docQuestion.trim()) return;
    const questionText = docQuestion.trim();
    setDocQaLoading(true);
    setDocError(null);
    try {
      const form = new FormData();
      form.append('file', docFile);
      form.append('question', questionText);
      const res = await authFetch('/api/ai/docs/ask', {
        method: 'POST',
        body: form,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Question failed.');
      }
      setDocQaHistory((prev) => [...prev, { q: questionText, a: data.answer }]);
      setDocQuestion('');
    } catch (err: unknown) {
      setDocError(err instanceof Error ? err.message : 'Unable to answer question.');
    } finally {
      setDocQaLoading(false);
    }
  };

  const handleSaveDocToFirestore = async () => {
    if (!docAnalysis || !user) return;
    setFirestoreError(null);
    try {
      const saved = await saveDocAnalysisNote(user.uid, {
        fileName: docAnalysis.fileName,
        mimeType: docAnalysis.mimeType,
        gstin: profile.gstin,
        summary: docAnalysis.summary,
        keyPoints: docAnalysis.keyPoints,
      });
      setSavedAnalyses((prev) => [saved, ...prev]);
      setDocSavedFlag(true);
    } catch (err: unknown) {
      setFirestoreError(err instanceof Error ? err.message : 'Failed to save to Firestore.');
    }
  };

  const handleSemanticSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!semQuery.trim() && !semMediaFile) {
      setSemError('Enter search text or attach an image/audio clip.');
      return;
    }
    setSemLoading(true);
    setSemError(null);
    try {
      const form = new FormData();
      form.append('query', semQuery.trim());
      form.append('scope', semScope);
      if (profile.gstin) form.append('gstin', profile.gstin);
      if (semMediaFile) form.append('media', semMediaFile);

      const res = await authFetch('/api/ai/search/semantic', {
        method: 'POST',
        body: form,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Semantic search failed.');
      }
      setSemMatches(Array.isArray(data.matches) ? data.matches : []);
      setSemDims(Number(data.dimensions ?? 0));
    } catch (err: unknown) {
      setSemError(err instanceof Error ? err.message : 'Semantic search failed.');
    } finally {
      setSemLoading(false);
    }
  };

  const handleCircularSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!circQuery.trim()) {
      setCircError('Enter a GST circular, tax rate, or due date question.');
      return;
    }
    setCircLoading(true);
    setCircError(null);
    try {
      const res = await authFetch('/api/ai/search/circulars', {
        method: 'POST',
        body: JSON.stringify({
          query: circQuery.trim(),
          gstin: profile.gstin || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Circular search failed.');
      }
      setCircResult({
        query: data.query,
        answer: data.answer,
        sources: Array.isArray(data.sources) ? data.sources : [],
      });
    } catch (err: unknown) {
      setCircError(err instanceof Error ? err.message : 'Circular search failed.');
    } finally {
      setCircLoading(false);
    }
  };

  const handleEvaluateDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!decDesc.trim() && !decAttachment) {
      setDecError('Enter an expense description or attach a supporting bill image/PDF.');
      return;
    }
    setDecLoading(true);
    setDecError(null);
    try {
      const form = new FormData();
      form.append('description', decDesc.trim());
      if (decVendor.trim()) form.append('vendorName', decVendor.trim());
      if (decHsn.trim()) form.append('hsnOrSac', decHsn.trim());
      if (decAmount.trim()) form.append('amountInr', decAmount.trim());
      if (profile.gstin) form.append('gstin', profile.gstin);
      if (decAttachment) form.append('attachment', decAttachment);

      const res = await authFetch('/api/ai/decisions/evaluate', {
        method: 'POST',
        body: form,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Decision evaluation failed.');
      }
      setDecResult(data.evaluation);
    } catch (err: unknown) {
      setDecError(err instanceof Error ? err.message : 'Decision evaluation failed.');
    } finally {
      setDecLoading(false);
    }
  };

  const play24kHzPcmChunk = (ctx: AudioContext, base64Audio: string) => {
    const float32 = base64ToInt16Pcm(base64Audio);
    if (float32.length === 0) return;
    const buffer = ctx.createBuffer(1, float32.length, 24000);
    buffer.copyToChannel(float32, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt = Math.max(now, nextStartTimeRef.current);
    source.start(startAt);
    nextStartTimeRef.current = startAt + buffer.duration;

    activeSourcesRef.current.add(source);
    source.onended = () => {
      activeSourcesRef.current.delete(source);
    };
  };

  const startLiveTranslation = async () => {
    if (isTranslating) {
      stopLiveTranslation();
      return;
    }
    setTranslateError(null);
    setTranslateStatus('connecting');
    setInputTranscript('');
    setOutputTranscript('');

    try {
      void syncUserPrivateProfile(user, targetLang).catch(() => {});

      const idToken = await user.getIdToken();
      const inputCtx = new AudioContext({ sampleRate: 16000 });
      const outputCtx = new AudioContext({ sampleRate: 24000 });
      inputCtxRef.current = inputCtx;
      outputCtxRef.current = outputCtx;
      nextStartTimeRef.current = outputCtx.currentTime;

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws/live-translate?token=${encodeURIComponent(idToken)}&targetLang=${encodeURIComponent(targetLang)}&voice=${encodeURIComponent(selectedVoice)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        setIsTranslating(true);
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as {
            ready?: boolean;
            inputTranscript?: string;
            outputTranscript?: string;
            audio?: string;
            interrupted?: boolean;
            error?: string;
            closed?: boolean;
          };

          if (msg.ready) {
            setTranslateStatus('live');
          }
          if (msg.error) {
            setTranslateError(msg.error);
            stopLiveTranslation();
            return;
          }
          if (msg.inputTranscript) {
            setInputTranscript((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${msg.inputTranscript}`);
          }
          if (msg.outputTranscript) {
            setOutputTranscript((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${msg.outputTranscript}`);
          }
          if (msg.interrupted) {
            for (const src of activeSourcesRef.current) {
              try {
                src.stop();
              } catch {}
            }
            activeSourcesRef.current.clear();
            if (outputCtxRef.current) {
              nextStartTimeRef.current = outputCtxRef.current.currentTime;
            }
          }
          if (msg.audio && outputCtxRef.current) {
            play24kHzPcmChunk(outputCtxRef.current, msg.audio);
          }
          if (msg.closed) {
            stopLiveTranslation();
          }
        } catch {
          // Ignore malformed control packet
        }
      };

      ws.onerror = () => {
        setTranslateError('WebSocket connection error during live translation.');
        stopLiveTranslation();
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          stopLiveTranslation();
        }
      };

      const source = inputCtx.createMediaStreamSource(stream);
      const processor = inputCtx.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;
      source.connect(processor);
      processor.connect(inputCtx.destination);

      processor.onaudioprocess = (e) => {
        const socket = wsRef.current;
        if (!socket || socket.readyState !== WebSocket.OPEN) return;
        const base64 = pcmFloat32ToBase64(e.inputBuffer.getChannelData(0));
        socket.send(JSON.stringify({ audio: base64 }));
      };
    } catch (err: unknown) {
      setTranslateError(
        err instanceof Error
          ? err.message
          : 'Microphone access or live translation setup failed.',
      );
      stopLiveTranslation();
    }
  };

  const handleSaveComplianceNoteToFirestore = async (payload: {
    title: string;
    category: 'CIRCULAR' | 'DECISION' | 'GENERAL' | 'TRANSLATION';
    body: string;
    verdict?: string;
  }) => {
    setFirestoreError(null);
    try {
      const saved = await saveComplianceNote(user.uid, {
        gstin: profile.gstin,
        title: payload.title,
        category: payload.category,
        body: payload.body,
        verdict: payload.verdict,
      });
      setSavedNotes((prev) => [saved, ...prev]);
    } catch (err: unknown) {
      setFirestoreError(err instanceof Error ? err.message : 'Unable to save note.');
    }
  };

  const handleManualNoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteTitle.trim() || !noteBody.trim()) return;
    setNoteSaving(true);
    try {
      await handleSaveComplianceNoteToFirestore({
        title: noteTitle.trim(),
        category: 'GENERAL',
        body: noteBody.trim(),
      });
      setNoteTitle('');
      setNoteBody('');
    } finally {
      setNoteSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header + Segmented Controls */}
      <section className="glass-panel rounded-xl p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">AI Compliance Copilot</h1>
            <p className="text-xs text-slate-600 mt-1">
              Document intelligence, multimodal search, live CBIC circular grounding, calibrated ITC decisions, and real-time voice interpretation.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg shrink-0">
            {[
              { id: 'docs', label: 'Doc Analyzer' },
              { id: 'search', label: 'Smart Search' },
              { id: 'decisions', label: 'ITC Decisions' },
              { id: 'translate', label: 'Live Translate' },
              { id: 'notes', label: `Saved Notes (${savedNotes.length + savedAnalyses.length})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id as HubSubTab)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  subTab === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {firestoreError && (
          <div className="px-4 py-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg break-words">
            {firestoreError}
          </div>
        )}
      </section>

      {/* TAB 1: Document Analyzer */}
      {subTab === 'docs' && (
        <section className="glass-panel rounded-xl p-6 space-y-6">
          <form onSubmit={handleAnalyzeDoc} className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
            <div className="md:col-span-5 space-y-1.5">
              <label className="block text-xs font-medium text-slate-700">
                Document File (.pdf, .docx, .xlsx, .pptx)
              </label>
              <label className="flex items-center gap-2.5 px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg cursor-pointer hover:border-slate-300">
                <Upload className="w-4 h-4 text-slate-500 shrink-0" />
                <span className="truncate text-slate-700">
                  {docFile ? `${docFile.name} (${(docFile.size / 1024).toFixed(0)} KB)` : 'Choose PDF, Word, Excel, or PowerPoint'}
                </span>
                <input
                  type="file"
                  accept=".pdf,.docx,.xlsx,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation"
                  onChange={(e) => {
                    setDocFile(e.target.files?.[0] ?? null);
                    setDocError(null);
                  }}
                  className="hidden"
                />
              </label>
            </div>
            <div className="md:col-span-5 space-y-1.5">
              <label className="block text-xs font-medium text-slate-700">
                Extraction Focus (Optional)
              </label>
              <input
                type="text"
                value={docFocus}
                onChange={(e) => setDocFocus(e.target.value)}
                placeholder="e.g. Summarize ASMT-10 notice discrepancies or extract HSN totals"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-slate-400"
              />
            </div>
            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={docLoading}
                className="w-full px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
              >
                {docLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5" />}
                <span>{docLoading ? 'Analyzing...' : 'Analyze File'}</span>
              </button>
            </div>
          </form>

          {docError && (
            <div className="px-4 py-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {docError}
            </div>
          )}

          {docAnalysis && (
            <div className="space-y-6 pt-4 border-t border-slate-200/80">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <span>{docAnalysis.documentType}</span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{docAnalysis.fileName}</span>
                  </div>
                  <h2 className="text-base font-semibold text-slate-900 mt-0.5">{docAnalysis.title}</h2>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSaveDocToFirestore()}
                  disabled={docSavedFlag}
                  className="px-3.5 py-1.5 text-xs font-medium bg-white border border-slate-200 text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-60 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {docSavedFlag ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> : <BookmarkCheck className="w-3.5 h-3.5" />}
                  <span>{docSavedFlag ? 'Saved to Workspace' : 'Save Summary'}</span>
                </button>
              </div>

              <p className="text-sm text-slate-700 leading-relaxed">{docAnalysis.summary}</p>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-slate-900">Key Points</h3>
                  <ul className="space-y-1.5 text-xs text-slate-700 list-disc pl-4">
                    {docAnalysis.keyPoints.map((pt, i) => (
                      <li key={i}>{pt}</li>
                    ))}
                  </ul>
                </div>
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-slate-900">Structured Extracted Fields</h3>
                  {docAnalysis.extractedFields.length === 0 ? (
                    <p className="text-xs text-slate-500">No tabular key-value fields extracted.</p>
                  ) : (
                    <div className="border border-slate-200/80 rounded-lg overflow-hidden bg-white/70">
                      <table className="w-full text-xs">
                        <tbody>
                          {docAnalysis.extractedFields.map((field, idx) => (
                            <tr key={idx} className="border-b border-slate-100 last:border-0">
                              <td className="px-3 py-2 font-medium text-slate-600 w-2/5">{field.label}</td>
                              <td className="px-3 py-2 text-slate-900 font-mono tabular-nums">{field.value}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>

              {docAnalysis.complianceRisks.length > 0 && (
                <div className="space-y-2 pt-3 border-t border-slate-200/60">
                  <h3 className="text-xs font-semibold text-amber-800">Compliance Risks & Action Items</h3>
                  <ul className="space-y-1 text-xs text-slate-700 list-disc pl-4">
                    {docAnalysis.complianceRisks.map((risk, i) => (
                      <li key={i}>{risk}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Grounded Follow-up Q&A */}
              <div className="pt-4 border-t border-slate-200/80 space-y-3">
                <h3 className="text-xs font-semibold text-slate-900">Ask a Question Grounded in This File</h3>
                <form onSubmit={handleAskDoc} className="flex gap-2">
                  <input
                    type="text"
                    value={docQuestion}
                    onChange={(e) => setDocQuestion(e.target.value)}
                    placeholder="Ask about specific clauses, totals, dates, or line items inside this file..."
                    className="flex-1 px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-slate-400"
                  />
                  <button
                    type="submit"
                    disabled={docQaLoading || !docQuestion.trim()}
                    className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    {docQaLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    <span>Ask File</span>
                  </button>
                </form>
                {docQaHistory.length > 0 && (
                  <div className="space-y-2">
                    {docQaHistory.map((item, idx) => (
                      <div key={idx} className="p-3 bg-white/70 border border-slate-200/70 rounded-lg space-y-1 text-xs">
                        <p className="font-medium text-slate-900">Q: {item.q}</p>
                        <p className="text-slate-700 whitespace-pre-wrap leading-relaxed">{item.a}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* TAB 2: Smart Search & Google Search Grounding */}
      {subTab === 'search' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          {/* Left: Multimodal Semantic Search (gemini-embedding-2) */}
          <section className="glass-panel rounded-xl p-6 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Multimodal Semantic Matcher</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Rank Cloud SQL invoices and GST rules by cosine similarity using text, images, or audio clips.
              </p>
            </div>
            <form onSubmit={handleSemanticSearch} className="space-y-3">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={semQuery}
                  onChange={(e) => setSemQuery(e.target.value)}
                  placeholder="e.g. cloud hosting consulting 18% RCM or freight logistics"
                  className="flex-1 px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-slate-400"
                />
                <select
                  value={semScope}
                  onChange={(e) => setSemScope(e.target.value as 'ALL' | 'INVOICES' | 'KNOWLEDGE')}
                  className="px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-lg"
                >
                  <option value="ALL">All Records</option>
                  <option value="INVOICES">My Invoices</option>
                  <option value="KNOWLEDGE">GST Rules & HSN</option>
                </select>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg cursor-pointer hover:bg-slate-50">
                  <Upload className="w-3.5 h-3.5 text-slate-500" />
                  <span className="truncate max-w-[200px]">
                    {semMediaFile ? semMediaFile.name : 'Optional image or audio query'}
                  </span>
                  <input
                    type="file"
                    accept="image/*,audio/*"
                    onChange={(e) => setSemMediaFile(e.target.files?.[0] ?? null)}
                    className="hidden"
                  />
                </label>
                <button
                  type="submit"
                  disabled={semLoading}
                  className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  {semLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                  <span>{semLoading ? 'Matching...' : 'Match Embeddings'}</span>
                </button>
              </div>
            </form>

            {semError && (
              <div className="px-3 py-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
                {semError}
              </div>
            )}

            {semMatches.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-200/70">
                <div className="text-xs text-slate-500 flex items-center justify-between">
                  <span>Top ranked matches</span>
                  <span className="font-mono tabular-nums">{semDims}d vectors</span>
                </div>
                {semMatches.map((m) => (
                  <div key={m.id} className="p-3 bg-white/75 border border-slate-200/70 rounded-lg space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900">{m.title}</span>
                      <span className="text-xs font-mono tabular-nums text-indigo-700 shrink-0">
                        {(m.score * 100).toFixed(1)}% match
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500">{m.subtitle}</p>
                    <p className="text-xs text-slate-700 line-clamp-2">{m.text}</p>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Right: Live Google Search Grounding for CBIC Circulars */}
          <section className="glass-panel rounded-xl p-6 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">CBIC Circular & Rate Search</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Live Google Search grounding for recent GST notifications, Council rate changes, and filing deadlines.
              </p>
            </div>
            <form onSubmit={handleCircularSearch} className="flex gap-2">
              <input
                type="text"
                value={circQuery}
                onChange={(e) => setCircQuery(e.target.value)}
                placeholder="e.g. Latest CBIC circular on GSTR-2B IMS or Section 17(5) rules"
                className="flex-1 px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-slate-400"
              />
              <button
                type="submit"
                disabled={circLoading}
                className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                {circLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Globe className="w-3.5 h-3.5" />}
                <span>{circLoading ? 'Searching...' : 'Search Web'}</span>
              </button>
            </form>

            {circError && (
              <div className="px-3 py-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
                {circError}
              </div>
            )}

            {circResult && (
              <div className="space-y-4 pt-2 border-t border-slate-200/70">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 truncate">{circResult.query}</span>
                  <button
                    type="button"
                    onClick={() =>
                      void handleSaveComplianceNoteToFirestore({
                        title: `Circular Search: ${circResult.query}`,
                        category: 'CIRCULAR',
                        body: circResult.answer,
                        verdict: `${circResult.sources.length} cited sources`,
                      })
                    }
                    className="px-2.5 py-1 text-xs font-medium bg-white border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Save to Notes
                  </button>
                </div>
                <div className="text-xs text-slate-700 whitespace-pre-wrap leading-relaxed">
                  {circResult.answer}
                </div>
                {circResult.sources.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-slate-200/60">
                    <h3 className="text-xs font-semibold text-slate-700">Grounded Sources</h3>
                    <ul className="space-y-1">
                      {circResult.sources.map((src, idx) => (
                        <li key={idx}>
                          <a
                            href={src.uri}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 text-xs text-indigo-700 hover:underline break-all"
                          >
                            <ExternalLink className="w-3 h-3 shrink-0" />
                            <span>{src.title}</span>
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 3: Calibrated ITC & RCM Decisions (gemini-decision-1) */}
      {subTab === 'decisions' && (
        <section className="glass-panel rounded-xl p-6 space-y-6">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Calibrated ITC & Compliance Triage</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Evaluate Section 16 eligibility, Section 17(5) blocked credits, RCM applicability, bucket routing, and audit risk scores.
            </p>
          </div>
          <form onSubmit={handleEvaluateDecision} className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div className="md:col-span-6 space-y-1.5">
              <label className="block text-xs font-medium text-slate-700">Supply / Expense Description</label>
              <input
                type="text"
                value={decDesc}
                onChange={(e) => setDecDesc(e.target.value)}
                placeholder="e.g. Employee team lunch catering or GTA road freight transport or office server rack"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-slate-400"
              />
            </div>
            <div className="md:col-span-2 space-y-1.5">
              <label className="block text-xs font-medium text-slate-700">HSN / SAC</label>
              <input
                type="text"
                value={decHsn}
                onChange={(e) => setDecHsn(e.target.value)}
                placeholder="e.g. 9965"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg font-mono focus:outline-none focus:border-slate-400"
              />
            </div>
            <div className="md:col-span-2 space-y-1.5">
              <label className="block text-xs font-medium text-slate-700">Vendor</label>
              <input
                type="text"
                value={decVendor}
                onChange={(e) => setDecVendor(e.target.value)}
                placeholder="Vendor name"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-slate-400"
              />
            </div>
            <div className="md:col-span-2 space-y-1.5">
              <label className="block text-xs font-medium text-slate-700">Amount (INR)</label>
              <input
                type="text"
                value={decAmount}
                onChange={(e) => setDecAmount(e.target.value)}
                placeholder="25000"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg font-mono tabular-nums focus:outline-none focus:border-slate-400"
              />
            </div>
            <div className="md:col-span-9 flex items-center gap-3">
              <label className="inline-flex items-center gap-2 px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg cursor-pointer hover:bg-slate-50">
                <Upload className="w-3.5 h-3.5 text-slate-500" />
                <span>{decAttachment ? decAttachment.name : 'Optional supporting bill image or PDF'}</span>
                <input
                  type="file"
                  accept="image/*,.pdf,application/pdf"
                  onChange={(e) => setDecAttachment(e.target.files?.[0] ?? null)}
                  className="hidden"
                />
              </label>
            </div>
            <div className="md:col-span-3 flex justify-end">
              <button
                type="submit"
                disabled={decLoading}
                className="w-full px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
              >
                {decLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Scale className="w-3.5 h-3.5" />}
                <span>{decLoading ? 'Evaluating...' : 'Score & Classify'}</span>
              </button>
            </div>
          </form>

          {decError && (
            <div className="px-4 py-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {decError}
            </div>
          )}

          {decResult && (
            <div className="space-y-4 pt-4 border-t border-slate-200/80">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900">Calibrated Decision Matrix</h3>
                <button
                  type="button"
                  onClick={() =>
                    void handleSaveComplianceNoteToFirestore({
                      title: `ITC Decision: ${decDesc || 'Uploaded Bill'}`,
                      category: 'DECISION',
                      body: `Bucket: ${decResult.recommendedBucket.choice.toUpperCase()} · Business Input P=${(decResult.isBusinessInput.probability * 100).toFixed(1)}% · Sec 17(5) P=${(decResult.sec175Blocked.probability * 100).toFixed(1)}% · RCM P=${(decResult.rcmApplicable.probability * 100).toFixed(1)}% · ${decResult.auditRisk.topLabel}`,
                      verdict: `${decResult.recommendedBucket.choice.toUpperCase()} (${(decResult.recommendedBucket.confidence * 100).toFixed(0)}%)`,
                    })
                  }
                  className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                >
                  Save Decision to Notes
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                <div className="p-4 bg-white/80 border border-slate-200/80 rounded-lg space-y-1">
                  <span className="text-[11px] text-slate-500">Recommended Bucket</span>
                  <div className="text-base font-semibold text-slate-900 uppercase">
                    {decResult.recommendedBucket.choice}
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-600">
                    Confidence {(decResult.recommendedBucket.confidence * 100).toFixed(1)}%
                  </div>
                </div>
                <div className="p-4 bg-white/80 border border-slate-200/80 rounded-lg space-y-1">
                  <span className="text-[11px] text-slate-500">Business Input (Sec 16)</span>
                  <div className={`text-base font-semibold ${decResult.isBusinessInput.passed ? 'text-emerald-700' : 'text-red-700'}`}>
                    {decResult.isBusinessInput.passed ? 'Eligible' : 'Non-Business'}
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-600">
                    P(yes) = {(decResult.isBusinessInput.probability * 100).toFixed(1)}%
                  </div>
                </div>
                <div className="p-4 bg-white/80 border border-slate-200/80 rounded-lg space-y-1">
                  <span className="text-[11px] text-slate-500">Blocked Credit (Sec 17(5))</span>
                  <div className={`text-base font-semibold ${decResult.sec175Blocked.flagged ? 'text-red-700' : 'text-emerald-700'}`}>
                    {decResult.sec175Blocked.flagged ? 'Blocked Trigger' : 'Clear'}
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-600">
                    P(blocked) = {(decResult.sec175Blocked.probability * 100).toFixed(1)}%
                  </div>
                </div>
                <div className="p-4 bg-white/80 border border-slate-200/80 rounded-lg space-y-1">
                  <span className="text-[11px] text-slate-500">Reverse Charge (Sec 9(3))</span>
                  <div className={`text-base font-semibold ${decResult.rcmApplicable.flagged ? 'text-amber-700' : 'text-slate-800'}`}>
                    {decResult.rcmApplicable.flagged ? 'RCM Triggered' : 'Forward Charge'}
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-600">
                    P(RCM) = {(decResult.rcmApplicable.probability * 100).toFixed(1)}%
                  </div>
                </div>
                <div className="p-4 bg-white/80 border border-slate-200/80 rounded-lg space-y-1">
                  <span className="text-[11px] text-slate-500">Audit Risk Rubric</span>
                  <div className="text-base font-semibold font-mono tabular-nums text-slate-900">
                    {decResult.auditRisk.score.toFixed(2)} / 3.00
                  </div>
                  <div className="text-[11px] text-slate-600 line-clamp-2">
                    {decResult.auditRisk.topLabel}
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* TAB 4: Live Speech-to-Speech Translation (gemini-4-live-translate) */}
      {subTab === 'translate' && (
        <section className="glass-panel rounded-xl p-6 space-y-6">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Live Multilingual Vendor & Client Interpreter</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Real-time 16kHz speech-to-24kHz audio translation across regional Indian and international languages.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <select
                value={targetLang}
                disabled={isTranslating}
                onChange={(e) => setTargetLang(e.target.value)}
                className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg disabled:opacity-60"
              >
                {TARGET_LANGUAGES.map((lang) => (
                  <option key={lang.code} value={lang.code}>
                    Target: {lang.label}
                  </option>
                ))}
              </select>
              <select
                value={selectedVoice}
                disabled={isTranslating}
                onChange={(e) => setSelectedVoice(e.target.value)}
                className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg disabled:opacity-60 max-w-[180px]"
              >
                <option value="MIRROR">Voice: Mirror Speaker</option>
                {presetVoices.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.displayName} {v.languageCode ? `(${v.languageCode})` : ''}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void startLiveTranslation()}
                className={`px-4 py-2 text-xs font-medium rounded-lg inline-flex items-center gap-2 whitespace-nowrap cursor-pointer ${
                  isTranslating
                    ? 'bg-red-600 text-white hover:bg-red-700'
                    : 'bg-slate-900 text-white hover:bg-slate-800'
                }`}
              >
                {isTranslating ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                <span>
                  {translateStatus === 'connecting'
                    ? 'Connecting...'
                    : isTranslating
                      ? 'Stop Session'
                      : 'Start Live Translation'}
                </span>
              </button>
            </div>
          </div>

          {translateError && (
            <div className="px-4 py-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {translateError}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="p-4 bg-white/75 border border-slate-200/80 rounded-lg space-y-2 min-h-[180px]">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span className="font-medium text-slate-700">Spoken Input Transcript</span>
                <span>{translateStatus === 'live' ? 'Listening (16kHz PCM)' : 'Idle'}</span>
              </div>
              <p className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
                {inputTranscript || 'Start a live session and speak into your microphone to hear and transcribe the translation.'}
              </p>
            </div>
            <div className="p-4 bg-white/75 border border-slate-200/80 rounded-lg space-y-2 min-h-[180px]">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span className="font-medium text-slate-700">Translated Audio Transcript ({targetLang.toUpperCase()})</span>
                <span>24kHz PCM Playback</span>
              </div>
              <p className="text-sm text-slate-900 whitespace-pre-wrap leading-relaxed">
                {outputTranscript || 'Translated speech output and text transcript will appear here in real time.'}
              </p>
            </div>
          </div>

          {(inputTranscript || outputTranscript) && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() =>
                  void handleSaveComplianceNoteToFirestore({
                    title: `Call Translation (${targetLang.toUpperCase()})`,
                    category: 'TRANSLATION',
                    body: `Input:\n${inputTranscript}\n\nTranslated (${targetLang}):\n${outputTranscript}`,
                    verdict: targetLang.toUpperCase(),
                  })
                }
                className="px-3.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Save Transcript to Notes
              </button>
            </div>
          )}
        </section>
      )}

      {/* TAB 5: Firestore Workspace Persistence */}
      {subTab === 'notes' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-5 glass-panel rounded-xl p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">Log Compliance Note</h2>
            <form onSubmit={handleManualNoteSubmit} className="space-y-3">
              <input
                type="text"
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
                maxLength={180}
                placeholder="Note title (e.g. Q3 GSTR-2B supplier follow-up)"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-slate-400"
              />
              <textarea
                value={noteBody}
                onChange={(e) => setNoteBody(e.target.value)}
                maxLength={4000}
                rows={4}
                placeholder="Write compliance findings, audit trail notes, or vendor instructions..."
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-slate-400"
              />
              <button
                type="submit"
                disabled={noteSaving || !noteTitle.trim() || !noteBody.trim()}
                className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                {noteSaving ? 'Saving...' : 'Save Note'}
              </button>
            </form>

            <div className="pt-4 border-t border-slate-200/80 space-y-3">
              <h3 className="text-xs font-semibold text-slate-900">
                Saved Document Analyses ({savedAnalyses.length})
              </h3>
              {savedAnalyses.length === 0 ? (
                <p className="text-xs text-slate-500">No document analyses saved yet.</p>
              ) : (
                <div className="space-y-2">
                  {savedAnalyses.map((docItem) => (
                    <div key={docItem.id} className="p-3 bg-white/75 border border-slate-200/80 rounded-lg space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 truncate">{docItem.fileName}</span>
                        <button
                          type="button"
                          onClick={() =>
                            void deleteDocAnalysisNote(user.uid, docItem.id).then(() =>
                              setSavedAnalyses((prev) => prev.filter((x) => x.id !== docItem.id)),
                            )
                          }
                          aria-label="Delete saved document analysis"
                          className="text-slate-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <p className="text-xs text-slate-600 line-clamp-3">{docItem.summary}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          <section className="lg:col-span-7 glass-panel rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">
                Saved Compliance Notes ({savedNotes.length})
              </h2>
              {isLoadingNotes && <Loader2 className="w-4 h-4 animate-spin text-slate-400" />}
            </div>
            {savedNotes.length === 0 ? (
              <p className="text-xs text-slate-500">
                Save circular lookups, ITC decision evaluations, call transcripts, or manual notes to track them across sessions.
              </p>
            ) : (
              <div className="space-y-3">
                {savedNotes.map((note) => (
                  <div key={note.id} className="p-4 bg-white/75 border border-slate-200/80 rounded-lg space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2 text-[11px] text-slate-500">
                          <span>{note.category}</span>
                          <span aria-hidden="true">·</span>
                          <span>{note.status}</span>
                          {note.verdict && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-medium text-slate-700">{note.verdict}</span>
                            </>
                          )}
                        </div>
                        <h3 className="text-sm font-semibold text-slate-900 mt-0.5">{note.title}</h3>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {note.status === 'OPEN' && (
                          <button
                            type="button"
                            onClick={() =>
                              void archiveComplianceNote(user.uid, note.id).then(() =>
                                setSavedNotes((prev) =>
                                  prev.map((n) => (n.id === note.id ? { ...n, status: 'ARCHIVED' } : n)),
                                ),
                              )
                            }
                            title="Lock and archive note"
                            className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                          >
                            <Archive className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            void deleteComplianceNote(user.uid, note.id).then(() =>
                              setSavedNotes((prev) => prev.filter((n) => n.id !== note.id)),
                            )
                          }
                          title="Delete note"
                          className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-slate-700 whitespace-pre-wrap leading-relaxed">{note.body}</p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
