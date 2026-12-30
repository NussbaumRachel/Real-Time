import { useEffect, useState } from 'react';

// הפרויקט הפתוח נשמר בכתובת, כמו סרטון פתוח בספרייה, ולכן נשאר פתוח גם אחרי רענון
const current = () => /^#\/projects\/([\w-]+)\/spec$/.exec(location.hash)?.[1] ?? null;

export const openSpecPage = (projectId: string) => { location.hash = `#/projects/${projectId}/spec`; };

export function useSpecRoute() {
  const [projectId, setProjectId] = useState(current);
  useEffect(() => {
    const onHash = () => setProjectId(current());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const close = () => { history.replaceState(null, '', location.pathname + location.search); setProjectId(null); };
  return { projectId, close };
}
