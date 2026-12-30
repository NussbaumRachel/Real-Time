import { fmtSize } from '../Files';
import type { SpecFile } from './types';

const safeUrl = (url: string | null) => (url && /^https?:\/\//i.test(url) ? url : undefined);

export function FileLink({ file, base }: { file: SpecFile; base: string }) {
  const href = file.kind === 'LINK' ? safeUrl(file.url) : `/api${base}/files/${file.id}`;
  return (
    <span className="sa-file">
      <span aria-hidden>{file.kind === 'LINK' ? '🔗' : '📎'}</span>
      <a href={href} target="_blank" rel="noopener noreferrer">{file.name}</a>
      {file.size !== null && <small className="muted">{fmtSize(file.size)}</small>}
    </span>
  );
}
