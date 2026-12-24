import { RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** המקום שבו המשימה הנגררת תנחת: בקבוצה group, לפני המשימה before (null = בסוף הקבוצה) */
export interface Over { id: string; group: string; before: string | null }
interface Drag {
  id: string; el: HTMLElement; from: Over; sx: number; sy: number; x: number; y: number; touch: boolean;
  timer?: ReturnType<typeof setTimeout>; ghost?: HTMLElement; off: number; over: Over; noScroll?: (e: TouchEvent) => void;
}
const START_PX = 6;
const TOUCH_SLOP_PX = 9;
const LONG_PRESS_MS = 350;
const EDGE_PX = 70;

/**
 * גרירת שורות: לחיצה והזזה בעכבר, לחיצה ארוכה במסך מגע (כדי לא להפריע לגלילה), ו-Escape לביטול.
 * שורה מסומנת ב-data-task וקבוצה ב-data-group. המיקום מוחזק ב-state ו-React מצייר את הסדר, כך שאין שינוי ידני של ה-DOM שלו.
 */
export function useRowDrag(root: RefObject<HTMLElement | null>, onDrop: (over: Over, crossed: boolean) => void) {
  const [over, setOver] = useState<Over | null>(null);
  const drag = useRef<Drag | null>(null);
  const dropRef = useRef(onDrop);
  dropRef.current = onDrop;
  const tops = useRef<Map<string, number> | null>(null);

  const rows = useCallback((scope?: Element | null) => [...((scope ?? root.current)?.querySelectorAll<HTMLElement>('[data-task]') ?? [])].filter(r => !r.classList.contains('tk-ghost')), [root]);

  // אנימציה קצרה של השורות שזזו כדי לפנות מקום
  useLayoutEffect(() => {
    const before = tops.current;
    tops.current = null;
    if (!before || !over || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (const r of rows()) {
      const d = (before.get(r.dataset.task!) ?? NaN) - r.getBoundingClientRect().top;
      if (d && r.dataset.task !== over.id) r.animate([{ transform: `translateY(${d}px)` }, { transform: 'none' }], { duration: 150, easing: 'ease-out' });
    }
  }, [over, rows]);

  useEffect(() => {
    let justDragged = false;
    const place = (d: Drag, next: Over) => {
      if (next.group === d.over.group && next.before === d.over.before) return;
      d.over = next;
      tops.current = new Map(rows().map(r => [r.dataset.task!, r.getBoundingClientRect().top]));
      setOver(next);
    };
    const move = (d: Drag) => {
      d.ghost!.style.transform = `translateY(${d.y - d.off}px)`;
      const groups = [...root.current!.querySelectorAll<HTMLElement>('[data-group]')];
      if (!groups.length) return;
      const gap = (g: Element) => { const r = g.getBoundingClientRect(); return d.y < r.top ? r.top - d.y : d.y > r.bottom ? d.y - r.bottom : 0; };
      const g = groups.reduce((a, b) => (gap(b) < gap(a) ? b : a));
      const next = rows(g).filter(r => r.dataset.task !== d.id).find(r => { const h = r.firstElementChild!.getBoundingClientRect(); return d.y < h.top + h.height / 2; });
      place(d, { id: d.id, group: g.dataset.group!, before: next?.dataset.task ?? null });
    };
    const scrollLoop = () => {
      const d = drag.current;
      if (!d?.ghost) return;
      const by = d.y < EDGE_PX ? -12 : d.y > innerHeight - EDGE_PX ? 12 : 0;
      if (by) { window.scrollBy(0, by); move(d); }
      requestAnimationFrame(scrollLoop);
    };
    const begin = (d: Drag) => {
      const r = d.el.getBoundingClientRect();
      const ghost = d.el.cloneNode(true) as HTMLElement;
      ghost.classList.add('tk-ghost');
      ghost.classList.remove('open');
      ghost.removeAttribute('data-task');
      ghost.setAttribute('aria-hidden', 'true');
      Object.assign(ghost.style, { width: `${r.width}px`, left: `${r.left}px`, top: '0' });
      root.current!.append(ghost);
      d.ghost = ghost;
      d.off = Math.min(d.sy - r.top, 40);
      document.body.classList.add('tk-dragging');
      setOver(d.over);
      move(d);
      scrollLoop();
    };
    const end = (ok: boolean) => {
      const d = drag.current;
      if (!d) return;
      drag.current = null;
      clearTimeout(d.timer);
      if (d.noScroll) d.el.removeEventListener('touchmove', d.noScroll);
      if (!d.ghost) return;
      d.ghost.remove();
      document.body.classList.remove('tk-dragging');
      setOver(null);
      // הלחיצה שמסיימת גרירה לא צריכה לפתוח את המשימה
      justDragged = true;
      setTimeout(() => { justDragged = false; });
      if (ok && (d.over.group !== d.from.group || d.over.before !== d.from.before)) dropRef.current(d.over, d.over.group !== d.from.group);
    };
    const down = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      const head = target.closest('.tk-head');
      const el = head?.parentElement;
      const group = el?.closest<HTMLElement>('[data-group]');
      if (!el || !group || !root.current?.contains(el) || e.button || !e.isPrimary || target.closest('button:not(.tk-title),select,input,a')) return;
      const siblings = rows(group);
      const from = { id: el.dataset.task!, group: group.dataset.group!, before: siblings[siblings.indexOf(el) + 1]?.dataset.task ?? null };
      const d: Drag = { id: from.id, el, from, over: from, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, touch: e.pointerType === 'touch', off: 0 };
      drag.current = d;
      if (d.touch) {
        // על האלמנט עצמו ולא על המסמך: אירועי מגע ממשיכים להגיע אליו גם אם השורה עברה לקבוצה אחרת
        d.noScroll = ev => { if (d.ghost) ev.preventDefault(); };
        el.addEventListener('touchmove', d.noScroll, { passive: false });
        d.timer = setTimeout(() => { if (drag.current === d) { begin(d); navigator.vibrate?.(15); } }, LONG_PRESS_MS);
      }
    };
    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      d.x = e.clientX; d.y = e.clientY;
      if (!d.ghost) {
        const dist = Math.hypot(d.x - d.sx, d.y - d.sy);
        if (d.touch) { if (dist > TOUCH_SLOP_PX) end(false); return; }
        if (dist < START_PX) return;
        return begin(d);
      }
      move(d);
    };
    const up = () => end(true);
    const cancel = () => end(false);
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && drag.current) end(false); };
    const click = (e: MouseEvent) => { if (justDragged) { e.preventDefault(); e.stopPropagation(); } };
    const menu = (e: Event) => { if (drag.current?.touch) e.preventDefault(); };
    const native = (e: Event) => { if ((e.target as HTMLElement).closest?.('.tk-head')) e.preventDefault(); };
    document.addEventListener('pointerdown', down);
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', cancel);
    document.addEventListener('keydown', key);
    document.addEventListener('click', click, true);
    document.addEventListener('contextmenu', menu);
    document.addEventListener('dragstart', native);
    return () => {
      end(false);
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', cancel);
      document.removeEventListener('keydown', key);
      document.removeEventListener('click', click, true);
      document.removeEventListener('contextmenu', menu);
      document.removeEventListener('dragstart', native);
    };
  }, [root, rows]);

  return over;
}
