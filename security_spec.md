# GoRoute Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. **Identity Integrity**: Every user-owned document (`users`, `extraTimeRequests`, `emergencyReports`, `contactMessages`) must set `ownerUid == request.auth.uid` on creation and preserve `ownerUid` as immutable on updates.
2. **Role Separation & No Self-Escalation**: Standard users creating `/users/{userId}` can only assign `role: 'Passenger'`, unless their verified email is explicitly registered as `'Active'` in `/staffEmails/{emailKey}` by an administrator. Elevated `Staff` and `Admin` roles are stored in trusted collections (`/admins/{uid}`, `/staffEmails/{emailKey}`, and admin-managed `/users/{userId}`) and verified via `email_verified == true`.
3. **Referential Consistency**: `extraTimeRequests` and `emergencyReports` must reference an existing `/buses/{busId}` or valid bus number format (`^[A-Z0-9\-]+$`) and enforce strict payload size bounds.
4. **Terminal State Locking**: Once an `ExtraTimeRequest` reaches `Approved` or `Declined`, or an `EmergencyReport` reaches `Handled`, non-admin users cannot overwrite or reopen it.
5. **Temporal Integrity**: All `createdAt` and `updatedAt` timestamps on Firestore writes must match `request.time`, with `createdAt` immutable after creation.
6. **PII Isolation**: User emails (`contactMessages`, `users`) are readable only by the document owner or verified admins.

## 2. Dirty Dozen Adversarial Payloads
1. Unauthenticated write to `/buses/bus-1` -> Expect `PERMISSION_DENIED`.
2. Non-admin setting `role: 'Admin'` during `/users/{uid}` creation -> Expect `PERMISSION_DENIED`.
3. Shadow update adding `isAdmin: true` or `extraField: 1` on `/extraTimeRequests/{id}` -> Expect `PERMISSION_DENIED`.
4. Spoofed `ownerUid` belonging to another user on `extraTimeRequests` create -> Expect `PERMISSION_DENIED`.
5. Unverified email (`email_verified: false`) attempting admin mutation -> Expect `PERMISSION_DENIED`.
6. Oversized `reason` (> 500 chars) or oversized ID (> 128 chars) -> Expect `PERMISSION_DENIED`.
7. Client-forged `createdAt` timestamp not equal to `request.time` -> Expect `PERMISSION_DENIED`.
8. Non-owner reading another passenger's `contactMessages` document -> Expect `PERMISSION_DENIED`.
9. Modifying an already `Approved` extra-time request as non-admin -> Expect `PERMISSION_DENIED`.
10. Blanket list query on `contactMessages` by non-admin -> Expect `PERMISSION_DENIED`.
11. Mutating `ownerUid` during an `update` -> Expect `PERMISSION_DENIED`.
12. Writing invalid `lat`/`lng` types (string instead of number) to `/locations/{busNumber}` -> Expect `PERMISSION_DENIED`.
