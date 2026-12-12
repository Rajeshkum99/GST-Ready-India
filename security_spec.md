# Firestore Security Specification

## 1. Data Invariants
1. **Owner-Isolated Private Profiles (`/users/{userId}/private/profile`)**: A user's private settings and email may only be read or written by the verified owner (`request.auth.uid == userId && request.auth.token.email_verified == true`), with `ownerId == request.auth.uid` enforced inside the document payload.
2. **Document Analysis Persistence (`/users/{userId}/docAnalyses/{analysisId}`)**: Saved PDF/DOCX/XLSX/PPTX analysis records belong strictly to `{userId}` (`ownerId == userId == request.auth.uid`), have valid non-empty filenames and summaries within strict length caps, and carry server-enforced `request.time` timestamps (`createdAt` immutable after creation).
3. **Compliance Notes & Terminal Archival (`/users/{userId}/complianceNotes/{noteId}`)**: Compliance notes belong strictly to `{userId}` (`ownerId == userId == request.auth.uid`), validate allowed categories (`CIRCULAR`, `DECISION`, `GENERAL`, `TRANSLATION`) and status (`OPEN`, `ARCHIVED`), and lock further edits once `status == 'ARCHIVED'`.
4. **Default Deny Catch-All**: Any path outside the explicitly modeled user subcollections is denied for both read and write.

## 2. The "Dirty Dozen" Attack Payloads (All Must Fail)
1. **Unauthenticated Read/Write**: Reading or writing `/users/u1/private/profile` with `auth == null` -> Denied.
2. **Unverified Email Write**: Creating a `complianceNotes` doc when `request.auth.token.email_verified == false` -> Denied.
3. **Cross-Tenant Profile Read**: User `u2` reading `/users/u1/private/profile` -> Denied.
4. **Identity Spoofing on Create**: User `u1` creating `/users/u1/complianceNotes/n1` with `ownerId: "u2"` -> Denied.
5. **Shadow / Ghost Field Injection**: Creating a `docAnalyses` doc with an extra unexpected key (`isAdmin: true` or `systemVerified: true`) -> Denied by `hasOnly(...)`.
6. **Invalid Document ID Path Poisoning**: Creating `/users/u1/complianceNotes/bad$id..1` or a >128 char ID -> Denied by `isValidId(...)`.
7. **Payload Size Exhaustion**: Submitting a 10,000-character `summary` or `body` (max 4,000) -> Denied.
8. **Array Bounds Bypass**: Submitting `keyPoints` with 25 elements (max 20) or non-string first element -> Denied.
9. **Spoofed Client Timestamp**: Submitting `createdAt` or `updatedAt` != `request.time` -> Denied.
10. **Immutable Field Mutation**: Updating `ownerId` or `createdAt` on an existing `complianceNotes` or `docAnalyses` doc -> Denied.
11. **Terminal State Bypass**: Updating a `complianceNotes` doc whose existing `status` is `'ARCHIVED'` -> Denied.
12. **Blanket Collection Group / List Scraping**: Listing another user's `/users/u1/complianceNotes` as `u2` -> Denied by both path UID binding and `resource.data.ownerId == request.auth.uid`.
