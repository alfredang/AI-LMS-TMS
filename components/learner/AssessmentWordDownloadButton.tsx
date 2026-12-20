import React from 'react';
import { Icon, IconName } from '../ui/Icon';
import { assessmentWordDownloadUrl } from '@lib/assessment/assessmentWordDownloadRule';

/**
 * "Download Assessment Questions (Word)" under an assessment link. Shown only
 * when the link is a Google Drive file or a Google Doc (assessmentWordDownloadUrl).
 */
export const AssessmentWordDownloadButton: React.FC<{ link?: string | null; className?: string }> = ({ link, className }) => {
    const href = assessmentWordDownloadUrl(link);
    if (!href) return null;
    return (
        <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={`btn btn-outline w-full sm:w-auto inline-flex items-center justify-center gap-2 ${className || ''}`}
        >
            <Icon name={IconName.Download} className="w-4 h-4 flex-shrink-0" />
            Download Assessment Questions (Word)
        </a>
    );
};

export default AssessmentWordDownloadButton;
