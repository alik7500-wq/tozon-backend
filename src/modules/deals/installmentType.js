import { AppError } from '../../shared/errors/errorHandler.js';

export const INSTALLMENT_TYPES = Object.freeze(['ANNUITY', 'HYBRID', 'INCREASING_BALANCE']);
// Only these types have a schedule calculation today. HYBRID and INCREASING_BALANCE
// are listed in the wizard but refused until their rules are agreed with the owner.
export const CALCULATED_INSTALLMENT_TYPES = Object.freeze(['ANNUITY']);

export function resolveInstallmentType(data = {}) {
  const raw = data.installment_type;
  if (raw === undefined || raw === null || raw === '') return 'ANNUITY';
  const type = String(raw).trim().toUpperCase();
  if (!INSTALLMENT_TYPES.includes(type)) throw new AppError('Неизвестный тип рассрочки', 400);
  if (!['INSTALLMENT', 'PARTIAL_BARTER'].includes(data.payment_type)) return 'ANNUITY';
  if (!CALCULATED_INSTALLMENT_TYPES.includes(type)) throw new AppError('Расчёт этого типа рассрочки ещё настраивается. Выберите «Аннуитет».', 400);
  return type;
}
