import { api } from '../../api';
import { useSpecPage } from './context';
import { count, Mail, unsentQuestions } from './types';

/** המעברים בין השלבים. לפני כל מעבר נשמר מה שעוד מוקלד, וכל מעבר שמשפיע על הלקוח או על האפיון מבקש אישור. */
export function useStageActions() {
  const { spec, latest, base, call, act, confirm, notify, drafts, mailEnabled, goTab, setPreview, leadToClient } = useSpecPage();
  const openForms = () => (drafts.hasOpenForms() ? ' שימו לב: יש עריכה פתוחה שעוד לא נשמרה, והיא לא תיכלל.' : '');
  const saveTyped = async () => {
    if (!(await drafts.flushAll())) throw new Error('יש טקסט שעוד לא נשמר. חפשו את ההודעה "לא נשמר" בשאלות או באפיון, ואז נסו שוב.');
  };

  const send = () => {
    if (!spec.clients.some(c => c.active)) return leadToClient();
    const names = spec.clients.filter(c => c.active).map(c => c.name).join(', ');
    const sending = new Set(unsentQuestions(spec).map(q => q.topic));
    const direct = spec.topics.filter(t => t.direct && sending.has(t.topic)).map(t => `"${t.topic}"`);
    confirm({
      title: 'לשלוח ללקוח?',
      text: `${count(unsentQuestions(spec).length, 'שאלה אחת תישלח', 'שאלות יישלחו')} אל ${names}, במייל אחד עם קישור אישי. ההנחיות, האפיון והשאלות שלך לא מוצגים ללקוח.`
        + (direct.length ? ` ${direct.length === 1 ? 'בנושא' : 'בנושאים'} ${direct.join(', ')} הסוכן יוכל לשאול שאלות המשך ישירות.` : '')
        + (mailEnabled ? '' : ' שירות המייל עוד לא הוגדר, ולכן המייל יישמר בלשונית "הלקוח" ולא יישלח.') + openForms(),
      ok: 'שליחה',
      run: () => act('stage', async () => {
        const sent = await call('/send');
        setPreview(false);
        goTab('questions');
        const to = sent.clients.filter(c => c.active).map(c => c.email);
        // השאלות כבר נשלחו, לכן תקלה בבדיקת המיילים לא נחשבת כישלון של השליחה
        const mails = await api<Mail[]>(`${base}/mails`).catch(() => []);
        const failed = to.filter(e => mails.find(m => m.to === e)?.status === 'FAILED');
        if (failed.length) notify(`השאלות נשלחו, אבל המייל אל ${failed.join(', ')} נכשל. אפשר לשלוח הזמנה שוב בלשונית "הלקוח".`, true);
        else notify(mailEnabled ? 'השאלות נשלחו ללקוח' : 'השאלות פתוחות ללקוח. המייל נשמר במערכת ולא נשלח.');
      }),
    });
  };

  const back = () => confirm({
    ...(spec.stage === 'CLIENT'
      ? { title: 'לחזור לבדיקה ועריכה?', text: 'השאלות שהלקוח עוד לא הגיש יוסתרו ממנו עד לשליחה הבאה. מה שהוא כבר כתב נשמר.', ok: 'חזרה לעריכה' }
      : { title: 'לפתוח שוב את האפיון?', text: 'הגרסה שאושרה נשמרת. אפשר לערוך, לשלוח שאלות נוספות ולאשר גרסה חדשה.', ok: 'פתיחה לעריכה' }),
    run: () => act('stage', async () => { await call('/back'); goTab('questions'); }),
  });

  const submitAnswers = () => act('stage', async () => {
    await saveTyped();
    await call('/answers/submit');
    notify('התשובות נשלחו לסוכן');
  });

  const approve = () => act('stage', async () => {
    await saveTyped();
    const s = latest.current!;
    if (s.blockers.length) throw new Error(s.blockers[0]);
    confirm({
      title: 'לאשר את האפיון?',
      text: 'האפיון יינעל כגרסה מאושרת. אפשר יהיה לפתוח אותו שוב, והגרסה הזו תישמר.' + openForms(),
      ok: 'אישור',
      // בדיוק הנוסח שהיה על המסך כשנפתח האישור
      run: () => act('stage', async () => { await call('/approve', { body: { revision: s.revision } }); notify('האפיון אושר ✔'); }),
    });
  });

  const retryUpdate = () => act('stage', async () => { await saveTyped(); await call('/update'); notify('הסוכן התחיל לעבוד'); });

  const analyzeAgain = () => confirm({
    title: 'לנתח מחדש?',
    text: 'הסוכן יכתוב מחדש את המסקנות ואת האפיון, ויחליף שאלות שלא ערכת ולא נשלחו. הגרסה הנוכחית תישמר ברשימת הגרסאות.' + openForms(),
    ok: 'ניתוח מחדש',
    run: () => act('stage', async () => { await saveTyped(); await call('/analyze'); notify('הניתוח התחיל'); }),
  });

  return { send, back, submitAnswers, approve, retryUpdate, analyzeAgain };
}
