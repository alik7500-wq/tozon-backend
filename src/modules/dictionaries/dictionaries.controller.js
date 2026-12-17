import { DictionariesRepository } from './dictionaries.repository.js';

export const getDictionaryItems = async (req, res) => {
  try {
    const { type } = req.query;
    let data = await DictionariesRepository.getItems(type);

    // Изоляция касс для менеджеров:
    // Если purpose === 'income' — возвращаем кассы, куда разрешен приход (incomeDeskIds)
    // Иначе (для балансов и общих списков) — возвращаем только кассы, где разрешен просмотр (viewableDeskIds)
    const isDealIncomePurpose = req.query.purpose === 'deal_income';
    const isIncomePurpose = isDealIncomePurpose || req.query.purpose === 'income' || req.query.for_income === 'true';
    if (type === 'CASH_DESK' && req.cashDeskAccess && (!req.cashDeskAccess.isAdmin || (isIncomePurpose && req.cashDeskAccess.matrixPermissions && !req.cashDeskAccess.allWritableDesks))) {
      if (isIncomePurpose) {
        // Для ПКО из сделки — ещё и кассы «только для ПКО из сделки».
        // Оплата по чужой сделке своего проекта — только кассы «только для ПКО из сделки».
        const otherDealScope = isDealIncomePurpose && req.query.deal_scope === 'other';
        const allowedIncomeIds = (otherDealScope && (req.cashDeskAccess.dealOnlyIncomeDeskIds || []))
          || (isDealIncomePurpose && req.cashDeskAccess.dealIncomeDeskIds)
          || req.cashDeskAccess.incomeDeskIds || [req.cashDeskAccess.cashDeskId];
        data = (data || []).filter(d => allowedIncomeIds.includes(d.id) || allowedIncomeIds.includes(d.code));
      } else {
        const allowedViewIds = req.cashDeskAccess.viewableDeskIds || [req.cashDeskAccess.cashDeskId];
        data = (data || []).filter(d => allowedViewIds.includes(d.id) || allowedViewIds.includes(d.code));
      }
    }

    res.json({ success: true, data });
  } catch (error) {
    console.error('Error fetching dictionaries:', error);
    res.status(500).json({ success: false, error: { message: error.message || 'Ошибка загрузки справочников' } });
  }
};

export const createDictionaryItem = async (req, res) => {
  try {
    const data = await DictionariesRepository.createItem(req.body);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error creating dictionary item:', error);
    res.status(500).json({ success: false, error: { message: error.message || 'Ошибка создания элемента' } });
  }
};

export const updateDictionaryItem = async (req, res) => {
  try {
    const { id } = req.params;
    const data = await DictionariesRepository.updateItem(id, req.body);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error updating dictionary item:', error);
    res.status(500).json({ success: false, error: { message: error.message || 'Ошибка обновления элемента' } });
  }
};

export const deleteDictionaryItem = async (req, res) => {
  try {
    const { id } = req.params;
    const data = await DictionariesRepository.deleteItem(id);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error deleting dictionary item:', error);
    res.status(500).json({ success: false, error: { message: error.message || 'Ошибка удаления элемента' } });
  }
};

