import { useCallback, useEffect, useState } from 'react';
import { io, Socket } from 'socket.io-client';

export const fmtHMS = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map(x => String(x).padStart(2, '0')).join(':');
};
export const hours = (n: number) => n.toFixed(1);
/** משך בדקות לתצוגה קצרה: "45 ד׳", "2 ש׳", "1 ש׳ 30 ד׳" */
export const fmtMin = (min: number) => {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60), r = m % 60;
  return h ? `${h} ש׳${r ? ` ${r} ד׳` : ''}` : `${r} ד׳`;
};
export const money = (n: number) => n.toLocaleString('he-IL', { style: 'currency', currency: 'ILS' });
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
export const thisMonth = () => today().slice(0, 7);
export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });
export const DAY_NAMES = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];

/** טעינת נתונים עם מצב טעינה ושגיאה */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback(() => {
    setLoading(true);
    fn().then(d => { setData(d); setError(''); }).catch(e => setError(e.message)).finally(() => setLoading(false));
  }, deps);
  useEffect(reload, [reload]);
  return { data, error, loading, reload, setData };
}

let socket: Socket | null = null;
export const getSocket = () => (socket ??= io({ withCredentials: true }));
export const closeSocket = () => { socket?.disconnect(); socket = null; };
export function useSocketEvent<T = any>(event: string, handler: (p: T) => void) {
  useEffect(() => {
    const s = getSocket();
    s.on(event, handler);
    return () => { s.off(event, handler); };
  }, [event, handler]);
}
