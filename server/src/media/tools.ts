import { spawn } from 'child_process';
import type { MediaConfig } from './config';

/**
 * הרצה בטוחה של ffprobe / ffmpeg: spawn עם מערך ארגומנטים (בלי shell), זמן מקסימלי, הגבלת פלט,
 * ובלינוקס בעדיפות נמוכה (nice 15 + ionice idle) כדי לא להפריע למרכזייה שרצה על אותו שרת.
 */
export interface ProbeResult {
  durationSec: number | null; width: number | null; height: number | null; videoCodec: string | null; audioCodec: string | null;
  fps: number | null; aspect: string | null; bitrate: number | null; formatName: string | null; raw: unknown;
}
export interface MediaTools {
  available(): Promise<{ ffmpeg: boolean; ffprobe: boolean }>;
  probe(file: string): Promise<ProbeResult>;
  thumbnail(file: string, out: string, atSec: number): Promise<void>;
  transcode(file: string, out: string): Promise<void>;
}

function run(cfg: MediaConfig, bin: string, args: string[], timeoutMs: number, maxOut = 4 * 1024 * 1024): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    let cmd = bin, full = args;
    if (cfg.lowPriority && process.platform === 'linux') { cmd = 'nice'; full = ['-n', '15', 'ionice', '-c', '3', bin, ...args]; }
    const child = spawn(cmd, full, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('הפעולה חרגה מהזמן המותר.')); }, timeoutMs);
    child.stdout.on('data', d => { if (stdout.length < maxOut) stdout += d; });
    child.stderr.on('data', d => { if (stderr.length < 64 * 1024) stderr += d; });
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => {
      clearTimeout(timer);
      code === 0 ? resolve({ stdout, stderr }) : reject(new Error(stderr.trim().split('\n').slice(-2).join(' ').slice(0, 300) || `exit ${code}`));
    });
  });
}

const ratio = (s: unknown) => {
  const m = /^(\d+)\/(\d+)$/.exec(String(s ?? ''));
  return m && Number(m[2]) ? Number(m[1]) / Number(m[2]) : null;
};
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

export function parseProbe(json: any): ProbeResult {
  const streams: any[] = json?.streams ?? [];
  const v = streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const a = streams.find(s => s.codec_type === 'audio');
  const duration = Number(json?.format?.duration ?? v?.duration);
  const width = v?.width ?? null, height = v?.height ?? null;
  let aspect: string | null = v?.display_aspect_ratio && v.display_aspect_ratio !== '0:1' ? v.display_aspect_ratio : null;
  if (!aspect && width && height) { const g = gcd(width, height); aspect = `${width / g}:${height / g}`; }
  const fps = ratio(v?.avg_frame_rate) ?? ratio(v?.r_frame_rate);
  return {
    durationSec: Number.isFinite(duration) ? Math.round(duration * 1000) / 1000 : null, width, height,
    videoCodec: v?.codec_name ?? null, audioCodec: a?.codec_name ?? null, fps: fps ? Math.round(fps * 100) / 100 : null, aspect,
    bitrate: json?.format?.bit_rate ? Number(json.format.bit_rate) : null, formatName: json?.format?.format_name ?? null,
    raw: { format: { format_name: json?.format?.format_name, duration: json?.format?.duration, bit_rate: json?.format?.bit_rate },
      streams: streams.map(s => ({ index: s.index, codec_type: s.codec_type, codec_name: s.codec_name, profile: s.profile, pix_fmt: s.pix_fmt,
        width: s.width, height: s.height, sample_rate: s.sample_rate, channels: s.channels, avg_frame_rate: s.avg_frame_rate, language: s.tags?.language })) },
  };
}

/** האם הדפדפן יוכל לנגן ישירות: מכולה וקודקים שנתמכים בכרום/אדג'/פיירפוקס/ספארי */
export function browserPlayable(container: string, videoCodec: string | null, audioCodec: string | null) {
  const v = ['h264', 'vp8', 'vp9', 'av1'];
  const a = [null, 'aac', 'mp3', 'opus', 'vorbis'];
  if (!['mp4', 'mov', 'webm'].includes(container)) return false;
  return !!videoCodec && v.includes(videoCodec) && a.includes(audioCodec);
}

export function createFfmpegTools(cfg: MediaConfig): MediaTools {
  const has = async (bin: string) => { try { await run({ ...cfg, lowPriority: false }, bin, ['-version'], 10_000); return true; } catch { return false; } };
  let cached: Promise<{ ffmpeg: boolean; ffprobe: boolean }> | null = null;
  return {
    available: () => (cached ??= Promise.all([has(cfg.ffmpeg), has(cfg.ffprobe)]).then(([ffmpeg, ffprobe]) => ({ ffmpeg, ffprobe }))),
    async probe(file) {
      const { stdout } = await run(cfg, cfg.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '--', file], cfg.toolTimeoutMs);
      return parseProbe(JSON.parse(stdout));
    },
    async thumbnail(file, out, atSec) {
      await run(cfg, cfg.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-threads', '1', '-ss', String(Math.max(0, atSec)), '-i', file,
        '-frames:v', '1', '-vf', "scale='min(960,iw)':-2", '-q:v', '3', '-y', out], cfg.toolTimeoutMs);
    },
    async transcode(file, out) {
      // המרה ל-MP4 ‏(H.264/AAC) שמתנגן בכל דפדפן. כבויה כברירת מחדל בשרת הייצור.
      await run(cfg, cfg.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-threads', '2', '-i', file, '-c:v', 'libx264', '-preset', 'veryfast',
        '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-y', out], 6 * 3600_000);
    },
  };
}
