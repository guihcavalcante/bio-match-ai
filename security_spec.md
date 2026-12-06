# Bio-Match Firestore Security Specification

## 1. Data Invariants

1. **Global Read, Admin-Only Write**: Every visitor may read `portalCollections` and `portalCollections/{collectionId}/questions` where `visibility == 'public'`, but ONLY verified portal admins (`guiexeyt@gmail.com`, `guihernandescavalcante@gmail.com` with `email_verified == true`, or UIDs in `/admins/{uid}` with `role == 'admin'`) can create, update, or delete global collections or questions.
2. **Master Gate Relational Integrity**: A `PortalQuestion` under `/portalCollections/{collectionId}/questions/{questionId}` cannot be created unless its parent `/portalCollections/{collectionId}` exists, is public, and `incoming().collectionId == collectionId`.
3. **Strict Schema & Bounds**: Every write must match exact allowed keys (`hasAll` + `hasOnly`), exact types, and exact length bounds (`name <= 80`, `text <= 500`, `optionA/B/C <= 200`, `correct in ['A','B','C']`, `visibility == 'public'`, valid document IDs `^[a-zA-Z0-9_\-]+$` `<= 128`).
4. **Identity & Temporal Integrity**: `createdBy` must equal `request.auth.uid`, `createdAt` must equal `request.time` on creation, and both (`createdBy`, `createdAt`, `collectionId`) are immutable on update.
5. **No Self-Escalation / No PII**: Non-bootstrap users cannot create, update, or delete `/admins/{adminId}`. No PII is stored in Firestore.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Attack Class | Target Path & Operation | Adversarial Payload / Context | Expected Result |
|---|---|---|---|---|
| 1 | Unauthenticated Write | `create /portalCollections/col1` | Unauthenticated user attempts to publish a global collection | `PERMISSION_DENIED` |
| 2 | Non-Admin Write | `create /portalCollections/col1` | Signed-in regular user (`other@example.com`, verified) tries to create a collection | `PERMISSION_DENIED` |
| 3 | Email Spoofing (Unverified) | `create /portalCollections/col1` | Token has `email: "guiexeyt@gmail.com"` with `email_verified: false` | `PERMISSION_DENIED` |
| 4 | Self-Assigned Admin Escalation | `create /admins/attackerUid` | Non-bootstrap user writes `{ role: "admin", createdBy: "attackerUid", createdAt: serverTimestamp() }` | `PERMISSION_DENIED` |
| 5 | Shadow / Ghost Field Injection | `create /portalCollections/col1` | Admin writes valid collection + ghost field `isOfficial: true` | `PERMISSION_DENIED` |
| 6 | Resource Exhaustion (Oversized Text) | `create /portalCollections/col1/questions/q1` | Admin writes question with `text` length 501 (> 500 max) | `PERMISSION_DENIED` |
| 7 | Path Variable Poisoning | `create /portalCollections/bad$id!../` | Admin uses invalid characters or >128 char doc ID | `PERMISSION_DENIED` |
| 8 | Orphaned Question Write | `create /portalCollections/missingCol/questions/q1` | Admin creates question when parent collection does not exist | `PERMISSION_DENIED` |
| 9 | Parent ID Mismatch | `create /portalCollections/col1/questions/q1` | Admin creates question with `collectionId: "col2"` under `col1` | `PERMISSION_DENIED` |
| 10 | Identity Spoofing (`createdBy`) | `create /portalCollections/col1` | Admin sets `createdBy: "differentAdminUid"` instead of `request.auth.uid` | `PERMISSION_DENIED` |
| 11 | Client Timestamp Forgery | `create /portalCollections/col1` | Admin supplies past `createdAt` instead of `request.time` | `PERMISSION_DENIED` |
| 12 | Immutable Field Tampering / Invalid Option | `update /portalCollections/col1/questions/q1` | Admin changes `createdAt` or sets `correct: "D"` | `PERMISSION_DENIED` |
