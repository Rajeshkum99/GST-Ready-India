import { asc, desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import { auditEvents, gstinProfiles, users } from './schema.ts';
import type { AatoBand, FilingScheme } from '../../server/tax_engine/validators.ts';

export interface GstinProfileRecord {
  gstin: string;
  legal_name: string;
  state_code: string;
  filing_scheme: FilingScheme;
  aato_band: AatoBand;
}

export interface AuditEventRecord {
  id: string;
  entity_type: string;
  entity_id: string;
  field: string;
  old_val: string | null;
  new_val: string | null;
  actor: string;
  at: string;
}

export async function getOrCreateUser(uid: string, email: string) {
  try {
    const result = await db
      .insert(users)
      .values({ uid, email })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email },
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function listGstinProfiles(): Promise<GstinProfileRecord[]> {
  try {
    const rows = await db
      .select()
      .from(gstinProfiles)
      .orderBy(asc(gstinProfiles.gstin));
    return rows.map((row) => ({
      gstin: row.gstin,
      legal_name: row.legalName,
      state_code: row.stateCode,
      filing_scheme: row.filingScheme,
      aato_band: row.aatoBand,
    }));
  } catch (error) {
    console.error('Failed to list GSTIN profiles:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function upsertGstinProfile(
  input: GstinProfileRecord,
  actor: string,
): Promise<{ profile: GstinProfileRecord; created: boolean }> {
  try {
    return await db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(gstinProfiles)
        .where(eq(gstinProfiles.gstin, input.gstin));

      const existing = existingRows[0];

      if (!existing) {
        const inserted = await tx
          .insert(gstinProfiles)
          .values({
            gstin: input.gstin,
            legalName: input.legal_name,
            stateCode: input.state_code,
            filingScheme: input.filing_scheme,
            aatoBand: input.aato_band,
          })
          .returning();

        const createdRow = inserted[0];
        await tx.insert(auditEvents).values([
          {
            entityType: 'gstin_profiles',
            entityId: input.gstin,
            field: 'created',
            oldVal: null,
            newVal: `${input.legal_name} (${input.filing_scheme}, ${input.aato_band})`,
            actor,
          },
        ]);

        return {
          created: true,
          profile: {
            gstin: createdRow.gstin,
            legal_name: createdRow.legalName,
            state_code: createdRow.stateCode,
            filing_scheme: createdRow.filingScheme,
            aato_band: createdRow.aatoBand,
          },
        };
      }

      const diffs: { field: string; oldVal: string; newVal: string }[] = [];
      if (existing.legalName !== input.legal_name) {
        diffs.push({ field: 'legal_name', oldVal: existing.legalName, newVal: input.legal_name });
      }
      if (existing.stateCode !== input.state_code) {
        diffs.push({ field: 'state_code', oldVal: existing.stateCode, newVal: input.state_code });
      }
      if (existing.filingScheme !== input.filing_scheme) {
        diffs.push({ field: 'filing_scheme', oldVal: existing.filingScheme, newVal: input.filing_scheme });
      }
      if (existing.aatoBand !== input.aato_band) {
        diffs.push({ field: 'aato_band', oldVal: existing.aatoBand, newVal: input.aato_band });
      }

      const updated = await tx
        .update(gstinProfiles)
        .set({
          legalName: input.legal_name,
          stateCode: input.state_code,
          filingScheme: input.filing_scheme,
          aatoBand: input.aato_band,
        })
        .where(eq(gstinProfiles.gstin, input.gstin))
        .returning();

      if (diffs.length > 0) {
        await tx.insert(auditEvents).values(
          diffs.map((diff) => ({
            entityType: 'gstin_profiles',
            entityId: input.gstin,
            field: diff.field,
            oldVal: diff.oldVal,
            newVal: diff.newVal,
            actor,
          })),
        );
      }

      const updatedRow = updated[0];
      return {
        created: false,
        profile: {
          gstin: updatedRow.gstin,
          legal_name: updatedRow.legalName,
          state_code: updatedRow.stateCode,
          filing_scheme: updatedRow.filingScheme,
          aato_band: updatedRow.aatoBand,
        },
      };
    });
  } catch (error) {
    console.error('Failed to upsert GSTIN profile:', error);
    throw new Error('Database update failed. Please try again later.', { cause: error });
  }
}

export async function deleteGstinProfile(gstin: string, actor: string): Promise<boolean> {
  try {
    return await db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(gstinProfiles)
        .where(eq(gstinProfiles.gstin, gstin));
      const existing = existingRows[0];
      if (!existing) {
        return false;
      }

      await tx.delete(gstinProfiles).where(eq(gstinProfiles.gstin, gstin));

      await tx.insert(auditEvents).values({
        entityType: 'gstin_profiles',
        entityId: gstin,
        field: 'deleted',
        oldVal: `${existing.legalName} (${existing.filingScheme}, ${existing.aatoBand})`,
        newVal: null,
        actor,
      });

      return true;
    });
  } catch (error) {
    console.error('Failed to delete GSTIN profile:', error);
    throw new Error('Database delete failed. Please try again later.', { cause: error });
  }
}

export async function listAuditEvents(
  limit = 50,
  entityType?: string,
): Promise<AuditEventRecord[]> {
  try {
    const query = db
      .select()
      .from(auditEvents)
      .where(entityType ? eq(auditEvents.entityType, entityType) : undefined)
      .orderBy(desc(auditEvents.at))
      .limit(limit);

    const rows = await query;
    return rows.map((row) => ({
      id: row.id,
      entity_type: row.entityType,
      entity_id: row.entityId,
      field: row.field,
      old_val: row.oldVal,
      new_val: row.newVal,
      actor: row.actor,
      at: row.at.toISOString(),
    }));
  } catch (error) {
    console.error('Failed to list audit events:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}
