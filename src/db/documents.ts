import { and, desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditEvents,
  documents,
  type DocumentSourceType,
  type DocumentStatus,
} from './schema.ts';
import type { InvoiceDirection } from '../../server/tax_engine/validators.ts';

export interface DocumentRecord {
  id: string;
  direction: InvoiceDirection;
  source_type: DocumentSourceType;
  file_sha256: string;
  page_map: Record<string, unknown> | null;
  status: DocumentStatus;
  created_at: string;
}

function mapRow(row: typeof documents.$inferSelect): DocumentRecord {
  return {
    id: row.id,
    direction: row.direction,
    source_type: row.sourceType,
    file_sha256: row.fileSha256,
    page_map: row.pageMap ?? null,
    status: row.status,
    created_at: row.createdAt.toISOString(),
  };
}

export async function listDocuments(
  limit = 50,
  filters?: { direction?: InvoiceDirection; source_type?: DocumentSourceType },
): Promise<DocumentRecord[]> {
  try {
    const conditions = [];
    if (filters?.direction) {
      conditions.push(eq(documents.direction, filters.direction));
    }
    if (filters?.source_type) {
      conditions.push(eq(documents.sourceType, filters.source_type));
    }

    const rows =
      conditions.length > 0
        ? await db
            .select()
            .from(documents)
            .where(and(...conditions))
            .orderBy(desc(documents.createdAt))
            .limit(limit)
        : await db
            .select()
            .from(documents)
            .orderBy(desc(documents.createdAt))
            .limit(limit);

    return rows.map(mapRow);
  } catch (error) {
    console.error('Failed to list documents:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function findDocumentBySha256(sha256: string): Promise<DocumentRecord | null> {
  try {
    const rows = await db
      .select()
      .from(documents)
      .where(eq(documents.fileSha256, sha256))
      .limit(1);
    return rows[0] ? mapRow(rows[0]) : null;
  } catch (error) {
    console.error('Failed to look up document hash:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function findDocumentById(id: string): Promise<DocumentRecord | null> {
  try {
    const rows = await db
      .select()
      .from(documents)
      .where(eq(documents.id, id))
      .limit(1);
    return rows[0] ? mapRow(rows[0]) : null;
  } catch (error) {
    console.error('Failed to look up document by id:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function createDocumentWithAudit(
  input: {
    direction: InvoiceDirection;
    source_type: DocumentSourceType;
    file_sha256: string;
    page_map: Record<string, unknown>;
    status: DocumentStatus;
    fileName: string;
  },
  actor: string,
): Promise<DocumentRecord> {
  try {
    return await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(documents)
        .values({
          direction: input.direction,
          sourceType: input.source_type,
          fileSha256: input.file_sha256,
          pageMap: input.page_map,
          status: input.status,
        })
        .returning();

      const row = inserted[0];

      await tx.insert(auditEvents).values({
        entityType: 'documents',
        entityId: row.id,
        field: 'created',
        oldVal: null,
        newVal: `${input.source_type} ${input.direction} (${input.fileName}) sha256:${input.file_sha256.slice(0, 12)}`,
        actor,
      });

      return mapRow(row);
    });
  } catch (error) {
    console.error('Failed to insert document:', error);
    throw new Error('Database insert failed. Please try again later.', { cause: error });
  }
}
