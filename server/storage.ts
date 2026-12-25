import fs from 'fs';
import path from 'path';

export interface StopRecord {
  id: string;
  name: string;
  state: 'completed' | 'current' | 'upcoming';
  distanceKm: number | null;
  eta: string;
  lat?: number;
  lng?: number;
}

export interface RouteRecord {
  id: string;
  name: string;
  origin: string;
  destination: string;
  distanceKm: number;
  stops: StopRecord[];
}

export interface BusLocationRecord {
  status: 'live' | 'stale' | 'unavailable' | 'disconnected';
  lat: number | null;
  lng: number | null;
  accuracy?: number | null;
  currentLabel: string;
  lastUpdated: string | null;
  nextStopDistanceKm: number | null;
  nextStopEtaMin: number | null;
}

export interface BusRecord {
  id: string;
  busNumber: string;
  displayCode: string;
  type: 'Government' | 'Private';
  origin: string;
  destination: string;
  departureTime: string;
  tripStatus: string;
  activeTripCode: string;
  routeId: string;
  driverId: string;
  conductorId: string;
  active: boolean;
  qrActive: boolean;
  location: BusLocationRecord;
  destinationProgress: {
    totalDistanceKm: number;
    remainingDistanceKm: number;
    eta: string;
    breakLocation: string;
    breakDistanceKm: number | null;
    breakEtaMin: number | null;
  } | null;
}

export interface DriverRecord {
  id: string;
  fullName: string;
  phone: string;
  email: string;
  licenceStatus: string;
  assignedBusNumber: string;
  status: string;
}

export interface ConductorRecord {
  id: string;
  fullName: string;
  phone: string;
  email: string;
  assignedBusNumber: string;
  status: string;
  verificationStatus: string;
}

export interface ExtraTimeRequestRecord {
  requestId: string;
  deviceId: string;
  passengerRef: string;
  passengerName: string;
  busNumber: string;
  tripCode: string;
  reason: string;
  minutesRequested: number;
  status: 'Pending' | 'Acknowledged' | 'Approved' | 'Declined';
  verificationStatus: string;
  verificationSource: string;
  submittedAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  staffNote: string;
  history: { status: string; time: string; note: string }[];
}

export interface EmergencyReportRecord {
  requestId: string;
  deviceId: string;
  busNumber: string;
  category: string;
  description: string;
  passengerRef: string;
  passengerName: string;
  status: 'Pending' | 'Acknowledged' | 'Handled';
  submittedAt: string;
  handledAt: string | null;
  handledBy: string | null;
  staffNote: string;
}

export interface AssignmentRecord {
  id: string;
  busNumber: string;
  driverId: string;
  conductorId: string;
  startDate: string;
  endDate: string;
  notes: string;
}

export interface PrivateBookingRecord {
  busNumber: string;
  referenceId: string;
  passengerName: string;
  addedAt?: string;
}

export interface GovtTicketRecord {
  busNumber: string;
  ticketId: string;
  passengerName: string;
  issuedAt?: string;
}

export interface ContactMessageRecord {
  id: string;
  name: string;
  email: string;
  topic: string;
  message: string;
  status: 'Unread' | 'Read' | 'Resolved';
  submittedAt: string;
}

export interface ActivityRecord {
  id: string;
  text: string;
  time: string;
}

export interface LocationHistoryRecord {
  id: string;
  busNumber: string;
  lat: number;
  lng: number;
  accuracy: number | null;
  reportedBy: string;
  timestamp: string;
}

export interface PasswordVerifier {
  salt: string;
  hash: string;
  updatedAt: string;
}

