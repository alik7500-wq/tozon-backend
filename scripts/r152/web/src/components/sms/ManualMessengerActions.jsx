import React, { useRef, useState } from 'react';
import { api } from '../../api/client';
import { messengerLinks } from './messengerLinks.js';

export default function ManualMessengerActions({ clientId, dealId, smsEventId, phone, text, language = 'tj', disabled = false, onLogged }) {
  const [feedback, setFeedback] = useState('');
  const [entry, setEntry] = useState(null);
  const [opened, setOpened] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const operation = useRef(null);
  const inFlight = useRef(false);
  const links = messengerLinks(phone, text);
  if (!links || disabled) return null;

  async function run(action) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback('');
    try {
      await action();
    } catch (error) {
      setFeedback(error.message || 'Не удалось сохранить запись. Повторите попытку.');
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }

  function prepare(channel) {
    if (inFlight.current) return;
    const data = { clientId, dealId, smsEventId, channel, language, phone, message: text };
    const key = JSON.stringify(data);
    if (operation.current?.key !== key) {
      operation.current = { key, registration: crypto.randomUUID(), confirmation: crypto.randomUUID() };
    }
    return run(async () => {
      const result = await api.post('/sms/manual-notifications', { ...data, operationId: operation.current.registration });
      setEntry(result.data);
      onLogged?.();
    });
  }

  function confirm() {
    return run(async () => {
      await api.post(`/sms/manual-notifications/${entry.id}/confirm`, { operationId: operation.current.confirmation });
      setConfirmed(true);
      onLogged?.();
    });
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(entry?.message ?? text);
      setFeedback('Текст скопирован');
    } catch {
      setFeedback('Не удалось скопировать. Выделите текст вручную.');
    }
  }

  const recordedLinks = entry ? messengerLinks(entry.phone, entry.message) : null;
  return <div className="space-y-2">
    {!clientId && <p className="text-xs text-slate-500">Для WhatsApp или Telegram откройте уведомление из карточки клиента.</p>}
    {clientId && !entry && <div className="grid grid-cols-2 gap-2">
      <button type="button" disabled={busy} onClick={() => prepare('WHATSAPP')} className="rounded-lg bg-green-700 px-3 py-2 font-semibold text-white">WhatsApp</button>
      <button type="button" disabled={busy} onClick={() => prepare('TELEGRAM')} className="rounded-lg bg-sky-700 px-3 py-2 font-semibold text-white">Telegram</button>
    </div>}
    {!confirmed && entry && <a
      href={entry.channel === 'WHATSAPP' ? recordedLinks.whatsapp : recordedLinks.telegram}
      target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
      onClick={() => setOpened(true)}
      className="block rounded-lg bg-sky-700 px-3 py-2 text-center font-semibold text-white"
    >Открыть {entry.channel === 'WHATSAPP' ? 'WhatsApp' : 'Telegram'}</a>}
    {!confirmed && opened && <button type="button" disabled={busy} onClick={confirm} className="w-full rounded-lg border px-3 py-2 text-sm">Подтверждаю, что отправил сообщение</button>}
    {!confirmed && <button type="button" onClick={copy} className="w-full rounded-lg border px-3 py-2 text-sm">Скопировать текст</button>}
    <p role="status" className="text-xs text-slate-500">{feedback || (confirmed
      ? 'Сотрудник подтвердил отправку. Статус доставки неизвестен.'
      : 'Отправьте сообщение вручную в чате, затем подтвердите отправку здесь.')}</p>
  </div>;
}
