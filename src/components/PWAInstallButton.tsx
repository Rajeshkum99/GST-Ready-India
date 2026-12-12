import React, { useState } from 'react';
import { Download } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';
import { PWAInstallModal } from './PWAInstallModal.tsx';

interface PWAInstallButtonProps {
  className?: string;
  variant?: 'nav' | 'hero' | 'compact';
}

export function PWAInstallButton({ className = '', variant = 'nav' }: PWAInstallButtonProps) {
  const { isInstalled, isInstallable } = usePWAInstall();
  const [modalOpen, setModalOpen] = useState(false);

  // If already running in standalone PWA mode, don't show prompt
  if (isInstalled) {
    return null;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setModalOpen(true)}
        title="Install GST Ledger as native application on Windows PC, Android or iOS"
        className={`inline-flex items-center gap-1.5 font-medium transition-all cursor-pointer ${
          variant === 'hero'
            ? 'px-4 py-2 text-xs font-semibold text-slate-900 bg-white/90 backdrop-blur-md border border-white/60 rounded-lg shadow-sm hover:bg-white hover:shadow-md'
            : variant === 'compact'
              ? 'p-1.5 text-slate-600 hover:text-slate-900 rounded-md hover:bg-white/60'
              : 'px-3 py-1.5 text-xs text-slate-700 bg-white/60 backdrop-blur-md border border-slate-200/80 rounded-lg hover:bg-white hover:text-slate-900 hover:border-slate-300 shadow-2xs'
        } ${className}`}
      >
        <Download className="w-3.5 h-3.5 text-indigo-600" aria-hidden="true" />
        <span className="whitespace-nowrap">Install App</span>
      </button>

      <PWAInstallModal isOpen={modalOpen} onClose={() => setModalOpen(false)} />
    </>
  );
}
