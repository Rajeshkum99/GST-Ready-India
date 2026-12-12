import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  auth,
  authFetch,
  getCachedDriveAccessToken,
  logOut,
  signInWithGoogle,
} from './lib/firebase.ts';
import { TaxRuleTester } from './components/TaxRuleTester.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { DocumentUploadView } from './components/DocumentUploadView.tsx';
import { ReviewQueueView } from './components/ReviewQueueView.tsx';
import { PeriodBuilderView } from './components/PeriodBuilderView.tsx';
import { PortalSyncView } from './components/PortalSyncView.tsx';
import { ReconciliationDashboardView } from './components/ReconciliationDashboardView.tsx';
import { OnePageDashboardView } from './components/OnePageDashboardView.tsx';
import { AiComplianceHubView } from './components/AiComplianceHubView.tsx';
import { GoogleSignInButton } from './components/GoogleSignInButton.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import type { GstinProfile, WorkspaceTab } from './types/gst.ts';

const IDLE_TIMEOUT_SECONDS = 30 * 60;

const UNCONFIGURED_PROFILE: GstinProfile = {
  gstin: '',
  legal_name: 'No Company Configured',
  state_code: '07',
  filing_scheme: 'QRMP',
  aato_band: 'UPTO_5CR',
};

const WORKFLOW_TABS: { id: Exclude<WorkspaceTab, 'settings'>; label: string }[] = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'upload', label: 'Upload' },
  { id: 'review', label: 'Review Queue' },
  { id: 'period', label: 'Period Builder' },
  { id: 'reconcile', label: 'Reconcile' },
  { id: 'ai_hub', label: 'AI Copilot' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('dashboard');
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [driveAccessToken, setDriveAccessToken] = useState<string | null>(
    getCachedDriveAccessToken(),
  );
  const [idleRemainingSec, setIdleRemainingSec] = useState<number>(IDLE_TIMEOUT_SECONDS);

  const [profiles, setProfiles] = useState<GstinProfile[]>([]);
  const [activeGstin, setActiveGstin] = useState<string>('');
  const [isLoadingProfiles, setIsLoadingProfiles] = useState(false);
  const [profilesError, setProfilesError] = useState<string | null>(null);

  const recordedLoginUidRef = useRef<string | null>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
      setDriveAccessToken(getCachedDriveAccessToken());
      if (!firebaseUser) {
        recordedLoginUidRef.current = null;
      }
    });
    return () => unsubscribe();
  }, []);

  const recordSessionEvent = async (event: 'login' | 'logout') => {
    if (!auth.currentUser) return;
    try {
      await authFetch('/api/auth/session-event', {
        method: 'POST',
        body: JSON.stringify({ event }),
      });
    } catch {
      // Non-blocking audit log attempt
    }
  };

  useEffect(() => {
    if (authReady && user && recordedLoginUidRef.current !== user.uid) {
      recordedLoginUidRef.current = user.uid;
      void recordSessionEvent('login');
    }
  }, [authReady, user]);

  const handleSignOut = async (reason?: string) => {
    setAuthError(null);
    await recordSessionEvent('logout');
    await logOut();
    setDriveAccessToken(null);
    if (reason) {
      setSessionNotice(reason);
    }
  };

  // 30-minute idle inactivity timeout when signed in
  useEffect(() => {
    if (!user) {
      setIdleRemainingSec(IDLE_TIMEOUT_SECONDS);
      return;
    }

    let remaining = IDLE_TIMEOUT_SECONDS;
    setIdleRemainingSec(remaining);

    const resetTimer = () => {
      remaining = IDLE_TIMEOUT_SECONDS;
      setIdleRemainingSec(IDLE_TIMEOUT_SECONDS);
    };

    const events: (keyof WindowEventMap)[] = ['mousemove', 'keydown', 'click'];
    for (const ev of events) {
      window.addEventListener(ev, resetTimer, { passive: true });
    }

    const interval = window.setInterval(() => {
      remaining -= 1;
      setIdleRemainingSec(remaining);
      if (remaining <= 0) {
        window.clearInterval(interval);
        void handleSignOut('Signed out automatically after 30 minutes of inactivity.');
      }
    }, 1000);

    return () => {
      window.clearInterval(interval);
      for (const ev of events) {
        window.removeEventListener(ev, resetTimer);
      }
    };
  }, [user?.uid]);

  const fetchProfiles = async () => {
    if (!auth.currentUser) {
      setProfiles([]);
      setActiveGstin('');
      setProfilesError(null);
      return;
    }

    setIsLoadingProfiles(true);
    setProfilesError(null);
    try {
      const res = await authFetch('/api/profiles');
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load GSTIN profiles.');
      }
      const list: GstinProfile[] = Array.isArray(data.profiles) ? data.profiles : [];
      setProfiles(list);
      setActiveGstin((prev) =>
        list.length === 0
          ? ''
          : list.some((p) => p.gstin === prev)
            ? prev
            : list[0].gstin,
      );
    } catch (err: unknown) {
      setProfilesError(err instanceof Error ? err.message : 'Unable to fetch profiles.');
    } finally {
      setIsLoadingProfiles(false);
    }
  };

  useEffect(() => {
    if (authReady) {
      void fetchProfiles();
    }
  }, [authReady, user?.uid]);

  const handleSignIn = async () => {
    setAuthError(null);
    setSessionNotice(null);
    try {
      const res = await signInWithGoogle();
      setDriveAccessToken(res.driveAccessToken);
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
    }
  };

  const activeProfile =
    profiles.find((p) => p.gstin === activeGstin) ?? profiles[0] ?? UNCONFIGURED_PROFILE;

  return (
    <div className="min-h-screen text-slate-900 flex flex-col relative selection:bg-indigo-500/20">
      {/* Ambient Glassmorphic Background Orbs */}
      <div aria-hidden="true" className="fixed inset-0 pointer-events-none -z-10 overflow-hidden print:hidden">
        <div className="absolute -top-36 -left-36 w-96 h-96 bg-indigo-300/20 rounded-full blur-3xl" />
        <div className="absolute top-1/4 -right-36 w-[28rem] h-[28rem] bg-sky-300/20 rounded-full blur-3xl" />
        <div className="absolute -bottom-24 left-1/3 w-[36rem] h-[36rem] bg-indigo-200/20 rounded-full blur-3xl" />
      </div>

      {/* Three-Zone Top Navigation Contract with Frosted Glass */}
      <header className="glass-nav sticky top-0 z-30 print:hidden">
        <div className="max-w-[1200px] mx-auto px-6 h-16 flex items-center justify-between gap-6">
          <button
            type="button"
            onClick={() => setActiveTab('dashboard')}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-2"
          >
            <span className="w-2.5 h-2.5 rounded-full bg-gradient-to-tr from-indigo-600 to-sky-400 inline-block shadow-xs" />
            <span>GST Ledger</span>
          </button>

          <nav aria-label="Primary workflow tabs" className="flex items-center gap-5 overflow-x-auto">
            {WORKFLOW_TABS.map((tab) => {
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`py-5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isSelected
                      ? 'border-indigo-600 text-slate-900 font-semibold'
                      : 'border-transparent text-slate-500 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'settings'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'bg-white/70 text-slate-800 hover:bg-white border border-slate-200/80 shadow-2xs'
              }`}
            >
              Settings
            </button>
          </div>
        </div>
      </header>

      {/* Workspace Context & Auth Toolbar with Frosted Subtlety */}
      <div className="bg-white/60 backdrop-blur-md border-b border-slate-200/70 print:hidden">
        <div className="max-w-[1200px] mx-auto px-6 py-3 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
            {profiles.length === 0 ? (
              <div className="flex items-center gap-2">
                <span className="font-medium text-slate-700">No company GSTIN configured</span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <button
                  type="button"
                  onClick={() => setActiveTab('settings')}
                  className="font-medium text-slate-900 underline underline-offset-2 cursor-pointer"
                >
                  Add Company GSTIN in Settings
                </button>
              </div>
            ) : (
              <>
                {profiles.length > 1 ? (
                  <label className="inline-flex items-center gap-2">
                    <span className="text-slate-500">Active GSTIN</span>
                    <select
                      value={activeProfile.gstin}
                      onChange={(e) => setActiveGstin(e.target.value)}
                      className="px-2.5 py-1 text-xs font-mono font-medium bg-slate-50 border border-slate-200 rounded text-slate-900 focus:outline-none focus:border-slate-400"
                    >
                      {profiles.map((p) => (
                        <option key={p.gstin} value={p.gstin}>
                          {p.gstin} — {p.legal_name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <span className="font-mono font-medium text-slate-900">
                    {activeProfile.gstin}
                  </span>
                )}
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span className="font-medium text-slate-800">{activeProfile.legal_name}</span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span className="font-mono tabular-nums">State {activeProfile.state_code}</span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span className="font-mono">{activeProfile.filing_scheme}</span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span className="font-mono">{activeProfile.aato_band}</span>
              </>
            )}
          </div>

          <div className="flex items-center gap-3 text-xs shrink-0">
            {authError && <span className="text-red-700">{authError}</span>}
            {!authReady ? (
              <span className="text-slate-400">Checking session...</span>
            ) : user ? (
              <div className="flex items-center gap-3">
                <span className="text-slate-600 whitespace-nowrap">{user.email ?? user.uid}</span>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                >
                  Sign out
                </button>
              </div>
            ) : (
              <GoogleSignInButton onClick={() => void handleSignIn()} />
            )}
          </div>
        </div>
      </div>

      {/* Main Content */}
      <main className="flex-1 max-w-[1200px] w-full mx-auto px-6 py-8 space-y-6 print:max-w-none print:p-0 print:space-y-0">
        {sessionNotice && (
          <div className="px-5 py-3 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg">
            {sessionNotice}
          </div>
        )}

        {activeTab === 'settings' ? (
          <SettingsView
            profiles={profiles}
            activeGstin={activeProfile.gstin}
            isSignedIn={Boolean(user)}
            userEmail={user?.email ?? user?.uid ?? null}
            driveAccessToken={driveAccessToken}
            idleRemainingSec={idleRemainingSec}
            isLoadingProfiles={isLoadingProfiles}
            profilesError={profilesError}
            onSelectActiveGstin={setActiveGstin}
            onProfilesChanged={fetchProfiles}
            onSignIn={handleSignIn}
            onConnectDrive={handleSignIn}
            onSignOut={() => handleSignOut()}
          />
        ) : activeTab === 'dashboard' ? (
          <>
            <OnePageDashboardView
              profile={activeProfile}
              profiles={profiles}
              isSignedIn={Boolean(user)}
              onSignIn={handleSignIn}
              onOpenSettings={() => setActiveTab('settings')}
              onOpenUpload={() => setActiveTab('upload')}
              onOpenReview={() => setActiveTab('review')}
            />
            <div className="print:hidden">
              <TaxRuleTester
                profile={activeProfile}
                isSignedIn={Boolean(user)}
              />
            </div>
          </>
        ) : activeTab === 'upload' ? (
          <DocumentUploadView
            profile={activeProfile}
            isSignedIn={Boolean(user)}
            onSignIn={handleSignIn}
            onOpenReviewQueue={() => setActiveTab('review')}
          />
        ) : activeTab === 'review' ? (
          <>
            <ReviewQueueView
              profile={activeProfile}
              isSignedIn={Boolean(user)}
              onSignIn={handleSignIn}
              onOpenUpload={() => setActiveTab('upload')}
            />
            <TaxRuleTester
              profile={activeProfile}
              isSignedIn={Boolean(user)}
            />
          </>
        ) : activeTab === 'period' ? (
          <>
            <PeriodBuilderView
              profile={activeProfile}
              isSignedIn={Boolean(user)}
              onSignIn={handleSignIn}
              onOpenSettings={() => setActiveTab('settings')}
            />
            <div className="print:hidden">
              <TaxRuleTester
                profile={activeProfile}
                isSignedIn={Boolean(user)}
              />
            </div>
          </>
        ) : activeTab === 'ai_hub' ? (
          <AiComplianceHubView
            profile={activeProfile}
            user={user}
            onSignIn={handleSignIn}
          />
        ) : (
          <>
            <ReconciliationDashboardView
              profile={activeProfile}
              isSignedIn={Boolean(user)}
              onSignIn={handleSignIn}
              onOpenSettings={() => setActiveTab('settings')}
              onOpenUpload={() => setActiveTab('upload')}
            />
            <PortalSyncView
              profile={activeProfile}
              profiles={profiles}
              isSignedIn={Boolean(user)}
              onSignIn={handleSignIn}
            />
            <TaxRuleTester
              profile={activeProfile}
              isSignedIn={Boolean(user)}
            />
          </>
        )}
      </main>
    </div>
  );
}
