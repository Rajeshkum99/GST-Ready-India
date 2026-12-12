/**
 * Initial profile seeding disabled per user request (companies are created on demand via Settings).
 */
export async function ensureSeedGstinProfile(): Promise<void> {
  // No-op: no default demo company is auto-seeded.
}
