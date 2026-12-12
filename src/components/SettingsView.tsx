import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Download,
  ExternalLink,
  FileCode2,
  HardDrive,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { isValidGstin } from '../../server/tax_engine/validators.ts';
import { decodeGstin } from '../../server/tax_engine/gstinDecoder.ts';
import { authFetch } from '../lib/firebase.ts';
import {
  createVerifiedBackupBundle,
  loadSnapshotFromLocalBrowserDb,
  saveBundleToPcFile,
  saveSnapshotToLocalBrowserDb,
  verifyBackupBundle,
  type LocalBackupBundle,
} from '../lib/localBackup.ts';
import {
  deleteDriveBackup,
  downloadDriveBackup,
  listDriveBackups,
  uploadBackupToDrive,
  type DriveBackupFile,
} from '../lib/googleDriveBackup.ts';
import type {
  AatoBand,
  AuditEvent,
  ConnectorStatusResponse,
  FilingScheme,
  GstinLookupResponse,
  GstinProfile,
} from '../types/gst.ts';
import { GoogleSignInButton } from './GoogleSignInButton.tsx';

interface SettingsViewProps {
  profiles: GstinProfile[];
  activeGstin: string;
  isSignedIn: boolean;
  userEmail: string | null;
  driveAccessToken: string | null;
  idleRemainingSec: number;
  isLoadingProfiles: boolean;
  profilesError: string | null;
  onSelectActiveGstin: (gstin: string) => void;
  onProfilesChanged: () => Promise<void>;
  onSignIn: () => Promise<void>;
  onConnectDrive: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

type PendingConfirmation =
  | { kind: 'restore-pc'; bundle: LocalBackupBundle; fileName: string }
  | { kind: 'restore-drive'; file: DriveBackupFile }
  | { kind: 'delete-drive'; file: DriveBackupFile }
  | { kind: 'delete-profile'; profile: GstinProfile };

function formatCountdown(totalSec: number): string {
  const clamped = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function SettingsView({
  profiles,
  activeGstin,
  isSignedIn,
  userEmail,
  driveAccessToken,
  idleRemainingSec,
  isLoadingProfiles,
  profilesError,
  onSelectActiveGstin,
  onProfilesChanged,
  onSignIn,
  onConnectDrive,
  onSignOut,
}: SettingsViewProps) {
  const [formMode, setFormMode] = useState<'edit' | 'create'>('edit');
  const [gstinInput, setGstinInput] = useState(activeGstin);
  const [legalNameInput, setLegalNameInput] = useState('');
  const [stateCodeInput, setStateCodeInput] = useState('07');
  const [filingSchemeInput, setFilingSchemeInput] = useState<FilingScheme>('QRMP');
  const [aatoBandInput, setAatoBandInput] = useState<AatoBand>('UPTO_5CR');

  const [lookupPending, setLookupPending] = useState(false);
  const [lookupResult, setLookupResult] = useState<GstinLookupResponse | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);

  const [savePending, setSavePending] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [localSnapshot, setLocalSnapshot] = useState<LocalBackupBundle | null>(null);
  const [driveFiles, setDriveFiles] = useState<DriveBackupFile[]>([]);
  const [loadingDriveFiles, setLoadingDriveFiles] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null,
  );
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);

  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [auditEntityFilter, setAuditEntityFilter] = useState<string>('ALL');
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [exportingAuditFormat, setExportingAuditFormat] = useState<'csv' | 'json' | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditExportSuccess, setAuditExportSuccess] = useState<string | null>(null);

  const [connectorStatus, setConnectorStatus] = useState<ConnectorStatusResponse | null>(null);
  const [probeResult, setProbeResult] = useState<{ type: 'ok' | 'warn'; text: string } | null>(null);
  const [probingSource, setProbingSource] = useState<'OFFLINE' | 'GSP' | null>(null);

  const restoreFileInputRef = useRef<HTMLInputElement | null>(null);

  const syncFormFromProfile = (profile: GstinProfile) => {
    setFormMode('edit');
    setGstinInput(profile.gstin);
    setLegalNameInput(profile.legal_name);
    setStateCodeInput(profile.state_code);
    setFilingSchemeInput(profile.filing_scheme);
    setAatoBandInput(profile.aato_band);
    setSaveMessage(null);
    setLookupResult(null);
    setLookupError(null);
  };

  useEffect(() => {
    if (profiles.length === 0) {
      setFormMode('create');
      return;
    }
    if (formMode === 'edit') {
      const target = profiles.find((p) => p.gstin === activeGstin) ?? profiles[0];
      if (target) {
        setGstinInput(target.gstin);
        setLegalNameInput(target.legal_name);
        setStateCodeInput(target.state_code);
        setFilingSchemeInput(target.filing_scheme);
        setAatoBandInput(target.aato_band);
      }
    }
  }, [activeGstin, profiles, formMode]);

  const loadLocalSnapshotMeta = async () => {
    try {
      const snap = await loadSnapshotFromLocalBrowserDb();
      setLocalSnapshot(snap);
    } catch {
      setLocalSnapshot(null);
    }
  };

  useEffect(() => {
    void loadLocalSnapshotMeta();
  }, []);

  const loadDriveFilesList = async () => {
    if (!driveAccessToken) {
      setDriveFiles([]);
      return;
    }
    setLoadingDriveFiles(true);
    try {
      const files = await listDriveBackups(driveAccessToken);
      setDriveFiles(files);
    } catch (err: unknown) {
      setBackupMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to list Google Drive backups.',
      });
    } finally {
      setLoadingDriveFiles(false);
    }
  };

  useEffect(() => {
    void loadDriveFilesList();
  }, [driveAccessToken]);

  const loadSettingsMeta = async (entityFilter = auditEntityFilter) => {
    if (!isSignedIn) {
      return;
    }
    setLoadingAudit(true);
    setAuditError(null);
    try {
      const auditParams = new URLSearchParams({ limit: '50' });
      if (entityFilter !== 'ALL') {
        auditParams.set('entity_type', entityFilter);
      }
      const [auditRes, connRes] = await Promise.all([
        authFetch(`/api/audit-events?${auditParams.toString()}`),
        authFetch('/api/connector/status'),
      ]);
      const auditData = await auditRes.json();
      if (!auditRes.ok) {
        throw new Error(auditData.error || 'Failed to load audit events.');
      }
      setAuditEvents(auditData.events ?? []);

      if (connRes.ok) {
        const connData = await connRes.json();
        setConnectorStatus(connData);
      }
    } catch (err: unknown) {
      setAuditError(err instanceof Error ? err.message : 'Unable to fetch audit events.');
    } finally {
      setLoadingAudit(false);
    }
  };

  useEffect(() => {
    void loadSettingsMeta(auditEntityFilter);
  }, [isSignedIn, auditEntityFilter]);

  const handleExportAuditLog = async (format: 'csv' | 'json') => {
    if (!isSignedIn) return;
    setExportingAuditFormat(format);
    setAuditError(null);
    setAuditExportSuccess(null);
    try {
      const params = new URLSearchParams({ format, limit: '5000' });
      if (auditEntityFilter !== 'ALL') {
        params.set('entity_type', auditEntityFilter);
      }
      const res = await authFetch(`/api/audit-events/export?${params.toString()}`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Failed to export audit log as ${format.toUpperCase()}.`);
      }

      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') ?? '';
      const match = disposition.match(/filename="([^"]+)"/);
      const dateStamp = new Date().toISOString().slice(0, 10);
      const fallbackName = `gst_ledger_audit_log_${dateStamp}.${format}`;
      const filename = match?.[1] ?? fallbackName;

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);

      setAuditExportSuccess(`Downloaded compliance audit log "${filename}".`);
    } catch (err: unknown) {
      setAuditError(err instanceof Error ? err.message : 'Failed to export audit log.');
    } finally {
      setExportingAuditFormat(null);
    }
  };

  const startCreateNew = () => {
    setFormMode('create');
    setGstinInput('');
    setLegalNameInput('');
    setStateCodeInput('');
    setFilingSchemeInput('QRMP');
    setAatoBandInput('UPTO_5CR');
    setSaveMessage(null);
    setLookupResult(null);
    setLookupError(null);
  };

  const handleGstinInputChange = (val: string) => {
    const upper = val.toUpperCase();
    setGstinInput(upper);
    setLookupResult(null);
    setLookupError(null);
    if (upper.length >= 2 && /^\d{2}/.test(upper)) {
      setStateCodeInput(upper.slice(0, 2));
    }
  };

  const handleFetchCompanyDetails = async () => {
    const normalizedGstin = gstinInput.trim().toUpperCase();
    if (!isValidGstin(normalizedGstin)) {
      setLookupError('Enter a valid 15-character GSTIN with a valid mod-36 check digit first.');
      return;
    }

    setLookupPending(true);
    setLookupError(null);
    try {
      const res = await authFetch('/api/gstin/lookup', {
        method: 'POST',
        body: JSON.stringify({ gstin: normalizedGstin }),
      });
      const data = (await res.json()) as GstinLookupResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'GSTIN lookup failed.');
      }
      setLookupResult(data);
      if (data.decoded.state_code) {
        setStateCodeInput(data.decoded.state_code);
      }
      if (data.existingProfile) {
        setLegalNameInput(data.existingProfile.legal_name);
        setFilingSchemeInput(data.existingProfile.filing_scheme);
        setAatoBandInput(data.existingProfile.aato_band);
      } else if (data.publicInfo?.legal_name) {
        setLegalNameInput(data.publicInfo.legal_name);
      } else if (data.publicInfo?.trade_name && !legalNameInput.trim()) {
        setLegalNameInput(data.publicInfo.trade_name);
      }
    } catch (err: unknown) {
      setLookupError(err instanceof Error ? err.message : 'Unable to fetch GSTIN details.');
    } finally {
      setLookupPending(false);
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setSaveMessage(null);

    const normalizedGstin = gstinInput.trim().toUpperCase();
    if (!isValidGstin(normalizedGstin)) {
      setSaveMessage({
        type: 'err',
        text: 'GSTIN failed 15-character format or mod-36 check-digit validation.',
      });
      return;
    }
    if (!legalNameInput.trim()) {
      setSaveMessage({ type: 'err', text: 'Legal name is required.' });
      return;
    }
    if (stateCodeInput.trim() !== normalizedGstin.slice(0, 2)) {
      setSaveMessage({
        type: 'err',
        text: `State code must match GSTIN prefix (${normalizedGstin.slice(0, 2)}).`,
      });
      return;
    }

    setSavePending(true);
    try {
      const endpoint =
        formMode === 'edit' ? `/api/profiles/${encodeURIComponent(normalizedGstin)}` : '/api/profiles';
      const method = formMode === 'edit' ? 'PUT' : 'POST';

      const res = await authFetch(endpoint, {
        method,
        body: JSON.stringify({
          gstin: normalizedGstin,
          legal_name: legalNameInput.trim(),
          state_code: stateCodeInput.trim(),
          filing_scheme: filingSchemeInput,
          aato_band: aatoBandInput,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to save GSTIN profile.');
      }

      onSelectActiveGstin(normalizedGstin);
      setFormMode('edit');
      await onProfilesChanged();
      await loadSettingsMeta();
      setSaveMessage({
        type: 'ok',
        text: data.created
          ? `Added company GSTIN profile ${normalizedGstin} and recorded audit event.`
          : `Updated company GSTIN profile ${normalizedGstin} and recorded field diffs in audit trail.`,
      });
    } catch (err: unknown) {
      setSaveMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save GSTIN profile.',
      });
    } finally {
      setSavePending(false);
    }
  };

  const buildCurrentBackupBundle = async (): Promise<LocalBackupBundle> => {
    const res = await authFetch('/api/backup/export');
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to export Cloud SQL snapshot.');
    }
    return createVerifiedBackupBundle({
      exportedBy: data.exportedBy ?? userEmail ?? 'operator',
      activeGstin,
      data: data.data,
    });
  };

  const handleSaveToLocalPc = async () => {
    if (!isSignedIn) return;
    setBackupBusy(true);
    setBackupMessage(null);
    try {
      const bundle = await buildCurrentBackupBundle();
      await saveSnapshotToLocalBrowserDb(bundle);
      setLocalSnapshot(bundle);
      const savedFileName = await saveBundleToPcFile(bundle);
      setBackupMessage({
        type: 'ok',
        text: `Saved SHA-256 verified snapshot to IndexedDB and downloaded "${savedFileName}" to your PC.`,
      });
    } catch (err: unknown) {
      setBackupMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save snapshot to local PC.',
      });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleLocalPcRestoreFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBackupMessage(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const check = await verifyBackupBundle(parsed);
      if (!check.valid) {
        setBackupMessage({ type: 'err', text: check.error });
        return;
      }
      await saveSnapshotToLocalBrowserDb(check.bundle);
      setLocalSnapshot(check.bundle);
      setPendingConfirmation({
        kind: 'restore-pc',
        bundle: check.bundle,
        fileName: file.name,
      });
    } catch (err: unknown) {
      setBackupMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Invalid backup JSON file.',
      });
    }
  };

  const handleBackupToDrive = async () => {
    if (!isSignedIn || !driveAccessToken) return;
    setBackupBusy(true);
    setBackupMessage(null);
    try {
      const bundle = await buildCurrentBackupBundle();
      await saveSnapshotToLocalBrowserDb(bundle);
      setLocalSnapshot(bundle);
      const uploaded = await uploadBackupToDrive(driveAccessToken, bundle);
      await loadDriveFilesList();
      setBackupMessage({
        type: 'ok',
        text: `Backed up verified snapshot "${uploaded.name}" to Google Drive folder "GST Ledger Backups".`,
      });
    } catch (err: unknown) {
      setBackupMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Google Drive upload failed.',
      });
    } finally {
      setBackupBusy(false);
    }
  };

  const executeConfirmedAction = async () => {
    const action = pendingConfirmation;
    if (!action) return;
    setPendingConfirmation(null);
    setBackupBusy(true);
    setBackupMessage(null);

    try {
      if (action.kind === 'restore-pc') {
        const res = await authFetch('/api/backup/restore-profiles', {
          method: 'POST',
          body: JSON.stringify({ gstin_profiles: action.bundle.data.gstin_profiles }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Restore failed.');
        await onProfilesChanged();
        await loadSettingsMeta();
        setBackupMessage({
          type: 'ok',
          text: `Verified and restored ${data.restoredCount} GSTIN company profiles from "${action.fileName}".`,
        });
      } else if (action.kind === 'restore-drive') {
        if (!driveAccessToken) throw new Error('Connect Google Drive first.');
        const raw = await downloadDriveBackup(driveAccessToken, action.file.id);
        const check = await verifyBackupBundle(raw);
        if (!check.valid) throw new Error(check.error);
        await saveSnapshotToLocalBrowserDb(check.bundle);
        setLocalSnapshot(check.bundle);

        const res = await authFetch('/api/backup/restore-profiles', {
          method: 'POST',
          body: JSON.stringify({ gstin_profiles: check.bundle.data.gstin_profiles }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Restore failed.');
        await onProfilesChanged();
        await loadSettingsMeta();
        setBackupMessage({
          type: 'ok',
          text: `Restored ${data.restoredCount} company profiles from Google Drive backup "${action.file.name}".`,
        });
      } else if (action.kind === 'delete-drive') {
        if (!driveAccessToken) throw new Error('Connect Google Drive first.');
        await deleteDriveBackup(driveAccessToken, action.file.id);
        await loadDriveFilesList();
        setBackupMessage({
          type: 'ok',
          text: `Deleted Google Drive backup "${action.file.name}".`,
        });
      } else if (action.kind === 'delete-profile') {
        const res = await authFetch(`/api/profiles/${encodeURIComponent(action.profile.gstin)}`, {
          method: 'DELETE',
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to remove company profile.');
        await onProfilesChanged();
        await loadSettingsMeta();
        if (gstinInput === action.profile.gstin) {
          startCreateNew();
        }
        setSaveMessage({
          type: 'ok',
          text: `Removed company ${action.profile.legal_name} (${action.profile.gstin}) and recorded audit event.`,
        });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Action failed.';
      if (action.kind === 'delete-profile') {
        setSaveMessage({ type: 'err', text: msg });
      } else {
        setBackupMessage({ type: 'err', text: msg });
      }
    } finally {
      setBackupBusy(false);
    }
  };

  const handleProbeConnector = async (source: 'OFFLINE' | 'GSP') => {
    if (!isSignedIn) return;
    if (!activeGstin) {
      setProbeResult({
        type: 'warn',
        text: 'Add and select an active company GSTIN above before testing portal connectors.',
      });
      return;
    }
    setProbingSource(source);
    setProbeResult(null);
    try {
      const res = await authFetch('/api/connector/probe', {
        method: 'POST',
        body: JSON.stringify({ source, gstin: activeGstin, fp: '042026' }),
      });
      const data = await res.json();
      if (res.ok) {
        setProbeResult({
          type: 'ok',
          text: `${source} active: ${data.payload?.rawJson?.note ?? 'Ready for JSON staging.'}`,
        });
      } else {
        setProbeResult({
          type: 'warn',
          text: data.error || `${source} connector unavailable.`,
        });
      }
    } catch (err: unknown) {
      setProbeResult({
        type: 'warn',
        text: err instanceof Error ? err.message : 'Connector probe failed.',
      });
    } finally {
      setProbingSource(null);
    }
  };

  const decodedPreview = gstinInput.trim().length > 0 ? decodeGstin(gstinInput) : null;

  return (
    <div className="space-y-6">
      {/* Custom Confirmation Dialog (never window.confirm) */}
      {pendingConfirmation && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4 shadow-lg">
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-slate-900">
                {pendingConfirmation.kind === 'delete-drive'
                  ? 'Confirm Google Drive Deletion'
                  : pendingConfirmation.kind === 'delete-profile'
                    ? 'Confirm Company Removal'
                    : 'Confirm Company Profiles Restore'}
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                {pendingConfirmation.kind === 'delete-drive'
                  ? `Permanently delete "${pendingConfirmation.file.name}" from your "GST Ledger Backups" Google Drive folder?`
                  : pendingConfirmation.kind === 'delete-profile'
                    ? `Remove company "${pendingConfirmation.profile.legal_name}" (${pendingConfirmation.profile.gstin}) from Cloud SQL? Audit history remains preserved.`
                    : pendingConfirmation.kind === 'restore-drive'
                      ? `Download "${pendingConfirmation.file.name}" from Google Drive, verify its SHA-256 checksum, and upsert its GSTIN company profiles into Cloud SQL?`
                      : `Restore ${pendingConfirmation.bundle.data.gstin_profiles.length} verified GSTIN company profiles from "${pendingConfirmation.fileName}" into Cloud SQL?`}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingConfirmation(null)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void executeConfirmedAction()}
                className={`px-3.5 py-2 text-xs font-medium text-white rounded-md cursor-pointer ${
                  pendingConfirmation.kind === 'delete-drive' ||
                  pendingConfirmation.kind === 'delete-profile'
                    ? 'bg-red-700 hover:bg-red-800'
                    : 'bg-slate-900 hover:bg-slate-800'
                }`}
              >
                {pendingConfirmation.kind === 'delete-drive'
                  ? 'Delete Backup'
                  : pendingConfirmation.kind === 'delete-profile'
                    ? 'Remove Company'
                    : 'Confirm Restore'}
              </button>
            </div>
          </div>
        </div>
      )}

      {!isSignedIn && (
        <div className="bg-white border border-slate-200 rounded-lg px-6 py-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900">
              Sign in required for Cloud SQL settings, GSTIN lookup & Google Drive backup
            </h2>
            <p className="text-xs text-slate-600">
              Every GSTIN company mutation and login/logout event writes to the append-only audit log under your verified Google identity.
            </p>
          </div>
          <GoogleSignInButton onClick={() => void onSignIn()} />
        </div>
      )}

      {profilesError && (
        <div className="px-4 py-3 text-xs text-red-800 bg-red-50 border border-red-200 rounded-md">
          {profilesError}
        </div>
      )}

      {/* Companies Creation & In-Built GSTIN Fetch */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">
              Companies & GSTIN Profiles
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Create companies with instant in-built GSTIN decoding (State, PAN, Constitution, Mod-36 Checksum) and public GSTIN company lookup.
            </p>
          </div>
          <button
            type="button"
            onClick={startCreateNew}
            disabled={!isSignedIn}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Add Company GSTIN
          </button>
        </div>

        <div className="overflow-x-auto border-b border-slate-200">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                <th className="px-6 py-2.5">GSTIN</th>
                <th className="px-4 py-2.5">Legal Name</th>
                <th className="px-4 py-2.5">State</th>
                <th className="px-4 py-2.5">Filing Scheme</th>
                <th className="px-4 py-2.5">AATO Band</th>
                <th className="px-6 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {isLoadingProfiles ? (
                <tr>
                  <td colSpan={6} className="px-6 py-6 text-slate-500">
                    Loading GSTIN profiles from Cloud SQL...
                  </td>
                </tr>
              ) : profiles.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-6 text-slate-500">
                    No companies configured yet. Enter a 15-character GSTIN below to decode & create your first company.
                  </td>
                </tr>
              ) : (
                profiles.map((p) => {
                  const isActive = p.gstin === activeGstin;
                  return (
                    <tr
                      key={p.gstin}
                      className={isActive ? 'bg-slate-50/80' : 'hover:bg-slate-50/50'}
                    >
                      <td className="px-6 py-3 font-mono font-medium text-slate-900 whitespace-nowrap">
                        {p.gstin}
                      </td>
                      <td className="px-4 py-3 text-slate-800">{p.legal_name}</td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-700">{p.state_code}</td>
                      <td className="px-4 py-3 font-mono text-slate-800">{p.filing_scheme}</td>
                      <td className="px-4 py-3 font-mono text-slate-700">{p.aato_band}</td>
                      <td className="px-6 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectActiveGstin(p.gstin);
                              syncFormFromProfile(p);
                            }}
                            className="text-xs font-medium text-slate-700 hover:text-slate-900 underline-offset-2 hover:underline cursor-pointer"
                          >
                            {isActive ? 'Active · Edit' : 'Set Active & Edit'}
                          </button>
                          <button
                            type="button"
                            disabled={!isSignedIn || backupBusy}
                            onClick={() =>
                              setPendingConfirmation({ kind: 'delete-profile', profile: p })
                            }
                            className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:underline underline-offset-2 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                          >
                            <Trash2 className="w-3 h-3" aria-hidden="true" />
                            Remove
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Company Editor + Live In-Built GSTIN Decoder */}
        <form onSubmit={handleSaveProfile} className="px-6 py-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              {formMode === 'create'
                ? 'Create New Company via GSTIN'
                : `Edit Company Profile: ${gstinInput}`}
            </h2>
            {decodedPreview && (
              <span
                className={`inline-flex items-center gap-1 text-xs font-medium ${
                  decodedPreview.valid ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {decodedPreview.valid ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Mod-36 Checksum Valid
                  </>
                ) : (
                  <>
                    <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                    Invalid GSTIN Checksum
                  </>
                )}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-600">
                GSTIN (15-char)
                <input
                  type="text"
                  value={gstinInput}
                  readOnly={formMode === 'edit'}
                  maxLength={15}
                  onChange={(e) => handleGstinInputChange(e.target.value)}
                  placeholder="27AAACB2894G1ZN"
                  className={`mt-1 w-full px-3 py-2 text-xs font-mono uppercase border border-slate-200 rounded-md focus:outline-none focus:border-slate-400 ${
                    formMode === 'edit' ? 'bg-slate-50 text-slate-600' : 'bg-white text-slate-900'
                  }`}
                />
              </label>
              <button
                type="button"
                disabled={!isSignedIn || lookupPending || gstinInput.trim().length < 15}
                onClick={() => void handleFetchCompanyDetails()}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-800 hover:text-slate-950 underline-offset-2 hover:underline disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              >
                <Search className="w-3 h-3" aria-hidden="true" />
                {lookupPending ? 'Fetching GSTIN data...' : 'Fetch Company Details'}
              </button>
            </div>

            <label className="space-y-1 lg:col-span-2">
              <span className="block text-xs font-medium text-slate-600">Legal Name</span>
              <input
                type="text"
                value={legalNameInput}
                disabled={!isSignedIn}
                onChange={(e) => setLegalNameInput(e.target.value)}
                placeholder="Enter registered legal name"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-md text-slate-900 disabled:bg-slate-50 focus:outline-none focus:border-slate-400"
              />
            </label>

            <label className="space-y-1">
              <span className="block text-xs font-medium text-slate-600">State Code</span>
              <input
                type="text"
                value={stateCodeInput}
                maxLength={2}
                disabled={!isSignedIn}
                onChange={(e) => setStateCodeInput(e.target.value)}
                placeholder="07"
                className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900 disabled:bg-slate-50 focus:outline-none focus:border-slate-400"
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="block text-xs font-medium text-slate-600">Scheme</span>
                <select
                  value={filingSchemeInput}
                  disabled={!isSignedIn}
                  onChange={(e) => setFilingSchemeInput(e.target.value as FilingScheme)}
                  className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-md text-slate-900 disabled:bg-slate-50 focus:outline-none focus:border-slate-400"
                >
                  <option value="QRMP">QRMP</option>
                  <option value="MONTHLY">MONTHLY</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="block text-xs font-medium text-slate-600">AATO Band</span>
                <select
                  value={aatoBandInput}
                  disabled={!isSignedIn}
                  onChange={(e) => setAatoBandInput(e.target.value as AatoBand)}
                  className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-md text-slate-900 disabled:bg-slate-50 focus:outline-none focus:border-slate-400"
                >
                  <option value="UPTO_5CR">UPTO_5CR</option>
                  <option value="ABOVE_5CR">ABOVE_5CR</option>
                </select>
              </label>
            </div>
          </div>

          {/* Instant In-Built GSTIN Structural Breakdown */}
          {decodedPreview && (
            <div className="px-4 py-3 bg-slate-50 border border-slate-200 rounded-md grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
              <div>
                <div className="text-slate-500">State Jurisdiction</div>
                <div className="font-mono text-slate-900 mt-0.5">
                  {decodedPreview.state_code || '—'} · {decodedPreview.state_name ?? 'Unknown'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Embedded PAN</div>
                <div className="font-mono text-slate-900 mt-0.5">{decodedPreview.pan || '—'}</div>
              </div>
              <div>
                <div className="text-slate-500">Entity Constitution</div>
                <div className="text-slate-900 mt-0.5">{decodedPreview.entity_type}</div>
              </div>
              <div>
                <div className="text-slate-500">Entity Reg. # in State</div>
                <div className="font-mono text-slate-900 mt-0.5">
                  {decodedPreview.registration_number || '—'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Check Digit</div>
                <div className="font-mono text-slate-900 mt-0.5">
                  {decodedPreview.check_digit || '—'}
                </div>
              </div>
            </div>
          )}

          {lookupError && (
            <div className="px-4 py-2.5 text-xs rounded-md border bg-red-50 border-red-200 text-red-900">
              {lookupError}
            </div>
          )}

          {lookupResult && (
            <div className="px-4 py-3 text-xs rounded-md border border-slate-200 bg-slate-50/70 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">
                  GSTIN Lookup Source: {lookupResult.source}
                </span>
                <span className="text-slate-600">{lookupResult.note}</span>
              </div>
              {lookupResult.publicInfo && lookupResult.publicInfo.found && (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-1 border-t border-slate-200">
                  <div>
                    <div className="text-slate-500">Legal Name</div>
                    <div className="text-slate-900">{lookupResult.publicInfo.legal_name ?? '—'}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Trade Name</div>
                    <div className="text-slate-900">{lookupResult.publicInfo.trade_name ?? '—'}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Status / Type</div>
                    <div className="text-slate-900">
                      {[lookupResult.publicInfo.gstin_status, lookupResult.publicInfo.taxpayer_type]
                        .filter(Boolean)
                        .join(' · ') || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Principal Place</div>
                    <div className="text-slate-900">
                      {lookupResult.publicInfo.principal_place ?? '—'}
                    </div>
                  </div>
                </div>
              )}
              {lookupResult.sources.length > 0 && (
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <span className="text-slate-500">Public Sources:</span>
                  {lookupResult.sources.map((src) => (
                    <a
                      key={src.uri}
                      href={src.uri}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-slate-800 hover:underline"
                    >
                      <span>{src.title}</span>
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}

          {saveMessage && (
            <div
              className={`px-4 py-2.5 text-xs rounded-md border ${
                saveMessage.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              {saveMessage.text}
            </div>
          )}

          <div className="flex items-center justify-end gap-3">
            {formMode === 'create' && profiles.length > 0 && (
              <button
                type="button"
                onClick={() => syncFormFromProfile(profiles[0])}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={!isSignedIn || savePending}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              {savePending
                ? 'Saving...'
                : formMode === 'create'
                  ? 'Create Company Profile'
                  : 'Save Profile Changes'}
            </button>
          </div>
        </form>
      </section>

      {/* Local PC Storage & Google Drive Backup */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Local PC Storage & Google Drive Backup
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Keep an offline IndexedDB + JSON copy on your PC and sync encrypted-in-transit SHA-256 verified backups to your Google Drive folder (<span className="font-mono">GST Ledger Backups</span>).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={restoreFileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleLocalPcRestoreFile(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={!isSignedIn || backupBusy}
              onClick={() => void handleSaveToLocalPc()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Save Snapshot to Local PC
            </button>
            <button
              type="button"
              disabled={!isSignedIn || backupBusy}
              onClick={() => restoreFileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              Restore from PC File
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-200 border-b border-slate-200">
          <div className="px-6 py-4 space-y-1.5 text-xs">
            <div className="flex items-center gap-2 font-semibold text-slate-900">
              <HardDrive className="w-4 h-4 text-slate-700" aria-hidden="true" />
              <span>Browser Local IndexedDB Mirror</span>
            </div>
            {localSnapshot ? (
              <div className="text-slate-600 space-y-0.5 font-mono tabular-nums">
                <div>Last saved: {new Date(localSnapshot.exportedAt).toLocaleString('en-IN')}</div>
                <div>
                  {localSnapshot.data.gstin_profiles.length} companies ·{' '}
                  {localSnapshot.data.documents.length} docs ·{' '}
                  {localSnapshot.data.invoices.length} invoices
                </div>
                <div title={localSnapshot.payloadSha256}>
                  SHA-256: {localSnapshot.payloadSha256.slice(0, 16)}…
                </div>
              </div>
            ) : (
              <p className="text-slate-500">
                No local browser snapshot cached yet. Click Save Snapshot to Local PC to create one.
              </p>
            )}
          </div>

          <div className="px-6 py-4 space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-slate-900">
                <Cloud className="w-4 h-4 text-slate-700" aria-hidden="true" />
                <span>Google Drive Cloud Backup</span>
              </div>
              {driveAccessToken && (
                <button
                  type="button"
                  disabled={!isSignedIn || backupBusy}
                  onClick={() => void handleBackupToDrive()}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap cursor-pointer"
                >
                  {backupBusy ? 'Syncing...' : 'Back Up to Google Drive'}
                </button>
              )}
            </div>

            {!driveAccessToken ? (
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-1">
                <span className="text-slate-500">
                  OAuth access tokens are kept strictly in memory. Connect Google Drive for this session to upload or restore backups.
                </span>
                <GoogleSignInButton
                  label="Connect Google Drive"
                  onClick={() => void onConnectDrive()}
                />
              </div>
            ) : (
              <div className="text-emerald-800 font-medium">
                Connected for this session (in-memory token · scope: drive.file).
              </div>
            )}
          </div>
        </div>

        {backupMessage && (
          <div
            className={`px-6 py-3 text-xs border-b border-slate-200 ${
              backupMessage.type === 'ok'
                ? 'bg-emerald-50 text-emerald-900'
                : 'bg-red-50 text-red-900'
            }`}
          >
            {backupMessage.text}
          </div>
        )}

        {driveAccessToken && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                  <th className="px-6 py-2.5">Drive File</th>
                  <th className="px-4 py-2.5">Modified</th>
                  <th className="px-4 py-2.5 text-right">Size</th>
                  <th className="px-6 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {loadingDriveFiles ? (
                  <tr>
                    <td colSpan={4} className="px-6 py-6 text-slate-500">
                      Listing backups from Google Drive...
                    </td>
                  </tr>
                ) : driveFiles.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-6 py-6 text-slate-500">
                      No backups in "GST Ledger Backups" yet.
                    </td>
                  </tr>
                ) : (
                  driveFiles.map((file) => (
                    <tr key={file.id} className="hover:bg-slate-50/50">
                      <td className="px-6 py-2.5 font-mono text-slate-900">{file.name}</td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600">
                        {new Date(file.modifiedTime).toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-right text-slate-600">
                        {file.size ? `${Math.round(Number(file.size) / 1024)} KB` : '—'}
                      </td>
                      <td className="px-6 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-3">
                          <button
                            type="button"
                            disabled={backupBusy}
                            onClick={() =>
                              setPendingConfirmation({ kind: 'restore-drive', file })
                            }
                            className="text-xs font-medium text-slate-900 hover:underline underline-offset-2 cursor-pointer"
                          >
                            Restore
                          </button>
                          <button
                            type="button"
                            disabled={backupBusy}
                            onClick={() =>
                              setPendingConfirmation({ kind: 'delete-drive', file })
                            }
                            aria-label={`Delete ${file.name}`}
                            className="text-xs font-medium text-red-700 hover:underline underline-offset-2 cursor-pointer inline-flex items-center gap-1"
                          >
                            <Trash2 className="w-3 h-3" aria-hidden="true" />
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Session Security & Access Controls */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-slate-700" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Session Security & Access Controls
              </h2>
              <p className="text-xs text-slate-500">
                Server-verified Firebase ID tokens, security headers, rate-limited endpoints, and automatic idle sign-out.
              </p>
            </div>
          </div>
          {isSignedIn && (
            <button
              type="button"
              onClick={() => void onSignOut()}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
            >
              Sign out securely
            </button>
          )}
        </div>

        <div className="px-6 py-4 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
          <div>
            <div className="text-slate-500">Verified Operator</div>
            <div className="font-mono text-slate-900 mt-0.5">
              {userEmail ?? 'Not signed in'}
            </div>
          </div>
          <div>
            <div className="text-slate-500">Drive OAuth Token Storage</div>
            <div className="font-mono text-slate-900 mt-0.5">
              {driveAccessToken ? 'In-Memory Only (Active)' : 'In-Memory Only (Disconnected)'}
            </div>
          </div>
          <div>
            <div className="text-slate-500">Idle Auto Sign-Out Timer</div>
            <div className="font-mono tabular-nums text-slate-900 mt-0.5">
              {isSignedIn ? formatCountdown(idleRemainingSec) : '30:00 on sign-in'}
            </div>
          </div>
        </div>
      </section>

      {/* Portal Connector Stub Status */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">Portal Connector Mode</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Offline JSON tooling is active for GSTN Monthly, Quarterly & Yearly import; direct GSP integration remains a stubbed placeholder.
          </p>
        </div>

        <div className="divide-y divide-slate-200">
          {(
            connectorStatus?.sources ?? [
              {
                source: 'OFFLINE' as const,
                enabled: true,
                label: 'Offline JSON Tooling',
                description: 'Active for manual GSTN portal JSON upload and download preparation.',
              },
              {
                source: 'GSP' as const,
                enabled: false,
                label: 'Direct GSP API',
                description: 'Unimplemented stub reserved for future licensed GSP API credentials.',
              },
            ]
          ).map((item) => (
            <div
              key={item.source}
              className="px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
            >
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 text-sm font-medium text-slate-900">
                  <span>{item.label}</span>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span className="font-mono text-xs text-slate-600">{item.source}</span>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span
                    className={`text-xs font-medium ${
                      item.enabled ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {item.enabled ? 'Active' : 'Unimplemented Stub'}
                  </span>
                </div>
                <p className="text-xs text-slate-500">{item.description}</p>
              </div>
              <button
                type="button"
                disabled={!isSignedIn || probingSource !== null}
                onClick={() => void handleProbeConnector(item.source)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
              >
                {probingSource === item.source ? 'Testing...' : `Test ${item.source}`}
              </button>
            </div>
          ))}
        </div>

        {probeResult && (
          <div className="px-6 py-3 border-t border-slate-200 bg-slate-50 text-xs text-slate-700">
            <span className={probeResult.type === 'ok' ? 'text-emerald-800 font-medium' : 'text-amber-800 font-medium'}>
              {probeResult.text}
            </span>
          </div>
        )}
      </section>

      {/* Append-Only Audit Events */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Audit Events (Append-Only)</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Immutable ledger of company mutations, portal syncs, uploads, return locks, ITC decisions, and login/logout events.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <select
              aria-label="Filter audit events by type"
              value={auditEntityFilter}
              disabled={!isSignedIn || loadingAudit}
              onChange={(e) => setAuditEntityFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md text-slate-800 disabled:opacity-40 focus:outline-none focus:border-slate-400"
            >
              <option value="ALL">All Event Types</option>
              <option value="gstin_profiles">gstin_profiles</option>
              <option value="documents">documents</option>
              <option value="invoices">invoices</option>
              <option value="filed_return">filed_return</option>
              <option value="portal_sync_run">portal_sync_run</option>
              <option value="portal_fetch_all">portal_fetch_all</option>
              <option value="reconciliation_run">reconciliation_run</option>
              <option value="itc_decisions">itc_decisions</option>
              <option value="auth_session">auth_session</option>
            </select>
            <button
              type="button"
              onClick={() => void handleExportAuditLog('csv')}
              disabled={!isSignedIn || exportingAuditFormat !== null}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              {exportingAuditFormat === 'csv' ? 'Exporting CSV...' : 'Export CSV'}
            </button>
            <button
              type="button"
              onClick={() => void handleExportAuditLog('json')}
              disabled={!isSignedIn || exportingAuditFormat !== null}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              <FileCode2 className="w-3.5 h-3.5" aria-hidden="true" />
              {exportingAuditFormat === 'json' ? 'Exporting JSON...' : 'Export JSON'}
            </button>
            <button
              type="button"
              onClick={() => void loadSettingsMeta(auditEntityFilter)}
              disabled={!isSignedIn || loadingAudit}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingAudit ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh
            </button>
          </div>
        </div>

        {auditExportSuccess && (
          <div className="px-6 py-3 text-xs text-emerald-900 bg-emerald-50 border-b border-slate-200 flex items-center gap-2">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{auditExportSuccess}</span>
          </div>
        )}

        {auditError && (
          <div className="px-6 py-3 text-xs text-red-700 bg-red-50 border-b border-slate-200">
            {auditError}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                <th className="px-6 py-2.5">Timestamp</th>
                <th className="px-4 py-2.5">Type</th>
                <th className="px-4 py-2.5">Entity</th>
                <th className="px-4 py-2.5">Field</th>
                <th className="px-4 py-2.5">Old Value</th>
                <th className="px-4 py-2.5">New Value</th>
                <th className="px-6 py-2.5">Actor</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {!isSignedIn ? (
                <tr>
                  <td colSpan={7} className="px-6 py-6 text-slate-500">
                    Sign in with Google to inspect Cloud SQL audit events.
                  </td>
                </tr>
              ) : loadingAudit ? (
                <tr>
                  <td colSpan={7} className="px-6 py-6 text-slate-500">
                    Loading audit events...
                  </td>
                </tr>
              ) : auditEvents.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-6 text-slate-500">
                    No audit events recorded yet.
                  </td>
                </tr>
              ) : (
                auditEvents.map((ev) => (
                  <tr key={ev.id} className="hover:bg-slate-50/50">
                    <td className="px-6 py-2.5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {new Date(ev.at).toLocaleString('en-IN')}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                      {ev.entity_type}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-900 whitespace-nowrap">
                      {ev.entity_id}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-700 whitespace-nowrap">
                      {ev.field}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-500">
                      {ev.old_val ?? '—'}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-900">
                      {ev.new_val ?? '—'}
                    </td>
                    <td className="px-6 py-2.5 text-slate-700 whitespace-nowrap">
                      {ev.actor}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
