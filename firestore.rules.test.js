/**
 * GoRoute Firestore Security Rules Verification Suite (Dirty Dozen)
 * Documents expected PERMISSION_DENIED assertions against firestore.rules.
 */
export const DIRTY_DOZEN_CASES = [
  { name: 'Self-Admin Escalation on /users/{uid}', collection: 'users', payload: { role: 'admin' }, expected: 'PERMISSION_DENIED' },
  { name: 'Unverified Email Spoof on /buses/{busNumber}', collection: 'buses', emailVerified: false, expected: 'PERMISSION_DENIED' },
  { name: 'Shadow Ghost Field on /extraTimeRequests/{id}', collection: 'extraTimeRequests', payload: { isAdminBypass: true }, expected: 'PERMISSION_DENIED' },
  { name: 'Path ID Poisoning ($bad!id)', collection: 'buses', id: 'TN01$bad!id', expected: 'PERMISSION_DENIED' },
  { name: 'Unauthenticated PII Read on /drivers/{id}', collection: 'drivers', auth: null, expected: 'PERMISSION_DENIED' },
  { name: 'Orphaned Extra-Time Request on missing bus', collection: 'extraTimeRequests', payload: { busNumber: 'NO_SUCH_BUS' }, expected: 'PERMISSION_DENIED' },
  { name: 'Passenger State Shortcutting to Approved', collection: 'extraTimeRequests', payload: { status: 'Approved' }, expected: 'PERMISSION_DENIED' },
  { name: 'Post-Terminal Mutation on Approved request', collection: 'extraTimeRequests', priorStatus: 'Approved', expected: 'PERMISSION_DENIED' },
  { name: 'Client Timestamp Forgery on /contactMessages/{id}', collection: 'contactMessages', payload: { createdAt: '2020-01-01T00:00:00Z' }, expected: 'PERMISSION_DENIED' },
  { name: 'Immutable busNumber Overwrite on update', collection: 'extraTimeRequests', mutateImmutable: 'busNumber', expected: 'PERMISSION_DENIED' },
  { name: 'Value Poisoning (lat = 999) on /locations/{id}', collection: 'locations', payload: { lat: 999 }, expected: 'PERMISSION_DENIED' },
  { name: 'Blanket List Scraping on /contactMessages', collection: 'contactMessages', op: 'list', auth: null, expected: 'PERMISSION_DENIED' },
];
