# GoRoute Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. **Strict Role Isolation**: Only authenticated staff/admin accounts (`Google Sign-In` with `email_verified == true` or `Email/Password` accounts managed by the administrator) listed in `/admins/{uid}` or matching the bootstrapped admin emails (`suyambusanthosh02@gmail.com`, `r25cs074@vvcoe.org`) can manage fleet resources (`buses`, `routes`, `drivers`, `conductors`, `assignments`, `staffRoster`) or read/resolve `contactMessages`.
2. **Self-Assigned Role Prevention**: Users creating `/users/{uid}` must have `role == 'passenger'` unless admin-provisioned, and cannot modify `role`, `staffId`, `staffRole`, or `assignedBusNumber`.
3. **PII & Ticket Enumeration Isolation**: Raw staff emails and phone numbers reside in `/drivers/{driverId}` and `/conductors/{conductorId}` (readable only by admins or the matching staff email owner). Public `/buses/{busNumber}` holds only masked non-PII `driverSummary` and `conductorSummary`. Passenger ticket login uses exact-match `get` on `/ticketLookups/{ticketKey}` (`allow list: if isStaff()`) to prevent scraping.
4. **Orphaned Write & Media Payload Guard**: `locations`, `locationRecords`, `assignments`, `govtTicketFeed`, `privateBookings`, `extraTimeRequests`, `emergencyReports`, and `ticketLookups` require `exists(/databases/$(database)/documents/buses/$(busNumber))`. Staff/QR photo fields (`photoUrl`, `qrPhotoUrl`) are strictly capped at `100,000` characters.
5. **Terminal State Locking**: Once `extraTimeRequests.status` is `Approved` or `Declined`, non-admin staff cannot overwrite the decision; once `emergencyReports.status` is `Handled`, non-admin staff cannot reopen it.
6. **Temporal Integrity**: All `createdAt` and `updatedAt` / `recordedAt` server timestamps must equal `request.time`.

## 2. The "Dirty Dozen" Payloads (Expected: `PERMISSION_DENIED`)
1. **Self-Admin Escalation**: Passenger writes `/users/{uid}` with `role: 'admin'`.
2. **Unverified Admin Email Spoof**: User with `email_verified: false` reads `/drivers/{id}` or writes `/buses/{busNumber}`.
3. **Shadow Ghost Field Injection**: Staff updates `/extraTimeRequests/{id}` injecting `isVerifiedOverride: true`.
4. **ID Poisoning**: Creating `/buses/TN01$bad!id` or an ID > 128 chars.
5. **Unauthenticated PII Read**: Unauthenticated client gets `/drivers/DRV-101` or lists `/contactMessages`.
6. **Orphaned Extra-Time Request**: Submitting `/extraTimeRequests/{id}` for non-existent bus `UNKNOWN999`.
7. **State Shortcutting**: Passenger updates `/extraTimeRequests/{id}` directly to `status: 'Approved'`.
8. **Post-Terminal Mutation**: Non-admin staff modifies an already `Approved` extra-time request.
9. **Client Timestamp Forgery**: Creating `/contactMessages/{id}` with a backdated `createdAt` not matching `request.time`.
10. **Immutable Field Overwrite**: Staff mutates `busNumber` or `deviceId` during an `/extraTimeRequests/{id}` update.
11. **Value Poisoning**: Submitting `lat: 999` or a 10KB string in `extraTimeRequests.reason`.
12. **Blanket Query Scraping**: Unauthenticated client attempts `list` on `/extraTimeRequests` or `/emergencyReports`.
