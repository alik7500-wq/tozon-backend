import express from 'express';
import jwt from 'jsonwebtoken';
import {connectDB} from '../../src/db/connection.js';
import {errorHandler} from '../../src/shared/errors/errorHandler.js';
for(const value of [process.env.SUPABASE_URL,process.env.TEST_SUPABASE_URL]) {
  if(new URL(value).origin!=='http://127.0.0.1:54321') throw Error('Supabase is not local');
}
connectDB();
const {default: router}=await import('../../src/modules/sms/sms.router.js');
const app=express();
app.use(express.json());
app.use((req,res,next)=>{
  if(req.path==='/ready') return res.send('ready');
  if(!/^\/api\/sms\/manual-notifications(?:\/\d+\/confirm)?$/.test(req.path)) return res.sendStatus(404);
  const actor=req.get('x-fixture-user');
  if(['5','6','7','8'].includes(actor)) {
    req.headers.authorization='Bearer '+jwt.sign({id:Number(actor)},process.env.JWT_SECRET);
  }
  next();
});
app.use('/api/sms',router);
app.use(errorHandler);
app.listen(17842,'127.0.0.1');
