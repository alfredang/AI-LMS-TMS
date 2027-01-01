import React, { useState, useEffect, useRef } from 'react';
import { useLms } from '@contexts/LmsContext';
import { Course, Topic, Subtopic, ModeOfLearning, UserRole, AssessmentMethodKey, ASSESSMENT_METHOD_LABELS, DEFAULT_ASSESSMENT_METHODS } from '@app-types';
import { CASL_NO_TSC } from '@lib/courseCaslSkills';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { CoursePracticeExamSetting } from './developer/CoursePracticeExamSetting';
import { CourseSoftwareDownloadSetting } from './developer/CourseSoftwareDownloadSetting';
import { CourseUploadFormatsSetting } from './developer/CourseUploadFormatsSetting';
import { Icon, IconName } from './ui/Icon';
import Spinner from './ui/Spinner';
import { getCourseImageUrl } from '@utils/imageUtils';
import { getCourseBannerDataUrl } from '@utils/courseBanner';
import { getApiUrl } from '@/lib/urlHelpers';
import QuizEditorModal, { QuizQuestion } from './QuizEditorModal';
import { TopicAccordion } from './CourseDetail';
import ManualDateInput from './ui/ManualDateInput';
import { displayDateToIso, isoDateToDisplayValue } from '@lib/manualDateInput';
import { MAX_STARRED_TRAINERS, MAX_UNSTARRED_TRAINERS, rankApprovedTrainers, TRAINER_GROUPS, trainerKey, type ApprovedTrainerStats, type RankMarks } from '@lib/trainers/approvedTrainerRankRule';
import { TrainerGroups } from '@components/TrainerGroups';

// Sub topic asset buttons (URL Link / Embed Video / Quiz): same look as the
// storefront's lesson builder: outlined, primary-coloured icon and label.
const ASSET_ADD_BTN = 'inline-flex items-center gap-2 rounded-lg border border-strong bg-surface-elevated px-3 py-1.5 text-sm font-semibold text-primary shadow-sm transition-colors hover:border-primary hover:bg-surface-hover';

const inputGhostClasses = (isTitle: boolean) =>
    `flex-grow border border-transparent hover:border-gray-300 dark:hover:border-gray-600 focus:border-gray-300 dark:focus:border-gray-600 rounded-md px-2 py-1 bg-transparent hover:bg-surface-hover focus:bg-gray-50 dark:focus:bg-gray-800 focus:outline-none w-full transition-colors dark:text-white ${isTitle ? 'font-bold text-xl' : 'text-base'}`;

const parseNumericInput = (value: unknown) => {
    if (value === null || value === undefined || value === '') return 0;
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    const parsed = Number(String(value).replace(/,/g, '').trim());
    return Number.isFinite(parsed) ? parsed : 0;
};

const roundCurrency = (value: number) => Math.round(value * 100) / 100;

const formatCurrencyInput = (value: number) => roundCurrency(value).toFixed(2);
const formatCurrencyDisplay = (value: unknown) => {
    const numeric = parseNumericInput(value);
    return new Intl.NumberFormat('en-SG', {
        style: 'currency',
        currency: 'SGD',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    }).format(numeric);
};

interface TrainerOption {
    user_id: string;
    trainer_name: string;
    email: string;
    telephone?: string | null;
    status: string | null;
    account_status: string | null;
}

const formatDisplayValue = (value: unknown) => {
    if (value === null || value === undefined || value === '') return '—';
    return String(value);
};

const LinkField: React.FC<{ label: string; value?: string | null }> = ({ label, value }) => (
    <div>
        <div className="block text-sm font-bold text-on-surface-secondary mb-1">{label}</div>
        {value ? (
            <a
                href={value}
                target="_blank"
                rel="noreferrer"
                className="block w-full px-3 py-2 text-primary bg-surface border border-strong rounded-md shadow-sm hover:underline break-all"
            >
                {value}
            </a>
        ) : (
            <div className="block w-full px-3 py-2 text-muted bg-surface border border-strong rounded-md shadow-sm">
                —
            </div>
        )}
    </div>
);

const LinkCard: React.FC<{ label: string; value?: string | null }> = ({ label, value }) => {
    if (!value) return null;
    return (
        <a
            href={value}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-3 p-3 bg-surface-elevated rounded-md border dark:border-gray-600 hover:bg-surface-hover transition-colors"
        >
            <Icon name={IconName.ExternalLink} className="w-6 h-6 text-primary flex-shrink-0" />
            <div className="flex-1 min-w-0">
                <p className="font-semibold text-on-surface">{label}</p>
                <p className="text-xs text-muted">Click to open</p>
            </div>
        </a>
    );
};

const ReadonlyValueField: React.FC<{ label: string; value?: React.ReactNode }> = ({ label, value }) => (
    <div>
        <div className="block text-sm font-bold text-on-surface-secondary mb-1">{label}</div>
        <div className="block w-full px-3 py-2 text-on-surface bg-surface border border-strong rounded-md shadow-sm break-words">
            {value || '—'}
        </div>
    </div>
);

// Chevron used by the developer-view collapsible section headers / side nav.
const SectionChevron: React.FC<{ open: boolean; className?: string }> = ({ open, className }) => (
    <svg
        className={`w-5 h-5 flex-shrink-0 text-muted transition-transform ${open ? 'rotate-90' : ''} ${className || ''}`}
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={2}
        aria-hidden="true"
    >
        <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
    </svg>
);

// Wraps a course-editor section in a Card with an anchor id. When `collapsible`
// is true (developer view) the header becomes a toggle button; otherwise it
// renders exactly as before so other roles are unaffected.
const CollapsibleSection: React.FC<{
    id: string;
    title: string;
    collapsible: boolean;
    collapsed: boolean;
    onToggle: (id: string) => void;
    cardClassName?: string;
    children: React.ReactNode;
}> = ({ id, title, collapsible, collapsed, onToggle, cardClassName, children }) => {
    const open = !collapsible || !collapsed;
    return (
        <div id={`section-${id}`} className="scroll-mt-6">
            <Card className={`p-6 dark:bg-gray-800 dark:border-gray-700 ${cardClassName || ''}`}>
                {collapsible ? (
                    <button
                        type="button"
                        onClick={() => onToggle(id)}
                        aria-expanded={open}
                        className="group flex w-full items-center justify-between gap-2 text-left"
                    >
                        <h3 className="text-xl font-bold dark:text-white">{title}</h3>
                        <SectionChevron open={open} className="group-hover:text-gray-600 dark:group-hover:text-gray-200" />
                    </button>
                ) : (
                    <h3 className="text-xl font-bold mb-4 dark:text-white">{title}</h3>
                )}
                {open && <div className={collapsible ? 'mt-4' : ''}>{children}</div>}
            </Card>
        </div>
    );
};


// Sub-component for an editable Learning Unit (Topic)
const EditableTopicAccordion: React.FC<{
    topic: Topic;
    onUpdateTitle: (topicId: string, newTitle: string) => void;
    onDelete: (topicId: string) => void;
    onAddSubtopic: (topicId: string) => void;
    onUpdateSubtopic: (topicId: string, subtopicId: string, newTitle: string) => void;
    onDeleteSubtopic: (topicId: string, subtopicId: string) => void;
    // Drag-and-drop props for subtopics
    draggedSubtopic: { topicId: string; subtopicId: string } | null;
    dropTargetSubtopic: { topicId: string; subtopicId: string } | null;
    onSubtopicDragStart: (e: React.DragEvent, topicId: string, subtopicId: string) => void;
    onSubtopicDrop: (e: React.DragEvent, topicId: string, subtopicId: string) => void;
    onSubtopicDropAtEnd: (e: React.DragEvent, targetTopicId: string) => void;
    onSubtopicDragOver: (e: React.DragEvent, topicId: string, subtopicId: string) => void;
    onSubtopicDragLeave: (e: React.DragEvent) => void;
    onSubtopicDragEnd: (e: React.DragEvent) => void;
    // Whether any subtopic drag is currently in progress — used to light up
    // the Add Sub Topic row as a drop target in other topics.
    isSubtopicDragging: boolean;
    // Drag-and-drop props for the topic itself
    onSelfDragStart: (e: React.DragEvent) => void;
    onSelfDragEnd: (e: React.DragEvent) => void;
    // Resource links props. `instructions` is an optional free-text field
    // used by Activity-type resources as an alternative to a URL — the
    // developer chooses between a clickable link and an in-app instruction
    // block. Stored in the `resource_links` JSONB column on the course row,
    // so older rows without the field simply render as URL activities.
    resourceLinks: { id: string; topicId: string; type: 'file' | 'document' | 'youtube' | 'activity' | 'quiz'; title: string; url: string; instructions?: string; questions?: Array<{ id: string; question: string; options: string[]; correctIndex: number }> }[];
    onAddResourceLink: (topicId: string, type: 'file' | 'document' | 'youtube' | 'activity' | 'quiz') => string;
    onUpdateResourceLink: (id: string, field: 'title' | 'url' | 'instructions', value: string) => void;
    // Quiz rows use a dedicated callback to update title + questions
    // atomically, since the editor modal edits both together.
    onUpdateResourceLinkQuiz: (id: string, title: string, questions: QuizQuestion[]) => void;
    onDeleteResourceLink: (id: string) => void;
    onReorderResourceLink: (draggedId: string, targetId: string, parentId: string) => void;
    onMoveResourceLink: (draggedId: string, targetParentId: string) => void;
    draggedResourceLinkId: string | null;
    onResourceLinkDragStart: (id: string) => void;
    onResourceLinkDragEnd: () => void;
    // Bumped by parent to force-collapse / force-expand all topics. Each
    // signal value carries the desired open state.
    collapseSignal?: number;
    expandSignal?: number;
    /** Initial open state (developer edit mode mounts topics collapsed). */
    defaultOpen?: boolean;
}> = ({
    topic, onUpdateTitle, onDelete, onAddSubtopic, onUpdateSubtopic, onDeleteSubtopic,
    draggedSubtopic, dropTargetSubtopic, onSubtopicDragStart, onSubtopicDrop, onSubtopicDropAtEnd, onSubtopicDragOver, onSubtopicDragLeave, onSubtopicDragEnd, isSubtopicDragging,
    onSelfDragStart, onSelfDragEnd,
    resourceLinks, onAddResourceLink, onUpdateResourceLink, onUpdateResourceLinkQuiz, onDeleteResourceLink, onReorderResourceLink, onMoveResourceLink,
    draggedResourceLinkId, onResourceLinkDragStart, onResourceLinkDragEnd,
    collapseSignal, expandSignal, defaultOpen
}) => {
        const [isSubtopicsOpen, setSubtopicsOpen] = useState(defaultOpen !== false);
        // Skip the signal effects on mount so `defaultOpen` governs the initial
        // state — signals only act on later Collapse/Expand All clicks.
        const signalsArmed = useRef(false);
        useEffect(() => { if (signalsArmed.current && collapseSignal !== undefined) setSubtopicsOpen(false); }, [collapseSignal]);
        useEffect(() => { if (signalsArmed.current && expandSignal !== undefined) setSubtopicsOpen(true); }, [expandSignal]);
        useEffect(() => { signalsArmed.current = true; }, []);
        // Tracks which Quiz-type resource link row has its editor modal open.
        // Only one modal at a time; clicking Edit Quiz on a row sets this to
        // the row id. Closing the modal clears it.
        const [openQuizEditorId, setOpenQuizEditorId] = useState<string | null>(null);
        // Resolve the currently-open quiz row once so the modal (rendered
        // outside the draggable subtree) can bind to it. We search across all
        // subtopics' resource links so this works regardless of which row
        // triggered the modal.
        const activeQuizRl = openQuizEditorId
            ? resourceLinks.find(rl => rl.id === openQuizEditorId && rl.type === 'quiz')
            : null;

        return (
            <Card className="p-0 overflow-hidden bg-surface">
                {/* Learning Unit Header — the entire header (except the text
                    input) is a drag source. Previously only the small grip
                    icon was draggable which made reordering very hard to hit. */}
                <div
                    draggable
                    onDragStart={onSelfDragStart}
                    onDragEnd={onSelfDragEnd}
                    className="p-4 flex items-center justify-between gap-2 bg-surface-elevated border-b dark:border-gray-600 cursor-grab active:cursor-grabbing"
                >
                    <div className="p-1 flex-shrink-0">
                        <Icon name={IconName.DragHandle} className="w-5 h-5 text-muted" />
                    </div>
                    <input
                        type="text"
                        value={topic.title}
                        onChange={e => onUpdateTitle(topic.id, e.target.value)}
                        // Prevent the text input from eating the drag when the
                        // user clicks the title to start dragging from there.
                        draggable={false}
                        onMouseDown={(e) => e.stopPropagation()}
                        className={inputGhostClasses(true) + ' cursor-text'}
                        placeholder="Learning Unit Title"
                    />
                    <div className="flex items-center ml-auto flex-shrink-0">
                        <button onClick={() => setSubtopicsOpen(!isSubtopicsOpen)} className="p-1.5 text-muted hover:bg-surface-hover rounded-full">
                            <Icon name={IconName.ChevronDown} className={`w-5 h-5 transition-transform ${isSubtopicsOpen ? 'rotate-180' : ''}`} />
                        </button>
                        <button onClick={() => onDelete(topic.id)} className="p-1.5 text-danger hover:bg-red-100 dark:hover:bg-red-900/30 rounded-full">
                            <Icon name={IconName.Delete} className="w-5 h-5" />
                        </button>
                    </div>
                </div>

                {/* Subtopics (Topics within Learning Unit) */}
                {isSubtopicsOpen && (
                    <div className="px-4 pb-4">
                        <ul className="pt-2 space-y-2">
                            {topic.subtopics.map(subtopic => {
                                const subtopicLinks = resourceLinks.filter(rl => rl.topicId === subtopic.id);
                                return (
                                <li key={subtopic.id}>
                                    <div
                                        onDragOver={(e) => {
                                            if (draggedResourceLinkId) {
                                                e.preventDefault();
                                                e.stopPropagation();
                                                e.currentTarget.classList.add('ring-1', 'ring-blue-400');
                                                return;
                                            }
                                            onSubtopicDragOver(e, topic.id, subtopic.id);
                                        }}
                                        onDragLeave={onSubtopicDragLeave}
                                        onDrop={(e) => {
                                            if (draggedResourceLinkId) {
                                                e.preventDefault();
                                                e.stopPropagation();
                                                e.currentTarget.classList.remove('ring-1', 'ring-blue-400');
                                                onMoveResourceLink(draggedResourceLinkId, subtopic.id);
                                                return;
                                            }
                                            onSubtopicDrop(e, topic.id, subtopic.id);
                                        }}
                                        className={`relative flex items-center justify-between p-1 rounded-md group transition-all duration-200 ${draggedSubtopic?.subtopicId === subtopic.id ? 'opacity-30' : 'hover:bg-gray-100/70 dark:hover:bg-gray-700/70'
                                            } ${dropTargetSubtopic?.subtopicId === subtopic.id ? 'pt-2 border-t-2 border-blue-500' : 'border-t-2 border-transparent'
                                            }`}
                                    >
                                        <div
                                            draggable
                                            onDragStart={(e) => onSubtopicDragStart(e, topic.id, subtopic.id)}
                                            onDragEnd={onSubtopicDragEnd}
                                            className="cursor-grab p-1"
                                        >
                                            <Icon name={IconName.Menu} className="w-5 h-5 text-muted" />
                                        </div>
                                        <Icon name={IconName.FileText} className="w-5 h-5 text-on-surface mr-2 flex-shrink-0" />
                                        <input
                                            type="text"
                                            value={subtopic.title}
                                            onChange={e => onUpdateSubtopic(topic.id, subtopic.id, e.target.value)}
                                            className={`${inputGhostClasses(false)} font-semibold text-on-surface`}
                                            placeholder="Sub topic title"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => onDeleteSubtopic(topic.id, subtopic.id)}
                                            className="ml-2 flex-shrink-0 rounded-lg border border-danger p-1.5 text-danger transition-colors hover:bg-danger-bg"
                                            title="Delete sub topic"
                                            aria-label="Delete sub topic"
                                        >
                                            <Icon name={IconName.Delete} className="w-4 h-4" />
                                        </button>
                                    </div>
                                    {/* Resource links + buttons for this topic */}
                                    <div
                                        className="ml-10 mt-1 space-y-1 rounded-md transition-colors"
                                        onDragOver={(e) => {
                                            if (!draggedResourceLinkId) return;
                                            e.preventDefault();
                                            e.stopPropagation();
                                            e.currentTarget.classList.add('ring-1', 'ring-blue-400', 'bg-blue-50/40', 'dark:bg-blue-900/10');
                                        }}
                                        onDragLeave={(e) => {
                                            e.stopPropagation();
                                            e.currentTarget.classList.remove('ring-1', 'ring-blue-400', 'bg-blue-50/40', 'dark:bg-blue-900/10');
                                        }}
                                        onDrop={(e) => {
                                            if (!draggedResourceLinkId) return;
                                            e.preventDefault();
                                            e.stopPropagation();
                                            e.currentTarget.classList.remove('ring-1', 'ring-blue-400', 'bg-blue-50/40', 'dark:bg-blue-900/10');
                                            onMoveResourceLink(draggedResourceLinkId, subtopic.id);
                                        }}
                                    >
                                        {subtopicLinks.map((rl, rlIndex) => (
                                            <div
                                                key={rl.id}
                                                draggable
                                                onDragStart={(e) => { e.dataTransfer.setData('resourceLinkId', rl.id); e.dataTransfer.setData('parentId', subtopic.id); e.dataTransfer.effectAllowed = 'move'; onResourceLinkDragStart(rl.id); }}
                                                onDragEnd={() => onResourceLinkDragEnd()}
                                                onDragOver={(e) => { e.preventDefault(); e.currentTarget.classList.add('border-t-2', 'border-blue-400'); }}
                                                onDragLeave={(e) => { e.currentTarget.classList.remove('border-t-2', 'border-blue-400'); }}
                                                onDrop={(e) => {
                                                    e.preventDefault();
                                                    e.currentTarget.classList.remove('border-t-2', 'border-blue-400');
                                                    if (draggedResourceLinkId && draggedResourceLinkId !== rl.id) {
                                                        onReorderResourceLink(draggedResourceLinkId, rl.id, subtopic.id);
                                                    }
                                                }}
                                                className={`flex items-center gap-2 px-2 py-1.5 rounded-lg border border-default cursor-grab group/rl ${
                                                    rl.type === 'file' ? 'bg-surface-elevated' :
                                                    rl.type === 'document' ? 'bg-warning-bg' :
                                                    rl.type === 'youtube' ? 'bg-danger-bg' :
                                                    rl.type === 'activity' ? 'bg-purple-50/50 dark:bg-purple-900/10' :
                                                    'bg-success-bg'
                                                }`}
                                            >
                                                <Icon name={IconName.Menu} className="w-3.5 h-3.5 text-muted flex-shrink-0" />
                                                <span className={`text-[11px] font-bold uppercase px-1.5 py-0.5 rounded flex-shrink-0 ${
                                                    rl.type === 'file' ? 'bg-info-bg text-primary' :
                                                    rl.type === 'document' ? 'bg-warning-bg text-warning' :
                                                    rl.type === 'youtube' ? 'bg-danger-bg text-danger' :
                                                    rl.type === 'activity' ? 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400' :
                                                    'bg-success-bg text-success'
                                                }`}>
                                                    {rl.type === 'file' ? 'Link' : rl.type === 'document' ? 'Doc' : rl.type === 'youtube' ? 'Video' : rl.type === 'activity' ? 'Act' : 'Quiz'}
                                                </span>
                                                <input
                                                    type="text"
                                                    placeholder="Title"
                                                    value={rl.title}
                                                    draggable={false}
                                                    onClick={(e) => e.stopPropagation()}
                                                    onMouseDown={(e) => e.stopPropagation()}
                                                    onChange={e => onUpdateResourceLink(rl.id, 'title', e.target.value)}
                                                    className="basis-1/3 min-w-0 px-1.5 py-1 text-sm font-semibold text-on-surface border-0 border-b border-transparent hover:border-gray-300 dark:hover:border-gray-600 bg-transparent dark:text-white focus:outline-none focus:border-blue-500"
                                                />
                                                {rl.type === 'activity' ? (
                                                    // Activity rows let the developer choose between a URL (external
                                                    // link) and an inline instructions block (free text). Mode is
                                                    // implicit from the data: non-empty instructions = instructions
                                                    // mode, otherwise url mode. The pill button toggles which field
                                                    // is shown; switching modes clears the *other* field so the row
                                                    // has exactly one payload.
                                                    (() => {
                                                        const isInstructionsMode = !!(rl.instructions && rl.instructions.length > 0);
                                                        return (
                                                            <>
                                                                <button
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        if (isInstructionsMode) {
                                                                            // Switch to URL mode — clear instructions
                                                                            onUpdateResourceLink(rl.id, 'instructions', '');
                                                                        } else {
                                                                            // Switch to instructions mode — seed with
                                                                            // a single space so the predicate flips
                                                                            // (the textarea will be focusable and the
                                                                            // developer can type their real content).
                                                                            onUpdateResourceLink(rl.id, 'url', '');
                                                                            onUpdateResourceLink(rl.id, 'instructions', ' ');
                                                                        }
                                                                    }}
                                                                    className="text-[9px] font-semibold px-1.5 py-0.5 rounded flex-shrink-0 bg-purple-200/60 hover:bg-purple-300/80 dark:bg-purple-900/40 dark:hover:bg-purple-900/60 text-purple-800 dark:text-purple-300 transition-colors"
                                                                    title={isInstructionsMode ? 'Switch to URL link' : 'Switch to instructions text'}
                                                                >
                                                                    {isInstructionsMode ? '📝 Text' : '🔗 URL'}
                                                                </button>
                                                                {isInstructionsMode ? (
                                                                    <textarea
                                                                        placeholder="Instructions (e.g. steps the learner should follow)"
                                                                        value={rl.instructions || ''}
                                                                        draggable={false}
                                                                        onClick={(e) => e.stopPropagation()}
                                                                        onMouseDown={(e) => e.stopPropagation()}
                                                                        onChange={e => onUpdateResourceLink(rl.id, 'instructions', e.target.value)}
                                                                        rows={2}
                                                                        className="flex-[2] min-w-0 px-1.5 py-0.5 text-xs border border-purple-200 dark:border-purple-900/50 hover:border-purple-400 dark:hover:border-purple-700 rounded bg-purple-50/30 dark:bg-purple-900/10 dark:text-white focus:outline-none focus:border-purple-500 resize-y leading-snug"
                                                                    />
                                                                ) : (
                                                                    <input
                                                                        type="url"
                                                                        placeholder="URL"
                                                                        value={rl.url}
                                                                        draggable={false}
                                                                        onClick={(e) => e.stopPropagation()}
                                                                        onMouseDown={(e) => e.stopPropagation()}
                                                                        onChange={e => onUpdateResourceLink(rl.id, 'url', e.target.value)}
                                                                        className="flex-1 min-w-0 px-1.5 py-1 text-sm border-0 border-b border-transparent hover:border-gray-300 dark:hover:border-gray-600 bg-transparent dark:text-white focus:outline-none focus:border-blue-500"
                                                                    />
                                                                )}
                                                            </>
                                                        );
                                                    })()
                                                ) : rl.type === 'quiz' ? (
                                                    // Quiz rows open a modal to edit questions + correct
                                                    // answers. The URL input is replaced with a summary
                                                    // button that shows the current question count.
                                                    <button
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            setOpenQuizEditorId(rl.id);
                                                        }}
                                                        onMouseDown={(e) => e.stopPropagation()}
                                                        className="flex-1 min-w-0 flex items-center justify-between px-2.5 py-1 text-xs rounded-md border border-green-200 dark:border-green-900/50 hover:border-green-400 dark:hover:border-green-700 bg-green-50/30 dark:bg-green-900/10 text-success font-medium transition-colors"
                                                    >
                                                        <span>
                                                            {rl.questions && rl.questions.length > 0
                                                                ? `📝 ${rl.questions.length} question${rl.questions.length === 1 ? '' : 's'}`
                                                                : '📝 Click to add questions'}
                                                        </span>
                                                        <span className="text-[10px] opacity-70">Edit Quiz →</span>
                                                    </button>
                                                ) : (
                                                    <input
                                                        type="url"
                                                        placeholder={rl.type === 'youtube' ? 'YouTube link (https://www.youtube.com/watch?v=…)' : 'URL'}
                                                        value={rl.url}
                                                        draggable={false}
                                                        onClick={(e) => e.stopPropagation()}
                                                        onMouseDown={(e) => e.stopPropagation()}
                                                        onChange={e => onUpdateResourceLink(rl.id, 'url', e.target.value)}
                                                        className="flex-1 min-w-0 px-1.5 py-1 text-sm border-0 border-b border-transparent hover:border-gray-300 dark:hover:border-gray-600 bg-transparent dark:text-white focus:outline-none focus:border-blue-500"
                                                    />
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={() => onDeleteResourceLink(rl.id)}
                                                    onMouseDown={(e) => e.stopPropagation()}
                                                    className="flex-shrink-0 rounded-lg border border-danger p-1 text-danger transition-colors hover:bg-danger-bg"
                                                    title={`Delete ${rl.type === 'youtube' ? 'video' : rl.type === 'quiz' ? 'quiz' : 'link'}`}
                                                    aria-label={`Delete ${rl.type === 'youtube' ? 'video' : rl.type === 'quiz' ? 'quiz' : 'link'}`}
                                                >
                                                    <Icon name={IconName.Delete} className="w-3.5 h-3.5" />
                                                </button>
                                                {/* QuizEditorModal is NOT rendered here on purpose:
                                                    this row is `draggable`, and React synthetic
                                                    dragstart events would bubble from the modal
                                                    buttons into the parent drag handler, causing
                                                    the browser to initiate a drag and swallow the
                                                    subsequent click (Save Quiz would do nothing).
                                                    The modal is rendered at the TopicCard root
                                                    instead — see the bottom of this component. */}
                                            </div>
                                        ))}
                                        {/* Three asset types: a link, an embedded video and a quiz.
                                            Rows of the older Document / Activity types still render and
                                            stay editable above; they are just no longer offered here. */}
                                        <div className="flex flex-wrap gap-2 pt-2 pb-1">
                                            <button type="button" onClick={() => onAddResourceLink(subtopic.id, 'file')} className={ASSET_ADD_BTN}>
                                                <Icon name={IconName.ExternalLink} className="w-4 h-4" />
                                                URL Link
                                            </button>
                                            <button type="button" onClick={() => onAddResourceLink(subtopic.id, 'youtube')} className={ASSET_ADD_BTN}>
                                                {/* Video: play button in a screen */}
                                                <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                                    <rect x="2" y="5" width="20" height="14" rx="3" />
                                                    <polygon points="10 9 15 12 10 15 10 9" />
                                                </svg>
                                                Embed Video
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    // A new quiz opens its question editor straight away.
                                                    const id = onAddResourceLink(subtopic.id, 'quiz');
                                                    if (id) setOpenQuizEditorId(id);
                                                }}
                                                className={ASSET_ADD_BTN}
                                            >
                                                {/* Quiz: clipboard with a tick */}
                                                <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                                    <rect x="5" y="4" width="14" height="17" rx="2" />
                                                    <path d="M9 4V3h6v1" />
                                                    <polyline points="9 13 11 15 15 11" />
                                                </svg>
                                                Quiz
                                            </button>
                                        </div>
                                    </div>
                                </li>
                                );
                            })}
                            <li
                                className={`pt-2 rounded-md transition-colors ${
                                    isSubtopicDragging
                                        ? 'ring-1 ring-dashed ring-blue-400/70 bg-blue-50/30 dark:bg-blue-900/10'
                                        : ''
                                }`}
                                onDragOver={(e) => {
                                    // Accept a subtopic drop at the end of this topic's list.
                                    // This is the only way to drop into a learning unit that
                                    // has zero subtopics, since there's no other drop target.
                                    if (!draggedSubtopic) return;
                                    e.preventDefault();
                                    e.stopPropagation();
                                }}
                                onDrop={(e) => onSubtopicDropAtEnd(e, topic.id)}
                            >
                                <Button size="sm" variant="ghost" onClick={() => onAddSubtopic(topic.id)} className="text-on-surface-secondary hover:text-blue-600 dark:hover:text-blue-400">
                                    <Icon name={IconName.Add} className="w-4 h-4 mr-2" />
                                    {isSubtopicDragging ? 'Drop here to move sub topic' : 'Add Sub Topic'}
                                </Button>
                            </li>
                        </ul>
                    </div>
                )}
                {/* Quiz editor modal — rendered OUTSIDE the draggable resource
                    link rows so dragstart events from the modal buttons can't
                    bubble into the parent drag handler and swallow clicks. */}
                {activeQuizRl && (
                    <QuizEditorModal
                        initialTitle={activeQuizRl.title}
                        initialQuestions={activeQuizRl.questions || []}
                        onClose={() => setOpenQuizEditorId(null)}
                        onSave={(newTitle, newQuestions) => {
                            onUpdateResourceLinkQuiz(activeQuizRl.id, newTitle, newQuestions);
                            setOpenQuizEditorId(null);
                        }}
                    />
                )}
            </Card>
        );
    };


