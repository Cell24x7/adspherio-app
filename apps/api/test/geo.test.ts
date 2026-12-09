/**
 * Location data import and search (GEO-01), IP lookup mapping (GEO-02) and archive readers.
 * GeoNames files are small samples built in the test, in the real GeoNames formats.
 */
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import { Role } from '@adspherio/shared';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Migrator } from '@/db/migrator';
import { readTarGzEntry, readZipEntry } from '@/lib/archive';
import { UNKNOWN_LOCATION, lookupIp, setGeoipReaderForTests } from '@/lib/geoip';
import { MIGRATIONS } from '@/migrations';
import { startSession } from '@/modules/auth/auth.service';
import { GeoCityModel } from '@/modules/geo/geoCity.model';
import { GeoPincodeModel } from '@/modules/geo/geoPincode.model';
import {
  importGeoData,
  parseAdmin1,
  parseCities,
  parsePincodes,
  type FileSource,
} from '@/modules/geo/geo.import';

import { createUser, resetTestDb, startTestDb, stopTestDb, testApp } from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const app = testApp();
const ctx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };

/** A ZIP with stored (uncompressed) entries. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8');
    const nameBytes = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralDir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDir, end]);
}

/** A .tar.gz with regular files. */
function tarGz(files: Record<string, Buffer>): Buffer {
  const parts: Buffer[] = [];
  for (const [name, data] of Object.entries(files)) {
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, 'utf8');
    header.write('0000644\0', 100);
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
    header.write('0', 156);
    parts.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

const tsv = (rows: (string | number)[][]) => rows.map((row) => row.join('\t')).join('\n');
const city = (
  id: number,
  name: string,
  lat: number,
  lng: number,
  country: string,
  admin1: string,
  population: number,
  feature = 'PPL',
) => [
  id,
  name,
  name,
  '',
  lat,
  lng,
  'P',
  feature,
  country,
  '',
  admin1,
  '',
  '',
  '',
  population,
  '',
  '',
  'Asia/Kolkata',
  '2024-01-01',
];

const ADMIN1 = tsv([
  ['IN.16', 'Maharashtra', 'Maharashtra', 1264418],
  ['US.CA', 'California', 'California', 5332921],
  ['GB.ENG', 'England', 'England', 6269131],
]);
const CITIES15000 = tsv([
  city(1259229, 'Pune', 18.51957, 73.85535, 'IN', '16', 3124458),
  city(1275339, 'Mumbai', 19.07283, 72.88261, 'IN', '16', 12691836),
  city(5368361, 'Los Angeles', 34.05223, -118.24368, 'US', 'CA', 3971883),
  city(9999999, 'Pune Camp', 18.5, 73.88, 'IN', '16', 50_000, 'PPLX'),
]);
const CITIES1000 = tsv([
  city(1259229, 'Pune', 18.51957, 73.85535, 'IN', '16', 3124458),
  city(1262180, 'Lonavla', 18.75275, 73.40575, 'IN', '16', 57698),
  city(2643743, 'London', 51.50853, -0.12574, 'GB', 'ENG', 8961989),
]);
const POSTAL = tsv([
  [
    'IN',
    '411001',
    'Pune New Bazar',
    'Maharashtra',
    '16',
    'Pune',
    '521',
    'Pune City',
    '',
    '18.5372',
    '73.8551',
    '1',
  ],
  [
    'IN',
    '411001',
    'Dr.B.A. Chowk',
    'Maharashtra',
    '16',
    'Pune',
    '521',
    'Pune City',
    '',
    '18.5390',
    '73.8560',
    '1',
  ],
  [
    'IN',
    '411002',
    'Bad Point',
    'Maharashtra',
    '16',
    'Pune',
    '521',
    'Pune City',
    '',
    '73.85',
    '18.53',
    '1',
  ],
  [
    'IN',
    '411002',
    'Good Point',
    'Maharashtra',
    '16',
    'Pune',
    '521',
    'Pune City',
    '',
    '18.5100',
    '73.8600',
    '1',
  ],
  [
    'IN',
    '410401',
    'Lonavala',
    'Maharashtra',
    '16',
    'Pune',
    '521',
    'Maval',
    '',
    '18.7500',
    '73.4000',
    '1',
  ],
]);

const files: Record<string, Buffer> = {
  admin1: Buffer.from(ADMIN1),
  cities15000: zip({ 'cities15000.txt': CITIES15000 }),
  cities1000: zip({ 'cities1000.txt': CITIES1000 }),
  postalIN: zip({ 'readme.txt': 'GeoNames', 'IN.txt': POSTAL }),
};
const source: FileSource = (name) => Promise.resolve(files[name]!);

beforeAll(startTestDb, 120_000);
afterAll(stopTestDb);
beforeEach(async () => {
  await resetTestDb();
  await new Migrator(mongoose.connection.db!, mongoose.connection.getClient(), MIGRATIONS).up();
});

describe('archive readers', () => {
  it('reads ZIP and tar.gz entries by name', () => {
    expect(readZipEntry(files.postalIN!, (name) => name === 'IN.txt')?.toString()).toBe(POSTAL);
    expect(readZipEntry(files.postalIN!, (name) => name === 'missing.txt')).toBeNull();
    expect(() => readZipEntry(Buffer.from('not a zip at all, sorry'), () => true)).toThrow(
      'Not a ZIP',
    );
    const archive = tarGz({
      'GeoLite2-City_20261208/LICENSE.txt': Buffer.from('licence'),
      'GeoLite2-City_20261208/GeoLite2-City.mmdb': Buffer.from('mmdb bytes'),
    });
    expect(readTarGzEntry(archive, (name) => name.endsWith('.mmdb'))?.toString()).toBe(
      'mmdb bytes',
    );
  });
});

describe('GeoNames parsing (GEO-01)', () => {
  it('maps Indian states to our codes and skips sections of cities', () => {
    expect(parseAdmin1(ADMIN1)).toEqual([
      { countryCode: 'US', code: 'CA', name: 'California' },
      { countryCode: 'GB', code: 'ENG', name: 'England' },
    ]);
    const cities = parseCities(CITIES15000);
    expect(cities.map((row) => row.code)).toEqual(['gn-1259229', 'gn-1275339', 'gn-5368361']);
    expect(cities[0]).toMatchObject({ stateCode: 'MH', nameLower: 'pune', population: 3124458 });
    expect(parseCities(CITIES1000, 'IN').map((row) => row.name)).toEqual(['Pune', 'Lonavla']);
  });

  it('groups post offices into one point per pincode and finds the nearest city', () => {
    const cities = [...parseCities(CITIES15000), ...parseCities(CITIES1000, 'IN')];
    const pins = parsePincodes(POSTAL, cities);
    expect(pins).toHaveLength(3);
    expect(pins[0]).toMatchObject({
      pincode: '411001',
      stateCode: 'MH',
      district: 'Pune',
      officeName: 'Pune New Bazar',
      lat: 18.5381,
      lng: 73.85555,
      cityCode: 'gn-1259229',
    });
    // The swapped point is ignored.
    expect(pins[1]).toMatchObject({ pincode: '411002', lat: 18.51, lng: 73.86 });
    // Lonavla is 57,698 people: nearest big city.
    expect(pins[2]).toMatchObject({ pincode: '410401', cityCode: 'gn-1262180' });
  });
});

describe('import and search (GEO-01)', () => {
  it('imports twice without duplicates, then searches every level', async () => {
    const first = await importGeoData(source);
    expect(first).toMatchObject({ states: 2, cities: 4, pincodes: 3 });
    await importGeoData(source);
    // London is only in cities1000, which is read for India only.
    expect(await GeoCityModel.countDocuments()).toBe(4);
    expect(await GeoPincodeModel.countDocuments()).toBe(3);

    const user = await createUser({
      role: Role.Advertiser,
      email: `geo-${randomUUID()}@example.com`,
    });
    const token = (await startSession(user, ctx)).accessToken;
    const get = (path: string) =>
      request(app)
        .get(`/api/v1/geo/${path}`)
        .set({ Authorization: `Bearer ${token}` });

    const countries = await get('countries?q=ind');
    expect(countries.status).toBe(200);
    expect(countries.body.data[0]).toMatchObject({ level: 'country', code: 'IN', label: 'India' });
    expect((await get('countries')).body.data[0].code).toBe('IN');

    const states = await get('states?country=IN&q=maha');
    expect(states.body.data).toEqual([
      expect.objectContaining({
        level: 'state',
        code: 'IN-MH',
        label: 'Maharashtra',
        detail: 'India',
      }),
    ]);
    expect((await get('states?country=US')).body.data[0]).toMatchObject({ code: 'US-CA' });

    const cities = await get('cities?q=pun&country=IN');
    expect(cities.body.data[0]).toMatchObject({
      level: 'city',
      code: 'gn-1259229',
      label: 'Pune, Maharashtra',
      lat: 18.51957,
    });
    expect((await get('cities?q=l')).body.data.map((row: { code: string }) => row.code)).toEqual([
      'gn-5368361',
      'gn-1262180',
    ]);

    const pins = await get('pincodes?q=4110');
    expect(pins.body.data.map((row: { code: string }) => row.code)).toEqual(['411001', '411002']);
    expect(pins.body.data[0]).toMatchObject({
      label: '411001 (Pune)',
      detail: 'Pune New Bazar · Pune, Maharashtra',
    });

    const check = await request(app)
      .post('/api/v1/geo/pincodes/check')
      .set({ Authorization: `Bearer ${token}` })
      .send({ pincodes: ['411001', '411001', '999999', '410401'] });
    expect(check.status).toBe(200);
    expect(check.body.data.valid.map((row: { code: string }) => row.code)).toEqual([
      '411001',
      '410401',
    ]);
    expect(check.body.data.invalid).toEqual(['999999']);
    expect(
      (
        await request(app)
          .post('/api/v1/geo/pincodes/check')
          .set({ Authorization: `Bearer ${token}` })
          .send({ pincodes: ['12345'] })
      ).status,
    ).toBe(400);
    expect((await request(app).get('/api/v1/geo/countries')).status).toBe(401);
  });
});

describe('IP to location (GEO-02)', () => {
  it('maps MaxMind records to our codes and never throws', async () => {
    await importGeoData(source);
    const records: Record<string, unknown> = {
      '49.36.10.1': {
        country: { iso_code: 'IN' },
        subdivisions: [{ iso_code: 'MH' }],
        city: { names: { en: 'Pune' } },
        postal: { code: '411001' },
        location: { latitude: 18.52, longitude: 73.86, accuracy_radius: 20 },
      },
      '2405:201::1': {
        country: { iso_code: 'IN' },
        subdivisions: [{ iso_code: 'UT' }],
        city: { names: { en: 'Dehradun' } },
        location: { latitude: 30.3, longitude: 78.0, accuracy_radius: 50 },
      },
    };
    setGeoipReaderForTests({ get: (ip) => records[ip] ?? null });
    try {
      expect(await lookupIp('49.36.10.1')).toEqual({
        countryCode: 'IN',
        stateCode: 'MH',
        cityCode: 'gn-1259229',
        pincode: '411001',
        lat: 18.52,
        lng: 73.86,
        accuracyKm: 20,
      });
      // Uttarakhand is UT in ISO and UK in our list; Dehradun is not in the sample cities.
      expect(await lookupIp('2405:201::1')).toMatchObject({ stateCode: 'UK', cityCode: null });
      expect(await lookupIp('10.0.0.1')).toEqual(UNKNOWN_LOCATION);
      expect(await lookupIp('not an ip')).toEqual(UNKNOWN_LOCATION);
      setGeoipReaderForTests({
        get: () => {
          throw new Error('corrupt database');
        },
      });
      expect(await lookupIp('49.36.10.1')).toEqual(UNKNOWN_LOCATION);
      setGeoipReaderForTests(null);
      expect(await lookupIp('49.36.10.1')).toEqual(UNKNOWN_LOCATION);
    } finally {
      setGeoipReaderForTests(null);
    }
  });
});
