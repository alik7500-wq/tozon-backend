import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { messengerLinks } from './messengerLinks.js';

export default function ManualNotificationHistory({ clientId, refreshTrigger }) {
  const [result, setResult] = useState(null);
  const [revision, setRevision] = useState(0);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');
  const operationIds = useRef(new Map());

  useEffect(() => {
    let active = true;
    setResult(null);
    api.get('/sms/manual-notifications', { params: { clientId } })
      .then(response => { if (active) setResult({ rows: response.data }); })
      .catch(() => { if (active) setResult({ error: true }); });
    return () => { active = false; };
  }, [clientId, refreshTrigger, revision]);

  async function confirm(row) {
    if (busyId !== null) return;
    setError('');
    setBusyId(row.id);
    try {
      if (!operationIds.current.has(row.id)) operationIds.current.set(row.id, crypto.randomUUID());
      await api.post(`/sms/manual-notifications/${row.id}/confirm`, {
        operationId: operationIds.current.get(row.id)
      });
      setRevision(value => value + 1);
    } catch (cause) {
      setError((cause?.response?.status ?? cause?.status) === 404
        ? 'Подтверждать отправку может только сотрудник, подготовивший уведомление.'
        : 'Подтверждение не сохранено. Повторите попытку.');
    } finally {
      setBusyId(null);
    }
  }

  const rows = result?.rows ?? [];
  return <section className="rounded-2xl border border-slate-200 bg-white p-4">
    <h4 className="mb-3 font-bold">История WhatsApp и Telegram</h4>
    {!result && <p role="status">Загрузка…</p>}
    {result?.error && <p role="alert">Журнал недоступен. Проверьте права доступа или обновите страницу.</p>}
    {error && <p role="alert">{error}</p>}
    {result?.rows && rows.length === 0 && <p>Записей нет.</p>}
    <ul className="space-y-3">
      {rows.filter(row => row.status === 'LINK_REQUESTED').map(row => {
        const confirmation = rows.find(item => String(item.parent_id) === String(row.id));
        const links = messengerLinks(row.phone, row.message);
        const href = row.channel === 'WHATSAPP' ? links?.whatsapp : links?.telegram;
        return <li key={row.id} className="border-b pb-3 text-sm">
          <p className="font-semibold">{row.channel === 'WHATSAPP' ? 'WhatsApp' : 'Telegram'} · {row.phone} · {row.language === 'tj' ? 'Тоҷикӣ' : 'Русский'}</p>
          <p>{new Date(row.created_at).toLocaleString('ru-RU')} · {confirmation
            ? 'Отправка подтверждена сотрудником. Доставка неизвестна.'
            : 'Ссылка подготовлена. Отправка не подтверждена.'}</p>
          <p className="whitespace-pre-wrap break-words">{row.message}</p>
          {!confirmation && <div className="mt-2 flex flex-wrap gap-2">
            {href && <a href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className="rounded-lg border px-3 py-2">Открыть {row.channel === 'WHATSAPP' ? 'WhatsApp' : 'Telegram'}</a>}
            <button type="button" disabled={busyId !== null} onClick={() => confirm(row)} className="rounded-lg border px-3 py-2">
              {busyId === row.id ? 'Сохранение…' : 'Подтверждаю, что отправил сообщение'}
            </button>
          </div>}
        </li>;
      })}
      {result?.rows && rows.length > 0 && rows.every(row => row.status !== 'LINK_REQUESTED') &&
        <li>Нет исходных записей для отображения.</li>}
    </ul>
  </section>;
}