const CourseEditor: React.FC = () => {
    const { editingCourse, setEditingCourse, role, courseEditMode, setCourseEditMode, trainingProviderProfile, currentUser } = useLms();

    if (!editingCourse) {
        return <div className="flex items-center justify-center h-full"><Spinner text="Loading course editor..." /></div>;
    }

    // Auto-migrate legacy written/practical links into assessmentMethods if not yet set
    // Treat "No file" as empty (legacy placeholder value)
    const cleanLink = (link?: string) => (link && link !== 'No file' && link.startsWith('http')) ? link : '';
    const initialAssessmentMethods = editingCourse.assessmentMethods || {
        ...DEFAULT_ASSESSMENT_METHODS,
        writtenAssessment: { enabled: !!cleanLink(editingCourse.writtenAssessmentLink), link: cleanLink(editingCourse.writtenAssessmentLink) },
        practicalExam: { enabled: !!cleanLink(editingCourse.practicalPerformanceAssessmentLink), link: cleanLink(editingCourse.practicalPerformanceAssessmentLink) },
    };

    const [course, setCourse] = useState<Course>({
        ...editingCourse,
        topics: editingCourse.topics || [],
        assessments: editingCourse.assessments || [],
        assessmentMethods: initialAssessmentMethods,
        modeOfLearning: editingCourse.modeOfLearning?.length ? editingCourse.modeOfLearning : [ModeOfLearning.Physical],
        // A CASL course not yet migrated still holds its skill area in TSC Title.
        caslSkills: editingCourse.caslSkills
            || (editingCourse.courseType === 'CASL' && editingCourse.tscTitle?.trim().toUpperCase() !== CASL_NO_TSC ? editingCourse.tscTitle : '')
            || '',
        // Leave blank when unset — the standard branded banner is rendered as the fallback
        imageUrl: editingCourse.imageUrl || ''
    });
    const [fundingValidityStartInput, setFundingValidityStartInput] = useState(
        () => isoDateToDisplayValue(editingCourse.fundingValidityStart)
    );
    const [fundingValidityEndInput, setFundingValidityEndInput] = useState(
        () => isoDateToDisplayValue(editingCourse.fundingValidity)
    );
    const [dateValidationAttempted, setDateValidationAttempted] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [isGeneratingImage, setIsGeneratingImage] = useState(false);
    const [availableTrainers, setAvailableTrainers] = useState<TrainerOption[]>([]);
    const [trainerSearch, setTrainerSearch] = useState('');
    // Approved trainers are ranked automatically (user rule, 2026-12-17): default trainer, starred,
    // then average Course Feedback score. The numbers come from /api/course/approved-trainer-ranking.
    const [trainerRanking, setTrainerRanking] = useState<ApprovedTrainerStats[]>([]);
    const [starBusy, setStarBusy] = useState<string | null>(null);
    // Default trainer of this course (course.default_trainer_id): invited first to every class,
    // to accept or decline, and always first in the approved list. Saved immediately, not with "Save Course".
    const [defaultTrainerName, setDefaultTrainerName] = useState<string>('');
    const [defaultTrainerBusy, setDefaultTrainerBusy] = useState(false);
    const [defaultTrainerNote, setDefaultTrainerNote] = useState<{ ok: boolean; text: string } | null>(null);
    // Default last trainer of this course (course.last_trainer_id): always last in the
    // approved list, invited after everyone else (user rule, 2026-12-20). Saved immediately, like the
    // default trainer. A course without its own has the one set for all courses (user rule, 2026-12-25).
    const [lastTrainerName, setLastTrainerName] = useState<string>('');
    const [lastTrainerInherited, setLastTrainerInherited] = useState(false);
    const [noLastTrainer, setNoLastTrainer] = useState(false);
    const showLastTrainer = (json: any) => {
        setLastTrainerName(json?.trainer?.name || '');
        setLastTrainerInherited(!!json?.trainer && !json?.own);
        setNoLastTrainer(!!json?.none);
    };

    // State to track preview URL for cleanup
    const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);


    // State to track deleted assessments for update operations
    const [deletedAssessments, setDeletedAssessments] = useState<string[]>([]);

    // State to track assessment files that need to be deleted
    const [filesToDelete, setFilesToDelete] = useState<string[]>([]);

    // File states for deferred uploads
    const [files, setFiles] = useState<{
        courseImage?: File;
        lessonPlan?: File;
        learnerGuide?: File;
        facilitatorGuide?: File;
        assessmentPlan?: File;
        learnerSlides?: File;
        trainerSlides?: File;
        writtenAssessment?: File;
        practicalPerformanceAssessment?: File;
        assessmentFiles: File[];
        // NEW: map uploaded assessment file by assessmentId
        assessmentFilesById?: Record<string, File>;
    }>({
        assessmentFiles: [],
        assessmentFilesById: {}
    });

    // Resource links state (file links, YouTube links, quiz links) — each link belongs to a topic
    const [resourceLinks, setResourceLinks] = useState<{ id: string; topicId: string; type: 'file' | 'document' | 'youtube' | 'activity' | 'quiz'; title: string; url: string; instructions?: string; questions?: Array<{ id: string; question: string; options: string[]; correctIndex: number }> }[]>(
        (course as any).resourceLinks || []
    );

    // Drag and Drop state for Topics (Learning Units)
    const [draggedTopicId, setDraggedTopicId] = useState<string | null>(null);
    const [dropTargetTopicId, setDropTargetTopicId] = useState<string | null>(null);

    // Drag and Drop state for Subtopics
    const [draggedSubtopic, setDraggedSubtopic] = useState<{ topicId: string; subtopicId: string } | null>(null);
    const [dropTargetSubtopic, setDropTargetSubtopic] = useState<{ topicId: string; subtopicId: string } | null>(null);

    // Drag and Drop state for Resource Links (needed because dataTransfer.getData() returns '' during dragover)
    const [draggedResourceLinkId, setDraggedResourceLinkId] = useState<string | null>(null);
    // Bumped to broadcast a collapse/expand-all action to every topic accordion.
    const [collapseAllSignal, setCollapseAllSignal] = useState(0);
    const [expandAllSignal, setExpandAllSignal] = useState(0);
    // Developer edit mode starts with every lesson topic collapsed (so the
    // button reads "Expand All Topics"); other roles keep topics open.
    const [allTopicsCollapsed, setAllTopicsCollapsed] = useState(role === UserRole.Developer);

    // Developer-only: each editor section is collapsible and reachable via the
    // side nav. A section id present in this set is collapsed. Developer edit
    // mode starts with Assessment + Approved Trainers collapsed — expand on demand.
    const isDeveloperView = role === UserRole.Developer;
    const [collapsedSections, setCollapsedSections] = useState<Set<string>>(
        () => isDeveloperView ? new Set(['assessment-methods', 'approved-trainers']) : new Set()
    );
    const toggleSection = (id: string) => setCollapsedSections(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });
    const scrollToSection = (id: string) => {
        // Expand before scrolling so the target is in its final position.
        setCollapsedSections(prev => {
            if (!prev.has(id)) return prev;
            const next = new Set(prev);
            next.delete(id);
            return next;
        });
        document.getElementById(`section-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    // Side-nav entries, matching exactly which sections this role renders.
    const navSections = [
        { id: 'course-details', label: 'Course Details', show: true },
        { id: 'learning-outcomes', label: 'Learning Outcomes', show: role !== UserRole.Admin && !isDeveloperView },
        { id: 'courseware', label: 'Courseware', show: true },
        { id: 'lesson', label: 'Lesson', show: role === UserRole.Developer },
        { id: 'assessment-methods', label: 'Assessment', show: role === UserRole.Admin || role === UserRole.Trainer || role === UserRole.Developer },
        { id: 'approved-trainers', label: 'Approved Trainers', show: role === UserRole.Admin || role === UserRole.Developer },
        { id: 'pricing', label: 'Pricing & Funding', show: role === UserRole.Admin },
        { id: 'course-settings', label: 'Course Settings', show: !!course.id && !course.id.startsWith('course_') },
    ].filter(s => s.show);

    // Use courseEditMode to determine if this is a new course, with fallback to ID check
    // If course has a real database ID (not starting with 'course_'), it's definitely existing
    const hasRealId = course.id && !course.id.startsWith('course_');
    const isNewCourse = hasRealId ? false : (courseEditMode === 'create' || !course.id || course.id.startsWith('course_'));

const isWrittenAssessmentUrl = !course.writtenAssessmentLink || course.writtenAssessmentLink.startsWith('http://') || course.writtenAssessmentLink.startsWith('https://');
    const [writtenAssessmentInputType, setWrittenAssessmentInputType] = useState<'link' | 'upload'>(isWrittenAssessmentUrl ? 'link' : 'upload');

    const isPracticalPerformanceUrl = !course.practicalPerformanceAssessmentLink || course.practicalPerformanceAssessmentLink.startsWith('http://') || course.practicalPerformanceAssessmentLink.startsWith('https://');
    const [practicalPerformanceInputType, setPracticalPerformanceInputType] = useState<'link' | 'upload'>(isPracticalPerformanceUrl ? 'link' : 'upload');

    const companyNormalFundingRate = trainingProviderProfile?.fundingSettings?.normalFunding ?? 50;
    const companyMcesFundingRate = trainingProviderProfile?.fundingSettings?.enhancedFunding ?? 20;
    const companyGstRate = trainingProviderProfile?.fundingSettings?.gstRate ?? 9;
    const isCompanyGstRegistered = trainingProviderProfile?.fundingSettings?.isGstRegistered ?? true;
    const isReadOnly = courseEditMode === 'view';

    const baseCourseFee = parseNumericInput(course.courseFee);
    const computedGstAmount = isCompanyGstRegistered ? roundCurrency(baseCourseFee * (companyGstRate / 100)) : 0;
    const computedCourseFeeIncludeGst = roundCurrency(baseCourseFee + computedGstAmount);
    const computedAfterNormalFunding = roundCurrency((baseCourseFee * ((100 - companyNormalFundingRate) / 100)) + computedGstAmount);
    const computedAfterMcesFunding = roundCurrency((baseCourseFee * ((100 - companyNormalFundingRate - companyMcesFundingRate) / 100)) + computedGstAmount);

    // Debug logging for mode
    useEffect(() => {
        console.log('📝 CourseEditor: Mode:', courseEditMode, '| isNewCourse:', isNewCourse, '| Course ID:', course.id, '| hasRealId:', hasRealId);
    }, [courseEditMode, isNewCourse, course.id, hasRealId]);

    // Load the course's default trainer (staff only; new courses have none yet).
    useEffect(() => {
        if (role !== UserRole.Admin && role !== UserRole.Developer) return;
        if (isNewCourse || !course.id) return;
        let cancelled = false;
        fetch(`/api/course/default-trainer?courseId=${encodeURIComponent(course.id)}`)
            .then(r => r.json())
            .then(json => { if (!cancelled && json?.success) setDefaultTrainerName(json.trainer?.name || ''); })
            .catch(() => { /* leave unset */ });
        fetch(`/api/course/last-trainer?courseId=${encodeURIComponent(course.id)}`)
            .then(r => r.json())
            .then(json => { if (!cancelled && json?.success) showLastTrainer(json); })
            .catch(() => { /* leave unset */ });
        return () => { cancelled = true; };
    }, [role, isNewCourse, course.id]);

    useEffect(() => {
        if (!course.id || isNewCourse) return;
        let cancelled = false;
        fetch(`/api/course/approved-trainer-ranking?courseId=${encodeURIComponent(course.id)}`)
            .then(r => (r.ok ? r.json() : null))
            .then(json => { if (!cancelled && json?.success) setTrainerRanking(json.trainers || []); })
            .catch(() => undefined);
        return () => { cancelled = true; };
    }, [course.id, isNewCourse]);

    useEffect(() => {
        if (role !== UserRole.Admin && role !== UserRole.Developer) return;
        let cancelled = false;
        const loadTrainers = async () => {
            try {
                const response = await fetch('/api/admin/trainers-detail');
                const result = await response.json();
                if (!response.ok || !result.success) return;
                const activeTrainers = (result.data?.trainers || []).filter((trainer: TrainerOption) => {
                    const trainerStatus = String(trainer.status || '').toLowerCase();
                    const accountStatus = String(trainer.account_status || '').toLowerCase();
                    return trainerStatus === 'active' && accountStatus === 'active';
                });
                if (!cancelled) {
                    setAvailableTrainers(activeTrainers);
                }
            } catch (error) {
                console.error('❌ Failed to load available trainers:', error);
            }
        };
        loadTrainers();
        return () => {
            cancelled = true;
        };
    }, [role]);

    useEffect(() => {
        if (!editingCourse) return;

        const normalizedApprovedTrainers = (editingCourse.approvedTrainers || [])
            .map((trainer: string) => normalizeApprovedTrainerName(trainer))
            .filter(Boolean);

        setCourse(prev => {
            if (
                prev.skillsfutureLink === editingCourse.skillsfutureLink &&
                prev.brochureLink === editingCourse.brochureLink &&
                JSON.stringify(prev.approvedTrainers || []) === JSON.stringify(normalizedApprovedTrainers)
            ) {
                return prev;
            }
            return {
                ...prev,
                skillsfutureLink: editingCourse.skillsfutureLink,
                brochureLink: editingCourse.brochureLink,
                approvedTrainers: normalizedApprovedTrainers,
                favoriteTrainers: (editingCourse.favoriteTrainers || []).map((t: string) => normalizeApprovedTrainerName(t)).filter(Boolean),
                numOfTrainers: normalizedApprovedTrainers.length,
                trainersList: normalizedApprovedTrainers.join(' | '),
                trainersEmailList: editingCourse.trainersEmailList || '',
            };
        });
    }, [editingCourse]);

    useEffect(() => {
        setFundingValidityStartInput(isoDateToDisplayValue(editingCourse.fundingValidityStart));
        setFundingValidityEndInput(isoDateToDisplayValue(editingCourse.fundingValidity));
        setDateValidationAttempted(false);
    }, [editingCourse.id, editingCourse.fundingValidityStart, editingCourse.fundingValidity]);

    const normalizeApprovedTrainerName = (trainerName: string) =>
        String(trainerName || '')
            .replace(/\s*[\[<(]?[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}[\]>)]?/gi, '')
            .replace(/\s{2,}/g, ' ')
            .trim();

    // Build trainers_email_list aligned to the new name array.
    // Uses a merged map: existing positional emails + fresh availableTrainers lookup.
    // This preserves emails during reorder/remove even before availableTrainers loads.
    const buildTrainersEmailList = (newNames: string[]): string => {
        const tl = (course.trainersList || '').trim();
        const existingNames = (tl.includes('|') ? tl.split('|') : tl.split(',')).map(s => s.trim());
        const el = (course.trainersEmailList || '').trim();
        const existingEmails = (el.includes('|') ? el.split('|') : el.split(',')).map(s => s.trim());
        const nameToEmail = new Map<string, string>();
        // Layer 1: existing positional pairs (preserves data during reorder/remove)
        existingNames.forEach((name, i) => {
            if (name && existingEmails[i]) nameToEmail.set(name, existingEmails[i]);
        });
        // Layer 2: fresh data from availableTrainers (overrides if loaded)
        availableTrainers.forEach(t => {
            if (t.trainer_name) nameToEmail.set(t.trainer_name, t.email || '');
        });
        return newNames.map(name => nameToEmail.get(name) || '').join(' | ');
    };

    const selectedApprovedTrainers = (course.approvedTrainers || []).map(normalizeApprovedTrainerName).filter(Boolean);
    // Search results only appear once the admin starts typing — the full
    // directory is never listed by default.
    const availableTrainerChoices = trainerSearch.trim()
        ? availableTrainers.filter(trainer => {
            const q = trainerSearch.toLowerCase();
            const matchesSearch = trainer.trainer_name.toLowerCase().includes(q) || trainer.email.toLowerCase().includes(q);
            return matchesSearch && !selectedApprovedTrainers.includes(trainer.trainer_name);
        })
        : [];

    // Contact details for the approved-trainers table, resolved from the
    // trainer directory by name.
    const trainerContactByName = new Map<string, { email: string; telephone: string }>();
    availableTrainers.forEach(t => {
        if (t.trainer_name) {
            trainerContactByName.set(t.trainer_name, {
                email: t.email || '',
                telephone: (t.telephone && t.telephone !== 'N/A') ? t.telephone : '',
            });
        }
    });

    // The approved list in its order: the default trainer, up to 3 starred trainers, then by average
    // score (highest first) and classes conducted. A trainer just added (not saved yet) has no numbers and ranks last.
    const statsByKey = new Map(trainerRanking.map(t => [trainerKey(t.name), t]));
    const starredKeys = new Set((course.favoriteTrainers || []).map(trainerKey));
    const rankedApprovedTrainers = rankApprovedTrainers(selectedApprovedTrainers.map((name, listIndex) => {
        const st = statsByKey.get(trainerKey(name));
        return {
            name, listIndex,
            isDefault: !!defaultTrainerName && trainerKey(defaultTrainerName) === trainerKey(name),
            isLast: !!lastTrainerName && trainerKey(lastTrainerName) === trainerKey(name),
            starred: starredKeys.has(trainerKey(name)),
            placed: starredKeys.has(trainerKey(name)) ? null : st?.placed ?? null,
            classesConducted: st?.classesConducted ?? 0,
            averageScore: st?.averageScore ?? null,
            responses: st?.responses ?? 0,
        };
    }));

    // Place a trainer in a group of this course (star, unstarred or reserved), or '' to leave them to the
    // ranking (user rule, 2027-01-01: the groups are set per course). Saved at once.
    const placeTrainer = async (trainerName: string, group: string) => {
        if (!course.id || starBusy) return;
        setDefaultTrainerNote(null);
        setStarBusy(trainerName);
        try {
            const res = await fetch('/api/course/approved-trainer-ranking', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ courseId: course.id, trainerName, group: group || null }),
            });
            const json = await res.json().catch(() => null);
            if (!res.ok || !json?.success) {
                setDefaultTrainerNote({ ok: false, text: json?.error || 'Could not change the group' });
                return;
            }
            const ranking: Array<ApprovedTrainerStats & RankMarks> = json.trainers || [];
            setTrainerRanking(ranking);
            // Save Course writes the stars again, so the form keeps what was saved.
            setCourse(prev => ({ ...prev, favoriteTrainers: ranking.filter(t => t.handStarred).map(t => t.name) }));
        } catch {
            setDefaultTrainerNote({ ok: false, text: 'Request failed. Please try again.' });
        } finally {
            setStarBusy(null);
        }
    };

    // No default last trainer for this course at all, or the one set for all courses again.
    const switchNoLastTrainer = async (none: boolean) => {
        if (!course.id || defaultTrainerBusy) return;
        setDefaultTrainerBusy(true);
        setDefaultTrainerNote(null);
        try {
            const res = await fetch('/api/course/last-trainer', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ courseId: course.id, trainerId: null, none }),
            });
            const json = await res.json().catch(() => null);
            if (!res.ok || !json?.success) {
                setDefaultTrainerNote({ ok: false, text: json?.error || 'Could not update the default last trainer' });
                return;
            }
            showLastTrainer(json);
        } catch {
            setDefaultTrainerNote({ ok: false, text: 'Request failed. Please try again.' });
        } finally {
            setDefaultTrainerBusy(false);
        }
    };
    const lastTrainerNote = noLastTrainer ? 'None: this course has no default last trainer'
        : !lastTrainerName ? '' : lastTrainerInherited ? '(set for all courses)' : '(set for this course)';

    // Set (or clear) the course's own default last trainer, invited after the
    // unstarred trainers. Cleared, the course has the one set for all courses again.
    const toggleLastTrainer = async (trainerName: string) => {
        if (!course.id || defaultTrainerBusy) return;
        const clearing = !lastTrainerInherited && trainerKey(lastTrainerName) === trainerKey(trainerName);
        const email = trainerContactByName.get(trainerName)?.email || '';
        if (!clearing && !email) {
            setDefaultTrainerNote({ ok: false, text: `${trainerName} has no LMS account email, so cannot be the default last trainer.` });
            return;
        }
        setDefaultTrainerBusy(true);
        setDefaultTrainerNote(null);
        try {
            const res = await fetch('/api/course/last-trainer', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ courseId: course.id, trainerEmail: clearing ? null : email, trainerId: null, applyToUpcoming: !clearing }),
            });
            const json = await res.json();
            if (!res.ok || !json.success) {
                setDefaultTrainerNote({ ok: false, text: json.error || 'Could not update the default last trainer' });
                return;
            }
            const invitedCount: number = Number(json.invited) || 0;
            showLastTrainer(json);
            // A last trainer who is also the default trainer stays first in the list.
            if (!clearing && trainerKey(defaultTrainerName) !== trainerKey(trainerName)) {
                const reordered = [...selectedApprovedTrainers.filter(n => n !== trainerName), trainerName];
                setCourse(prev => ({
                    ...prev,
                    approvedTrainers: reordered,
                    numOfTrainers: reordered.length,
                    trainersList: reordered.join(' | '),
                    trainersEmailList: buildTrainersEmailList(reordered),
                }));
            }
            setDefaultTrainerNote({
                ok: true,
                text: clearing
                    ? `${trainerName} is no longer the default last trainer of this course.${json.trainer?.name ? ` It has the one set for all courses again: ${json.trainer.name}.` : ''}`
                    : `${trainerName} is the default last trainer: invited after the unstarred trainers and reminded every 3 days until they accept or decline, or the day before the class starts.${invitedCount ? ` ${invitedCount} invitation${invitedCount === 1 ? '' : 's'} sent for upcoming classes that had no trainer.` : ''}`,
            });
        } catch {
            setDefaultTrainerNote({ ok: false, text: 'Request failed. Please try again.' });
        } finally {
            setDefaultTrainerBusy(false);
        }
    };

    // Set (or clear) the course's default trainer: the first trainer invited to every class, and
    // to the upcoming classes with learners and no trainer yet. They accept or decline.
    const toggleDefaultTrainer = async (trainerName: string) => {
        if (!course.id || defaultTrainerBusy) return;
        const clearing = defaultTrainerName.toLowerCase() === trainerName.toLowerCase();
        const email = trainerContactByName.get(trainerName)?.email || '';
        if (!clearing && !email) {
            setDefaultTrainerNote({ ok: false, text: `${trainerName} has no LMS account email, so cannot be the default trainer.` });
            return;
        }
        setDefaultTrainerBusy(true);
        setDefaultTrainerNote(null);
        try {
            const res = await fetch('/api/course/default-trainer', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ courseId: course.id, trainerEmail: clearing ? null : email, trainerId: null, applyToUpcoming: !clearing }),
            });
            const json = await res.json();
            if (!res.ok || !json.success) {
                setDefaultTrainerNote({ ok: false, text: json.error || 'Could not update the default trainer' });
                return;
            }
            const invitedCount: number = Number(json.invited) || 0;
            setDefaultTrainerName(clearing ? '' : trainerName);
            if (!clearing) {
                const reordered = [trainerName, ...selectedApprovedTrainers.filter(n => n !== trainerName)];
                setCourse(prev => ({
                    ...prev,
                    approvedTrainers: reordered,
                    numOfTrainers: reordered.length,
                    trainersList: reordered.join(' | '),
                    trainersEmailList: buildTrainersEmailList(reordered),
                }));
            }
            setDefaultTrainerNote({
                ok: true,
                text: clearing
                    ? `${trainerName} is no longer the default trainer. Invitations follow the starred trainers, then the score.`
                    : `${trainerName} is the default trainer: the first trainer invited to every class, to accept or decline.${invitedCount ? ` Invited to ${invitedCount} upcoming class${invitedCount === 1 ? '' : 'es'} that had no trainer.` : ''}`,
            });
        } catch {
            setDefaultTrainerNote({ ok: false, text: 'Request failed. Please try again.' });
        } finally {
            setDefaultTrainerBusy(false);
        }
    };

    const addApprovedTrainer = (trainerName: string) => {
        const normalizedTrainerName = normalizeApprovedTrainerName(trainerName);
        if (!normalizedTrainerName || selectedApprovedTrainers.includes(normalizedTrainerName)) return;
        const updated = [...selectedApprovedTrainers, normalizedTrainerName];
        setCourse(prev => ({
            ...prev,
            approvedTrainers: updated,
            numOfTrainers: updated.length,
            trainersList: updated.join(' | '),
            trainersEmailList: buildTrainersEmailList(updated),
        }));
        setTrainerSearch('');
    };

    const removeApprovedTrainer = (trainerName: string) => {
        const normalizedTrainerName = normalizeApprovedTrainerName(trainerName);
        const updated = selectedApprovedTrainers.filter(name => name !== normalizedTrainerName);
        setCourse(prev => ({
            ...prev,
            approvedTrainers: updated,
            favoriteTrainers: (prev.favoriteTrainers || []).filter(name => normalizeApprovedTrainerName(name) !== normalizedTrainerName),
            numOfTrainers: updated.length,
            trainersList: updated.join(' | '),
            trainersEmailList: buildTrainersEmailList(updated),
        }));
    };

    // Clean up invalid blob URLs from database when editing existing courses
    useEffect(() => {
        if (!isNewCourse && course.imageUrl && course.imageUrl.startsWith('blob:')) {
            console.log('🔧 Detected invalid blob URL in database, falling back to the standard banner');
            setCourse(prev => ({
                ...prev,
                imageUrl: ''
            }));
        }
    }, [isNewCourse, course.id]); // Don't include course.imageUrl in dependencies to avoid infinite loop

    // Clean up file deletion tracking when editing different courses
    useEffect(() => {
        setFilesToDelete([]);
        setDeletedAssessments([]);
        // Clear file mappings when switching courses
        setFiles(prev => ({
            ...prev,
            assessmentFiles: [],
            assessmentFilesById: {}
        }));
        // Clean up any existing preview URL
        if (previewImageUrl) {
            URL.revokeObjectURL(previewImageUrl);
            setPreviewImageUrl(null);
        }
    }, [editingCourse?.id]);

    // Cleanup preview URL on component unmount
    useEffect(() => {
        return () => {
            if (previewImageUrl) {
                URL.revokeObjectURL(previewImageUrl);
            }
        };
    }, [previewImageUrl]);

    // --- Topic Drag Handlers ---
    const handleTopicDragStart = (e: React.DragEvent, topicId: string) => {
        setDraggedTopicId(topicId);
        e.dataTransfer.effectAllowed = 'move';
        // Firefox (and some Chromium builds) silently refuse to start a drag
        // if setData is never called. We use a custom MIME type that is
        // unambiguous, so the topic/subtopic/resource-link handlers can tell
        // what kind of payload is being dragged and bail out if it isn't theirs.
        try {
            e.dataTransfer.setData('application/x-lms-topic', topicId);
            // text/plain is a fallback for browsers that ignore custom types
            e.dataTransfer.setData('text/plain', topicId);
        } catch {
            // Some browsers throw on setData during synthetic events — ignore
        }
    };
    const handleTopicDragOver = (e: React.DragEvent, topicId: string) => {
        // Only intercept if an actual topic drag is in progress — otherwise
        // let the event bubble so subtopic/resource-link handlers can run.
        if (!draggedTopicId) return;
        e.preventDefault();
        if (topicId !== draggedTopicId) {
            setDropTargetTopicId(topicId);
        }
    };
    const handleTopicDragLeave = () => {
        setDropTargetTopicId(null);
    };
    const handleTopicDrop = (e: React.DragEvent, dropTargetTopicId: string) => {
        if (!draggedTopicId) return;
        e.preventDefault();
        e.stopPropagation();
        if (draggedTopicId === dropTargetTopicId) return;

        const fromIndex = course.topics.findIndex(t => t.id === draggedTopicId);
        const toIndex = course.topics.findIndex(t => t.id === dropTargetTopicId);

        if (fromIndex !== -1 && toIndex !== -1) {
            const newTopics = [...course.topics];
            const [removed] = newTopics.splice(fromIndex, 1);
            newTopics.splice(toIndex, 0, removed);
            setCourse(prev => ({ ...prev, topics: newTopics }));
        }
        // Clear state so the drop indicator disappears immediately
        setDraggedTopicId(null);
        setDropTargetTopicId(null);
    };
    const handleTopicDragEnd = () => {
        setDraggedTopicId(null);
        setDropTargetTopicId(null);
    };

    // --- Subtopic Drag Handlers ---
    const handleSubtopicDragStart = (e: React.DragEvent, topicId: string, subtopicId: string) => {
        e.stopPropagation();
        setDraggedSubtopic({ topicId, subtopicId });
        e.dataTransfer.effectAllowed = 'move';
        try {
            e.dataTransfer.setData('application/x-lms-subtopic', subtopicId);
            e.dataTransfer.setData('text/plain', subtopicId);
        } catch { /* ignore */ }
    };
    const handleSubtopicDragOver = (e: React.DragEvent, topicId: string, subtopicId: string) => {
        // If a topic-level drag is in progress, don't consume this event —
        // let it bubble up to the parent topic wrapper so the topic reorder
        // can still register drops that land in a subtopic row.
        if (draggedTopicId) return;
        e.stopPropagation();
        e.preventDefault();
        // Accept cross-unit targets: only bail out when we'd be dropping
        // onto the SAME subtopic the user is dragging (no-op). Any other
        // subtopic — same learning unit or a different one — is a valid drop.
        if (draggedSubtopic && draggedSubtopic.subtopicId !== subtopicId) {
            setDropTargetSubtopic({ topicId, subtopicId });
        }
    };
    const handleSubtopicDragLeave = (e: React.DragEvent) => {
        if (draggedTopicId) return;
        e.stopPropagation();
        e.currentTarget.classList.remove('ring-1', 'ring-blue-400');
        setDropTargetSubtopic(null);
    };
    const handleSubtopicDrop = (e: React.DragEvent, dropTargetTopicId: string, dropTargetSubtopicId: string) => {
        // If a topic drag is happening, let the event bubble to the topic
        // wrapper so the topic reorder can complete. Only consume the event
        // when we're actually handling a subtopic drop.
        if (draggedTopicId || !draggedSubtopic) return;
        e.stopPropagation();
        e.preventDefault();
        if (draggedSubtopic.subtopicId === dropTargetSubtopicId) return;

        setCourse(prev => {
            const newTopics = prev.topics.map(t => ({ ...t, subtopics: [...t.subtopics] }));
            const srcTopicIdx = newTopics.findIndex(t => t.id === draggedSubtopic.topicId);
            const dstTopicIdx = newTopics.findIndex(t => t.id === dropTargetTopicId);
            if (srcTopicIdx === -1 || dstTopicIdx === -1) return prev;

            const srcSubtopics = newTopics[srcTopicIdx].subtopics;
            const fromIndex = srcSubtopics.findIndex(st => st.id === draggedSubtopic.subtopicId);
            if (fromIndex === -1) return prev;

            // Also migrate any resource_links that belong to the moved subtopic.
            // (They're keyed by topicId, which in this codebase actually refers
            // to subtopic id — a historical naming quirk — so no change needed.)
            const [removed] = srcSubtopics.splice(fromIndex, 1);

            // Insert at the target subtopic's index inside the destination topic
            const dstSubtopics = newTopics[dstTopicIdx].subtopics;
            const toIndex = dstSubtopics.findIndex(st => st.id === dropTargetSubtopicId);
            if (toIndex === -1) {
                // Shouldn't happen, but be safe: append
                dstSubtopics.push(removed);
            } else {
                dstSubtopics.splice(toIndex, 0, removed);
            }

            return { ...prev, topics: newTopics };
        });
    };

    // Drop the dragged subtopic at the END of a target topic's subtopics list.
    // Used by the "Add Sub Topic" row which acts as a fallback drop target for
    // learning units that have no subtopics (or when the user just wants to
    // append rather than insert at a specific position).
    const handleSubtopicDropAtEnd = (e: React.DragEvent, targetTopicId: string) => {
        if (draggedTopicId || !draggedSubtopic) return;
        e.stopPropagation();
        e.preventDefault();
        if (draggedSubtopic.topicId === targetTopicId) {
            // Check whether the subtopic is already last in its own topic
            const sourceTopic = course.topics.find(t => t.id === targetTopicId);
            if (sourceTopic && sourceTopic.subtopics[sourceTopic.subtopics.length - 1]?.id === draggedSubtopic.subtopicId) {
                return; // already at the end — no-op
            }
        }
        setCourse(prev => {
            const newTopics = prev.topics.map(t => ({ ...t, subtopics: [...t.subtopics] }));
            const srcTopicIdx = newTopics.findIndex(t => t.id === draggedSubtopic.topicId);
            const dstTopicIdx = newTopics.findIndex(t => t.id === targetTopicId);
            if (srcTopicIdx === -1 || dstTopicIdx === -1) return prev;

            const srcSubtopics = newTopics[srcTopicIdx].subtopics;
            const fromIndex = srcSubtopics.findIndex(st => st.id === draggedSubtopic.subtopicId);
            if (fromIndex === -1) return prev;

            const [removed] = srcSubtopics.splice(fromIndex, 1);
            newTopics[dstTopicIdx].subtopics.push(removed);
            return { ...prev, topics: newTopics };
        });
        setDropTargetSubtopic(null);
    };
    const handleSubtopicDragEnd = (e: React.DragEvent) => {
        e.stopPropagation();
        setDraggedSubtopic(null);
        setDropTargetSubtopic(null);
    };

    const handleCourseChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
        const { name, value, type } = e.target;
        const inputMode = (e.target as HTMLInputElement).inputMode;

        if (type === 'number' || inputMode === 'decimal') {
            // Allow empty, digits, and one decimal point — preserve raw string for typing
            if (value === '' || /^\d*\.?\d*$/.test(value)) {
                setCourse(prev => ({ ...prev, [name]: value }));
            }
        } else {
            // Use the latest state so another field update (for example an
            // image-generation response) cannot restore the previous title.
            setCourse(prev => ({ ...prev, [name]: value }));
        }
    };

    // CASL courses have no TSC Title / TSC Code; their skill area lives in CASL
    // Skills. Switching type carries the value across so nothing typed is lost.
    const handleCourseTypeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
        const courseType = e.target.value as Course['courseType'];
        setCourse(prev => {
            const isNa = (v?: string) => !v || v.trim().toUpperCase() === CASL_NO_TSC;
            if (courseType === 'CASL') {
                return {
                    ...prev,
                    courseType,
                    caslSkills: prev.caslSkills?.trim() ? prev.caslSkills : (isNa(prev.tscTitle) ? '' : prev.tscTitle),
                    tscTitle: CASL_NO_TSC,
                    tscCode: CASL_NO_TSC,
                };
            }
            if (prev.courseType === 'CASL') {
                return {
                    ...prev,
                    courseType,
                    tscTitle: isNa(prev.tscTitle) ? (prev.caslSkills || '') : prev.tscTitle,
                    tscCode: isNa(prev.tscCode) ? '' : prev.tscCode,
                };
            }
            return { ...prev, courseType };
        });
    };

    const handleFundingDateChange = (
        field: 'fundingValidityStart' | 'fundingValidity',
        displayValue: string
    ) => {
        if (field === 'fundingValidityStart') {
            setFundingValidityStartInput(displayValue);
        } else {
            setFundingValidityEndInput(displayValue);
        }

        // Keep the canonical course state in ISO format whenever the typed
        // value is complete. Incomplete input stays visible but cannot save.
        const isoValue = displayDateToIso(displayValue);
        if (isoValue !== null) {
            setCourse(prev => ({
                ...prev,
                [field]: isoValue || (field === 'fundingValidityStart' ? null : ''),
            }));
        }
    };

    const handleModeOfLearningChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const { value } = e.target;

        setCourse(prev => ({
            ...prev,
            modeOfLearning: [value] // Single selection, stored as array for backward compatibility
        }));
    };

    const handleRegenerateImage = async () => {
        if (!course.title?.trim()) {
            alert('Please enter a Course Title before generating an image.');
            return;
        }
        setIsGeneratingImage(true);
        try {
            const response = await fetch('/api/admin/course-images/regenerate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ courseId: course.id, title: course.title }),
            });
            const data = await response.json();
            if (!response.ok) {
                throw new Error(data.error || 'Failed to generate image');
            }
            setCourse(prev => ({ ...prev, imageUrl: data.url }));
        } catch (err) {
            alert(`Failed to generate a new image: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            setIsGeneratingImage(false);
        }
    };

    // File type validation functions
    const validateFileType = (file: File, allowedTypes: string[], fieldName: string): boolean => {
        const fileExtension = file.name.toLowerCase().split('.').pop();
        const isValidType = allowedTypes.some(type =>
            type.startsWith('.') ? type.slice(1) === fileExtension : fileExtension === type
        );

        if (!isValidType) {
            alert(`Invalid file type for ${fieldName}. Please upload a file with one of these extensions: ${allowedTypes.join(', ')}`);
            return false;
        }
        return true;
    };

    const validateImageFile = (file: File): boolean => {
        return validateFileType(file, ['.jpg', '.jpeg', '.png', '.gif', '.webp'], 'Course Image');
    };

    const validateDocumentFile = (file: File, fieldName: string): boolean => {
        return validateFileType(file, ['.pdf', '.doc', '.docx', '.ppt', '.pptx'], fieldName);
    };

    const validateTrainerSlidesFile = (file: File): boolean => {
        return validateFileType(file, ['.ppt', '.pptx', '.pdf', '.doc', '.docx'], 'Trainer Slides');
    };

    const validateAssessmentFile = (file: File): boolean => {
        return validateFileType(file, ['.pdf', '.doc', '.docx'], 'Assessment File');
    };

    const handleSaveCourse = async (continueEditing = false) => {
        setDateValidationAttempted(true);
        const fundingValidityStartIso = displayDateToIso(fundingValidityStartInput);
        const fundingValidityEndIso = displayDateToIso(fundingValidityEndInput);

        if (fundingValidityStartIso === null) {
            document.getElementById('fundingValidityStart')?.focus();
            alert('Funding Validity Start Date must be a valid date in dd/mm/yyyy format.');
            return;
        }
        if (fundingValidityEndIso === null) {
            document.getElementById('fundingValidity')?.focus();
            alert('Funding Validity End Date must be a valid date in dd/mm/yyyy format.');
            return;
        }

        // Validation for required fields
        const requiredFields: Array<{ field: unknown; name: string }> = [
            { field: course.title, name: 'Course Title' },
            { field: course.courseCode, name: 'Course Code' },
            { field: course.courseType, name: 'Course Type' }
        ];

        // Historical course rows can predate the duration columns. Do not stop
        // a title/link correction merely because those unrelated values were
        // already blank; new courses and previously-populated fields retain the
        // normal required validation.
        if (isNewCourse || editingCourse.trainingHours !== null && editingCourse.trainingHours !== undefined) {
            requiredFields.push({ field: course.trainingHours, name: 'Training Hours' });
        }
        if (isNewCourse || editingCourse.assessmentHours !== null && editingCourse.assessmentHours !== undefined) {
            requiredFields.push({ field: course.assessmentHours, name: 'Assessment Hours' });
        }

        // TSC Title and TSC Code are required for WSQ and IBF courses. CASL courses
        // have no TSC; they carry CASL Skills instead.
        const isTscRequired = course.courseType === 'WSQ' || course.courseType === 'IBF';
        if (course.courseType === 'CASL' && (isNewCourse || editingCourse.caslSkills)) {
            requiredFields.push({ field: course.caslSkills || '', name: 'CASL Skills' });
        }
        if (isTscRequired) {
            if (isNewCourse || editingCourse.tscTitle) {
                requiredFields.push({ field: course.tscTitle || '', name: 'TSC Title' });
            }
            if (isNewCourse || editingCourse.tscCode) {
                requiredFields.push({ field: course.tscCode || '', name: 'TSC Code' });
            }
        }

        const missingFields = requiredFields.filter(({ field }) => !field || field === '').map(({ name }) => name);

        // Mode of Learning — default to Physical if somehow unset
        const selectedMode = course.modeOfLearning?.[0] || ModeOfLearning.Physical;

        // Validate training hours > 0; assessment hours can be 0
        const hasTrainingHours = String(course.trainingHours ?? '').trim() !== '';
        if (hasTrainingHours && Number(course.trainingHours) <= 0) {
            alert('Training Hours must be greater than 0');
            return;
        }

        const hasAssessmentHours = String(course.assessmentHours ?? '').trim() !== '';
        if (hasAssessmentHours && Number(course.assessmentHours) < 0) {
            alert('Assessment Hours cannot be negative');
            return;
        }

        if (missingFields.length > 0) {
            alert(`Please fill in all required fields:\n${missingFields.join('\n')}`);
            return;
        }

        // Validate that all assessments have files uploaded
        const assessmentsWithoutFiles = (course.assessments || []).filter(assessment => {
            // Check if assessment has a file URL or if there's a file in the upload queue for this assessment
            const hasExistingFile = assessment.fileUrl && assessment.fileUrl !== '';
            const hasUploadedFile = files.assessmentFilesById?.[assessment.id];
            return !hasExistingFile && !hasUploadedFile;
        });

        if (assessmentsWithoutFiles.length > 0) {
            const assessmentTitles = assessmentsWithoutFiles.map(a => a.title || 'Untitled Assessment').join('\n');
            alert(`Please upload files for the following assessments before saving:\n${assessmentTitles}`);
            return;
        }

        // Validate trainer slides URL if it looks like a user-entered URL (skip uploaded file paths)
        if (course.trainerSlidesUrl && course.trainerSlidesUrl.trim() !== '' && !course.trainerSlidesUrl.startsWith('/uploads/')) {
            try {
                new URL(course.trainerSlidesUrl);
            } catch {
                alert('Please provide a valid URL for Trainer Slides (e.g., https://docs.google.com/presentation/...)');
                return;
            }
        }

        setIsSaving(true);
        try {
            // Prepare course data with learning units and assessments
            const courseData = {
                title: course.title,
                // Only include imageUrl if no new image is being uploaded (let backend set the path for new uploads)
                imageUrl: files.courseImage ? undefined : course.imageUrl,
                courseCode: course.courseCode,
                newCourseCode: course.newCourseCode ?? '',
                tscTitle: course.courseType === 'CASL' ? CASL_NO_TSC : course.tscTitle,
                tscCode: course.courseType === 'CASL' ? CASL_NO_TSC : course.tscCode,
                caslSkills: course.courseType === 'CASL' ? (course.caslSkills || '') : undefined,
                trainingHours: course.trainingHours,
                assessmentHours: course.assessmentHours,
                modeOfLearning: selectedMode, // Use the validated mode
                courseType: course.courseType,
                learningOutcomes: course.learningOutcomes,
                courseFee: baseCourseFee,
                taxPercent: companyGstRate / 100,
                scheduleId: course.scheduleId,
                courseFeesExcludeGst: baseCourseFee,
                courseFeesIncludeGst: computedCourseFeeIncludeGst,
                afterNormalFunding: computedAfterNormalFunding,
                afterMcesFunding: computedAfterMcesFunding,
                isUtapEligible: course.isUtapEligible || false,
                renewedStatus: course.renewedStatus,
                // Include trainer slides URL if it's a link (not upload)
                trainerSlidesUrl: course.trainerSlidesUrl,
                activitiesUrl: course.activitiesUrl || null,
                // '' clears a removed link; null (never set) leaves the column alone.
                labSimulatorUrl: course.labSimulatorUrl ?? null,
                practiceExamUrl: course.practiceExamUrl ?? null,
                lessonPlanUrl: course.lessonPlanUrl || null,
                learnerGuideUrl: course.learnerGuideUrl || null,
                facilitatorGuideUrl: course.facilitatorGuideUrl || null,
                assessmentPlanUrl: course.assessmentPlanUrl || null,
                slidesUrl: course.slidesUrl || null,
                courseLink: course.courseLink || null,
                brochureLink: course.brochureLink || null,
                skillsfutureLink: course.skillsfutureLink || null,
                // Developer-only. '' clears a removed link; null (never loaded) keeps it.
                githubUrl: role === UserRole.Developer ? (course.githubUrl ?? null) : null,
                fundingValidity: fundingValidityEndIso || null,
                fundingValidityStart: fundingValidityStartIso || null,
                assessmentRecordLink: course.assessmentRecordLink || null,
                assessmentSummaryRecordUrl: course.assessmentSummaryRecordUrl || '',
                numOfTrainers: selectedApprovedTrainers.length,
                trainersList: selectedApprovedTrainers.join(' | '),
                // Starred (favourite / preferred) trainers lead the approved list (user rule, 2026-12-17).
                favoriteTrainers: selectedApprovedTrainers.filter(n => starredKeys.has(trainerKey(n))).join(' | '),
                // Sync assessmentMethods links to legacy columns so view mode always shows latest.
                // A disabled method clears its legacy column, otherwise the stale link keeps showing.
                writtenAssessmentLink: course.assessmentMethods?.writtenAssessment?.enabled
                    ? (course.assessmentMethods.writtenAssessment.link
                        || (writtenAssessmentInputType === 'link' ? (course.writtenAssessmentLink || null) : null))
                    : null,
                practicalPerformanceAssessmentLink: course.assessmentMethods?.practicalExam?.enabled
                    ? (course.assessmentMethods.practicalExam.link
                        || (practicalPerformanceInputType === 'link' ? (course.practicalPerformanceAssessmentLink || null) : null))
                    : null,
                assessmentMethods: course.assessmentMethods || null,
                // Drop rows that have no payload at all. Activity-type rows
                // can use instructions instead of a URL; Quiz-type rows can
                // use in-app questions instead of a URL. Other resource
                // types still require a URL.
                resourceLinks: resourceLinks.filter(rl => {
                    const hasUrl = rl.url.trim() !== '';
                    const hasInstructions =
                        rl.type === 'activity' &&
                        typeof rl.instructions === 'string' &&
                        rl.instructions.trim() !== '';
                    const hasQuizQuestions =
                        rl.type === 'quiz' &&
                        Array.isArray(rl.questions) &&
                        rl.questions.length > 0;
                    return hasUrl || hasInstructions || hasQuizQuestions;
                }),
                // Convert topics to learning units with position
                learningUnits: course.topics.map((topic, index) => ({
                    id: topic.id,
                    title: topic.title,
                    position: index + 1,
                    subtopics: topic.subtopics.map((subtopic, subIndex) => ({
                        id: subtopic.id,
                        title: subtopic.title,
                        position: subIndex + 1
                    }))
                })),
                // Include assessments data with actions for update mode
                assessments: [
                    // Include existing assessments (create or update)
                    ...(course.assessments || []).map(assessment => ({
                        id: assessment.id,
                        title: assessment.title,
                        category: assessment.category,
                        status: assessment.status || 'Published',
                        fileUrl: assessment.fileUrl,
                        // Determine action based on whether it's new course or existing
                        action: isNewCourse ? 'create' : (assessment.id?.startsWith('asm_') ? 'create' : 'update')
                    })),
                    // Include deleted assessments for update mode
                    ...(!isNewCourse ? deletedAssessments.map(id => ({
                        id,
                        title: '',
                        category: '',
                        status: 'Published',
                        action: 'delete'
                    })) : [])
                ]
            };

            // Create FormData for multipart upload
            const formData = new FormData();
            formData.append('courseData', JSON.stringify(courseData));

            // Collect old file URLs for deletion
            const oldFileUrls: { [key: string]: string } = {};

            // Check if course image changed from uploaded file to AI-generated or new upload
            if (!isNewCourse && editingCourse?.imageUrl && editingCourse.imageUrl.includes('uploads/')) {
                // If user uploaded a new image file, mark old file for deletion
                if (files.courseImage) {
                    oldFileUrls.courseImage = editingCourse.imageUrl;
                    console.log('🗑️ Marking old course image for deletion (new file uploaded):', editingCourse.imageUrl);
                }
                // If user changed to AI-generated image (no new file upload and current imageUrl is different)
                else if (!files.courseImage && course.imageUrl && course.imageUrl !== editingCourse.imageUrl &&
                    (course.imageUrl.includes('picsum.photos') || course.imageUrl.includes('pravatar') || course.imageUrl.startsWith('https://'))) {
                    oldFileUrls.courseImage = editingCourse.imageUrl;
                    console.log('🗑️ Marking old course image for deletion (changed to AI-generated):', editingCourse.imageUrl);
                }
            }

            // Append file uploads and track old files for deletion
            if (files.courseImage) {
                formData.append('courseImage', files.courseImage);
                // Note: Old course image file deletion is already handled above
            }
            if (files.lessonPlan) {
                formData.append('lessonPlan', files.lessonPlan);
                if (editingCourse?.lessonPlanUrl && editingCourse.lessonPlanUrl.includes('uploads/')) {
                    oldFileUrls.lessonPlan = editingCourse.lessonPlanUrl;
                }
            }
            if (files.learnerGuide) {
                formData.append('learnerGuide', files.learnerGuide);
                if (editingCourse?.learnerGuideUrl && editingCourse.learnerGuideUrl.includes('uploads/')) {
                    oldFileUrls.learnerGuide = editingCourse.learnerGuideUrl;
                }
            }
            if (files.facilitatorGuide) {
                formData.append('facilitatorGuide', files.facilitatorGuide);
                if (editingCourse?.facilitatorGuideUrl && editingCourse.facilitatorGuideUrl.includes('uploads/')) {
                    oldFileUrls.facilitatorGuide = editingCourse.facilitatorGuideUrl;
                }
            }
            if (files.assessmentPlan) {
                formData.append('assessmentPlan', files.assessmentPlan);
                if (editingCourse?.assessmentPlanUrl && editingCourse.assessmentPlanUrl.includes('uploads/')) {
                    oldFileUrls.assessmentPlan = editingCourse.assessmentPlanUrl;
                }
            }
            if (files.learnerSlides) {
                formData.append('learnerSlides', files.learnerSlides);
                if (editingCourse?.slidesUrl && editingCourse.slidesUrl.includes('uploads/')) {
                    oldFileUrls.learnerSlides = editingCourse.slidesUrl;
                }
            }
            if (editingCourse?.trainerSlidesUrl && editingCourse.trainerSlidesUrl.includes('uploads/')) {
                // Clean up any old uploaded trainer slides file since we now use links only
                oldFileUrls.trainerSlides = editingCourse.trainerSlidesUrl;
            }
            if (files.writtenAssessment && writtenAssessmentInputType === 'upload') {
                formData.append('writtenAssessment', files.writtenAssessment);
                if (editingCourse?.writtenAssessmentLink && editingCourse.writtenAssessmentLink.includes('uploads/')) {
                    oldFileUrls.writtenAssessment = editingCourse.writtenAssessmentLink;
                }
            } else if (writtenAssessmentInputType === 'link' && editingCourse?.writtenAssessmentLink && editingCourse.writtenAssessmentLink.includes('uploads/')) {
                oldFileUrls.writtenAssessment = editingCourse.writtenAssessmentLink;
            }
            if (files.practicalPerformanceAssessment && practicalPerformanceInputType === 'upload') {
                formData.append('practicalPerformanceAssessment', files.practicalPerformanceAssessment);
                if (editingCourse?.practicalPerformanceAssessmentLink && editingCourse.practicalPerformanceAssessmentLink.includes('uploads/')) {
                    oldFileUrls.practicalPerformanceAssessment = editingCourse.practicalPerformanceAssessmentLink;
                }
            } else if (practicalPerformanceInputType === 'link' && editingCourse?.practicalPerformanceAssessmentLink && editingCourse.practicalPerformanceAssessmentLink.includes('uploads/')) {
                oldFileUrls.practicalPerformanceAssessment = editingCourse.practicalPerformanceAssessmentLink;
            }

            // Include old file URLs for deletion
            if (Object.keys(oldFileUrls).length > 0) {
                formData.append('oldFileUrls', JSON.stringify(oldFileUrls));
                console.log('🗑️ Old files marked for deletion:', oldFileUrls);
            }

            // Include assessment files marked for deletion
            if (filesToDelete.length > 0) {
                formData.append('assessmentFilesToDelete', JSON.stringify(filesToDelete));
                console.log('🗑️ Assessment files marked for deletion:', filesToDelete);
            }

            // Append assessment files (keyed by assessmentId so backend can match)
            if (files.assessmentFilesById && Object.keys(files.assessmentFilesById).length > 0) {
                console.log('📁 Uploading assessment files with ID mapping:', Object.keys(files.assessmentFilesById));
                Object.entries(files.assessmentFilesById).forEach(([assessmentId, file]) => {
                    formData.append(`assessmentFile_${assessmentId}`, file);
                    console.log(`  - assessmentFile_${assessmentId}: ${file.name}`);
                });
            } else {
                // Fallback (legacy) – keep for backward compatibility
                console.log('📁 Using legacy assessment file upload (no ID mapping)');
                files.assessmentFiles.forEach(file => {
                    formData.append('assessmentFiles', file);
                });
            }

            console.log('📤 Saving course data:', courseData);
            console.log('🖼️ Image URL being saved:', courseData.imageUrl);
            console.log('🎥 Trainer slides info:', {
                inputType: 'link',
                hasFile: !!files.trainerSlides,
                trainerSlidesUrl: courseData.trainerSlidesUrl,
                courseTrainerSlidesUrl: course.trainerSlidesUrl
            });
            console.log('📁 Uploading files:', {
                courseImage: files.courseImage?.name,
                lessonPlan: files.lessonPlan?.name,
                learnerGuide: files.learnerGuide?.name,
                facilitatorGuide: files.facilitatorGuide?.name,
                assessmentPlan: files.assessmentPlan?.name,
                learnerSlides: files.learnerSlides?.name,
                trainerSlides: files.trainerSlides?.name,
                assessmentFiles: files.assessmentFiles.map(f => f.name),
                assessmentFilesById: files.assessmentFilesById ?
                    Object.entries(files.assessmentFilesById).map(([id, file]) => `${id}: ${file.name}`) : []
            });

            // Determine API endpoint and method based on whether it's a new course
            const apiUrl = isNewCourse
                ? getApiUrl('/api/courses/create-course')
                : getApiUrl(`/api/courses/update-course?courseId=${course.id}`);
            const method = isNewCourse ? 'POST' : 'PUT';

            console.log(`🎯 ${method} request to: ${apiUrl}`);

            // Send to API - call server directly on port 3001
            const response = await fetch(apiUrl, {
                method,
                body: formData
            });

            const result = await response.json();

            if (response.ok && result.success) {
                const savedCourseId = result.data?.courseId || course.id;
                if (!savedCourseId) {
                    throw new Error('Course saved but no course ID was returned for verification.');
                }

                // Read back the committed row instead of trusting transport
                // success. This keeps the editor and context aligned with the
                // database and catches a title that was not actually persisted.
                const readbackResponse = await fetch(
                    `/api/courses/edit-data?courseId=${encodeURIComponent(savedCourseId)}&_t=${Date.now()}`,
                    { cache: 'no-store' }
                );
                const readbackResult = await readbackResponse.json();
                if (!readbackResponse.ok || !readbackResult.success || !readbackResult.data) {
                    throw new Error('Course was saved, but the saved record could not be verified. Please reload the course.');
                }

                const savedCourse = readbackResult.data as Course;
                if (savedCourse.title?.trim() !== courseData.title.trim()) {
                    throw new Error(`Course title was not saved. The database still contains "${savedCourse.title || ''}".`);
                }

                // Clear the files marked for deletion since they were successfully processed
                setFilesToDelete([]);
                setDeletedAssessments([]);

                if (continueEditing) {
                    // Stay on the edit page with the verified committed data.
                    setCourse(savedCourse);
                    setEditingCourse(savedCourse);
                    setResourceLinks((savedCourse as any).resourceLinks || []);
                    setCourseEditMode('edit');
                    // Reset file inputs since files were already uploaded
                    setFiles({
                        assessmentFiles: [],
                        assessmentFilesById: {}
                    });
                    alert(`Course "${courseData.title}" saved successfully!`);
                } else {
                    // Navigate away from editor
                    setEditingCourse(null);
                    setCourseEditMode(null);
                    alert(`Course "${courseData.title}" ${isNewCourse ? 'created' : 'updated'} successfully!`);
                }
                console.log('✅ Course saved:', result.data);
            } else {
                const errorDetail = result.error?.message || result.message || `Failed to ${isNewCourse ? 'create' : 'update'} course`;
                console.error('❌ Server error details:', result.error);
                throw new Error(errorDetail);
            }
        } catch (error) {
            console.error(`❌ Failed to ${isNewCourse ? 'create' : 'update'} course:`, error);
            alert(`Failed to ${isNewCourse ? 'create' : 'update'} course: ${error instanceof Error ? error.message : 'Unknown error'}`);
        } finally {
            setIsSaving(false);
        }
    };

    const addTopic = () => {
        const newTopic: Topic = { id: `t_${Date.now()}`, title: '', subtopics: [] };
        setCourse({ ...course, topics: [...course.topics, newTopic] });
    };

    const updateTopicTitle = (topicId: string, newTitle: string) => {
        setCourse(prev => ({ ...prev, topics: prev.topics.map(t => t.id === topicId ? { ...t, title: newTitle } : t) }));
    };

    const deleteTopic = (topicId: string) => {
        setCourse(prev => ({ ...prev, topics: prev.topics.filter(t => t.id !== topicId) }));
    };

    const addSubtopic = (topicId: string) => {
        const newSubtopic: Subtopic = { id: `st_${Date.now()}`, title: '', content: '' };
        setCourse(prev => ({
            ...prev,
            topics: prev.topics.map(t => t.id === topicId ? { ...t, subtopics: [...t.subtopics, newSubtopic] } : t)
        }));
    };

    const updateSubtopic = (topicId: string, subtopicId: string, newTitle: string) => {
        setCourse(prev => ({
            ...prev,
            topics: prev.topics.map(t => t.id === topicId ? { ...t, subtopics: t.subtopics.map(st => st.id === subtopicId ? { ...st, title: newTitle } : st) } : t)
        }));
    };

    const deleteSubtopic = (topicId: string, subtopicId: string) => {
        setCourse(prev => ({
            ...prev,
            topics: prev.topics.map(t => t.id === topicId ? { ...t, subtopics: t.subtopics.filter(st => st.id !== subtopicId) } : t)
        }));
    };

    const addResourceLink = (topicId: string, type: 'file' | 'document' | 'youtube' | 'activity' | 'quiz') => {
        const id = `rl_${Date.now()}`;
        setResourceLinks(prev => [...prev, { id, topicId, type, title: '', url: '' }]);
        return id;
    };

    const updateResourceLink = (id: string, field: 'title' | 'url' | 'instructions', value: string) => {
        setResourceLinks(prev => prev.map(rl => rl.id === id ? { ...rl, [field]: value } : rl));
    };

    const updateResourceLinkQuiz = (id: string, title: string, questions: QuizQuestion[]) => {
        setResourceLinks(prev => prev.map(rl =>
            rl.id === id ? { ...rl, title, questions } : rl
        ));
    };

    const deleteResourceLink = (id: string) => {
        setResourceLinks(prev => prev.filter(rl => rl.id !== id));
    };

    const moveResourceLink = (draggedId: string, targetParentId: string) => {
        setResourceLinks(prev => {
            const draggedIndex = prev.findIndex(rl => rl.id === draggedId);
            if (draggedIndex === -1) return prev;

            const draggedLink = prev[draggedIndex];
            if (draggedLink.topicId === targetParentId) return prev;

            const nextLinks = [...prev];
            nextLinks[draggedIndex] = { ...draggedLink, topicId: targetParentId };
            return nextLinks;
        });
    };

    const reorderResourceLink = (draggedId: string, targetId: string, parentId: string) => {
        setResourceLinks(prev => {
            const newLinks = [...prev];
            const draggedIndex = newLinks.findIndex(rl => rl.id === draggedId);
            const targetIndex = newLinks.findIndex(rl => rl.id === targetId);
            if (draggedIndex === -1 || targetIndex === -1) return prev;
            // Move dragged item to parent if different
            newLinks[draggedIndex] = { ...newLinks[draggedIndex], topicId: parentId };
            const [dragged] = newLinks.splice(draggedIndex, 1);
            const newTargetIndex = newLinks.findIndex(rl => rl.id === targetId);
            newLinks.splice(newTargetIndex, 0, dragged);
            return newLinks;
        });
    };

    const handleUpdateAssessment = (id: string, field: 'title' | 'category' | 'fileUrl', value: string) => {
        setCourse(prev => ({ ...prev, assessments: prev.assessments?.map(a => a.id === id ? { ...a, [field]: value } : a) }));
    }

    const handleAssessmentFileChange = (e: React.ChangeEvent<HTMLInputElement>, assessmentId: string) => {
        if (e.target.files && e.target.files[0]) {
            const file = e.target.files[0];
            // Use the new mapping approach that tracks old files for deletion
            handleAssessmentFileUpload(assessmentId, file);
        }
    };

    // File handling functions for deferred uploads
    const handleFileSelect = (fileType: keyof typeof files, file: File | null) => {
        if (file && fileType !== 'assessmentFiles') {
            // Validate file type based on the field
            let isValid = true;
            switch (fileType) {
                case 'courseImage':
                    isValid = validateImageFile(file);
                    break;
                case 'lessonPlan':
                    isValid = validateDocumentFile(file, 'Lesson Plan');
                    break;
                case 'learnerGuide':
                    isValid = validateDocumentFile(file, 'Learner Guide');
                    break;
                case 'facilitatorGuide':
                    isValid = validateDocumentFile(file, 'Facilitator Guide');
                    break;
                case 'assessmentPlan':
                    isValid = validateDocumentFile(file, 'Assessment Plan');
                    break;
                case 'learnerSlides':
                    isValid = validateDocumentFile(file, 'Learner Slides');
                    break;
                case 'trainerSlides':
                    isValid = validateTrainerSlidesFile(file);
                    break;
                case 'writtenAssessment':
                    isValid = validateDocumentFile(file, 'Written Assessment');
                    break;
                case 'practicalPerformanceAssessment':
                    isValid = validateDocumentFile(file, 'Practical Performance Assessment');
                    break;
                default:
                    break;
            }

            if (isValid) {
                setFiles(prev => ({ ...prev, [fileType]: file }));
                console.log(`📁 ${fileType} file selected:`, file.name);
            } else {
                // Clear the file input if validation fails
                const inputElement = document.getElementById(`${fileType}Upload`) as HTMLInputElement;
                if (inputElement) {
                    inputElement.value = '';
                }
            }
        }
    };

    const handleAssessmentFileAdd = (file: File) => {
        setFiles(prev => ({
            ...prev,
            assessmentFiles: [...prev.assessmentFiles, file]
        }));
        console.log('📁 Assessment file added:', file.name);
    };

    const handleAssessmentFileRemove = (index: number) => {
        setFiles(prev => ({
            ...prev,
            assessmentFiles: prev.assessmentFiles.filter((_, i) => i !== index)
        }));
    };

    // New function to handle assessment file upload with old file cleanup
    const handleAssessmentFileUpload = (assessmentId: string, file: File) => {
        // Validate assessment file type
        if (!validateAssessmentFile(file)) {
            // Clear the file input if validation fails
            const inputElement = document.getElementById(`assessment-upload-${assessmentId}`) as HTMLInputElement;
            if (inputElement) {
                inputElement.value = '';
            }
            return;
        }

        // Find the current assessment
        const currentAssessment = course.assessments?.find(a => a.id === assessmentId);

        // If the assessment already has a file that's uploaded to server, mark it for deletion
        if (currentAssessment?.fileUrl &&
            currentAssessment.fileUrl.includes('/uploads/') &&
            !currentAssessment.fileUrl.startsWith('http')) {
            setFilesToDelete(prev => [...prev, currentAssessment.fileUrl!]);
            console.log('📁 Marking old assessment file for deletion:', currentAssessment.fileUrl);
        }

        // Add the new file to the upload queue and map it by assessmentId
        handleAssessmentFileAdd(file);
        setFiles(prev => ({
            ...prev,
            assessmentFilesById: { ...(prev.assessmentFilesById || {}), [assessmentId]: file }
        }));

        // Update the assessment fileUrl for display (mock)
        const mockUrl = `/assessments/${file.name}`;
        handleUpdateAssessment(assessmentId, 'fileUrl', mockUrl);

        console.log('📁 New assessment file mapped to assessment ID:', assessmentId, 'File:', file.name);
    };


    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>, field: 'learnerGuideUrl' | 'slidesUrl' | 'lessonPlanUrl' | 'facilitatorGuideUrl' | 'assessmentPlanUrl' | 'trainerSlidesUrl') => {
        if (e.target.files && e.target.files[0]) {
            // In a real app, you would upload the file and get a URL.
            // For this mock, we'll just store the file name to simulate it.
            const mockUrl = `/mock-data/${e.target.files[0].name}`;
            setCourse(prev => ({ ...prev, [field]: mockUrl }));
        }
    };

    const inputClasses = "block w-full px-3 py-2 text-on-surface bg-surface border border-strong rounded-md shadow-sm placeholder-muted focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent";

    return (
        <div>
            {/* Header */}
            <div className="z-20 bg-background flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pb-2 mb-2 border-b border-default">
                <div className="min-w-0 flex-1 basis-64">
                    <h2 className={`font-bold dark:text-white ${!isNewCourse ? 'text-[1.625rem] leading-tight' : 'text-2xl'}`}>{isNewCourse ? 'Create Course' : course.title}</h2>
                    {!isNewCourse && course.courseCode && (
                        <p className="text-sm text-muted mt-0">{course.courseCode}</p>
                    )}
                </div>
                <div className="flex flex-wrap sm:flex-nowrap items-center justify-end gap-2 ml-auto">
                    <Button variant="ghost" onClick={() => {
                        setEditingCourse(null);
                        setCourseEditMode(null);
                    }}>Cancel</Button>
                    {!isReadOnly && !isNewCourse && (
                        <Button variant="outline" onClick={() => setCourseEditMode('view')}>
                            Exit Edit
                        </Button>
                    )}
                    {isReadOnly && (
                        <Button variant="primary" onClick={() => setCourseEditMode('edit')}>
                            Edit
                        </Button>
                    )}
                    {!isReadOnly && !isNewCourse && (
                        <Button variant="outline" onClick={() => handleSaveCourse(true)} disabled={isSaving}>
                            {isSaving ? <Spinner size="sm" /> : 'Save & Continue Editing'}
                        </Button>
                    )}
                    {!isReadOnly && (
                        <Button variant="primary" onClick={() => handleSaveCourse(false)} disabled={isSaving}>
                            {isSaving ? <Spinner size="sm" /> : (isNewCourse ? 'Create Course' : 'Save Changes')}
                        </Button>
                    )}
                </div>
            </div>

            {isReadOnly ? (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6 items-start">
                    <div className="md:col-span-1 xl:col-span-1 space-y-6 xl:sticky xl:top-6">
                        <Card className="p-6 dark:bg-gray-800 dark:border-gray-700">
                            <h3 className="text-xl font-bold mb-4 dark:text-white">Course Details</h3>
                            <div className="space-y-4">
                                <div>
                                    <label className="block text-sm font-bold text-on-surface-secondary mb-2">Course Image</label>
                                    <div className="relative aspect-video bg-surface-elevated rounded-xl overflow-hidden border border-default mb-3 shadow-sm">
                                        <img
                                            src={getCourseImageUrl(course.imageUrl, course.id, course.title)}
                                            alt={course.title}
                                            className="w-full h-full object-cover"
                                            onError={(e) => {
                                                const target = e.target as HTMLImageElement;
                                                target.src = getCourseBannerDataUrl({ title: course.title });
                                            }}
                                        />
                                    </div>
                                    <LinkField label="Image URL Link" value={course.imageUrl} />
                                </div>
                                <ReadonlyValueField label="Course Title" value={course.title} />
                                {/* Renewal issues a new code for the same course. Always show the
                                    pair — same labels as edit mode — even when unrenewed, so the
                                    view/edit fields line up one-to-one. */}
                                {(() => {
                                    const original = (course.originalCourseCode || course.courseCode || '').trim();
                                    const current = ((course.currentCourseCode || course.newCourseCode || '').trim()) || original;
                                    return (
                                        <>
                                            <ReadonlyValueField label="Course Code (Original)" value={original || current} />
                                            <ReadonlyValueField label="Course Code (Current)" value={current || original} />
                                        </>
                                    );
                                })()}
                                <ReadonlyValueField label="TSC Title" value={course.courseType === 'CASL' ? CASL_NO_TSC : course.tscTitle} />
                                <ReadonlyValueField label="TSC Code" value={course.courseType === 'CASL' ? CASL_NO_TSC : course.tscCode} />
                                {course.courseType === 'CASL' && (
                                    <ReadonlyValueField label="CASL Skills" value={course.caslSkills} />
                                )}
                                <ReadonlyValueField label="Funding Validity Start Date" value={course.fundingValidityStart} />
                                <ReadonlyValueField label="Funding Validity End Date" value={course.fundingValidity} />
                                <ReadonlyValueField label="Training Hours" value={formatDisplayValue(course.trainingHours)} />
                                <ReadonlyValueField label="Assessment Hours" value={formatDisplayValue(course.assessmentHours)} />
                                <ReadonlyValueField label="Total Duration" value={`${Number(course.trainingHours || 0) + Number(course.assessmentHours || 0)} hours`} />
                                <ReadonlyValueField label="Mode of Learning" value={course.modeOfLearning?.join(', ')} />
                                <ReadonlyValueField label="Course Type" value={course.courseType} />
                                {/* Section menu — jumps to the matching card in the right column */}
                                <div>
                                    <span className="block text-sm font-bold text-on-surface-secondary mb-1">On This Page</span>
                                    <nav className="rounded-md border border-strong divide-y divide-default">
                                        {([
                                            ...(isDeveloperView ? [] : [['view-learning-outcomes', 'Learning Outcomes']]),
                                            ['view-courseware', 'Courseware'],
                                            ['section-lesson', 'Lesson'],
                                            ['view-assessment-links', 'Assessment Links'],
                                            ['view-approved-trainers', 'Approved Trainers'],
                                        ] as Array<[string, string]>).map(([id, label]) => (
                                            <button
                                                key={id}
                                                type="button"
                                                onClick={() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                                                className="block w-full px-3 py-2 text-left text-sm text-primary hover:bg-surface-hover"
                                            >
                                                {label}
                                            </button>
                                        ))}
                                    </nav>
                                </div>
                            </div>
                        </Card>

                        {role === UserRole.Admin && (
                    <Card className="p-6 dark:bg-gray-800 dark:border-gray-700">
                        <h3 className="text-xl font-bold mb-4 dark:text-white">Pricing & Funding</h3>
                                <div className="space-y-4">
                                    <ReadonlyValueField label="Schedule ID" value={course.scheduleId} />
                                    <ReadonlyValueField label="Course Fee ($)" value={formatCurrencyDisplay(baseCourseFee)} />
                                    <ReadonlyValueField label="Tax / GST Rate (%)" value={`${companyGstRate}%`} />
                                    <ReadonlyValueField label="GST ($)" value={formatCurrencyDisplay(computedGstAmount)} />
                                    <ReadonlyValueField label="Course Fee Incl. GST ($)" value={formatCurrencyDisplay(computedCourseFeeIncludeGst)} />
                                    <ReadonlyValueField label="After Normal Funding ($)" value={formatCurrencyDisplay(computedAfterNormalFunding)} />
                                    <ReadonlyValueField label="After MCES Funding ($)" value={formatCurrencyDisplay(computedAfterMcesFunding)} />
                                    <ReadonlyValueField label="UTAP Eligible" value={course.isUtapEligible ? 'Yes' : 'No'} />
                            </div>
                        </Card>
                    )}

                </div>

                    <div className="md:col-span-1 xl:col-span-2 space-y-6">
                        {!isDeveloperView && (
                            <Card id="view-learning-outcomes" className="scroll-mt-6 p-6 dark:bg-gray-800 dark:border-gray-700">
                                <h3 className="text-xl font-bold mb-3">Learning Outcomes</h3>
                                <div className="whitespace-pre-wrap rounded-md border border-strong bg-surface px-3 py-2 text-on-surface">
                                    {course.learningOutcomes || '—'}
                                </div>
                            </Card>
                        )}

                        <Card id="view-courseware" className="scroll-mt-6 p-6 dark:bg-gray-800 dark:border-gray-700">
                            <h3 className="text-xl font-bold mb-4">Courseware</h3>
                            <div className="space-y-3">
                                <LinkCard label="Lesson Plan" value={course.lessonPlanUrl} />
                                <LinkCard label="Learner Guide" value={course.learnerGuideUrl} />
                                <LinkCard label="Facilitator Guide" value={course.facilitatorGuideUrl} />
                                <LinkCard label="Assessment Plan" value={course.assessmentPlanUrl} />
                                <LinkCard label="Learner Slides" value={course.slidesUrl} />
                                <LinkCard label="Trainer Slides" value={course.trainerSlidesUrl} />
                                <LinkCard label="Activities/Lab" value={course.activitiesUrl} />
                                <LinkCard label="Lab Simulator" value={course.labSimulatorUrl} />
                                <LinkCard label="Practice Exam" value={course.practiceExamUrl} />
                                <LinkCard label="Courseware Link" value={course.courseLink} />
                                <LinkCard label="Brochure Link" value={course.brochureLink} />
                                <LinkCard label="SkillsFuture Link" value={course.skillsfutureLink} />
                                {role === UserRole.Developer && <LinkCard label="GitHub Link" value={course.githubUrl || undefined} />}
                                <LinkCard label="Assessment Record Link" value={course.assessmentRecordLink} />
                                <LinkCard label="Assessment Summary Record" value={course.assessmentSummaryRecordUrl} />
                                {![course.lessonPlanUrl, course.learnerGuideUrl, course.facilitatorGuideUrl, course.assessmentPlanUrl, course.slidesUrl, course.trainerSlidesUrl, course.activitiesUrl, course.labSimulatorUrl, course.practiceExamUrl, course.courseLink, course.brochureLink, course.skillsfutureLink, role === UserRole.Developer && course.githubUrl, course.assessmentRecordLink, course.assessmentSummaryRecordUrl].some(Boolean) && (
                                    <div className="text-muted">No courseware links available.</div>
                                )}
                            </div>
                        </Card>

                        <CollapsibleSection
                            id="lesson"
                            title="Lesson"
                            collapsible={isDeveloperView}
                            collapsed={collapsedSections.has('lesson')}
                            onToggle={toggleSection}
                        >
                            <div className="space-y-4">
                                {course.topics?.length ? course.topics.map(topic => (
                                    <TopicAccordion
                                        key={topic.id}
                                        topic={topic}
                                        progress={0}
                                        bookmarkedSubtopics={new Set()}
                                        onToggleBookmark={() => {}}
                                        userRole={role}
                                        completedSubtopics={new Set()}
                                        onToggleCompletion={() => {}}
                                        completedTopics={new Set()}
                                        onToggleTopicCompletion={() => {}}
                                        resourceLinks={resourceLinks.filter(rl => topic.subtopics.some(st => st.id === rl.topicId))}
                                        userId={currentUser?.id}
                                        courseId={course.id}
                                        latestQuizScores={{}}
                                        defaultOpen={false}
                                    />
                                )) : (
                                    <div className="text-muted">No lessons available.</div>
                                )}
                            </div>
                        </CollapsibleSection>

                        <Card id="view-assessment-links" className="scroll-mt-6 p-6 dark:bg-gray-800 dark:border-gray-700">
                            <h3 className="text-xl font-bold mb-4">Assessment Links</h3>
                            <div className="space-y-4">
                                {(Object.keys(ASSESSMENT_METHOD_LABELS) as AssessmentMethodKey[]).map((key) => {
                                    const method = course.assessmentMethods?.[key];
                                    if (!method?.enabled) return null;
                                    // Legacy columns may still hold the link for older courses saved before per-method links
                                    const legacyLink = key === 'writtenAssessment' ? course.writtenAssessmentLink
                                        : key === 'practicalExam' ? course.practicalPerformanceAssessmentLink
                                        : null;
                                    return <LinkField key={key} label={ASSESSMENT_METHOD_LABELS[key]} value={method.link || legacyLink} />;
                                })}
                                {!Object.values(course.assessmentMethods || {}).some(m => m?.enabled) && (
                                    <div className="text-muted">No assessment methods selected.</div>
                                )}
                            </div>
                        </Card>

                        {/* Approved Trainers — same table format as edit mode (read-only) */}
                        <Card id="view-approved-trainers" className="scroll-mt-6 p-6 dark:bg-gray-800 dark:border-gray-700">
                            <h3 className="text-xl font-bold mb-4">Approved Trainers</h3>
                            {selectedApprovedTrainers.length > 0 && <div className="mb-4"><TrainerGroups trainers={rankedApprovedTrainers} lastNote={lastTrainerNote} /></div>}
                            {selectedApprovedTrainers.length > 0 ? (
                                <div className={`overflow-x-auto rounded-md border border-strong ${selectedApprovedTrainers.length > 10 ? 'max-h-[26rem] overflow-y-auto' : ''}`}>
                                    <table className="min-w-full text-sm">
                                        <thead className="sticky top-0 bg-surface-elevated text-left text-xs uppercase text-muted">
                                            <tr>
                                                <th className="px-3 py-2 w-10">Rank</th>
                                                <th className="px-3 py-2">Trainer</th>
                                                <th className="px-3 py-2">Group</th>
                                                <th className="px-3 py-2 text-right" title="Classes of this course that ran with this trainer">Classes conducted</th>
                                                <th className="px-3 py-2 text-right" title="Average of the 1 to 5 ratings in the Course Feedback of those classes">Average score</th>
                                                <th className="px-3 py-2">Telephone</th>
                                                <th className="px-3 py-2">Email</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-default">
                                            {rankedApprovedTrainers.map((t) => {
                                                const contact = trainerContactByName.get(t.name);
                                                return (
                                                    <tr key={t.name} className="bg-surface">
                                                        <td className="px-3 py-2 font-semibold text-muted">{t.rank}.</td>
                                                        <td className="px-3 py-2 font-medium text-on-surface whitespace-nowrap">
                                                            {t.name}
                                                        </td>
                                                        <td className="px-3 py-2 text-on-surface-secondary whitespace-nowrap">
                                                            {TRAINER_GROUPS.find(g => g.id === t.group)?.short}{t.isDefault && t.isLast ? ', and default last' : ''}
                                                        </td>
                                                        <td className="px-3 py-2 text-right text-on-surface-secondary">{t.classesConducted}</td>
                                                        <td className="px-3 py-2 text-right text-on-surface-secondary whitespace-nowrap">
                                                            {t.averageScore != null ? <>{t.averageScore.toFixed(2)} <span className="text-xs text-muted">/ 5 ({t.responses})</span></> : '—'}
                                                        </td>
                                                        <td className="px-3 py-2 text-on-surface-secondary whitespace-nowrap">{contact?.telephone || '—'}</td>
                                                        <td className="px-3 py-2 text-on-surface-secondary">{contact?.email || '—'}</td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            ) : (
                                <div className="text-muted">No approved trainers.</div>
                            )}
                        </Card>
                    </div>
                </div>
            ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6 items-start">
                {/* Left Column: Course Details */}
                <div className="md:col-span-1 xl:col-span-1 space-y-6 xl:sticky xl:top-6">
                    <CollapsibleSection
                        id="course-details"
                        title="Course Details"
                        collapsible={isDeveloperView}
                        collapsed={collapsedSections.has('course-details')}
                        onToggle={toggleSection}
                    >
                        <div className="space-y-4">
                            <div>
                                <label className="block text-sm font-bold text-on-surface-secondary mb-2">Course Image</label>

                                {/* Image preview */}
                                <div className="relative aspect-video bg-surface-elevated rounded-xl overflow-hidden border border-default mb-3 shadow-sm">
                                    <img
                                        src={getCourseImageUrl(course.imageUrl, course.id, course.title)}
                                        alt={course.title}
                                        className="w-full h-full object-cover"
                                        onError={(e) => {
                                            const target = e.target as HTMLImageElement;
                                            const fallback = getCourseBannerDataUrl({ title: course.title });
                                            if (target.src !== fallback) {
                                                target.src = fallback;
                                            }
                                        }}
                                    />
                                    {isGeneratingImage && (
                                        <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center gap-2">
                                            <Spinner text="Generating image..." />
                                        </div>
                                    )}
                                </div>

                                {/* Image URL input */}
                                <div className="mb-3">
                                    <label className="block text-xs font-semibold text-muted uppercase tracking-wide mb-1.5">
                                        Image URL Link
                                    </label>
                                    <div className="relative">
                                        <Icon name={IconName.Link} className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted pointer-events-none" />
                                        <input
                                            type="url"
                                            placeholder="https://example.com/image.jpg"
                                            value={course.imageUrl && !course.imageUrl.startsWith('blob:') ? course.imageUrl : ''}
                                            onChange={(e) => {
                                                const url = e.target.value.trim();
                                                setCourse(prev => ({ ...prev, imageUrl: url || undefined }));
                                            }}
                                            className={`${inputClasses} pl-9 text-sm`}
                                        />
                                    </div>
                                    <p className="text-xs text-muted mt-1">Paste a direct image URL, or use the options below.</p>
                                </div>

                                {/* Divider */}
                                <div className="flex items-center gap-2 mb-3">
                                    <div className="flex-1 h-px bg-gray-200 dark:bg-gray-600" />
                                    <span className="text-xs text-muted font-medium">or</span>
                                    <div className="flex-1 h-px bg-gray-200 dark:bg-gray-600" />
                                </div>

                                {/* Upload & AI buttons */}
                                <div className="flex flex-col gap-2">
                                    <input
                                        type="file"
                                        id="courseImageUpload"
                                        accept="image/*"
                                        onChange={(e) => {
                                            if (e.target.files && e.target.files[0]) {
                                                const file = e.target.files[0];
                                                if (!validateImageFile(file)) {
                                                    e.target.value = '';
                                                    return;
                                                }
                                                if (previewImageUrl) {
                                                    URL.revokeObjectURL(previewImageUrl);
                                                }
                                                handleFileSelect('courseImage', file);
                                                const newPreviewUrl = URL.createObjectURL(file);
                                                setPreviewImageUrl(newPreviewUrl);
                                                setCourse(prev => ({ ...prev, imageUrl: newPreviewUrl }));
                                            }
                                        }}
                                        className="hidden"
                                    />
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        className="flex items-center gap-2 justify-center w-full"
                                        onClick={() => document.getElementById('courseImageUpload')?.click()}
                                    >
                                        <Icon name={IconName.Upload} className="w-4 h-4 flex-shrink-0" />
                                        <span>Upload Custom Image</span>
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        className="flex items-center gap-2 justify-center w-full"
                                        onClick={handleRegenerateImage}
                                        disabled={isGeneratingImage}
                                    >
                                        <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" />
                                        </svg>
                                        <span>{isGeneratingImage ? 'Generating...' : 'Generate with AI'}</span>
                                    </Button>
                                </div>
                            </div>

                            <div>
                                <label htmlFor="title" className="block text-sm font-bold text-on-surface-secondary mb-1">
                                    Course Title <span className="text-danger">*</span>
                                </label>
                                <input type="text" id="title" name="title" value={course.title} onChange={handleCourseChange} className={inputClasses} placeholder="e.g. React for Beginners" />
                            </div>
                            <div>
                                <label htmlFor="courseCode" className="block text-sm font-bold text-on-surface-secondary mb-1">
                                    Course Code (Original) <span className="text-danger">*</span>
                                </label>
                                <input type="text" id="courseCode" name="courseCode" value={course.courseCode} onChange={handleCourseChange} className={inputClasses} placeholder="e.g. CRS-Q-0041188-1" />
                                <p className="text-xs text-muted mt-1">
                                    The code this course was first registered under. Keep it — it is what past
                                    enrolments and SSG records were created against.
                                </p>
                            </div>
                            <div>
                                <label htmlFor="newCourseCode" className="block text-sm font-bold text-on-surface-secondary mb-1">
                                    Course Code (Current)
                                </label>
                                <input type="text" id="newCourseCode" name="newCourseCode" value={course.newCourseCode || ''} onChange={handleCourseChange} className={inputClasses} placeholder="e.g. TGS-2026064474" />
                                <p className="text-xs text-muted mt-1">
                                    The code currently in force — same as the original until a funding renewal
                                    issues a new one. This is the code shown on course cards and used for new
                                    SSG submissions. Both codes resolve to this same course.
                                </p>
                            </div>
                            {course.courseType === 'CASL' && (
                                <div>
                                    <label htmlFor="caslSkills" className="block text-sm font-bold text-on-surface-secondary mb-1">
                                        CASL Skills <span className="text-danger">*</span>
                                    </label>
                                    <input type="text" id="caslSkills" name="caslSkills" value={course.caslSkills || ''} onChange={handleCourseChange} className={inputClasses} placeholder="e.g. Data Analytics" />
                                    <p className="text-xs text-muted mt-1">
                                        CASL courses are not mapped to a TSC, so TSC Title and TSC Code are NA.
                                    </p>
                                </div>
                            )}
                            <div>
                                <label htmlFor="tscTitle" className="block text-sm font-bold text-on-surface-secondary mb-1">
                                    TSC Title {(course.courseType === 'WSQ' || course.courseType === 'IBF') && <span className="text-danger">*</span>}
                                </label>
                                <input type="text" id="tscTitle" name="tscTitle" value={course.courseType === 'CASL' ? CASL_NO_TSC : course.tscTitle} onChange={handleCourseChange} disabled={course.courseType === 'CASL'} className={`${inputClasses} disabled:opacity-60 disabled:cursor-not-allowed`} placeholder="e.g. Web Development" />
                            </div>
                            <div>
                                <label htmlFor="tscCode" className="block text-sm font-bold text-on-surface-secondary mb-1">
                                    TSC Code {(course.courseType === 'WSQ' || course.courseType === 'IBF') && <span className="text-danger">*</span>}
                                </label>
                                <input type="text" id="tscCode" name="tscCode" value={course.courseType === 'CASL' ? CASL_NO_TSC : course.tscCode} onChange={handleCourseChange} disabled={course.courseType === 'CASL'} className={`${inputClasses} disabled:opacity-60 disabled:cursor-not-allowed`} placeholder="e.g. ICT-DIT-3011-1.1" />
                            </div>
                            <div>
                                <label htmlFor="fundingValidityStart" className="block text-sm font-bold text-on-surface-secondary mb-1">
                                    Funding Validity Start Date
                                </label>
                                <ManualDateInput
                                    id="fundingValidityStart"
                                    name="fundingValidityStart"
                                    value={fundingValidityStartInput}
                                    onChange={(value) => handleFundingDateChange('fundingValidityStart', value)}
                                    className={inputClasses}
                                    calendarLabel="Choose funding validity start date from calendar"
                                    validationAttempted={dateValidationAttempted}
                                />
                                <p className="text-xs text-muted mt-1">Date from which the course funding is valid</p>
                            </div>
                            <div>
                                <label htmlFor="fundingValidity" className="block text-sm font-bold text-on-surface-secondary mb-1">
                                    Funding Validity End Date
                                </label>
                                <ManualDateInput
                                    id="fundingValidity"
                                    name="fundingValidity"
                                    value={fundingValidityEndInput}
                                    onChange={(value) => handleFundingDateChange('fundingValidity', value)}
                                    className={inputClasses}
                                    calendarLabel="Choose funding validity end date from calendar"
                                    validationAttempted={dateValidationAttempted}
                                />
                                <p className="text-xs text-muted mt-1">Date until which the course funding is valid</p>
                            </div>
                            <div>
                                <label className="block text-sm font-bold text-on-surface-secondary mb-1">
                                    Duration <span className="text-danger">*</span>
                                </label>
                                <div className="space-y-2 border border-default p-3 rounded-md bg-gray-50/50 dark:bg-gray-800/50">
                                    <div className="grid grid-cols-2 gap-4">
                                        <div>
                                            <label htmlFor="trainingHours" className="block text-xs font-medium text-on-surface-secondary mb-1">
                                                Training Hours <span className="text-danger">*</span>
                                            </label>
                                            <input type="text" inputMode="decimal" id="trainingHours" name="trainingHours" value={course.trainingHours} onChange={handleCourseChange} className={inputClasses} placeholder="0" />
                                        </div>
                                        <div>
                                            <label htmlFor="assessmentHours" className="block text-xs font-medium text-on-surface-secondary mb-1">
                                                Assessment Hours <span className="text-danger">*</span>
                                            </label>
                                            <input type="text" inputMode="decimal" id="assessmentHours" name="assessmentHours" value={course.assessmentHours} onChange={handleCourseChange} className={inputClasses} placeholder="0" />
                                        </div>
                                    </div>
                                    <div className="pt-2 text-right">
                                        <p className="text-sm font-bold text-on-surface">
                                            Total Duration: <span className="text-primary font-bold">{Number(course.trainingHours) + Number(course.assessmentHours)} hours</span>
                                        </p>
                                    </div>
                                </div>
                            </div>
                            <div>
                                <label className="block text-sm font-bold text-on-surface-secondary mb-2">
                                    Mode of Learning
                                </label>
                                <div className="flex flex-col space-y-2">
                                    {(Object.values(ModeOfLearning)).map((mode) => (
                                        <div key={mode} className="flex items-center">
                                            <input
                                                type="radio"
                                                id={`mode-${mode}`}
                                                name="modeOfLearning"
                                                value={mode}
                                                checked={course.modeOfLearning.includes(mode)}
                                                onChange={handleModeOfLearningChange}
                                                className="h-4 w-4 text-primary focus:ring-primary border-strong"
                                            />
                                            <label htmlFor={`mode-${mode}`} className="ml-3 block text-sm text-on-surface">
                                                {mode}
                                            </label>
                                        </div>
                                    ))}
                                </div>
                            </div>
                            <div>
                                <label htmlFor="courseType" className="block text-sm font-bold text-on-surface-secondary mb-2">
                                    Course Type <span className="text-danger">*</span>
                                </label>
                                <select
                                    id="courseType"
                                    name="courseType"
                                    value={course.courseType}
                                    onChange={handleCourseTypeChange}
                                    className={inputClasses}
                                >
                                    <option value="Non-WSQ">Non-WSQ</option>
                                    <option value="WSQ">WSQ</option>
                                    <option value="CASL">CASL</option>
                                    <option value="IBF">IBF</option>
                                </select>
                            </div>
                        </div>
                    </CollapsibleSection>
                    {isDeveloperView && (
                        <Card className="p-4 dark:bg-gray-800 dark:border-gray-700">
                            <h4 className="px-2 mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Sections</h4>
                            <nav className="space-y-0.5">
                                {navSections.map(s => {
                                    const open = !collapsedSections.has(s.id);
                                    return (
                                        <button
                                            key={s.id}
                                            type="button"
                                            onClick={() => scrollToSection(s.id)}
                                            className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm font-medium text-on-surface-secondary hover:bg-surface-hover transition-colors"
                                        >
                                            <span className="truncate">{s.label}</span>
                                            <span className={`flex-shrink-0 text-[10px] ${open ? 'text-muted' : 'text-muted'}`}>{open ? '▾' : '▸'}</span>
                                        </button>
                                    );
                                })}
                            </nav>
                        </Card>
                    )}
                </div>

                {/* Right Column: Content Sections */}
                <div className="md:col-span-1 xl:col-span-2 space-y-6">
                    {role !== UserRole.Admin && !isDeveloperView && (
                        <CollapsibleSection
                            id="learning-outcomes"
                            title="Learning Outcomes"
                            collapsible={isDeveloperView}
                            collapsed={collapsedSections.has('learning-outcomes')}
                            onToggle={toggleSection}
                        >
                            <textarea id="learningOutcomes" name="learningOutcomes" value={course.learningOutcomes} onChange={handleCourseChange} className={`${inputClasses} h-32`} placeholder="Describe the key learning outcomes..." />
                        </CollapsibleSection>
                    )}
                    <CollapsibleSection
                        id="courseware"
                        title="Courseware"
                        collapsible={isDeveloperView}
                        collapsed={collapsedSections.has('courseware')}
                        onToggle={toggleSection}
                    >
                        <div className="space-y-4">
                            <div>
                                <label htmlFor="lessonPlanUrl" className="block text-sm font-bold text-on-surface-secondary mb-1">Lesson Plan URL</label>
                                <input
                                    type="url"
                                    id="lessonPlanUrl"
                                    value={course.lessonPlanUrl || ''}
                                    onChange={(e) => setCourse(prev => ({ ...prev, lessonPlanUrl: e.target.value }))}
                                    className={inputClasses}
                                    placeholder="https://docs.google.com/..."
                                />
                            </div>
                            <div>
                                <label htmlFor="learnerGuideUrl" className="block text-sm font-bold text-on-surface-secondary mb-1">Learner Guide URL</label>
                                <input
                                    type="url"
                                    id="learnerGuideUrl"
                                    value={course.learnerGuideUrl || ''}
                                    onChange={(e) => setCourse(prev => ({ ...prev, learnerGuideUrl: e.target.value }))}
                                    className={inputClasses}
                                    placeholder="https://docs.google.com/..."
                                />
                            </div>
                            <div>
                                <label htmlFor="facilitatorGuideUrl" className="block text-sm font-bold text-on-surface-secondary mb-1">Facilitator Guide URL</label>
                                <input
                                    type="url"
                                    id="facilitatorGuideUrl"
                                    value={course.facilitatorGuideUrl || ''}
                                    onChange={(e) => setCourse(prev => ({ ...prev, facilitatorGuideUrl: e.target.value }))}
                                    className={inputClasses}
                                    placeholder="https://docs.google.com/..."
                                />
                            </div>
                            <div>
                                <label htmlFor="assessmentPlanUrl" className="block text-sm font-bold text-on-surface-secondary mb-1">Assessment Plan URL</label>
                                <input
                                    type="url"
                                    id="assessmentPlanUrl"
                                    value={course.assessmentPlanUrl || ''}
                                    onChange={(e) => setCourse(prev => ({ ...prev, assessmentPlanUrl: e.target.value }))}
                                    className={inputClasses}
                                    placeholder="https://docs.google.com/..."
                                />
                            </div>
                            <div>
                                <label htmlFor="learnerSlidesUrl" className="block text-sm font-bold text-on-surface-secondary mb-1">Learner Slides URL</label>
                                <input
                                    type="url"
                                    id="learnerSlidesUrl"
                                    value={course.slidesUrl || ''}
                                    onChange={(e) => setCourse(prev => ({ ...prev, slidesUrl: e.target.value }))}
                                    className={inputClasses}
                                    placeholder="https://docs.google.com/..."
                                />
                            </div>
                            <div>
                                <label htmlFor="trainerSlidesUrl" className="block text-sm font-bold text-on-surface-secondary mb-1">Trainer Slides URL</label>
                                <input
                                    type="url"
                                    id="trainerSlidesUrl"
                                    name="trainerSlidesUrl"
                                    value={course.trainerSlidesUrl || ''}
                                    onChange={(e) => setCourse(prev => ({ ...prev, trainerSlidesUrl: e.target.value }))}
                                    className={inputClasses}
                                    placeholder="https://docs.google.com/presentation/..."
                                />
                            </div>
                            <div>
                                <label htmlFor="activitiesUrl" className="block text-sm font-bold text-on-surface-secondary mb-1">Activities/Lab URL</label>
                                <input
                                    type="url"
                                    id="activitiesUrl"
                                    name="activitiesUrl"
                                    value={course.activitiesUrl || ''}
                                    onChange={(e) => setCourse(prev => ({ ...prev, activitiesUrl: e.target.value }))}
                                    className={inputClasses}
                                    placeholder="https://drive.google.com/..."
                                />
                            </div>
                            <div>
                                <label htmlFor="labSimulatorUrl" className="block text-sm font-bold text-on-surface-secondary mb-1">Lab Simulator URL</label>
                                <input
                                    type="url"
                                    id="labSimulatorUrl"
                                    name="labSimulatorUrl"
                                    value={course.labSimulatorUrl || ''}
                                    onChange={(e) => setCourse(prev => ({ ...prev, labSimulatorUrl: e.target.value }))}
                                    className={inputClasses}
                                    placeholder="https://..."
                                />
                                <p className="mt-1 text-xs text-muted">Optional. When set, learners and trainers see a Lab Simulator link on the class page.</p>
                            </div>
                            <div>
                                <label htmlFor="practiceExamUrl" className="block text-sm font-bold text-on-surface-secondary mb-1">Practice Exam URL</label>
                                <input
                                    type="url"
                                    id="practiceExamUrl"
                                    name="practiceExamUrl"
                                    value={course.practiceExamUrl || ''}
                                    onChange={(e) => setCourse(prev => ({ ...prev, practiceExamUrl: e.target.value }))}
                                    className={inputClasses}
                                    placeholder="https://..."
                                />
                                <p className="mt-1 text-xs text-muted">Optional. When set, learners and trainers see a Practice Exam link on the class page.</p>
                            </div>
                            <div>
                                <label htmlFor="courseLink" className="block text-sm font-bold text-on-surface-secondary mb-1">Courseware Link</label>
                                <input
                                    type="url"
                                    id="courseLink"
                                    value={course.courseLink || ''}
                                    onChange={(e) => setCourse(prev => ({ ...prev, courseLink: e.target.value }))}
                                    className={inputClasses}
                                    placeholder="https://..."
                                />
                            </div>
                            <div>
                                <label htmlFor="brochureLink" className="block text-sm font-bold text-on-surface-secondary mb-1">Brochure Link</label>
                                <input
                                    type="url"
                                    id="brochureLink"
                                    value={course.brochureLink || ''}
                                    onChange={(e) => setCourse(prev => ({ ...prev, brochureLink: e.target.value }))}
                                    className={inputClasses}
                                    placeholder="https://drive.google.com/..."
                                />
                            </div>
                            <div>
                                <label htmlFor="skillsfutureLink" className="block text-sm font-bold text-on-surface-secondary mb-1">SkillsFuture Link</label>
                                <input
                                    type="url"
                                    id="skillsfutureLink"
                                    value={course.skillsfutureLink || ''}
                                    onChange={(e) => setCourse(prev => ({ ...prev, skillsfutureLink: e.target.value }))}
                                    className={inputClasses}
                                    placeholder="https://www.myskillsfuture.gov.sg/..."
                                />
                            </div>
                            {role === UserRole.Developer && (
                                <div>
                                    <label htmlFor="githubUrl" className="block text-sm font-bold text-on-surface-secondary mb-1">GitHub Link</label>
                                    <input
                                        type="url"
                                        id="githubUrl"
                                        name="githubUrl"
                                        value={course.githubUrl || ''}
                                        onChange={(e) => setCourse(prev => ({ ...prev, githubUrl: e.target.value }))}
                                        className={inputClasses}
                                        placeholder="https://github.com/..."
                                    />
                                    <p className="mt-1 text-xs text-muted">Optional. The course's GitHub repository. Only Developers see this link; learners and trainers do not.</p>
                                </div>
                            )}
                            <div>
                                <label htmlFor="assessmentRecordLink" className="block text-sm font-bold text-on-surface-secondary mb-1">Assessment Record Link</label>
                                <input
                                    type="url"
                                    id="assessmentRecordLink"
                                    value={course.assessmentRecordLink || ''}
                                    onChange={(e) => setCourse(prev => ({ ...prev, assessmentRecordLink: e.target.value }))}
                                    className={inputClasses}
                                    placeholder="https://..."
                                />
                            </div>
                            <div>
                                <label htmlFor="assessmentSummaryRecordUrl" className="block text-sm font-bold text-on-surface-secondary mb-1">Assessment Summary Record URL</label>
                                <input
                                    type="url"
                                    id="assessmentSummaryRecordUrl"
                                    value={course.assessmentSummaryRecordUrl || ''}
                                    onChange={(e) => setCourse(prev => ({ ...prev, assessmentSummaryRecordUrl: e.target.value }))}
                                    className={inputClasses}
                                    placeholder="https://docs.google.com/..."
                                />
                            </div>
                        </div>
                    </CollapsibleSection>

                    {role === UserRole.Developer && (
                        <div id="section-lesson" className="scroll-mt-6">
                          <Card className="p-6 dark:bg-gray-800 dark:border-gray-700">
                            {/* Lesson header row — the save buttons are mirrored here
                                so developers can save without scrolling back up to
                                the top of the page after editing topics/resources. */}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <button
                                    type="button"
                                    onClick={() => toggleSection('lesson')}
                                    aria-expanded={!collapsedSections.has('lesson')}
                                    className="group flex items-center gap-2 text-left"
                                >
                                    <h3 className="text-xl font-bold dark:text-white">Lesson</h3>
                                    <SectionChevron open={!collapsedSections.has('lesson')} className="group-hover:text-gray-600 dark:group-hover:text-gray-200" />
                                </button>
                                {!isReadOnly && (
                                    <div className="flex flex-wrap items-center gap-2">
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={() => {
                                                if (allTopicsCollapsed) {
                                                    setExpandAllSignal(s => s + 1);
                                                    setAllTopicsCollapsed(false);
                                                } else {
                                                    setCollapseAllSignal(s => s + 1);
                                                    setAllTopicsCollapsed(true);
                                                }
                                            }}
                                        >
                                            {allTopicsCollapsed ? 'Expand All Topics' : 'Collapse All Topics'}
                                        </Button>
                                        {!isNewCourse && (
                                            <Button variant="outline" size="sm" onClick={() => handleSaveCourse(true)} disabled={isSaving}>
                                                {isSaving ? <Spinner size="sm" /> : 'Save & Continue Editing'}
                                            </Button>
                                        )}
                                        <Button variant="primary" size="sm" onClick={() => handleSaveCourse(false)} disabled={isSaving}>
                                            {isSaving ? <Spinner size="sm" /> : (isNewCourse ? 'Create Course' : 'Save Changes')}
                                        </Button>
                                    </div>
                                )}
                            </div>
                            {!collapsedSections.has('lesson') && (
                            <div className="mt-4 space-y-4">
                            {course.topics.map(topic => (
                                <div
                                    key={topic.id}
                                    onDragOver={(e) => handleTopicDragOver(e, topic.id)}
                                    onDragLeave={handleTopicDragLeave}
                                    onDrop={(e) => handleTopicDrop(e, topic.id)}
                                    className={`transition-opacity ${draggedTopicId === topic.id ? 'opacity-30' : ''}`}
                                >
                                    <div className={`h-2 transition-all duration-200 ${dropTargetTopicId === topic.id ? 'border-t-4 border-primary' : 'border-t-0'}`}></div>
                                    <EditableTopicAccordion
                                        topic={topic}
                                        onUpdateTitle={updateTopicTitle}
                                        onDelete={deleteTopic}
                                        onAddSubtopic={addSubtopic}
                                        onUpdateSubtopic={updateSubtopic}
                                        onDeleteSubtopic={deleteSubtopic}
                                        onSelfDragStart={(e) => handleTopicDragStart(e, topic.id)}
                                        onSelfDragEnd={handleTopicDragEnd}
                                        draggedSubtopic={draggedSubtopic}
                                        dropTargetSubtopic={dropTargetSubtopic}
                                        onSubtopicDragStart={handleSubtopicDragStart}
                                        onSubtopicDrop={handleSubtopicDrop}
                                        onSubtopicDropAtEnd={handleSubtopicDropAtEnd}
                                        onSubtopicDragOver={handleSubtopicDragOver}
                                        onSubtopicDragLeave={handleSubtopicDragLeave}
                                        onSubtopicDragEnd={handleSubtopicDragEnd}
                                        isSubtopicDragging={!!draggedSubtopic}
                                        resourceLinks={resourceLinks.filter(rl => topic.subtopics.some(st => st.id === rl.topicId))}
                                        onAddResourceLink={addResourceLink}
                                        onUpdateResourceLink={updateResourceLink}
                                        onUpdateResourceLinkQuiz={updateResourceLinkQuiz}
                                        onDeleteResourceLink={deleteResourceLink}
                                        onReorderResourceLink={reorderResourceLink}
                                        onMoveResourceLink={moveResourceLink}
                                        draggedResourceLinkId={draggedResourceLinkId}
                                        onResourceLinkDragStart={(id: string) => setDraggedResourceLinkId(id)}
                                        onResourceLinkDragEnd={() => setDraggedResourceLinkId(null)}
                                        collapseSignal={collapseAllSignal}
                                        expandSignal={expandAllSignal}
                                        defaultOpen={!isDeveloperView}
                                    />
                                </div>
                            ))}
                            <Button variant="ghost" onClick={addTopic} className="w-full !py-3 !text-lg !font-semibold border-2 border-dashed !border-gray-300 dark:!border-gray-600 hover:!border-primary !text-subtle hover:!text-primary">
                                + Add Topic
                            </Button>
                            </div>
                            )}
                          </Card>
                        </div>
                    )}

                    {(role === UserRole.Admin || role === UserRole.Trainer || role === UserRole.Developer) && (
                    <CollapsibleSection
                        id="assessment-methods"
                        title="Assessment"
                        collapsible={isDeveloperView}
                        collapsed={collapsedSections.has('assessment-methods')}
                        onToggle={toggleSection}
                    >
                        <p className="text-sm text-muted mb-4">Select the assessment methods for this course. A link field will appear for each selected method.</p>
                        <div className="space-y-3">
                            {(Object.keys(ASSESSMENT_METHOD_LABELS) as AssessmentMethodKey[]).map((methodKey) => {
                                const methods = course.assessmentMethods || DEFAULT_ASSESSMENT_METHODS;
                                const method = methods[methodKey] || { enabled: false, link: '' };
                                return (
                                    <div key={methodKey} className="border dark:border-gray-700 rounded-lg p-3">
                                        <label className="flex items-center gap-3 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                checked={method.enabled}
                                                onChange={(e) => {
                                                    const updated = { ...methods, [methodKey]: { ...method, enabled: e.target.checked } };
                                                    setCourse(prev => ({ ...prev, assessmentMethods: updated }));
                                                }}
                                                className="w-4 h-4 rounded border-strong text-primary focus:ring-blue-500"
                                            />
                                            <span className="text-sm font-semibold text-on-surface">{ASSESSMENT_METHOD_LABELS[methodKey]}</span>
                                        </label>
                                        {method.enabled && (
                                            <div className="mt-2 ml-7">
                                                <input
                                                    type="url"
                                                    value={method.link}
                                                    onChange={(e) => {
                                                        const updated = { ...methods, [methodKey]: { ...method, link: e.target.value } };
                                                        setCourse(prev => ({ ...prev, assessmentMethods: updated }));
                                                    }}
                                                    className={inputClasses}
                                                    placeholder="https://docs.google.com/..."
                                                />
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </CollapsibleSection>
                    )}

                    {(role === UserRole.Admin || role === UserRole.Developer) && (
                        <CollapsibleSection
                            id="approved-trainers"
                            title="Approved Trainers"
                            collapsible={isDeveloperView}
                            collapsed={collapsedSections.has('approved-trainers')}
                            onToggle={toggleSection}
                        >
                            <div className="space-y-4">
                                {/* Approved trainers, ranked automatically (user rule, 2026-12-17): default trainer,
                                    starred, then average score. The Trainer Assignment Subflow invites in this order. */}
                                <div>
                                    <div className="text-sm text-muted mb-2">
                                        {selectedApprovedTrainers.length} approved trainer{selectedApprovedTrainers.length === 1 ? '' : 's'}. These groups are this course&apos;s own. Every class invites them in this order, and the first to accept takes the class. Choose a trainer&apos;s group in the table; the ranking (average score, then classes conducted) fills the places left, up to {MAX_STARRED_TRAINERS} star and {MAX_UNSTARRED_TRAINERS} unstarred trainers.
                                    </div>
                                    {selectedApprovedTrainers.length > 0 && (
                                        <div className="mb-3">
                                            <TrainerGroups
                                                trainers={rankedApprovedTrainers}
                                                lastNote={lastTrainerNote}
                                                lastAction={!isNewCourse && course.id && (lastTrainerName || noLastTrainer) ? (
                                                    <button type="button" disabled={defaultTrainerBusy} onClick={() => switchNoLastTrainer(!noLastTrainer)} className="ml-2 text-xs text-primary underline disabled:opacity-50">
                                                        {noLastTrainer ? 'Use the one set for all courses' : 'No last trainer for this course'}
                                                    </button>
                                                ) : null}
                                            />
                                        </div>
                                    )}
                                    {selectedApprovedTrainers.length > 0 ? (
                                        <div className={`overflow-x-auto rounded-md border border-strong ${selectedApprovedTrainers.length > 10 ? 'max-h-[26rem] overflow-y-auto' : ''}`}>
                                            <table className="min-w-full text-sm">
                                                <thead className="sticky top-0 bg-surface-elevated text-left text-xs uppercase text-muted">
                                                    <tr>
                                                        <th className="px-3 py-2 w-10">Rank</th>
                                                        <th className="px-3 py-2">Trainer</th>
                                                        <th className="px-3 py-2" title="The trainer's group on this course. Choose one, or leave it to the ranking">Group</th>
                                                        <th className="px-3 py-2 text-right" title="Classes of this course that ran with this trainer">Classes conducted</th>
                                                        <th className="px-3 py-2 text-right" title="Average of the 1 to 5 ratings in the Course Feedback of those classes">Average score</th>
                                                        <th className="px-3 py-2">Telephone</th>
                                                        <th className="px-3 py-2">Email</th>
                                                        <th className="px-3 py-2" title="The one default trainer: invited first to every class of this course">Default</th>
                                                        <th className="px-3 py-2" title="The one default last trainer: invited after the unstarred trainers">Last</th>
                                                        <th className="px-2 py-2 w-10"></th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-default">
                                                    {rankedApprovedTrainers.map((t) => {
                                                        const trainerName = t.name;
                                                        const contact = trainerContactByName.get(trainerName);
                                                        const isDefaultTrainer = !!t.isDefault;
                                                        const ownStage = t.group === 'default' || t.group === 'last';
                                                        const groupLabel = TRAINER_GROUPS.find(g => g.id === t.group)?.short || '';
                                                        return (
                                                            <tr key={trainerName} className="bg-surface">
                                                                <td className="px-3 py-2 font-semibold text-muted">{t.rank}.</td>
                                                                <td className="px-3 py-2 font-medium text-on-surface whitespace-nowrap">{trainerName}</td>
                                                                <td className="px-3 py-2 whitespace-nowrap">
                                                                    {ownStage ? <span className="text-on-surface-secondary">{groupLabel}</span> : (
                                                                        <select
                                                                            value={t.byHand ? t.group : ''}
                                                                            onChange={(e) => placeTrainer(trainerName, e.target.value)}
                                                                            disabled={isNewCourse || !course.id || !statsByKey.has(trainerKey(trainerName)) || starBusy !== null}
                                                                            aria-label={`Group of ${trainerName}`}
                                                                            title={statsByKey.has(trainerKey(trainerName)) ? "The trainer's group on this course" : 'Save Course first, then choose the group'}
                                                                            className="rounded-md border border-strong bg-surface px-2 py-1 text-xs text-on-surface disabled:opacity-50"
                                                                        >
                                                                            <option value="">{t.byHand ? 'By ranking' : `By ranking: ${groupLabel}`}</option>
                                                                            {TRAINER_GROUPS.filter(g => ['star', 'unstarred', 'reserved'].includes(g.id)).map(g => <option key={g.id} value={g.id}>{g.short}</option>)}
                                                                        </select>
                                                                    )}
                                                                </td>
                                                                <td className="px-3 py-2 text-right text-on-surface-secondary">{t.classesConducted}</td>
                                                                <td className="px-3 py-2 text-right text-on-surface-secondary whitespace-nowrap">
                                                                    {t.averageScore != null ? <>{t.averageScore.toFixed(2)} <span className="text-xs text-muted">/ 5 ({t.responses})</span></> : '—'}
                                                                </td>
                                                                <td className="px-3 py-2 text-on-surface-secondary whitespace-nowrap">{contact?.telephone || '—'}</td>
                                                                <td className="px-3 py-2 text-on-surface-secondary">{contact?.email || '—'}</td>
                                                                <td className="px-3 py-2 whitespace-nowrap">
                                                                    {!isNewCourse && course.id && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => toggleDefaultTrainer(trainerName)}
                                                                            disabled={defaultTrainerBusy}
                                                                            aria-pressed={isDefaultTrainer}
                                                                            title={isDefaultTrainer
                                                                                ? 'Default trainer: invited first to every class of this course, to accept or decline. Click to remove.'
                                                                                : 'Make this the default trainer: invited first to every class, and to upcoming classes without a trainer. They accept or decline.'}
                                                                            className={`rounded-full px-2.5 py-0.5 text-xs font-medium disabled:opacity-50 ${isDefaultTrainer ? 'bg-success-bg text-success' : 'border border-default text-muted hover:text-on-surface'}`}
                                                                        >
                                                                            {isDefaultTrainer ? 'Default' : 'Set default'}
                                                                        </button>
                                                                    )}
                                                                </td>
                                                                <td className="px-3 py-2 whitespace-nowrap">
                                                                    {!isNewCourse && course.id && t.isLast && lastTrainerInherited && (
                                                                        <span className="rounded-full bg-info-bg px-2.5 py-0.5 text-xs font-medium text-info" title="Set for all courses in Templates → Trainer Invitation Email. Press Set last on another trainer to give this course its own.">
                                                                            {isDefaultTrainer ? 'Also last' : 'Default last'}
                                                                        </span>
                                                                    )}
                                                                    {!isNewCourse && course.id && !(t.isLast && lastTrainerInherited) && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => toggleLastTrainer(trainerName)}
                                                                            disabled={defaultTrainerBusy}
                                                                            aria-pressed={!!t.isLast}
                                                                            title={t.isLast
                                                                                ? 'Default last trainer: invited after the unstarred trainers. Click to remove.'
                                                                                : 'Make this the default last trainer of this course: invited only after the unstarred trainers.'}
                                                                            className={`rounded-full px-2.5 py-0.5 text-xs font-medium disabled:opacity-50 ${t.isLast ? 'bg-info-bg text-info' : 'border border-default text-muted hover:text-on-surface'}`}
                                                                        >
                                                                            {t.isLast ? 'Default last' : 'Set last'}
                                                                        </button>
                                                                    )}
                                                                </td>
                                                                <td className="px-2 py-2">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => removeApprovedTrainer(trainerName)}
                                                                        className="font-bold leading-none text-muted hover:text-danger"
                                                                        aria-label={`Remove ${trainerName}`}
                                                                    >
                                                                        ×
                                                                    </button>
                                                                </td>
                                                            </tr>
                                                        );
                                                    })}
                                                </tbody>
                                            </table>
                                        </div>
                                    ) : (
                                        <div className="text-sm text-muted">No approved trainers yet — add one below.</div>
                                    )}
                                    {defaultTrainerNote && (
                                        <p className={`mt-2 text-xs ${defaultTrainerNote.ok ? 'text-success' : 'text-danger'}`}>{defaultTrainerNote.text}</p>
                                    )}
                                </div>

                                {/* Add trainer — results appear only while typing */}
                                <div>
                                    <label htmlFor="trainerSearch" className="block text-sm font-bold text-on-surface-secondary mb-1">Add Trainer</label>
                                    <input
                                        id="trainerSearch"
                                        type="text"
                                        value={trainerSearch}
                                        onChange={(e) => setTrainerSearch(e.target.value)}
                                        className={inputClasses}
                                        placeholder="Type a trainer name or email to search…"
                                    />
                                </div>
                                {trainerSearch.trim() !== '' && (
                                    availableTrainerChoices.length > 0 ? (
                                        <div className="max-h-80 overflow-y-auto rounded-md border border-strong">
                                            {availableTrainerChoices.map((trainer) => (
                                                <button
                                                    key={trainer.user_id}
                                                    type="button"
                                                    onClick={() => addApprovedTrainer(trainer.trainer_name)}
                                                    className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-surface-hover"
                                                >
                                                    <span className="dark:text-white">{trainer.trainer_name}</span>
                                                    <span className="text-muted whitespace-nowrap">
                                                        {(trainer.telephone && trainer.telephone !== 'N/A') ? `${trainer.telephone} · ` : ''}{trainer.email}
                                                    </span>
                                                </button>
                                            ))}
                                        </div>
                                    ) : (
                                        <div className="text-sm text-muted">No matching active trainer.</div>
                                    )
                                )}
                            </div>
                        </CollapsibleSection>
                    )}

                    {(role === UserRole.Admin) && (
                        <CollapsibleSection
                            id="pricing"
                            title="Pricing & Funding"
                            collapsible={isDeveloperView}
                            collapsed={collapsedSections.has('pricing')}
                            onToggle={toggleSection}
                        >
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                                <div>
                                    <label htmlFor="scheduleId" className="block text-sm font-bold text-on-surface-secondary mb-1">Schedule ID</label>
                                    <input type="text" id="scheduleId" name="scheduleId" value={course.scheduleId || ''} onChange={handleCourseChange} className={inputClasses} placeholder="e.g. SCH-001" />
                                </div>
                                <div>
                                    <label htmlFor="courseFee" className="block text-sm font-bold text-on-surface-secondary mb-1">Course Fee ($)</label>
                                    <input type="number" inputMode="decimal" id="courseFee" name="courseFee" value={course.courseFee ?? ''} onChange={handleCourseChange} className={inputClasses} placeholder="e.g. 500" />
                                </div>
                                <div>
                                    <label htmlFor="taxPercent" className="block text-sm font-bold text-on-surface-secondary mb-1">Tax / GST Rate (%)</label>
                                    <input
                                        type="text"
                                        id="taxPercent"
                                        name="taxPercent"
                                        value={companyGstRate}
                                        readOnly
                                        className={inputClasses}
                                        placeholder="e.g. 9"
                                    />
                                    <p className="text-xs text-muted mt-1">From Company Setting</p>
                                </div>
                                <div>
                                    <label htmlFor="gstAmount" className="block text-sm font-bold text-on-surface-secondary mb-1">GST ($)</label>
                                    <input type="text" id="gstAmount" value={formatCurrencyInput(computedGstAmount)} readOnly className={inputClasses} />
                                    <p className="text-xs text-muted mt-1">Computed as Course Fee × {companyGstRate}%</p>
                                </div>
                                <div>
                                    <label htmlFor="courseFeesIncludeGst" className="block text-sm font-bold text-on-surface-secondary mb-1">Course Fee Incl. GST ($)</label>
                                    <input type="text" id="courseFeesIncludeGst" value={formatCurrencyInput(computedCourseFeeIncludeGst)} readOnly className={inputClasses} />
                                </div>
                                <div>
                                    <label htmlFor="afterNormalFunding" className="block text-sm font-bold text-on-surface-secondary mb-1">After Normal Funding ($)</label>
                                    <input type="text" id="afterNormalFunding" value={formatCurrencyInput(computedAfterNormalFunding)} readOnly className={inputClasses} />
                                    <p className="text-xs text-muted mt-1">Using Company Setting rate of {companyNormalFundingRate}%</p>
                                </div>
                                <div>
                                    <label htmlFor="afterMcesFunding" className="block text-sm font-bold text-on-surface-secondary mb-1">After MCES Funding ($)</label>
                                    <input type="text" id="afterMcesFunding" value={formatCurrencyInput(computedAfterMcesFunding)} readOnly className={inputClasses} />
                                    <p className="text-xs text-muted mt-1">Using Company Setting rate of {companyMcesFundingRate}%</p>
                                </div>
                                <div className="sm:col-span-2 lg:col-span-3">
                                    <div className="flex items-center justify-between p-3 bg-surface-elevated rounded-md border dark:border-gray-600">
                                        <div>
                                            <p className="font-semibold text-sm text-on-surface">UTAP Eligible</p>
                                            <p className="text-xs text-subtle">Mark whether this course is eligible for UTAP funding.</p>
                                        </div>
                                        <input
                                            type="checkbox"
                                            id="isUtapEligible"
                                            checked={!!course.isUtapEligible}
                                            onChange={(e) => setCourse(prev => ({ ...prev, isUtapEligible: e.target.checked }))}
                                            className="h-4 w-4 rounded border-strong text-primary focus:ring-blue-500"
                                        />
                                    </div>
                                </div>
                            </div>
                        </CollapsibleSection>
                    )}

                    {!isNewCourse && course.id && (
                        <CollapsibleSection
                            id="course-settings"
                            title="Course Settings"
                            collapsible={isDeveloperView}
                            collapsed={collapsedSections.has('course-settings')}
                            onToggle={toggleSection}
                        >
                            <CoursePracticeExamSetting courseId={course.id} />
                            <CourseSoftwareDownloadSetting courseId={course.id} />
                            <CourseUploadFormatsSetting courseId={course.id} />
                        </CollapsibleSection>
                    )}
                </div>
            </div>
            )}
        </div>
    );
};

export default CourseEditor;
