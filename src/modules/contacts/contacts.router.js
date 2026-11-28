import { Router } from 'express';
import { protect } from '../../middleware/auth.middleware.js';
import { ContactsService } from './contacts.service.js';

const router = Router();
router.use(protect);

router.get('/', async (req, res, next) => {
  try {
    const contacts = await ContactsService.listContacts(req.user, {
      search: req.query.search,
      limit: req.query.limit
    });
    res.json({ status: 'success', data: { contacts } });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/duplicates', async (req, res, next) => {
  try {
    const data = await ContactsService.findDuplicates(req.user, req.params.id);
    res.json({ status: 'success', data });
  } catch (err) {
    next(err);
  }
});

router.post('/merge-preview', async (req, res, next) => {
  try {
    const data = await ContactsService.previewMerge(req.user, req.body);
    res.json({ status: 'success', data });
  } catch (err) {
    next(err);
  }
});

router.post('/merge', async (req, res, next) => {
  try {
    const data = await ContactsService.executeMerge(req.user, req.body);
    res.json({ status: 'success', data });
  } catch (err) {
    next(err);
  }
});

export default router;
