// Phase 0 Security Verification Spec for GoRoute Firestore Rules
// Tests the Dirty Dozen invariants against firestore.rules when run with @firebase/rules-unit-testing

export const DIRTY_DOZEN_CASES = [
  { name: 'Unauthenticated bus write rejected', path: 'buses/bus-1', op: 'create', expected: 'PERMISSION_DENIED' },
  { name: 'Self-assigned Admin role rejected', path: 'users/attacker', op: 'create', expected: 'PERMISSION_DENIED' },
  { name: 'Shadow field on extraTimeRequests rejected', path: 'extraTimeRequests/REQ-1', op: 'update', expected: 'PERMISSION_DENIED' },
  { name: 'Spoofed ownerUid on extraTimeRequests rejected', path: 'extraTimeRequests/REQ-2', op: 'create', expected: 'PERMISSION_DENIED' },
  { name: 'Unverified admin email rejected', path: 'buses/bus-1', op: 'update', expected: 'PERMISSION_DENIED' },
  { name: 'Oversized reason string rejected', path: 'extraTimeRequests/REQ-3', op: 'create', expected: 'PERMISSION_DENIED' },
  { name: 'Forged createdAt timestamp rejected', path: 'extraTimeRequests/REQ-4', op: 'create', expected: 'PERMISSION_DENIED' },
  { name: 'Non-owner contactMessages read rejected', path: 'contactMessages/MSG-1', op: 'get', expected: 'PERMISSION_DENIED' },
  { name: 'Terminal Approved request mutation rejected', path: 'extraTimeRequests/REQ-5', op: 'update', expected: 'PERMISSION_DENIED' },
  { name: 'Non-admin list of contactMessages rejected', path: 'contactMessages', op: 'list', expected: 'PERMISSION_DENIED' },
  { name: 'Immutable ownerUid change rejected', path: 'extraTimeRequests/REQ-6', op: 'update', expected: 'PERMISSION_DENIED' },
  { name: 'Invalid location lat/lng type rejected', path: 'locations/TN01N4021', op: 'update', expected: 'PERMISSION_DENIED' },
  { name: 'Non-admin staffEmails create rejected', path: 'staffEmails/attacker@example.com', op: 'create', expected: 'PERMISSION_DENIED' },
];
