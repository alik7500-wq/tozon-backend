import express from 'express';
import { DealsRepository } from './deals.repository.js';
import { DictionariesRepository } from '../dictionaries/dictionaries.repository.js';
import { TasksService } from '../tasks/tasks.service.js';
import { marketingAttributionService } from '../reports/marketingAttribution.service.js';
import { protect, restrictTo } from '../../middleware/auth.middleware.js';
import { resolveCashDeskAccess } from '../../middleware/cashDeskAuth.middleware.js';
import { AppError } from '../../shared/errors/errorHandler.js';
import { parseOptionalBigInt, parseRequiredBigInt } from '../../utils/idNormalizer.js';
import rateLimit from 'express-rate-limit';
import { buyerIdentity,buyerMaterials,buyerCommunications } from '../buyer-portal/instance.js';
import multer from 'multer';
import { buyerEnabled, BuyerPortalError } from '../buyer-portal/identity.service.js';
import { hasSection, canRecordOwnDealPayment, canRecordDealPayment } from '../../middleware/sectionAccess.js';
import { assignedCustomerProjectIds, isProjectSalesManager, projectCustomerDeal, sameDealOwner } from './projectCustomerAccess.js';

const router = express.Router();

function readsProjectCustomers(req) {
  return req.query.view === 'project-customers'
    && isProjectSalesManager(req.user) && hasSection(req.user, 'deals.view');
}

async function requireOwnDealForWrite(req, _res, next) {
  if (!isProjectSalesManager(req.user)) return next();
  try {
    const id = parseRequiredBigInt(req.params.id, 'id');
    const deal = await DealsRepository.findOwner(id);
    if (!deal || !sameDealOwner(req.user, deal)) {
      throw new AppError('Изменять можно только закреплённые сделки', 403);
    }
    next();
  } catch (error) {
    next(error);
  }
}

