import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'node:crypto';

const mockState = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  resolveOrCreateActiveContactResult: vi.fn()
}));

vi.mock('../../../db/connection.js', () => ({
  getServiceDB: () => ({ rpc: mockState.rpc, from: mockState.from }),
  getDB: () => ({ rpc: mockState.rpc, from: mockState.from })
}));

vi.mock('../../contacts/contacts.service.js', () => ({
  ContactsService: {
    resolveOrCreateActiveContactResult: mockState.resolveOrCreateActiveContactResult
  }
}));

import { commitImport } from '../intake.service.js';

function makeSignedBody(rows) {
  const settings = { source: 'WEBINAR', campaign: 'Launch', project_id: null, manager_id: null };
  const payload = { settings, rows };
  const expires = Date.now() + 60_000;
  const secret = process.env.JWT_SECRET || 'test-only-preview-secret';
  const token = crypto.createHmac('sha256', secret).update(JSON.stringify({ data: payload, actor: 1, expires })).digest('hex');
  return { payload, expires, token };
}

describe('GAP-04.3: intake.service.js safe contact linking & recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.JWT_SECRET = 'test-only-preview-secret';
    mockState.rpc.mockImplementation(async (fn) => {
      if (fn === 'crm_intake_settings') return { data: { projects: [{ id: 10 }], users: [] }, error: null };
      if (fn === 'crm_intake_lead') return { data: { outcome: 'CREATED', lead_id: 777, organization_id: 1 }, error: null };
      return { data: null, error: null };
    });
  });

  it('marks row ERROR (never completed) when contact resolver fails or UPDATE leads.contact_id fails, and recovers on retry without creating new lead', async () => {
    const body = makeSignedBody([{ row: 1, full_name: 'Иван', phone: '+992900112233' }]);

    // 1. Resolver fails -> outcome: ERROR (not CREATED!)
    mockState.resolveOrCreateActiveContactResult.mockRejectedValueOnce(new Error('RESOLVER_DOWN'));
    const r1 = await commitImport(body, { id: 1 });
    expect(r1.results[0].outcome).toBe('ERROR');

    // 2. UPDATE leads.contact_id fails -> outcome: ERROR
    mockState.resolveOrCreateActiveContactResult.mockResolvedValueOnce({ status: 'CREATED', contact: { id: 55 } });
    mockState.from.mockReturnValueOnce({
      update: () => ({
        eq: () => ({
          is: () => ({
            select: () => ({
              maybeSingle: async () => ({ data: null, error: new Error('DB_UPDATE_FAILED') })
            })
          })
        })
      })
    });
    const r2 = await commitImport(body, { id: 1 });
    expect(r2.results[0].outcome).toBe('ERROR');

    // 3. Retry after partial import (crm_intake_lead returns DUPLICATE with lead_id=777) -> repairs contact_id cleanly!
    mockState.rpc.mockImplementation(async (fn) => {
      if (fn === 'crm_intake_settings') return { data: { projects: [{ id: 10 }], users: [] }, error: null };
      if (fn === 'crm_intake_lead') return { data: { outcome: 'DUPLICATE', lead_id: 777, organization_id: 1 }, error: null };
      return { data: null, error: null };
    });
    mockState.resolveOrCreateActiveContactResult.mockResolvedValueOnce({ status: 'RESOLVED', contact: { id: 55 } });
    mockState.from.mockReturnValueOnce({
      update: () => ({
        eq: () => ({
          is: () => ({
            select: () => ({
              maybeSingle: async () => ({ data: { id: 777, contact_id: 55 }, error: null })
            })
          })
        })
      })
    });
    const r3 = await commitImport(body, { id: 1 });
    expect(r3.results[0].outcome).toBe('DUPLICATE');
    expect(r3.results[0].lead_id).toBe(777);
  });

  it('returns CONTACT_AMBIGUOUS (not completed) when phone matches multiple ACTIVE contacts', async () => {
    const body = makeSignedBody([{ row: 1, full_name: 'Иван', phone: '+992900112233' }]);
    mockState.resolveOrCreateActiveContactResult.mockResolvedValueOnce({
      status: 'AMBIGUOUS',
      candidate_ids: [10, 11],
      contact: null
    });

    const res = await commitImport(body, { id: 1 });
    expect(res.results[0].outcome).toBe('CONTACT_AMBIGUOUS');
    expect(res.results[0].candidate_ids).toEqual([10, 11]);
  });
});
