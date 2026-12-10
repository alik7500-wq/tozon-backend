import { defaultSmsService } from './sms.service.js';
import { SmsRepository } from './sms.repository.js';
import { defaultSmsEventsService } from './smsEvents.service.js';
import { parseOptionalBigInt } from '../../utils/idNormalizer.js';
import { AppError } from '../../shared/errors/errorHandler.js';

export async function sendSms(req, res, next) {
  try {
    const { clientId, phone, text, templateCode, dealId, contractId, paymentId, language } = req.body;
    const userId = req.user?.id;

    if (!clientId && !phone) {
      throw new AppError('Укажите clientId или телефон получателя', 400);
    }

    if (!text || !text.trim()) {
      throw new AppError('Текст сообщения обязателен', 400);
    }

    const result = await defaultSmsService.sendSms({
      clientId,
      phone,
      text,
      templateCode,
      dealId,
      contractId,
      paymentId,
      userId,
      language,
      senderName: 'TOZON-PLAZA'
    });

    if (!result.success) {
      return res.status(result.data?.status === 'delivery_unknown' ? 409 : 400).json({
        success: false,
        message: result.error?.message || 'Ошибка при отправке SMS через Payom',
        error: result.error || {
          code: 'SMS_DISPATCH_FAILED',
          message: 'Ошибка при отправке SMS через провайдер Payom'
        }
      });
    }

    return res.status(200).json({
      success: true,
      message: 'SMS успешно отправлено',
      data: result.data
    });
  } catch (err) {
    next(err);
  }
}

export async function reviewPayomDelivery(req, res, next) {
  try {
    if (req.user?.role !== 'ADMIN') throw new AppError('Сверка доступна администратору CRM', 403);

    const id = parseOptionalBigInt(req.params.id);
    const userId = parseOptionalBigInt(req.user.id);
    const { outcome } = req.body || {};
    if (!id || !userId || !['sent', 'delivered', 'not_accepted'].includes(outcome)) {
      throw new AppError('Укажите попытку SMS и результат сверки Payom', 400);
    }

    const review = await SmsRepository.recordPayomReview(id, userId, outcome);
    let eventReconciled = true;
    if (review.event_id) {
      try {
        const result = await defaultSmsEventsService.reconcileEventState(review.event_id);
        eventReconciled = result.success;
      } catch {
        eventReconciled = false;
      }
    }
    return res.json({ success: true, data: { eventReconciled } });
  } catch (err) {
    next(err);
  }
}

export async function getHistory(req, res, next) {
  try {
    const filters = {
      clientId: req.query.clientId,
      status: req.query.status
    };

    const history = await defaultSmsService.getHistory(filters, req.user);

    return res.status(200).json({
      success: true,
      data: history
    });
  } catch (err) {
    next(err);
  }
}

export async function getTemplates(req, res, next) {
  try {
    const templates = await defaultSmsService.getTemplates();

    return res.status(200).json({
      success: true,
      data: templates
    });
  } catch (err) {
    next(err);
  }
}

export async function previewSms(req, res, next) {
  try {
    const { templateCode, text, clientId, dealId, paymentId, taskId, meetingId, language } = req.body;

    const previewResult = await defaultSmsService.previewSms({
      templateCode,
      text,
      clientId,
      dealId,
      paymentId,
      taskId: taskId || meetingId,
      language
    });

    return res.status(200).json({
      success: true,
      data: previewResult
    });
  } catch (err) {
    next(err);
  }
}

export async function getTemplateAvailability(req, res, next) {
  try {
    const { clientId, dealId, paymentId, taskId, meetingId } = req.body;

    const availabilityResult = await defaultSmsService.getTemplateAvailability({
      clientId,
      dealId,
      paymentId,
      taskId: taskId || meetingId
    });

    return res.status(200).json({
      success: true,
      data: availabilityResult
    });
  } catch (err) {
    next(err);
  }
}

