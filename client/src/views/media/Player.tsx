import { forwardRef, KeyboardEvent, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { fmtDur } from './types';

export interface PlayerHandle { seek: (sec: number) => void; time: () => number; pause: () => void; play: () => void }
export interface Marker { sec: number; label: string; resolved?: boolean; id: string }

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

/**
 * נגן וידאו עם פקדים משלו (עקביים בכל דפדפן): ניגון, ציר זמן עם סימוני הערות, מהירות, עוצמה, כתוביות, מסך מלא והורדה.
 * הווידאו נטען בזרימה (HTTP Range) מהשרת, כך שאפשר לדלג לכל נקודה בלי להוריד את כל הקובץ.
 * מקשים: רווח/K ניגון, חצים ±5 שניות, F מסך מלא, M השתקה, C כתוביות.
 */
const Player = forwardRef<PlayerHandle, {
  src: string; poster?: string | null; tracks?: { src: string; lang: string; label: string }[]; markers?: Marker[];
  downloadUrl?: string | null; onMarker?: (id: string) => void; onTime?: (sec: number) => void; autoPlay?: boolean; title?: string;
}>(function Player({ src, poster, tracks = [], markers = [], downloadUrl, onMarker, onTime, autoPlay, title }, ref) {
  const v = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(0);
  const [dur, setDur] = useState(0);
  const [buf, setBuf] = useState(0);
  const [vol, setVol] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [subs, setSubs] = useState(tracks.length > 0);
  const [waiting, setWaiting] = useState(true);
  const [error, setError] = useState('');
  const [full, setFull] = useState(false);
  const [idle, setIdle] = useState(false);
  const idleTimer = useRef<number>(0);

  useImperativeHandle(ref, () => ({
    seek: sec => { if (v.current) { v.current.currentTime = sec; v.current.play().catch(() => {}); } },
    time: () => v.current?.currentTime ?? 0,
    pause: () => v.current?.pause(),
    play: () => { v.current?.play().catch(() => {}); },
  }));

  useEffect(() => { setError(''); setWaiting(true); setT(0); setPlaying(false); }, [src]);
  useEffect(() => {
    const el = v.current;
    if (!el) return;
    for (let i = 0; i < el.textTracks.length; i++) el.textTracks[i].mode = subs && i === 0 ? 'showing' : 'hidden';
  }, [subs, tracks.length]);
  useEffect(() => {
    const onFs = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const toggle = () => { const el = v.current; if (!el) return; el.paused ? el.play().catch(() => {}) : el.pause(); };
  const seekBy = (d: number) => { const el = v.current; if (el) el.currentTime = Math.max(0, Math.min(el.duration || 0, el.currentTime + d)); };
  const fullscreen = () => {
    const p = document.fullscreenElement ? document.exitFullscreen() : box.current?.requestFullscreen();
    p?.catch(() => {});
  };
  const poke = () => { setIdle(false); window.clearTimeout(idleTimer.current); idleTimer.current = window.setTimeout(() => setIdle(true), 2500); };
  const onKey = (e: KeyboardEvent) => {
    const k = e.key.toLowerCase();
    if ((e.target as HTMLElement).tagName === 'SELECT' || (e.target as HTMLElement).tagName === 'INPUT' && (e.target as HTMLInputElement).type !== 'range') return;
    const map: Record<string, () => void> = {
      ' ': toggle, k: toggle, arrowright: () => seekBy(5), arrowleft: () => seekBy(-5), f: fullscreen,
      m: () => { if (v.current) { v.current.muted = !v.current.muted; } }, c: () => tracks.length && setSubs(s => !s),
    };
    if (map[k]) { e.preventDefault(); map[k](); poke(); }
  };

  const pct = dur ? (t / dur) * 100 : 0;
  return (
    <div ref={box} className={'pl' + (playing ? ' playing' : '') + (idle && playing ? ' idle' : '') + (full ? ' full' : '')}
      onMouseMove={poke} onKeyDown={onKey} tabIndex={0} aria-label={title ? `נגן: ${title}` : 'נגן וידאו'} role="region">
      <video
        ref={v} src={src} poster={poster ?? undefined} preload="metadata" playsInline autoPlay={autoPlay} onClick={toggle}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onWaiting={() => setWaiting(true)} onPlaying={() => setWaiting(false)}
        onCanPlay={() => setWaiting(false)} onLoadedMetadata={e => setDur(e.currentTarget.duration)}
        onTimeUpdate={e => { setT(e.currentTarget.currentTime); onTime?.(e.currentTarget.currentTime); }}
        onProgress={e => { const b = e.currentTarget.buffered; if (b.length) setBuf(b.end(b.length - 1)); }}
        onVolumeChange={e => { setVol(e.currentTarget.volume); setMuted(e.currentTarget.muted); }}
        onError={() => { setWaiting(false); setError('הדפדפן לא מצליח לנגן את הקובץ הזה. ייתכן שהפורמט או הקודק אינם נתמכים — אפשר להוריד את הקובץ או להמיר אותו ל-MP4.'); }}
      >
        {tracks.map((tr, i) => <track key={tr.src} kind="subtitles" src={tr.src} srcLang={tr.lang} label={tr.label} default={i === 0} />)}
      </video>
      {waiting && !error && <div className="pl-spin" aria-label="טוען" role="status"><i /></div>}
      {!playing && !waiting && !error && (
        <button className="pl-big" onClick={toggle} aria-label="ניגון"><span className="material-symbols-outlined" aria-hidden>play_arrow</span></button>
      )}
      {error && <div className="pl-err" role="alert"><span className="material-symbols-outlined" aria-hidden>videocam_off</span><p>{error}</p></div>}

      <div className="pl-bar" dir="ltr">
        <div className="pl-tl">
          <i className="pl-buf" style={{ width: `${dur ? (buf / dur) * 100 : 0}%` }} />
          <i className="pl-pos" style={{ width: `${pct}%` }} />
          {dur > 0 && markers.map(mk => (
            <button key={mk.id} className={'pl-mk' + (mk.resolved ? ' ok' : '')} style={{ left: `${(mk.sec / dur) * 100}%` }} title={`${fmtDur(mk.sec)} — ${mk.label}`}
              aria-label={`הערה ב-${fmtDur(mk.sec)}: ${mk.label}`} onClick={() => { v.current && (v.current.currentTime = mk.sec); onMarker?.(mk.id); }} />
          ))}
          <input type="range" min={0} max={dur || 0} step={0.05} value={t} aria-label="ציר זמן" aria-valuetext={`${fmtDur(t)} מתוך ${fmtDur(dur)}`}
            onChange={e => { if (v.current) v.current.currentTime = Number(e.target.value); }} />
        </div>
        <div className="pl-row">
          <button className="pl-btn" onClick={toggle} aria-label={playing ? 'השהיה' : 'ניגון'}><span className="material-symbols-outlined" aria-hidden>{playing ? 'pause' : 'play_arrow'}</span></button>
          <button className="pl-btn" onClick={() => seekBy(-10)} aria-label="10 שניות אחורה"><span className="material-symbols-outlined" aria-hidden>replay_10</span></button>
          <button className="pl-btn" onClick={() => seekBy(10)} aria-label="10 שניות קדימה"><span className="material-symbols-outlined" aria-hidden>forward_10</span></button>
          <span className="pl-time">{fmtDur(t)} / {fmtDur(dur)}</span>
          <span className="pl-sp" />
          <button className="pl-btn" onClick={() => { if (v.current) v.current.muted = !v.current.muted; }} aria-label={muted ? 'ביטול השתקה' : 'השתקה'}>
            <span className="material-symbols-outlined" aria-hidden>{muted || vol === 0 ? 'volume_off' : vol < 0.5 ? 'volume_down' : 'volume_up'}</span>
          </button>
          <input className="pl-vol" type="range" min={0} max={1} step={0.05} value={muted ? 0 : vol} aria-label="עוצמת קול"
            onChange={e => { if (v.current) { v.current.volume = Number(e.target.value); v.current.muted = Number(e.target.value) === 0; } }} />
          <select className="pl-speed" value={speed} aria-label="מהירות ניגון" onChange={e => { const s = Number(e.target.value); setSpeed(s); if (v.current) v.current.playbackRate = s; }}>
            {SPEEDS.map(s => <option key={s} value={s}>{s}×</option>)}
          </select>
          {tracks.length > 0 && (
            <button className={'pl-btn' + (subs ? ' on' : '')} onClick={() => setSubs(s => !s)} aria-pressed={subs} aria-label="כתוביות">
              <span className="material-symbols-outlined" aria-hidden>{subs ? 'subtitles' : 'subtitles_off'}</span>
            </button>
          )}
          {downloadUrl && (
            <a className="pl-btn" href={downloadUrl} aria-label="הורדת הקובץ" title="הורדה"><span className="material-symbols-outlined" aria-hidden>download</span></a>
          )}
          <button className="pl-btn" onClick={fullscreen} aria-label={full ? 'יציאה ממסך מלא' : 'מסך מלא'}>
            <span className="material-symbols-outlined" aria-hidden>{full ? 'fullscreen_exit' : 'fullscreen'}</span>
          </button>
        </div>
      </div>
    </div>
  );
});
export default Player;