export interface DatabaseSchema {
  buses: BusRecord[];
  drivers: DriverRecord[];
  conductors: ConductorRecord[];
  routes: RouteRecord[];
  privateBookings: PrivateBookingRecord[];
  govtTicketFeed: GovtTicketRecord[];
  extraTimeRequests: ExtraTimeRequestRecord[];
  emergencyReports: EmergencyReportRecord[];
  assignments: AssignmentRecord[];
  activities: ActivityRecord[];
  contactMessages: ContactMessageRecord[];
  locationRecords: LocationHistoryRecord[];
  staffCredentials: Record<string, PasswordVerifier>;
  adminCredential: (PasswordVerifier & { adminId: string }) | null;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const DB_FILE = path.join(DATA_DIR, 'goroute-db.json');

function createInitialSeed(): DatabaseSchema {
  const now = Date.now();
  const minsAgo = (m: number) => new Date(now - m * 60 * 1000).toISOString();
  const today = new Date().toISOString().slice(0, 10);

  return {
    buses: [
      {
        id: 'bus-1',
        busNumber: 'TN01N4021',
        displayCode: 'TN-01-N-4021',
        type: 'Government',
        origin: 'Chennai Central',
        destination: 'Tambaram Sanatorium',
        departureTime: '08:15',
        tripStatus: 'On Time',
        activeTripCode: 'TRP-G4021-AM',
        routeId: 'route-1',
        driverId: 'DRV-101',
        conductorId: 'CND-201',
        active: true,
        qrActive: true,
        location: {
          status: 'live',
          lat: 13.0098,
          lng: 80.2206,
          accuracy: 18,
          currentLabel: 'Approaching Saidapet Bridge',
          lastUpdated: minsAgo(2),
          nextStopDistanceKm: 1.8,
          nextStopEtaMin: 6,
        },
        destinationProgress: null,
      },
      {
        id: 'bus-2',
        busNumber: 'TN07P8842',
        displayCode: 'TN-07-P-8842',
        type: 'Private',
        origin: 'Koyambedu Terminal',
        destination: 'Coimbatore Gandhipuram',
        departureTime: '06:30',
        tripStatus: 'On Time',
        activeTripCode: 'TRP-P8842-EXP',
        routeId: 'route-2',
        driverId: 'DRV-102',
        conductorId: 'CND-202',
        active: true,
        qrActive: true,
        location: {
          status: 'stale',
          lat: 11.9416,
          lng: 79.4861,
          accuracy: 32,
          currentLabel: 'NH-38 near Ulundurpet Bypass',
          lastUpdated: minsAgo(14),
          nextStopDistanceKm: null,
          nextStopEtaMin: null,
        },
        destinationProgress: {
          totalDistanceKm: 506,
          remainingDistanceKm: 318,
          eta: '15:40',
          breakLocation: 'Vikravandi Highway Plaza',
          breakDistanceKm: 34,
          breakEtaMin: 42,
        },
      },
      {
        id: 'bus-3',
        busNumber: 'KA01F5109',
        displayCode: 'KA-01-F-5109',
        type: 'Government',
        origin: 'Majestic KBS',
        destination: 'Electronic City Phase 1',
        departureTime: '09:00',
        tripStatus: 'Boarding',
        activeTripCode: 'TRP-G5109-AM',
        routeId: 'route-3',
        driverId: 'DRV-103',
        conductorId: 'CND-203',
        active: true,
        qrActive: true,
        location: {
          status: 'unavailable',
          lat: null,
          lng: null,
          accuracy: null,
          currentLabel: 'GPS feed not yet received for current departure',
          lastUpdated: minsAgo(28),
          nextStopDistanceKm: null,
          nextStopEtaMin: null,
        },
        destinationProgress: null,
      },
      {
        id: 'bus-4',
        busNumber: 'KL07C2290',
        displayCode: 'KL-07-C-2290',
        type: 'Private',
        origin: 'Ernakulam South',
        destination: 'Munnar Town',
        departureTime: '07:45',
        tripStatus: 'Delayed',
        activeTripCode: 'TRP-P2290-HL',
        routeId: 'route-4',
        driverId: 'DRV-104',
        conductorId: 'CND-204',
        active: false,
        qrActive: false,
        location: {
          status: 'disconnected',
          lat: null,
          lng: null,
          accuracy: null,
          currentLabel: 'Onboard tracker disconnected',
          lastUpdated: minsAgo(95),
          nextStopDistanceKm: null,
          nextStopEtaMin: null,
        },
        destinationProgress: {
          totalDistanceKm: 132,
          remainingDistanceKm: 76,
          eta: '12:15',
          breakLocation: 'Adimali Hill View Stop',
          breakDistanceKm: 22,
          breakEtaMin: 35,
        },
      },
    ],
    drivers: [
      {
        id: 'DRV-101',
        fullName: 'Ramesh Krishnan',
        phone: '+91 98401 11201',
        email: 'r.krishnan@goroute-transit.example',
        licenceStatus: 'Verified',
        assignedBusNumber: 'TN01N4021',
        status: 'Active',
      },
      {
        id: 'DRV-102',
        fullName: 'Prakash Nair',
        phone: '+91 98401 11202',
        email: 'p.nair@goroute-transit.example',
        licenceStatus: 'Verified',
        assignedBusNumber: 'TN07P8842',
        status: 'Active',
      },
      {
        id: 'DRV-103',
        fullName: 'Suresh Gowda',
        phone: '+91 98401 11203',
        email: 's.gowda@goroute-transit.example',
        licenceStatus: 'Pending',
        assignedBusNumber: 'KA01F5109',
        status: 'Active',
      },
      {
        id: 'DRV-104',
        fullName: 'Antony Joseph',
        phone: '+91 98401 11204',
        email: 'a.joseph@goroute-transit.example',
        licenceStatus: 'Verified',
        assignedBusNumber: 'KL07C2290',
        status: 'Inactive',
      },
    ],
    conductors: [
      {
        id: 'CND-201',
        fullName: 'Karthik Subramanian',
        phone: '+91 98402 22301',
        email: 'k.subramanian@goroute-transit.example',
        assignedBusNumber: 'TN01N4021',
        status: 'Active',
        verificationStatus: 'Verified',
      },
      {
        id: 'CND-202',
        fullName: 'Vijay Menon',
        phone: '+91 98402 22302',
        email: 'v.menon@goroute-transit.example',
        assignedBusNumber: 'TN07P8842',
        status: 'Active',
        verificationStatus: 'Verified',
      },
      {
        id: 'CND-203',
        fullName: 'Mahesh Rao',
        phone: '+91 98402 22303',
        email: 'm.rao@goroute-transit.example',
        assignedBusNumber: 'KA01F5109',
        status: 'Active',
        verificationStatus: 'Verified',
      },
      {
        id: 'CND-204',
        fullName: 'Deepak Varghese',
        phone: '+91 98402 22304',
        email: 'd.varghese@goroute-transit.example',
        assignedBusNumber: 'KL07C2290',
        status: 'Inactive',
        verificationStatus: 'Pending',
      },
    ],
    routes: [
      {
        id: 'route-1',
        name: 'Corridor 21G — Central to Tambaram',
        origin: 'Chennai Central',
        destination: 'Tambaram Sanatorium',
        distanceKm: 28,
        stops: [
          { id: 'st-1', name: 'Chennai Central', state: 'completed', distanceKm: 0, eta: '08:15', lat: 13.0827, lng: 80.2707 },
          { id: 'st-2', name: 'LIC Mount Road', state: 'completed', distanceKm: 4.5, eta: '08:28', lat: 13.0616, lng: 80.264 },
          { id: 'st-3', name: 'Saidapet Bridge', state: 'current', distanceKm: 9.2, eta: '08:44', lat: 13.0213, lng: 80.2231 },
          { id: 'st-4', name: 'Guindy Industrial Estate', state: 'upcoming', distanceKm: 11.0, eta: '08:50', lat: 13.0067, lng: 80.2206 },
          { id: 'st-5', name: 'Airport Gate', state: 'upcoming', distanceKm: 17.5, eta: '09:08', lat: 12.9822, lng: 80.1636 },
          { id: 'st-6', name: 'Tambaram Sanatorium', state: 'upcoming', distanceKm: 28.0, eta: '09:30', lat: 12.9372, lng: 80.1277 },
        ],
      },
      {
        id: 'route-2',
        name: 'NH-38 Intercity Express',
        origin: 'Koyambedu Terminal',
        destination: 'Coimbatore Gandhipuram',
        distanceKm: 506,
        stops: [
          { id: 'st-21', name: 'Koyambedu Terminal', state: 'completed', distanceKm: 0, eta: '06:30', lat: 13.0694, lng: 80.1948 },
          { id: 'st-22', name: 'Vikravandi Highway Plaza', state: 'current', distanceKm: 162, eta: '09:20', lat: 12.0294, lng: 79.5567 },
          { id: 'st-23', name: 'Salem New Bus Stand', state: 'upcoming', distanceKm: 342, eta: '12:55', lat: 11.6643, lng: 78.146 },
          { id: 'st-24', name: 'Coimbatore Gandhipuram', state: 'upcoming', distanceKm: 506, eta: '15:40', lat: 11.0168, lng: 76.9558 },
        ],
      },
      {
        id: 'route-3',
        name: 'Ring Corridor 356C — City to Electronic City',
        origin: 'Majestic KBS',
        destination: 'Electronic City Phase 1',
        distanceKm: 21,
        stops: [
          { id: 'st-31', name: 'Majestic KBS', state: 'current', distanceKm: 0, eta: '09:00', lat: 12.9778, lng: 77.5713 },
          { id: 'st-32', name: 'Silk Board Junction', state: 'upcoming', distanceKm: 11.4, eta: '09:32', lat: 12.9177, lng: 77.6238 },
          { id: 'st-33', name: 'Electronic City Phase 1', state: 'upcoming', distanceKm: 21.0, eta: '09:58', lat: 12.8456, lng: 77.6603 },
        ],
      },
      {
        id: 'route-4',
        name: 'High Range Link — Kochi to Munnar',
        origin: 'Ernakulam South',
        destination: 'Munnar Town',
        distanceKm: 132,
        stops: [
          { id: 'st-41', name: 'Ernakulam South', state: 'completed', distanceKm: 0, eta: '07:45', lat: 9.9679, lng: 76.2918 },
          { id: 'st-42', name: 'Adimali Hill View Stop', state: 'upcoming', distanceKm: 102, eta: '11:10', lat: 10.0119, lng: 76.9532 },
          { id: 'st-43', name: 'Munnar Town', state: 'upcoming', distanceKm: 132, eta: '12:15', lat: 10.0889, lng: 77.0595 },
        ],
      },
    ],
    privateBookings: [
      { busNumber: 'TN07P8842', referenceId: 'BKG-8842-104', passengerName: 'Ananya Iyer' },
      { busNumber: 'TN07P8842', referenceId: 'BKG-8842-219', passengerName: 'Vikram Patel' },
      { busNumber: 'KL07C2290', referenceId: 'BKG-2290-081', passengerName: 'Meera Thomas' },
    ],
    govtTicketFeed: [
      { busNumber: 'TN01N4021', ticketId: 'TKT-4021-552', passengerName: 'Arjun Raj' },
      { busNumber: 'TN01N4021', ticketId: 'TKT-4021-609', passengerName: 'Divya Bharathi' },
      { busNumber: 'KA01F5109', ticketId: 'TKT-5109-118', passengerName: 'Kiran Kumar' },
    ],
    extraTimeRequests: [
      {
        requestId: 'REQ-261224-A14B',
        deviceId: 'DEV-SEED-001',
        passengerRef: 'TKT-4021-552',
        passengerName: 'Arjun Raj',
        busNumber: 'TN01N4021',
        tripCode: 'TRP-G4021-AM',
        reason: 'Walking from platform bridge with elderly parent',
        minutesRequested: 5,
        status: 'Pending',
        verificationStatus: 'Verified',
        verificationSource: 'Conductor ticket machine',
        submittedAt: minsAgo(6),
        decidedAt: null,
        decidedBy: null,
        staffNote: '',
        history: [{ status: 'Pending', time: minsAgo(6), note: 'Request submitted by passenger.' }],
      },
      {
        requestId: 'REQ-261224-B72K',
        deviceId: 'DEV-SEED-002',
        passengerRef: 'BKG-8842-104',
        passengerName: 'Ananya Iyer',
        busNumber: 'TN07P8842',
        tripCode: 'TRP-P8842-EXP',
        reason: 'Returning from rest break with luggage assistance',
        minutesRequested: 4,
        status: 'Acknowledged',
        verificationStatus: 'Verified',
        verificationSource: 'Private booking list',
        submittedAt: minsAgo(15),
        decidedAt: minsAgo(11),
        decidedBy: 'Vijay Menon (CND-202)',
        staffNote: 'Noted by crew; please proceed directly to boarding bay.',
        history: [
          { status: 'Pending', time: minsAgo(15), note: 'Request submitted by passenger.' },
          { status: 'Acknowledged', time: minsAgo(11), note: 'Seen by Vijay Menon (CND-202).' },
        ],
      },
    ],
    emergencyReports: [
      {
        requestId: 'EMG-261224-E09C',
        deviceId: 'DEV-SEED-003',
        busNumber: 'TN01N4021',
        category: 'Medical Assistance',
        description: 'Passenger near rear door feeling dizzy and requires water and seating.',
        passengerRef: 'TKT-4021-609',
        passengerName: 'Divya Bharathi',
        status: 'Pending',
        submittedAt: minsAgo(4),
        handledAt: null,
        handledBy: null,
        staffNote: '',
      },
    ],
    assignments: [
      {
        id: 'ASN-01',
        busNumber: 'TN01N4021',
        driverId: 'DRV-101',
        conductorId: 'CND-201',
        startDate: today,
        endDate: today,
        notes: 'Morning urban corridor shift',
      },
      {
        id: 'ASN-02',
        busNumber: 'TN07P8842',
        driverId: 'DRV-102',
        conductorId: 'CND-202',
        startDate: today,
        endDate: today,
        notes: 'Intercity express crew (private operator)',
      },
      {
        id: 'ASN-03',
        busNumber: 'KA01F5109',
        driverId: 'DRV-103',
        conductorId: 'CND-203',
        startDate: today,
        endDate: today,
        notes: 'City ring corridor morning dispatch',
      },
    ],
    activities: [
      { id: 'act-1', text: 'Conductor Vijay Menon acknowledged extra-time request REQ-261224-B72K', time: minsAgo(11) },
      { id: 'act-2', text: 'Emergency report EMG-261224-E09C logged on TN01N4021', time: minsAgo(4) },
      { id: 'act-3', text: 'Driver Ramesh Krishnan assigned to TN01N4021 for morning shift', time: minsAgo(48) },
      { id: 'act-4', text: 'Private bus TN07P8842 crew roster updated (driver & conductor)', time: minsAgo(120) },
    ],
    contactMessages: [],
    locationRecords: [],
    staffCredentials: {},
    adminCredential: null,
  };
}

function loadDb(): DatabaseSchema {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(DB_FILE)) {
      const seed = createInitialSeed();
      fs.writeFileSync(DB_FILE, JSON.stringify(seed, null, 2), 'utf8');
      return seed;
    }
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw) as DatabaseSchema;
    if (!parsed || !Array.isArray(parsed.buses)) {
      throw new Error('Corrupt DB file');
    }
    parsed.locationRecords = parsed.locationRecords || [];
    parsed.staffCredentials = parsed.staffCredentials || {};
    parsed.adminCredential = parsed.adminCredential || null;
    parsed.contactMessages = parsed.contactMessages || [];
    return parsed;
  } catch {
    const seed = createInitialSeed();
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(DB_FILE, JSON.stringify(seed, null, 2), 'utf8');
    } catch {
      // ignore fs fallback error
    }
    return seed;
  }
}

let db: DatabaseSchema = loadDb();

function persistDb(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpFile = `${DB_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf8');
    fs.renameSync(tmpFile, DB_FILE);
  } catch (err) {
    console.error('Failed to persist DB:', err);
  }
}

export function getDb(): DatabaseSchema {
  return db;
}

export function mutateDb<T>(mutator: (draft: DatabaseSchema) => T): T {
  const draft = structuredClone(db);
  const result = mutator(draft);
  db = draft;
  persistDb();
  return result;
}

export function normalizeBusNumber(value: unknown): string {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function maskPhone(phone?: string): string {
  if (!phone) return 'Not available';
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length < 4) return 'Available via desk';
  return `Desk relay · ending ${digits.slice(-4)}`;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
