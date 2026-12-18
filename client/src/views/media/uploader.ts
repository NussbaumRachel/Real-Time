import { ApiError } from '../../api';

/**
 * מנוע העלאה ב-chunks: כל חלק נשלח כ-PUT נפרד עם offset, כך שאפשר לבטל, לנסות שוב ולחדש מהמקום שנעצר
 * (השרת זוכר כמה בתים התקבלו). הקובץ נקרא מהדיסק בחלקים (Blob.slice) ולא נטען כולו לזיכרון.
 */
export type UploadState = 'queued' | 'uploading' | 'processing' | 'done' | 'error' | 'cancelled' | 'duplicate';
export interface UploadStart { purpose: 'NEW_VIDEO' | 'VERSION' | 'ASSET'; [k: string]: unknown }
export interface UploadResult { videoId?: string; versionId?: string; assetId?: string }

export class ChunkedUpload {
  uploadId: string | null = null;
  sent = 0;
  private xhr: XMLHttpRequest | null = null;
  private cancelled = false;
  constructor(
    public file: File, private start: UploadStart,
    private onProgress: (sent: number, total: number) => void,
  ) {}

  private async json<T>(method: string, url: string, body?: unknown): Promise<T> {
    const res = await fetch('/api/media' + url, {
      method, credentials: 'same-origin', headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error ?? 'ההעלאה נכשלה.', data);
    return data as T;
  }

  private putChunk(offset: number, blob: Blob) {
    return new Promise<number>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      this.xhr = xhr;
      xhr.open('PUT', `/api/media/uploads/${this.uploadId}?offset=${offset}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = e => this.onProgress(offset + e.loaded, this.file.size);
      xhr.onload = () => {
        let data: any = {};
        try { data = JSON.parse(xhr.responseText); } catch { /* */ }
        if (xhr.status === 200) resolve(data.received);
        else if (xhr.status === 409 && typeof data.received === 'number') resolve(data.received); // השרת אומר מאיפה להמשיך
        else reject(new ApiError(xhr.status, data.error ?? 'שליחת חלק מהקובץ נכשלה.'));
      };
      xhr.onerror = () => reject(new ApiError(0, 'החיבור לשרת נקטע. אפשר לנסות שוב ולהמשיך מאותה נקודה.'));
      xhr.onabort = () => reject(new ApiError(-1, 'ההעלאה בוטלה.'));
      xhr.send(blob);
    });
  }

  /** מתחיל או ממשיך העלאה. force = להעלות למרות שזוהתה כפילות. */
  async run(force = false): Promise<UploadResult> {
    this.cancelled = false;
    if (!this.uploadId) {
      const s = await this.json<{ id: string; received: number; chunkBytes: number }>('POST', '/uploads', { fileName: this.file.name, size: this.file.size, ...this.start });
      this.uploadId = s.id;
    } else {
      const st = await this.json<{ received: number; state: string }>('GET', `/uploads/${this.uploadId}`);
      this.sent = st.received;
      if (st.state === 'DUPLICATE') return this.complete(force);
    }
    const info = await this.json<{ received: number; chunkBytes: number }>('GET', `/uploads/${this.uploadId}`);
    this.sent = info.received;
    while (this.sent < this.file.size) {
      if (this.cancelled) throw new ApiError(-1, 'ההעלאה בוטלה.');
      const end = Math.min(this.file.size, this.sent + info.chunkBytes);
      this.sent = await this.putChunk(this.sent, this.file.slice(this.sent, end));
      this.onProgress(this.sent, this.file.size);
    }
    return this.complete(force);
  }
  private complete(force: boolean) { return this.json<UploadResult>('POST', `/uploads/${this.uploadId}/complete`, { force }); }

  async cancel() {
    this.cancelled = true;
    this.xhr?.abort();
    if (this.uploadId) await this.json('DELETE', `/uploads/${this.uploadId}`).catch(() => {});
  }
}
