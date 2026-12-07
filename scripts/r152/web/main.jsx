import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import ManualMessengerActions from './src/components/sms/ManualMessengerActions.jsx';
import ManualNotificationHistory from './src/components/sms/ManualNotificationHistory.jsx';
function Fixture() {
  const [open,setOpen]=useState(true);
  const [ru,setRu]=useState(false);
  return <>
    {open && <button onClick={()=>setRu(true)}>Русский</button>}
    <button onClick={()=>setOpen(!open)}>{open?'Закрыть':'Открыть'}</button>
    {open ? <ManualMessengerActions clientId={4} smsEventId={ru?undefined:21} phone="+12025550101"
      text={ru?'Проверка — 125,25 TJS':'Санҷиш — 125,25 TJS'} language={ru?'ru':undefined}/>
      : <ManualNotificationHistory clientId={4}/>}
  </>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
