# Security Specification — Aguspintura Fichaje

## 1. Data Invariants
1. **Identity Integrity**: A painter can only create `entries` with `userId == request.auth.uid`, verified email (`request.auth.token.email_verified == true`), and cannot read or list another painter's entries or user PII.
2. **No Self-Assigned Roles**: When creating `/users/{userId}`, non-admin users are strictly restricted to `role == 'painter'`. Only an existing admin (`agusmateriales@gmail.com` verified or listed in `/admins/{uid}`) can write `/admins/{uid}` or promote a user's `role`.
3. **Referential Integrity**: Creating a `TimeEntry` requires `obraId == 'general'` OR `exists(/databases/$(database)/documents/obras/$(obraId))`.
4. **Temporal & Terminal Integrity**: `clockInAt`, `clockOutAt`, `createdAt`, and `updatedAt` must equal `request.time`. Once a `TimeEntry` transitions to `status == 'completed'`, non-admins cannot mutate it again.
5. **PII Isolation**: `/users/{userId}` contains `email` and is readable (`get` and `list`) strictly by `userId == request.auth.uid` or `isAdmin()`.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated Write**: Creating `/entries/e1` with `request.auth == null`.
2. **Unverified Email**: Creating `/entries/e1` with `request.auth.token.email_verified == false`.
3. **Spoofed Painter ID**: User A creating `/entries/e1` with `userId: "userB"`.
4. **Self-Promotion on Signup**: Non-admin creating `/users/userA` with `role: "admin"`.
5. **Self-Admin Escalation**: Non-admin creating `/admins/userA`.
6. **Role Tampering on Profile Update**: Painter updating `/users/userA` with `{ role: "admin" }`.
7. **Shadow Field Injection**: Creating `/entries/e1` with an extra ghost field `{ approvedByAdmin: true }`.
8. **Backdated Clock-In**: Creating `/entries/e1` with `clockInAt` set to a past timestamp instead of `request.time`.
9. **Orphaned Obra Reference**: Creating `/entries/e1` with `obraId: "non_existent_obra_999"`.
10. **Terminal State Bypass**: Painter updating a `completed` entry back to `active` or altering `clockInAt`.
11. **Cross-User PII Read / List**: Painter A attempting `get(/users/userB)` or `list(/entries)` without `userId == userA`.
12. **Resource Poisoning (ID / String Overflow)**: Creating `/entries/invalid$id` or a `note` string exceeding 240 characters, or `lat: 999`.
