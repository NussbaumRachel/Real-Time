/**
 * קריאת טקסט מקובץ שהמשתמש בחר במחשב: Word (.docx), PDF, או טקסט (.txt / .md).
 * הכול קורה בדפדפן, והספריות הכבדות נטענות רק כשבאמת מעלים קובץ כזה.
 */
export const SPEC_FILE_ACCEPT = '.docx,.pdf,.txt,.md,.markdown';
const MAX_BYTES = 15 * 1024 * 1024;

export class FileTextError extends Error {}

const ext = (name: string) => name.toLowerCase().split('.').pop() ?? '';

export async function readFileText(file: File): Promise<string> {
  if (file.size > MAX_BYTES) throw new FileTextError('הקובץ גדול מדי (עד 15MB).');
  const kind = ext(file.name);
  let text: string;
  if (kind === 'txt' || kind === 'md' || kind === 'markdown') text = await file.text();
  else if (kind === 'docx') text = await docxText(file);
  else if (kind === 'pdf') text = await pdfText(file);
  else if (kind === 'doc') throw new FileTextError('קובצי Word ישנים (.doc) לא נתמכים. יש לשמור את הקובץ כ-‎.docx ולנסות שוב.');
  else throw new FileTextError('סוג קובץ לא נתמך. אפשר להעלות Word ‏(.docx), ‏PDF או קובץ טקסט.');
  text = text.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new FileTextError(kind === 'pdf' ? 'לא נמצא טקסט בקובץ. ייתכן שזה PDF סרוק (תמונה) ולא טקסט.' : 'הקובץ ריק.');
  return text;
}

async function docxText(file: File) {
  const mammoth = await import('mammoth');
  try {
    const r = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
    return r.value;
  } catch {
    throw new FileTextError('לא הצלחנו לקרוא את קובץ ה-Word. ייתכן שהוא פגום או מוגן בסיסמה.');
  }
}

async function pdfText(file: File) {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const content = await (await doc.getPage(i)).getTextContent();
      // שורה חדשה בכל מקום שבו ה-PDF מסמן סוף שורה
      pages.push(content.items.map(it => ('str' in it ? it.str + (it.hasEOL ? '\n' : '') : '')).join(''));
    }
    return pages.join('\n\n');
  } catch (e: any) {
    if (e?.name === 'PasswordException') throw new FileTextError('קובץ ה-PDF מוגן בסיסמה.');
    throw new FileTextError('לא הצלחנו לקרוא את קובץ ה-PDF.');
  } finally {
    await task.destroy();
  }
}