router.use(protect);
router.use('/:id/buyer-inquiries',(req,res,next)=>buyerEnabled()?next():res.sendStatus(404));
const buyerCommunicationRun=fn=>async(req,res)=>{
 res.set('Cache-Control','no-store');
 try{res.json({data:await fn(req)});}catch(e){res.status(e instanceof BuyerPortalError?e.statusCode:503).json({message:e instanceof BuyerPortalError?e.message:'BUYER_COMMUNICATION_UNAVAILABLE'});}
};
router.use('/:id/buyer-notices',(req,res,next)=>buyerEnabled()?next():res.sendStatus(404));
router.get('/:id/buyer-notices',buyerCommunicationRun(req=>buyerCommunications.staffNotices(parseRequiredBigInt(req.params.id,'id'),req.user)));
router.get('/:id/buyer-inquiries',buyerCommunicationRun(req=>buyerCommunications.staffList(parseRequiredBigInt(req.params.id,'id'),req.user)));
router.post('/:id/buyer-inquiries/reply',buyerCommunicationRun(req=>buyerCommunications.reply(parseRequiredBigInt(req.params.id,'id'),req.user,req.body||{})));
const buyerUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:12*1024*1024,files:1,fields:5}}).single('file');
router.use('/:id/buyer-documents',(req,res,next)=>buyerEnabled()?next():res.sendStatus(404));
const buyerDocumentRun=fn=>async(req,res)=>{
 res.set('Cache-Control','no-store');
 try{res.json({data:await fn(req)});}catch(e){res.status(e instanceof BuyerPortalError?e.statusCode:503).json({message:e instanceof BuyerPortalError?e.message:'BUYER_DOCUMENT_UNAVAILABLE'});}
};
router.get('/:id/buyer-documents',buyerDocumentRun(req=>buyerMaterials.staffList(parseRequiredBigInt(req.params.id,'id'),req.user)));
router.post('/:id/buyer-documents',rateLimit({windowMs:15*60000,limit:20,keyGenerator:req=>String(req.user.id)}),async(req,res,next)=>{
 try{const deal=await buyerIdentity.repo.deal(parseRequiredBigInt(req.params.id,'id'));buyerIdentity.assertStaff(req.user,deal);next();}
 catch{res.status(403).json({message:'BUYER_ACCESS_DENIED'});}
},(req,res,next)=>buyerUpload(req,res,error=>error?res.status(400).json({message:'BUYER_DOCUMENT_INVALID'}):next()),buyerDocumentRun(req=>buyerMaterials.upload(parseRequiredBigInt(req.params.id,'id'),req.user,req.body,req.file)));
router.post('/:id/buyer-documents/:documentId/action',buyerDocumentRun(req=>buyerMaterials.publish(parseRequiredBigInt(req.params.id,'id'),req.params.documentId,req.user,req.body?.action)));
router.post('/:id/buyer-documents/:documentId/file',async(req,res)=>{
 try{const file=await buyerMaterials.staffAsset(parseRequiredBigInt(req.params.id,'id'),req.user,req.params.documentId);
 res.set({'Content-Type':file.mime,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Disposition':`attachment; filename="${file.filename}"`}).send(file.buffer);
 }catch(e){res.status(e instanceof BuyerPortalError?e.statusCode:503).json({message:'BUYER_DOCUMENT_UNAVAILABLE'});}
});

router.use('/:id/buyer-participants',(req,res,next)=>buyerEnabled()?next():res.sendStatus(404));
router.get('/:id/buyer-participants/candidate/:leadId',buyerCommunicationRun(req=>buyerIdentity.participantCandidate(parseRequiredBigInt(req.params.id,'id'),req.user,req.params.leadId)));
router.get('/:id/buyer-participants',buyerCommunicationRun(req=>buyerIdentity.participantList(parseRequiredBigInt(req.params.id,'id'),req.user)));
router.post('/:id/buyer-participants',buyerCommunicationRun(req=>buyerIdentity.addParticipant(parseRequiredBigInt(req.params.id,'id'),req.user,req.body||{})));
router.post('/:id/buyer-participants/:participantId/revoke',buyerCommunicationRun(req=>buyerIdentity.revokeParticipant(parseRequiredBigInt(req.params.id,'id'),req.user,req.params.participantId)));

router.get('/:id/buyer-status',(req,res,next)=>buyerEnabled()?next():res.sendStatus(404),async(req,res)=>{
  res.set('Cache-Control','no-store');
  try {res.json({data:await buyerIdentity.staffStatus(parseRequiredBigInt(req.params.id,'id'),req.user,req.query?.participantId)});}
  catch(e){res.status(e instanceof BuyerPortalError?e.statusCode:503).json({message:e instanceof BuyerPortalError?e.message:'BUYER_SERVICE_UNAVAILABLE'});}
});

router.get('/:id/buyer-connections',(req,res,next)=>buyerEnabled()?next():res.sendStatus(404),buyerCommunicationRun(req=>buyerIdentity.connectionRequests(parseRequiredBigInt(req.params.id,'id'),req.user)));
router.post('/:id/buyer-connections/approve',(req,res,next)=>buyerEnabled()?next():res.sendStatus(404),buyerCommunicationRun(req=>buyerIdentity.approveConnection(parseRequiredBigInt(req.params.id,'id'),req.user,req.body||{})));

router.post('/:id/buyer-invites',
  (req,res,next)=>buyerEnabled()?next():res.sendStatus(404),
  rateLimit({windowMs:15*60000,limit:20,keyGenerator:req=>String(req.user.id)}),
  async(req,res)=>{
    res.set('Cache-Control','no-store');
    try { res.status(201).json({data:await buyerIdentity.createInvite(req.params.id,req.user,req.body?.participantId)}); }
    catch(e) { res.status(e instanceof BuyerPortalError?e.statusCode:503).json({message:e instanceof BuyerPortalError?e.message:'BUYER_SERVICE_UNAVAILABLE'}); }
  });

router.post('/:id/buyer-unlink',
  (req,res,next)=>buyerEnabled()?next():res.sendStatus(404),
  async(req,res)=>{
    res.set('Cache-Control','no-store');
    try { res.json({data:await buyerIdentity.unlink(parseRequiredBigInt(req.params.id,'id'),req.user)}); }
    catch(e) { res.status(e instanceof BuyerPortalError?e.statusCode:503).json({message:e instanceof BuyerPortalError?e.message:'BUYER_SERVICE_UNAVAILABLE'}); }
  });

router.get('/stats', async (req, res, next) => {
  try {
    const projectView = readsProjectCustomers(req);
    const stats = await DealsRepository.getStats(projectView ? assignedCustomerProjectIds(req.user) : undefined);
    if (projectView) res.set('Cache-Control', 'no-store');
    res.status(200).json({ status: 'success', data: { stats } });
  } catch (error) {
    next(error);
  }
});

router.get('/available-units', async (req, res, next) => {
  try {
    const cleanProjectId = parseOptionalBigInt(req.query.projectId);
    const units = await DealsRepository.getAvailableUnits(cleanProjectId);
    res.status(200).json({ status: 'success', data: { units } });
  } catch (error) {
    next(error);
  }
});

router.get('/', async (req, res, next) => {
  try {
    const isSalesManager = req.user?.role === 'SALES_MANAGER';
    const projectView = readsProjectCustomers(req);
    const filters = {
      search: req.query.search,
      status: req.query.status,
      projectId: parseOptionalBigInt(req.query.projectId),
      buildingId: parseOptionalBigInt(req.query.buildingId),
      managerId: isSalesManager && !projectView ? req.user.id : parseOptionalBigInt(req.query.managerId || req.query.responsibleUserId),
      projectIds: projectView ? assignedCustomerProjectIds(req.user) : undefined,
      paymentType: req.query.paymentType,
      period: req.query.period,
    };
    const deals = await DealsRepository.findAll(filters);
    const effectiveDeals = projectView
      ? deals.map(deal => projectCustomerDeal(req.user, deal))
      : isSalesManager ? deals.filter(deal => sameDealOwner(req.user, deal)) : deals;
    if (projectView) res.set('Cache-Control', 'no-store');
    res.status(200).json({ status: 'success', data: { deals: effectiveDeals } });
  } catch (error) {
    next(error);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const cleanId = parseRequiredBigInt(req.params.id, 'id');
    const projectView = readsProjectCustomers(req);
    const deal = await DealsRepository.getDealById(cleanId, projectView ? assignedCustomerProjectIds(req.user) : undefined);
    if (!deal) {
      return next(new AppError('Сделка не найдена', 404));
    }
    if (!projectView && req.user?.role === 'SALES_MANAGER' && !sameDealOwner(req.user, deal)) {
      return next(new AppError('У вас нет доступа к сделкам других менеджеров', 403));
    }
    if (projectView) res.set('Cache-Control', 'no-store');
    res.status(200).json({ status: 'success', data: { deal: projectView ? projectCustomerDeal(req.user, deal) : deal } });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/deals/:id - Update deal details (ADMIN ONLY for corrections)
router.get('/:id/amendments', restrictTo('ADMIN'), async (req, res, next) => {
  try {
    const amendments = await DealsRepository.getAmendmentHistory(parseRequiredBigInt(req.params.id, 'id'));
    res.status(200).json({ status: 'success', data: { amendments } });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/amend', requireOwnDealForWrite, restrictTo('ADMIN'), async (req, res, next) => {
  try {
    const cleanId = parseRequiredBigInt(req.params.id, 'id');
    const deal = await DealsRepository.amendDeal(cleanId, req.body, req.user.id);
    res.status(200).json({ status: 'success', data: { deal } });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/installment-type', requireOwnDealForWrite, restrictTo('ADMIN'), async (req, res, next) => {
  try {
    const cleanId = parseRequiredBigInt(req.params.id, 'id');
    const deal = await DealsRepository.changeInstallmentType(cleanId, req.body, req.user.id);
    res.status(200).json({ status: 'success', data: { deal } });
  } catch (error) {
    next(error);
  }
});

router.patch('/:id', requireOwnDealForWrite, restrictTo('ADMIN'), async (req, res, next) => {
  try {
    const cleanId = parseRequiredBigInt(req.params.id, 'id');
    const deal = await DealsRepository.updateDeal(cleanId, req.body, req.user.id);
    res.status(200).json({ status: 'success', data: { deal } });
  } catch (error) {
    next(error);
  }
});

// Resolve financial permissions only when this sale also records an initial receipt.
const recordsInitialPayment = body => (body.status || 'SIGNED') === 'SIGNED' && body.record_initial_payment && Number(body.down_payment_minor) > 0;
router.post('/', (req, res, next) => recordsInitialPayment(req.body) ? resolveCashDeskAccess(req, res, next) : next(), async (req, res, next) => {
  try {
    const leadId = parseRequiredBigInt(req.body.lead_id, 'lead_id');
    const unitId = parseRequiredBigInt(req.body.unit_id, 'unit_id');
    const { final_price_minor } = req.body;
    if (final_price_minor === undefined) {
      return next(new AppError('Сумма сделки обязательна', 400));
    }

    let initialCashDeskId = null;
    if (recordsInitialPayment(req.body)) {
      initialCashDeskId = req.body.initial_payment_cash_desk_id || req.body.cash_desk_id;
      if (!initialCashDeskId) return next(new AppError('Выберите кассу зачисления первоначального взноса', 400));
      const access = req.cashDeskAccess;
      const regularIncomeAllowed = access?.canCreateIncome && (access.allWritableDesks || access.incomeDeskIds?.includes(initialCashDeskId));
      // A manager with the deal-only right records the first receipt of their own new sale (the sale is created on them),
      // cash only and only into the desks opened for deal receipts.
      const dealOnlyAllowed = !regularIncomeAllowed && canRecordOwnDealPayment(req.user) && !!access?.dealIncomeDeskIds?.includes(initialCashDeskId);
      if (dealOnlyAllowed && String(req.body.initial_payment_method || 'CASH').toUpperCase() !== 'CASH') {
        return next(new AppError('Из сделки менеджер оформляет только кассовый ПКО (наличные)', 403));
      }
      if (!regularIncomeAllowed && !dealOnlyAllowed) {
        return next(new AppError('Выбранная касса недоступна для зачисления средств', 403));
      }
      const desks = await DictionariesRepository.getItems('CASH_DESK');
      if (!desks.some(d => d.id === initialCashDeskId && d.is_active !== false)) {
        return next(new AppError('Выбранная касса не найдена или неактивна', 400));
      }
    }

    const deal = await DealsRepository.createDeal({
      ...req.body,
      lead_id: leadId,
      unit_id: unitId,
      // Both legacy keys must resolve to the same validated destination.
      cash_desk_id: initialCashDeskId,
      initial_payment_cash_desk_id: initialCashDeskId
    }, req.user.id);

    // Auto-generate task for reservation control
    await TasksService.onDealCreated(deal, req.user.id);
    res.status(201).json({ status: 'success', data: { deal } });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/sign', requireOwnDealForWrite, async (req, res, next) => {
  try {
    const cleanId = parseRequiredBigInt(req.params.id, 'id');
    const deal = await DealsRepository.signDeal(cleanId, req.user.id, req.body);
    // Auto-generate task for payment control
    await TasksService.onDealSigned(deal, req.user.id);
    res.status(200).json({ status: 'success', data: { deal } });
  } catch (error) {
    next(error);
  }
});

router.patch('/:id/sales-source', requireOwnDealForWrite, async (req, res, next) => {
  try {
    const cleanId = parseRequiredBigInt(req.params.id, 'id');
    const deal = await marketingAttributionService.updateDealSalesSource(cleanId, req.body, req.user);
    res.status(200).json({ status: 'success', data: { deal } });
  } catch (error) {
    next(error);
  }
});

router.patch('/:id/commission', async (req, res, next) => {
  try {
    const cleanId = parseRequiredBigInt(req.params.id, 'id');
    const deal = await marketingAttributionService.updateDealCommission(cleanId, req.body, req.user);
    res.status(200).json({ status: 'success', data: { deal } });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/cancel', requireOwnDealForWrite, restrictTo('ADMIN', 'SALES_MANAGER', 'MANAGER'), async (req, res, next) => {
  try {
    const cleanId = parseRequiredBigInt(req.params.id, 'id');
    const { reason } = req.body;
    const deal = await DealsRepository.cancelDeal(cleanId, reason, req.user.id, req.user.role);
    res.status(200).json({ status: 'success', data: { deal } });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/terminate', requireOwnDealForWrite, restrictTo('ADMIN'), resolveCashDeskAccess, async (req, res, next) => {
  try {
    const cleanId = parseRequiredBigInt(req.params.id, 'id');
    const deal = await DealsRepository.terminateDeal(cleanId, req.body, req.user.id, req.user.role);
    res.status(200).json({ status: 'success', data: { deal } });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/extend-reservation', requireOwnDealForWrite, async (req, res, next) => {
  try {
    const cleanId = parseRequiredBigInt(req.params.id, 'id');
    const { reservation_expires_at } = req.body;
    if (!reservation_expires_at) {
      return next(new AppError('Укажите новую дату окончания брони', 400));
    }
    const deal = await DealsRepository.extendReservation(cleanId, reservation_expires_at, req.user.id);
    res.status(200).json({ status: 'success', data: { deal } });
  } catch (error) {
    next(error);
  }
});


// Свои сделки — как раньше. Чужую подписанную сделку своего проекта менеджер с правом «ПКО из сделки»
// может только оплатить (наличными, в кассу «только для ПКО из сделки»); менять её он по-прежнему не может.
async function requireDealPaymentScope(req, _res, next) {
  if (!isProjectSalesManager(req.user)) return next();
  try {
    const id = parseRequiredBigInt(req.params.id, 'id');
    const deal = await DealsRepository.findPaymentScope(id);
    if (deal && sameDealOwner(req.user, deal)) return next();
    const inOwnProjects = deal?.project_id != null && assignedCustomerProjectIds(req.user).includes(String(deal.project_id));
    if (deal && deal.status === 'SIGNED' && inOwnProjects && canRecordDealPayment(req.user)) {
      req.otherDealPayment = true;
      return next();
    }
    throw new AppError('Изменять можно только закреплённые сделки', 403);
  } catch (error) {
    next(error);
  }
}

router.post('/:id/payments', requireDealPaymentScope, resolveCashDeskAccess, async (req, res, next) => {
  try {
    const cleanId = parseRequiredBigInt(req.params.id, 'id');
    const { 
      amount_minor, 
      payment_date, 
      method, 
      settlement_method, 
      schedule_id, 
      reference, 
      comment, 
      cash_desk_id, 
      idempotency_key,
      amount_tjs,
      amount_usd,
      exchange_rate,
      currency
    } = req.body;

    if (!amount_minor || amount_minor <= 0) {
      return next(new AppError('Сумма платежа обязательна и должна быть больше нуля', 400));
    }

    const sm = (settlement_method || 'CASH').toUpperCase();
    if (sm === 'INTERNAL_TRANSFER' || sm === 'CONVERSION') {
      return next(new AppError('Внутренние перемещения и конвертации создаются через специальные разделы', 400));
    }

    if (sm === 'CASH' && !cash_desk_id) {
      return next(new AppError('Касса получения средств обязательна для выбора', 400));
    }

    // Менеджер, которому открыт только «ПКО из сделки» (без права на раздел ПКО),
    // принимает оплату только наличными в разрешённую кассу.
    // Также если у менеджера есть только кассы «для ПКО из сделки» (нет обычных касс прихода).
    const dealPaymentOnly = req.otherDealPayment || (canRecordOwnDealPayment(req.user)
      && (!hasSection(req.user, 'finance.payments', true) || !(req.cashDeskAccess?.incomeDeskIds?.length)));
    if (dealPaymentOnly && sm !== 'CASH') {
      return next(new AppError('Из сделки менеджер оформляет только кассовый ПКО (наличные)', 403));
    }

    let finalCashDeskId = cash_desk_id;
    if (sm === 'CASH' && req.cashDeskAccess && !req.cashDeskAccess.isAdmin) {
      // Для менеджера касса зачисления должна входить в список разрешенных для приема платежа по сделке
      const allowedDeskIds = req.otherDealPayment
        ? (req.cashDeskAccess.dealOnlyIncomeDeskIds || [])
        : (req.cashDeskAccess.dealIncomeDeskIds || req.cashDeskAccess.incomeDeskIds || []);
      if (!allowedDeskIds.includes(finalCashDeskId)) {
        return next(new AppError('Выбранная касса недоступна для зачисления средств', 403));
      }
    }

    const parsedTjs = amount_tjs !== undefined && amount_tjs !== null ? Number(amount_tjs) : null;
    const parsedRate = exchange_rate !== undefined && exchange_rate !== null ? Number(exchange_rate) : null;
    const parsedUsd = amount_usd !== undefined && amount_usd !== null ? Number(amount_usd) : Number((amount_minor / 100).toFixed(2));

    // FAIL CLOSED: CASH payment for USD deal requires amount_tjs and exchange_rate
    if (sm === 'CASH' && (parsedTjs === null || parsedTjs <= 0 || parsedRate === null || parsedRate <= 0)) {
      return next(new AppError(
        'Для оформления кассового ПКО необходимо обязательно указывать фактически внесенную сумму в сомони (amount_tjs) и курс обмена (exchange_rate).',
        400,
        'TJS_CASH_SNAPSHOT_REQUIRED'
      ));
    }

    const result = await DealsRepository.recordPayment(
      cleanId,
      {
        amount_minor,
        payment_date,
        method,
        settlement_method: sm,
        schedule_id: parseOptionalBigInt(schedule_id),
        reference,
        comment,
        cash_desk_id: finalCashDeskId,
        idempotency_key: idempotency_key || null,
        amount_tjs: parsedTjs,
        amount_usd: parsedUsd,
        exchange_rate: parsedRate,
        currency: currency || 'USD'
      },
      req.user.id
    );

    const dealData = result.deal || result;
    const paymentData = result.payment || null;
    const statusCode = result.isDuplicate ? 200 : 201;

    res.status(statusCode).json({
      status: 'success',
      data: {
        // По чужой сделке менеджер получает тот же сокращённый вид, что и в списке своего проекта.
        deal: req.otherDealPayment ? projectCustomerDeal(req.user, dealData) : dealData,
        payment: paymentData,
        payment_id: paymentData?.id || null,
        is_duplicate: Boolean(result.isDuplicate)
      }
    });
  } catch (error) {
    next(error);
  }
});


export default router;
