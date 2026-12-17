import express from 'express';
import cookieParser from 'cookie-parser';
import { connectDB } from '../../src/db/connection.js';
import auth from '../../src/modules/auth/auth.router.js';
import inventory from '../../src/modules/inventory/inventory.router.js';
import deals from '../../src/modules/deals/deals.router.js';
import finance from '../../src/modules/finance/finance.router.js';
import visual3d from '../../src/modules/visual3d/visual3d.router.js';
import {errorHandler} from '../../src/shared/errors/errorHandler.js';

if (process.env.TEST_SUPABASE_URL !== 'http://127.0.0.1:54321' ||
    process.env.SUPABASE_SERVER_ACCESS !== 'service_role' ||
    process.env.NODE_ENV !== 'test') throw new Error('R16 requires the local isolated Supabase');
connectDB();
const app = express();
app.use(express.json(), cookieParser());
app.get('/ready', (_req,res)=>res.send('ready'));
app.get('/', (_req,res)=>res.type('html').send('<!doctype html><title>R16 test fixture</title>'));
app.use('/api/auth', auth);
app.use('/api/inventory', inventory);
app.use('/api/deals', deals);
app.use('/api/finance', finance);
app.use('/api', visual3d);
app.use(errorHandler);
app.listen(17842,'127.0.0.1');
