import { useState } from 'react';
import {
  Check,
  Download,
  Laptop,
  Monitor,
  Share2,
  Smartphone,
  Tablet,
  X,
  Zap,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';

interface PWAInstallModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function PWAInstallModal({ isOpen, onClose }: PWAInstallModalProps) {
  const { isInstallable, isInstalled, isIOS, isAndroid, isWindows, install } = usePWAInstall();
  const [activeDeviceTab, setActiveDeviceTab] = useState<'windows' | 'android' | 'ios'>(
    isAndroid ? 'android' : isIOS ? 'ios' : 'windows',
  );
  const [installSuccess, setInstallSuccess] = useState(false);

  if (!isOpen) return null;

  const handleInstallClick = async () => {
    const success = await install();
    if (success) {
      setInstallSuccess(true);
      setTimeout(() => {
        onClose();
      }, 1500);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-md"
    >
      <div className="relative w-full max-w-lg bg-white/90 backdrop-blur-2xl border border-white/60 rounded-2xl shadow-2xl p-6 sm:p-7 space-y-5 text-slate-900 overflow-hidden">
        {/* Subtle decorative glass ambient highlight */}
        <div
          aria-hidden="true"
          className="absolute -top-24 -right-24 w-52 h-52 bg-indigo-500/15 rounded-full blur-3xl pointer-events-none"
        />

        {/* Modal Header */}
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="p-1.5 bg-indigo-600/10 text-indigo-700 rounded-lg">
                <Download className="w-4 h-4" aria-hidden="true" />
              </span>
              <h2 className="text-lg font-bold text-slate-900 tracking-tight">
                Install GST Ledger App
              </h2>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Run GST Ledger as a dedicated native application with offline access, quick desktop taskbar pinning, and home-screen access on Windows PC, Android, and iOS.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close installation dialog"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Device Switcher Tabs */}
        <div className="flex items-center p-1 bg-slate-100/80 rounded-xl border border-slate-200/60">
          <button
            type="button"
            onClick={() => setActiveDeviceTab('windows')}
            className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
              activeDeviceTab === 'windows'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Laptop className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Windows PC</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveDeviceTab('android')}
            className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
              activeDeviceTab === 'android'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Android (.apk / WebAPK)</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveDeviceTab('ios')}
            className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
              activeDeviceTab === 'ios'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Tablet className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Mobile / Tablet (iOS)</span>
          </button>
        </div>

        {/* Tab Content */}
        {activeDeviceTab === 'windows' && (
          <div className="p-4 bg-slate-50/70 border border-slate-200/80 rounded-xl space-y-3 text-xs">
            <div className="flex items-center gap-2 font-semibold text-slate-900">
              <Monitor className="w-4 h-4 text-indigo-600" aria-hidden="true" />
              <span>Native Windows Desktop App Experience</span>
            </div>
            <ul className="space-y-2 text-slate-600 leading-relaxed list-disc list-inside">
              <li>Opens in its own standalone window without browser tabs or address bar.</li>
              <li>Pins directly to your Windows Taskbar and Start Menu.</li>
              <li>Faster loading with cached tax rules and offline document storage.</li>
              <li>Supports high-DPI desktop displays and A4 printing shortcuts.</li>
            </ul>
            <div className="pt-1 text-[11px] text-slate-500">
              <strong>Tip:</strong> In Chrome or Edge on Windows, you can also click the install icon in the URL bar (⊕) anytime.
            </div>
          </div>
        )}

        {activeDeviceTab === 'android' && (
          <div className="p-4 bg-slate-50/70 border border-slate-200/80 rounded-xl space-y-3 text-xs">
            <div className="flex items-center gap-2 font-semibold text-slate-900">
              <Smartphone className="w-4 h-4 text-emerald-600" aria-hidden="true" />
              <span>Android Native APK (WebAPK) Installation</span>
            </div>
            <p className="text-slate-600 leading-relaxed">
              When installing on Android, Google Chrome automatically synthesizes, signs, and installs a native Android <strong>.apk (WebAPK)</strong> package:
            </p>
            <ul className="space-y-1.5 text-slate-600 list-disc list-inside">
              <li>Shows up in your Android App Drawer alongside all other native apps.</li>
              <li>Custom high-resolution app icon and dark splash screen.</li>
              <li>Operates in true fullscreen standalone mode without navigation bars.</li>
              <li>Responsive layout optimized for Android phones and tablets.</li>
            </ul>
            <div className="p-2.5 bg-emerald-50/70 border border-emerald-200/80 rounded-lg text-emerald-900 text-[11px] leading-relaxed">
              <strong>How to install on Android:</strong> Tap the <strong>Install Now</strong> button below, or tap Chrome menu (⋮) → <strong>Add to Home screen / Install app</strong>.
            </div>
          </div>
        )}

        {activeDeviceTab === 'ios' && (
          <div className="p-4 bg-slate-50/70 border border-slate-200/80 rounded-xl space-y-3 text-xs">
            <div className="flex items-center gap-2 font-semibold text-slate-900">
              <Share2 className="w-4 h-4 text-sky-600" aria-hidden="true" />
              <span>iPhone & iPad (Safari) Installation</span>
            </div>
            <p className="text-slate-600 leading-relaxed">
              Apple Safari installs the app directly onto your home screen without going through the App Store:
            </p>
            <ol className="space-y-1.5 text-slate-700 list-decimal list-inside font-medium">
              <li>Tap the <strong className="text-slate-900">Share</strong> button in the bottom Safari toolbar.</li>
              <li>Scroll down the actions list and tap <strong className="text-slate-900">Add to Home Screen</strong>.</li>
              <li>Confirm by tapping <strong className="text-slate-900">Add</strong> in the top-right corner.</li>
            </ol>
          </div>
        )}

        {/* Primary Action Button */}
        <div className="pt-1 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            Close
          </button>

          {isInstalled ? (
            <div className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg">
              <Check className="w-4 h-4 text-emerald-600" aria-hidden="true" />
              <span>App Already Installed</span>
            </div>
          ) : isInstallable ? (
            <button
              type="button"
              onClick={() => void handleInstallClick()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 shadow-md cursor-pointer transition-colors"
            >
              <Zap className="w-3.5 h-3.5 text-amber-300" aria-hidden="true" />
              <span>{installSuccess ? 'Installed!' : 'Install on this Device'}</span>
            </button>
          ) : (
            <div className="text-[11px] text-slate-500 font-medium">
              Use your browser's menu (⊕ / Share) to install
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
