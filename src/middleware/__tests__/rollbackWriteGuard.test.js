import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRollbackWriteGuard } from '../rollbackWriteGuard.js';

describe('GAP-07.2: rollbackWriteGuard blocks incompatible writes while preserving reads', () => {
  let enabled;
  let mockInstagramSend;
  let mockDbWrite;
  let mockGetTaskById;
  let app;

  beforeEach(() => {
    enabled = true;
    mockInstagramSend = vi.fn();
    mockDbWrite = vi.fn();
    mockGetTaskById = vi.fn(async (id) => {
      if (id === 200) return { id: 200, due_at: '2026-12-01T09:00:00.000Z', due_date_only: false };
      return { id, due_at: null, due_date_only: true };
    });

    app = express();
    app.use(express.json());
    app.use(createRollbackWriteGuard({
      isEnabled: () => enabled,
      getTaskById: mockGetTaskById
    }));

    // Read endpoints
    app.get('/api/leads', (_req, res) => res.json({ status: 'success', data: [] }));
    app.get('/api/tasks', (_req, res) => res.json({ status: 'success', data: [] }));
    app.get('/api/integrations/instagram/inbox/1', (_req, res) => res.json({ status: 'success', data: [] }));

    // Write endpoints
    app.post('/api/integrations/instagram/send/:account/:contact', (req, res) => {
      mockInstagramSend(req.params.contact, req.body?.text);
      res.json({ status: 'success' });
    });
    app.patch('/api/leads/:id/assign', (req, res) => {
      mockDbWrite('assign', req.params.id);
      res.json({ status: 'success' });
    });
    app.post('/api/leads/distribution/settings', (_req, res) => {
      mockDbWrite('distribution');
      res.json({ status: 'success' });
    });
    app.patch('/api/leads/:id/status', (req, res) => {
      mockDbWrite('status', req.params.id);
      res.json({ status: 'success' });
    });
    app.patch('/api/leads/:id', (req, res) => {
      mockDbWrite('lead_patch', req.params.id, req.body);
      res.json({ status: 'success' });
    });
    app.put('/api/tasks/:id', (req, res) => {
      mockDbWrite('task_put', req.params.id, req.body);
      res.json({ status: 'success' });
    });
  });

  it('allows read endpoints during rollback compat mode', async () => {
    expect((await request(app).get('/api/leads')).status).toBe(200);
    expect((await request(app).get('/api/tasks')).status).toBe(200);
    expect((await request(app).get('/api/integrations/instagram/inbox/1')).status).toBe(200);
  });

  it('blocks Instagram outbound send before reaching provider', async () => {
    const res = await request(app).post('/api/integrations/instagram/send/1/ig_u_1').send({ text: 'Hello' });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('ROLLBACK_COMPAT_READ_ONLY_INSTAGRAM');
    expect(mockInstagramSend).not.toHaveBeenCalled();
  });

  it('blocks manual/auto assignment and stage/status bypasses before DB write', async () => {
    const r1 = await request(app).patch('/api/leads/10/assign').send({ responsible_user_id: 2 });
    expect(r1.status).toBe(503);
    expect(r1.body.code).toBe('ROLLBACK_COMPAT_ASSIGNMENT_BLOCKED');

    const r2 = await request(app).post('/api/leads/distribution/settings').send({ enabled: true });
    expect(r2.status).toBe(503);
    expect(r2.body.code).toBe('ROLLBACK_COMPAT_ASSIGNMENT_BLOCKED');

    const r3 = await request(app).patch('/api/leads/10/status').send({ status: 'WON' });
    expect(r3.status).toBe(503);
    expect(r3.body.code).toBe('ROLLBACK_COMPAT_STAGE_BLOCKED');

    const r4 = await request(app).patch('/api/leads/10').send({ responsible_user_id: 2 });
    expect(r4.status).toBe(503);
    expect(r4.body.code).toBe('ROLLBACK_COMPAT_ASSIGNMENT_BLOCKED');

    const r5 = await request(app).patch('/api/leads/10').send({ stage: 'SIGNED' });
    expect(r5.status).toBe(503);
    expect(r5.body.code).toBe('ROLLBACK_COMPAT_STAGE_BLOCKED');

    expect(mockDbWrite).not.toHaveBeenCalled();

    // Non-conflicting lead notes update still works
    const okLead = await request(app).patch('/api/leads/10').send({ notes: 'Call back tomorrow' });
    expect(okLead.status).toBe(200);
    expect(mockDbWrite).toHaveBeenCalledTimes(1);
  });

  it('blocks due_date mutation on existing exact-time tasks, allows legacy date-only tasks', async () => {
    const blocked = await request(app).put('/api/tasks/200').send({ due_date: '2026-12-10' });
    expect(blocked.status).toBe(503);
    expect(blocked.body.code).toBe('ROLLBACK_COMPAT_EXACT_TASK_DUE_BLOCKED');
    expect(mockDbWrite).not.toHaveBeenCalled();

    const allowed = await request(app).put('/api/tasks/201').send({ due_date: '2026-12-10' });
    expect(allowed.status).toBe(200);
    expect(mockDbWrite).toHaveBeenCalledTimes(1);
  });

  it('passes all requests through when rollback compat mode is disabled', async () => {
    enabled = false;
    const res = await request(app).post('/api/integrations/instagram/send/1/ig_u_1').send({ text: 'Hello' });
    expect(res.status).toBe(200);
    expect(mockInstagramSend).toHaveBeenCalledTimes(1);
  });
});
