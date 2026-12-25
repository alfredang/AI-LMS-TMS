import React, { useEffect, useState } from 'react';
import { Icon, IconName } from './ui/Icon';
import { installerFileName, type SoftwareItem } from '../lib/course/softwareDownloadRule';

/**
 * Class page → Software Download (learner, trainer and staff, after WhatsApp Group): the software
 * this course uses, one row per kind of computer. Always shown; a course with none says so.
 * Staff fill it in the course editor (developer/CourseSoftwareDownloadSetting.tsx).
 */
export function SoftwareDownloadPanel({ courseId, canEdit = false }: { courseId: string; canEdit?: boolean }) {
  const [software, setSoftware] = useState<SoftwareItem[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setSoftware(null);
    setFailed(false);
    if (!courseId) return;
    let cancelled = false;
    fetch(`/api/courses/software-downloads?courseId=${encodeURIComponent(courseId)}`)
      .then(async r => {
        const j = await r.json();
        if (!r.ok || !j.success) throw new Error(j.error);
        if (!cancelled) setSoftware(j.software || []);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [courseId]);

  if (failed) return <p className="text-sm text-danger" role="alert">Could not load the software list. Please refresh the page.</p>;
  if (!software) return <p className="text-sm text-muted">Loading…</p>;
  if (!software.length) {
    return (
      <p className="text-sm text-muted">
        No software has been added for this course yet.
        {canEdit && ' Add it in the course editor, under Course Settings → Software Download.'}
      </p>
    );
  }

  return (
    <div className="space-y-4">
      {software.map(item => (
        <div key={item.name} className="rounded-md border border-default bg-surface-elevated">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3">
            <p className="font-semibold text-on-surface">{item.name}</p>
            {item.website && (
              <a href={item.website} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline">
                About this software
                <Icon name={IconName.ExternalLink} className="w-4 h-4" />
              </a>
            )}
          </div>
          {item.installers.length > 0 && (
            <ul className="border-t border-default">
              {item.installers.map(row => (
                <li key={row.url} className="flex flex-col gap-3 border-b border-default px-4 py-3 last:border-b-0 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-on-surface">{row.platform}</p>
                    {row.note && <p className="mt-0.5 text-sm text-on-surface-secondary">{row.note}</p>}
                    <p className="mt-0.5 break-all text-xs text-muted">{installerFileName(row.url)}</p>
                  </div>
                  <a
                    href={row.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Download ${item.name} for ${row.platform}`}
                    className="btn btn-primary inline-flex flex-shrink-0 items-center justify-center gap-2 text-sm"
                  >
                    <Icon name={IconName.Download} className="w-4 h-4" />
                    Download
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}
