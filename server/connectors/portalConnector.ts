/**
 * Portal connector abstraction for GSTN return sync & filing.
 * OFFLINE mode is active for local JSON intake/export readiness; GSP is stubbed.
 */

export type PortalConnectorSource = 'OFFLINE' | 'GSP';
export type PortalReturnType = 'GSTR2B' | 'GSTR1' | 'GSTR3B';

export interface PortalSyncPayload {
  gstin: string;
  fp: string;
  returnType: PortalReturnType;
  source: PortalConnectorSource;
  rawJson: Record<string, unknown>;
}

export interface PortalConnectorStatus {
  activeSource: PortalConnectorSource;
  sources: {
    source: PortalConnectorSource;
    enabled: boolean;
    label: string;
    description: string;
  }[];
}

export interface PortalConnector {
  readonly source: PortalConnectorSource;
  isAvailable(): boolean;
  fetchReturnJson(gstin: string, fp: string, returnType: PortalReturnType): Promise<PortalSyncPayload>;
  submitReturnJson(gstin: string, fp: string, returnType: 'GSTR1' | 'GSTR3B', rawJson: Record<string, unknown>): Promise<{ referenceId: string }>;
}

export class GspNotImplementedError extends Error {
  readonly code = 'GSP_NOT_IMPLEMENTED';

  constructor(operation: string) {
    super(`GSP connector operation "${operation}" is not implemented in Milestone 1. Use OFFLINE mode.`);
    this.name = 'GspNotImplementedError';
  }
}

export class OfflinePortalConnector implements PortalConnector {
  readonly source: PortalConnectorSource = 'OFFLINE';

  isAvailable(): boolean {
    return true;
  }

  async fetchReturnJson(
    gstin: string,
    fp: string,
    returnType: PortalReturnType,
  ): Promise<PortalSyncPayload> {
    return {
      gstin,
      fp,
      returnType,
      source: 'OFFLINE',
      rawJson: {
        mode: 'OFFLINE',
        gstin,
        fp,
        returnType,
        note: 'Offline JSON import/export staging is active. Upload GSTN JSON files in Reconcile.',
      },
    };
  }

  async submitReturnJson(
    gstin: string,
    fp: string,
    returnType: 'GSTR1' | 'GSTR3B',
  ): Promise<{ referenceId: string }> {
    return {
      referenceId: `OFFLINE-${returnType}-${gstin}-${fp}`,
    };
  }
}

export class GspPortalConnector implements PortalConnector {
  readonly source: PortalConnectorSource = 'GSP';

  isAvailable(): boolean {
    return false;
  }

  async fetchReturnJson(): Promise<PortalSyncPayload> {
    throw new GspNotImplementedError('fetchReturnJson');
  }

  async submitReturnJson(): Promise<{ referenceId: string }> {
    throw new GspNotImplementedError('submitReturnJson');
  }
}

export function getPortalConnector(source: PortalConnectorSource = 'OFFLINE'): PortalConnector {
  if (source === 'GSP') {
    return new GspPortalConnector();
  }
  return new OfflinePortalConnector();
}

export function getPortalConnectorStatus(): PortalConnectorStatus {
  return {
    activeSource: 'OFFLINE',
    sources: [
      {
        source: 'OFFLINE',
        enabled: true,
        label: 'Offline JSON Tooling',
        description: 'Active for manual GSTN portal JSON upload and download preparation.',
      },
      {
        source: 'GSP',
        enabled: false,
        label: 'Direct GSP API',
        description: 'Unimplemented stub reserved for future licensed GSP API credentials.',
      },
    ],
  };
}
