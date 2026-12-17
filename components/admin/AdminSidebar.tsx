import React, { useState } from 'react';
import { useLms } from '@contexts/LmsContext';
import { AdminPage } from '@app-types';
import { Icon, IconName } from '@components/ui/Icon';
import { showSopHome, sopCategoryTarget, type SopCategoryId } from '@components/training-provider/WorkflowGuidesView';

interface NavSectionProps {
    title: string;
    children: React.ReactNode;
    isOpen: boolean;
    onToggle: () => void;
    icon?: IconName;
    collapsed?: boolean;
    /** When set, the title opens this section's hub page (and expands it); the chevron alone toggles. */
    onSelect?: () => void;
    active?: boolean;
}

const NavSection: React.FC<NavSectionProps> = ({ title, children, isOpen, onToggle, icon, collapsed = false, onSelect, active = false }) => {
    if (collapsed) {
        return (
            <div className="flex justify-center" title={title}>
                <button
                    type="button"
                    onClick={onSelect ?? onToggle}
                    className="p-2 rounded-md hover:bg-surface-hover transition-colors"
                    title={title}
                >
                    {icon && <Icon name={icon} className="w-5 h-5 text-muted" />}
                </button>
            </div>
        );
    }

    const chevron = (
        <svg
            className={`w-3.5 h-3.5 text-muted group-hover:text-gray-600 dark:group-hover:text-gray-300 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
            fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
        >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
    );

    return (
        <div>
            {onSelect ? (
                <div className="w-full flex items-center gap-2 px-3 py-1">
                    <button
                        type="button"
                        onClick={() => { onSelect(); if (!isOpen) onToggle(); }}
                        aria-current={active ? 'page' : undefined}
                        className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer group"
                        title={`Open ${title}`}
                    >
                        {icon && <Icon name={icon} className={`w-4 h-4 flex-shrink-0 ${active ? 'text-primary' : 'text-muted group-hover:text-primary'}`} />}
                        <h3 className={`text-xs font-semibold uppercase tracking-wider truncate flex-1 text-left ${active ? 'text-primary' : 'text-muted group-hover:text-primary'}`}>
                            {title}
                        </h3>
                    </button>
                    <button type="button" onClick={onToggle} className="p-0.5 group cursor-pointer" aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${title}`}>
                        {chevron}
                    </button>
                </div>
            ) : (
                <button
                    type="button"
                    onClick={onToggle}
                    className="w-full flex items-center gap-2 px-3 py-1 group cursor-pointer"
                >
                    {icon && <Icon name={icon} className="w-4 h-4 flex-shrink-0 text-muted" />}
                    <h3 className="text-xs font-semibold uppercase text-muted tracking-wider truncate flex-1 text-left">
                        {title}
                    </h3>
                    {chevron}
                </button>
            )}
            {isOpen && (
                <div className="mt-2 space-y-1" role="group" aria-labelledby={`${title}-heading`}>
                    {children}
                </div>
            )}
        </div>
    );
};

const SubSection: React.FC<{ title: string; isOpen: boolean; onToggle: () => void; children: React.ReactNode; onSelect?: () => void; active?: boolean }> = ({ title, isOpen, onToggle, children, onSelect, active = false }) => {
    const chevron = (
        <svg
            className={`w-3 h-3 text-muted group-hover:text-gray-600 dark:group-hover:text-gray-300 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
            fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
        >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
    );

    return (
        <div>
            {onSelect ? (
                /* The title opens the group's hub page (and expands it); the chevron alone toggles. */
                <div className="w-full flex items-center justify-between pl-8 pr-3 py-1.5 rounded-md hover:bg-surface-hover">
                    <button
                        type="button"
                        onClick={() => { onSelect(); if (!isOpen) onToggle(); }}
                        aria-current={active ? 'page' : undefined}
                        className={`flex-1 text-left text-xs font-semibold uppercase tracking-wider cursor-pointer ${active ? 'text-primary' : 'text-muted hover:text-primary'}`}
                        title={`Open ${title}`}
                    >
                        {title}
                    </button>
                    <button type="button" onClick={onToggle} className="p-0.5 group cursor-pointer" aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${title}`}>
                        {chevron}
                    </button>
                </div>
            ) : (
                <button
                    type="button"
                    onClick={onToggle}
                    className="w-full flex items-center justify-between pl-8 pr-3 py-1.5 group cursor-pointer hover:bg-surface-hover rounded-md"
                >
                    <span className="text-xs font-semibold uppercase text-muted tracking-wider">{title}</span>
                    {chevron}
                </button>
            )}
            {isOpen && (
                <div className="space-y-1">
                    {React.Children.map(children, child =>
                        React.isValidElement(child)
                            ? React.cloneElement(child as React.ReactElement<any>, { nested: true })
                            : child
                    )}
                </div>
            )}
        </div>
    );
};

interface AdminSidebarProps {
    onNavigate?: () => void;
    onSelectWorkflow?: (workflowId: string) => void;
    collapsed?: boolean;
}

const REFERENCE_LINKS = [
    { key: 'masterListUrl', label: 'Master List' },
    { key: 'tertiaryTmsUrl', label: 'Tertiary TMS' },
    { key: 'tertiaryFmsUrl', label: 'Tertiary FMS' },
    { key: 'tertiaryMmsUrl', label: 'Tertiary MMS' },
    { key: 'tertiaryTpmsUrl', label: 'Tertiary TPMS' },
    { key: 'n8nHost1Url', label: 'n8n Host 1' },
    { key: 'n8nHost2Url', label: 'n8n Host 2' },
];

const USEFUL_LINKS = [
    { key: 'tertiaryCoursesSgUrl', label: 'Tertiary Courses SG' },
];

const AdminSidebar: React.FC<AdminSidebarProps> = ({ onNavigate, onSelectWorkflow, collapsed = false }) => {
    const { adminPage, setAdminPage, setEditingCourseRun, setEditingCourse, setSelectedCourse, setCourseEditMode, trainingProviderProfile } = useLms();


    const [openSections, setOpenSections] = useState<Record<string, boolean>>({
        calendar: false,
        courseManagement: false,
        classManagement: false,
        cmClasses: true,
        cmLearnersTrainers: true,
        directApplication: false,
        companyApplication: false,
        individualApplication: false,
        enrolment: false,
        tpgManagement: false,
        tpgCourseRun: false,
        tpgSession: false,
        tpgAttendance: false,
        tpgEnrolment: false,
        tpgAssessment: false,
        tpgGrant: false,
        logging: false,
        certificate: false,
        supportTickets: false,
        workflowGuides: false,
        wfTraining: false,
        wfAdmin: false,
        wfFinance: false,
        referenceLinks: false,
        usefulLinks: false,
    });

    const toggleSection = (key: string) => {
        setOpenSections(prev => ({ ...prev, [key]: !prev[key] }));
    };

    // "Class Management" and its "Classes" group open the same hub as the top bar:
    // the Ongoing, Upcoming and Completed Classes cards.
    const openClassManagementHub = () => {
        setSelectedCourse(null);
        setEditingCourse(null);
        setCourseEditMode(null);
        setAdminPage(AdminPage.ClassManagement);
        if (onNavigate) onNavigate();
    };
    const isClassManagementHub = adminPage === AdminPage.ClassManagement;

    // The SOP heading opens the SOP page on its three category cards (Training, Admin, Finance);
    // a category heading opens that category's SOP cards.
    const openSop = (category?: SopCategoryId) => {
        setSelectedCourse(null);
        setEditingCourse(null);
        setCourseEditMode(null);
        setAdminPage(AdminPage.WorkflowGuides);
        onSelectWorkflow?.(category ? sopCategoryTarget(category) : '');
        showSopHome(category);
        if (onNavigate) onNavigate();
    };
    const openSopHome = () => openSop();

    const NavItem: React.FC<{ page: AdminPage; isSubItem?: boolean; nested?: boolean; label?: string; icon?: IconName; badge?: number }> = ({ page, isSubItem = false, nested = false, label, icon, badge }) => {
        if (collapsed && !isSubItem) {
            return (
                <a
                    href="#"
                    onClick={(e) => {
                        e.preventDefault();
                        setSelectedCourse(null);
                        setEditingCourse(null);
                        setCourseEditMode(null);
                        if (page === AdminPage.CreateNewClass) {
                            setEditingCourseRun(null);
                        }
                        setAdminPage(page);
                        if (onNavigate) onNavigate();
                    }}
                    className={`flex items-center justify-center rounded-md p-2 transition-colors ${adminPage === page
                        ? 'nav-item-active'
                        : 'text-on-surface hover:bg-surface-hover'
                        }`}
                    title={label || page}
                >
                    {icon && <Icon name={icon} className="w-5 h-5" />}
                    {typeof badge === 'number' && badge > 0 && (
                        <span className="absolute -mt-4 ml-3 inline-flex items-center justify-center min-w-[14px] h-[14px] px-1 rounded-full bg-red-600 text-[9px] font-bold text-white">
                            {badge > 99 ? '99+' : badge}
                        </span>
                    )}
                </a>
            );
        }

        if (collapsed && isSubItem) {
            return null;
        }

        return (
            <a
                href="#"
                onClick={(e) => {
                    e.preventDefault();
                    setSelectedCourse(null);
                    setEditingCourse(null);
                    setCourseEditMode(null);
                    if (page === AdminPage.CreateNewClass) {
                        setEditingCourseRun(null);
                    }
                    setAdminPage(page);
                    if (onNavigate) onNavigate();
                }}
                className={`flex items-center gap-2 rounded-md px-3 transition-colors font-medium ${
                    nested ? 'pl-12 py-1.5 text-xs' : isSubItem ? 'pl-8 py-2 text-sm' : 'py-2 text-sm'
                } ${adminPage === page
                        ? 'nav-item-active'
                        : 'text-on-surface hover:bg-surface-hover'
                    }`}
            >
                {icon && <Icon name={icon} className="w-4 h-4" />}
                <span className="flex-1 truncate">{label || page}</span>
                {typeof badge === 'number' && badge > 0 && (
                    <span
                        className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1.5 rounded-full bg-red-600 text-[10px] font-bold text-white"
                        title={`${badge} company application${badge === 1 ? '' : 's'} need attention`}
                    >
                        {badge > 99 ? '99+' : badge}
                    </span>
                )}
            </a>
        );
    };

    return (
        <nav className="space-y-6 p-4 bg-surface text-on-surface h-full">
            <NavItem page={AdminPage.Dashboard} label="Admin Dashboard" icon={IconName.Dashboard} />

            <NavItem page={AdminPage.Calendar} label="Admin Calendar" icon={IconName.Calendar} />

            <NavSection title="Class Management" icon={IconName.Briefcase} collapsed={collapsed} isOpen={openSections.classManagement} onToggle={() => toggleSection('classManagement')} onSelect={openClassManagementHub} active={isClassManagementHub}>
                <SubSection title="Classes" isOpen={openSections.cmClasses} onToggle={() => toggleSection('cmClasses')} onSelect={openClassManagementHub} active={isClassManagementHub}>
                    <NavItem page={AdminPage.OngoingClasses} label="Ongoing Classes" isSubItem />
                    <NavItem page={AdminPage.UpcomingClasses} label="Upcoming Classes" isSubItem />
                    <NavItem page={AdminPage.CompletedClasses} label="Completed Classes" isSubItem />
                </SubSection>
                <NavItem page={AdminPage.MasterList} label="Master List" isSubItem />
                <SubSection title="Learners / Trainers" isOpen={openSections.cmLearnersTrainers} onToggle={() => toggleSection('cmLearnersTrainers')}>
                    <NavItem page={AdminPage.AssignTrainer} label="Assign Trainer" isSubItem />
                    <NavItem page={AdminPage.ViewLearners} label="View Learners" isSubItem />
                    <NavItem page={AdminPage.AssignStudent} label="Assign Learners" isSubItem />
                    <NavItem page={AdminPage.SearchPastLearners} label="Search Past Learners" isSubItem />
                    <NavItem page={AdminPage.SearchTrainers} label="Search Trainers" isSubItem />
                </SubSection>
            </NavSection>

            <NavItem page={AdminPage.RescheduleCancel} label="Reschedule & Cancel" icon={IconName.Calendar} />

            <NavSection title="Direct Application" icon={IconName.FileText} collapsed={collapsed} isOpen={openSections.directApplication} onToggle={() => toggleSection('directApplication')}>
                <NavItem page={AdminPage.RetrieveDirectApplication} label="Retrieve Direct Application" isSubItem />
                <NavItem page={AdminPage.UploadDirectApplication} label="Upload Direct Application" isSubItem />
                <NavItem page={AdminPage.ViewDirectApplication} label="View Direct Application" isSubItem />
            </NavSection>

            <NavSection title="COMPANY APPLICATION" icon={IconName.Building} collapsed={collapsed} isOpen={openSections.companyApplication} onToggle={() => toggleSection('companyApplication')}>
                <a
                    href="#"
                    onClick={(e) => {
                        e.preventDefault();
                        setAdminPage(AdminPage.WorkflowGuides);
                        onSelectWorkflow?.('storefront-order-company');
                        if (onNavigate) onNavigate();
                    }}
                    className="flex items-center gap-2 rounded-md pl-8 py-2 text-sm font-medium text-on-surface-secondary hover:bg-surface-hover hover:text-on-surface transition-colors"
                    title="How Company Application works — step by step"
                >
                    <span className="flex-1 truncate">Workflow</span>
                </a>
                <NavItem page={AdminPage.UploadCompanyApplication} label="Upload Company Application" isSubItem />
                <NavItem page={AdminPage.CheckSupportingDocument} label="Check Supporting Document" isSubItem />
                <NavItem page={AdminPage.ViewCompanyApplication} label="View Company Application" isSubItem />
                <NavItem page={AdminPage.ViewSyncedEnrolments} label="All Synced Enrolments" isSubItem />
            </NavSection>

            <NavSection title="Individual Application" icon={IconName.FileText} collapsed={collapsed} isOpen={openSections.individualApplication} onToggle={() => toggleSection('individualApplication')}>
                <NavItem page={AdminPage.NonDaInvoice} label="Non-DA Invoice" isSubItem />
            </NavSection>

            <NavSection title="Enrolment" icon={IconName.Users} collapsed={collapsed} isOpen={openSections.enrolment} onToggle={() => toggleSection('enrolment')}>
                <NavItem page={AdminPage.UpcomingEnrolment} label="Upcoming Enrolment" isSubItem />
                <NavItem page={AdminPage.NewEnrolment} label="New Enrolment" isSubItem />
            </NavSection>

            <NavSection title="TPG Management" icon={IconName.Globe} collapsed={collapsed} isOpen={openSections.tpgManagement} onToggle={() => toggleSection('tpgManagement')}>
                <SubSection title="Course Run" isOpen={openSections.tpgCourseRun} onToggle={() => toggleSection('tpgCourseRun')}>
                    <NavItem page={AdminPage.ViewClassByDate} label="View Class By Date" isSubItem />
                    <NavItem page={AdminPage.CreateNewClass} label="Create New Class" isSubItem />
                    <NavItem page={AdminPage.SearchCourseRuns} label="Search Course Runs" isSubItem />
                    <NavItem page={AdminPage.ViewCourseRun} label="View Course Run" isSubItem />
                    <NavItem page={AdminPage.EditCourseRun} label="Edit Course Run" isSubItem />
                    <NavItem page={AdminPage.UploadCourseRuns} label="Upload Course Runs" isSubItem />
                    <NavItem page={AdminPage.DeleteCourseRun} label="Delete Course Run" isSubItem />
                    <NavItem page={AdminPage.WsqScheduleSync} label="WSQ Schedule Sync" isSubItem />
                    <NavItem page={AdminPage.DuplicateCourseRuns} label="Duplicate Course Runs" isSubItem />
                </SubSection>

                <SubSection title="Session" isOpen={openSections.tpgSession} onToggle={() => toggleSection('tpgSession')}>
                    <NavItem page={AdminPage.AddSessions} label="Add Sessions" isSubItem />
                    <NavItem page={AdminPage.CourseSessions} label="Course Sessions" isSubItem />
                </SubSection>

                <SubSection title="Enrolment" isOpen={openSections.tpgEnrolment} onToggle={() => toggleSection('tpgEnrolment')}>
                    <NavItem page={AdminPage.EnrollLearners} label="Enroll Learners" isSubItem />
                    <NavItem page={AdminPage.UploadEnrolments} label="Upload Enrolments" isSubItem />
                    <NavItem page={AdminPage.SearchEnrolment} label="Search Enrolment" isSubItem />
                    <NavItem page={AdminPage.ViewEnrolment} label="View Enrolment" isSubItem />
                    <NavItem page={AdminPage.UpdateEnrolment} label="Update Enrolment" isSubItem />
                    <NavItem page={AdminPage.CancelEnrolment} label="Cancel Enrolment" isSubItem />
                    <NavItem page={AdminPage.UpdateEnrolmentFees} label="Update Enrolment Fees" isSubItem />
                </SubSection>

                <SubSection title="Attendance" isOpen={openSections.tpgAttendance} onToggle={() => toggleSection('tpgAttendance')}>
                    <NavItem page={AdminPage.CourseSessionAttendance} label="Session Attendance" isSubItem />
                    <NavItem page={AdminPage.CheckAttendance} label="Check Attendance" isSubItem />
                    <NavItem page={AdminPage.PastAttendance} label="Past Attendance" isSubItem />
                </SubSection>

                <SubSection title="Assessment" isOpen={openSections.tpgAssessment} onToggle={() => toggleSection('tpgAssessment')}>
                    <NavItem page={AdminPage.SubmitAssessment} label="Submit Assessment" isSubItem />
                    <NavItem page={AdminPage.UpdateAssessment} label="Update Assessment" isSubItem />
                    <NavItem page={AdminPage.BulkUpdateAssessment} label="Bulk Update Assessment" isSubItem />
                    <NavItem page={AdminPage.SearchAssessments} label="Search Assessments" isSubItem />
                    <NavItem page={AdminPage.ViewAssessment} label="View Assessment" isSubItem />
                </SubSection>

                <SubSection title="Grant" isOpen={openSections.tpgGrant} onToggle={() => toggleSection('tpgGrant')}>
                    <NavItem page={AdminPage.GrantCalculator} label="Grant Calculator" isSubItem />
                    <NavItem page={AdminPage.SearchGrant} label="Search Grant" isSubItem />
                    <NavItem page={AdminPage.ViewGrantStatus} label="View Grant Status" isSubItem />
                </SubSection>
            </NavSection>

            <NavSection title="Course Management" icon={IconName.Courses} collapsed={collapsed} isOpen={openSections.courseManagement} onToggle={() => toggleSection('courseManagement')}>
                <NavItem page={AdminPage.ViewCourses} label="View Courses" isSubItem />
                <NavItem page={AdminPage.CourseImageGenerator} label="Course Image Generator" isSubItem />
                <NavItem page={AdminPage.ViewTrainers} label="View Trainers" isSubItem />
                <NavItem page={AdminPage.FundingValidity} label="Course Funding Validity" isSubItem />
            </NavSection>

            <NavSection title="Calendar & Crons" icon={IconName.Calendar} collapsed={collapsed} isOpen={openSections.calendar} onToggle={() => toggleSection('calendar')}>
                <NavItem page={AdminPage.Scheduler} label="Task Scheduler" isSubItem />
                <NavItem page={AdminPage.GoogleAutomations} label="Google Automations" isSubItem />
                <NavItem page={AdminPage.SchedulerSummary} label="Schedule Summary" isSubItem />
            </NavSection>

            <NavSection title="Certificate" icon={IconName.Award} collapsed={collapsed} isOpen={openSections.certificate} onToggle={() => toggleSection('certificate')}>
                <NavItem page={AdminPage.CreateCertificate} label="Create Certificate" isSubItem />
                <NavItem page={AdminPage.DeleteCertificate} label="Delete Certificate" isSubItem />
                <NavItem page={AdminPage.SendCertificateSG} label="Send Certificate (SG)" isSubItem />
                <NavItem page={AdminPage.SendCertificateGH} label="Send Certificate (GH)" isSubItem />
                <NavItem page={AdminPage.MicrosoftCertificate} label="Microsoft Certificate" isSubItem />
            </NavSection>

            <NavSection title="Agentic Workflows" icon={IconName.BookOpen} collapsed={collapsed} isOpen={openSections.workflowGuides} onToggle={() => toggleSection('workflowGuides')} onSelect={openSopHome} active={adminPage === AdminPage.WorkflowGuides}>
                <SubSection title="Admin" isOpen={openSections.wfAdmin} onToggle={() => toggleSection('wfAdmin')} onSelect={() => openSop('admin')}>
                    {[
                        { id: 'direct-application', label: 'Direct Application', icon: '📋' },
                        { id: 'storefront-order', label: 'Website Course Registration', icon: '🛒' },
                        { id: 'storefront-order-personal', label: 'Website Registration - Personal Subflow', icon: '👤' },
                        { id: 'storefront-order-company', label: 'Website Registration - Company Subflow', icon: '🏢' },
                        { id: 'enhanced-sfec', label: 'Enhanced SFEC Subflow', icon: '💳' },
                        { id: 'class-processes', label: 'Class Info Agentic Workflow', icon: '📅' },
                        { id: 'support-ticketing', label: 'Support Ticketing', icon: '🎫' },
                        { id: 'ssg-process-steps', label: 'SSG Process Steps', icon: '🏛️' },
                    ].map(item => (
                        <a key={item.id} href="#" onClick={(e) => { e.preventDefault(); setAdminPage(AdminPage.WorkflowGuides); onSelectWorkflow?.(item.id); if (onNavigate) onNavigate(); }} className="flex items-center gap-2 rounded-md px-3 py-2 ml-4 text-sm text-on-surface-secondary hover:bg-surface-hover hover:text-on-surface transition-colors">
                            <span className="text-sm">{item.icon}</span>
                            <span>{item.label}</span>
                        </a>
                    ))}
                </SubSection>
                <SubSection title="Training" isOpen={openSections.wfTraining} onToggle={() => toggleSection('wfTraining')} onSelect={() => openSop('training')}>
                    {[
                        { id: 'lesson-delivery', label: 'Lesson Delivery and Assessment', icon: '📚' },
                        { id: 'trainer-invitation', label: 'Trainer Assignment Agentic Flow', icon: '📨' },
                        { id: 'trainer-assignment-subflow', label: 'Trainer Assignment Subflow', icon: '🔁' },
                        { id: 'trainer-ranking-subflow', label: 'Trainer Ranking Subflow', icon: '⭐' },
                        { id: 'certificate', label: 'Certificate Subflow', icon: '🎓' },
                    ].map(item => (
                        <a key={item.id} href="#" onClick={(e) => { e.preventDefault(); setAdminPage(AdminPage.WorkflowGuides); onSelectWorkflow?.(item.id); if (onNavigate) onNavigate(); }} className="flex items-center gap-2 rounded-md px-3 py-2 ml-4 text-sm text-on-surface-secondary hover:bg-surface-hover hover:text-on-surface transition-colors">
                            <span className="text-sm">{item.icon}</span>
                            <span>{item.label}</span>
                        </a>
                    ))}
                </SubSection>
                <SubSection title="Finance" isOpen={openSections.wfFinance} onToggle={() => toggleSection('wfFinance')} onSelect={() => openSop('finance')}>
                    {[
                        { id: 'billing-history', label: 'Billing History', icon: '💰' },
                        { id: 'proforma-invoice', label: 'Proforma Invoice', icon: '🧾' },
                        { id: 'personal-invoice', label: 'Personal Invoice', icon: '📄' },
                        { id: 'company-invoice', label: 'Company Invoice', icon: '🏢' },
                        { id: 'receipt', label: 'Receipt', icon: '🧾' },
                    ].map(item => (
                        <a key={item.id} href="#" onClick={(e) => { e.preventDefault(); setAdminPage(AdminPage.WorkflowGuides); onSelectWorkflow?.(item.id); if (onNavigate) onNavigate(); }} className="flex items-center gap-2 rounded-md px-3 py-2 ml-4 text-sm text-on-surface-secondary hover:bg-surface-hover hover:text-on-surface transition-colors">
                            <span className="text-sm">{item.icon}</span>
                            <span>{item.label}</span>
                        </a>
                    ))}
                </SubSection>
            </NavSection>

            <NavItem page={AdminPage.SoftwareCredentials} label="Software Credentials" icon={IconName.Shield} />

            <NavSection title="Reference Links" icon={IconName.Link} collapsed={collapsed} isOpen={openSections.referenceLinks} onToggle={() => toggleSection('referenceLinks')}>
                {REFERENCE_LINKS.map(({ key, label }) => {
                    const url = (trainingProviderProfile?.integrations as any)?.[key];
                    if (!url) return null;
                    return (
                        <a
                            key={key}
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center rounded-md px-3 py-2 text-sm font-medium transition-colors pl-8 text-on-surface-secondary hover:bg-surface-hover hover:text-on-surface"
                        >
                            {label}
                            <svg className="w-3 h-3 ml-1.5 opacity-50" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                            </svg>
                        </a>
                    );
                })}
                <a
                    href="https://alfredang.github.io/microsoftredeemcode/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center rounded-md px-3 py-2 text-sm font-medium transition-colors pl-8 text-on-surface-secondary hover:bg-surface-hover hover:text-on-surface"
                >
                    MS Redeem Code
                    <svg className="w-3 h-3 ml-1.5 opacity-50" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                    </svg>
                </a>
            </NavSection>

            <NavSection title="Useful Links" icon={IconName.ExternalLink} collapsed={collapsed} isOpen={openSections.usefulLinks} onToggle={() => toggleSection('usefulLinks')}>
                {[
                    { label: 'TMS Documentation', href: 'https://alfredang.github.io/AI-LMS-TMS/' },
                    { label: 'SSG Process Steps', href: 'https://alfredang.github.io/ssgwsqprocess/index.html' },
                    { label: 'TPGateway', href: 'https://www.tpgateway.gov.sg/' },
                    { label: 'MySkillsFuture Portal', href: 'https://www.myskillsfuture.gov.sg/content/portal/en/index.html' },
                    { label: 'SF for Business', href: 'https://skillsfuture.gobusiness.gov.sg/' },
                    { label: 'Skills Framework', href: 'https://www.tpgateway.gov.sg/plan-courses/skills-framework' },
                    { label: 'SSG Circular', href: 'https://www.tpgateway.gov.sg/resources/announcements-and-circulars' },
                    { label: 'Corppass', href: 'https://www.corppass.gov.sg/portal' },
                    { label: 'SSG API Portal', href: 'https://ssg-api-portal.vercel.app/' },
                    { label: 'SSG Developer', href: 'https://developer.ssg-wsg.gov.sg/webapp/home' },
                    { label: 'TRAQOM', href: 'https://ssgtraqom.qualtrics.com/login' },
                ].map(({ label, href }) => (
                    <a
                        key={label}
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center rounded-md px-3 py-2 text-sm font-medium transition-colors pl-8 text-on-surface-secondary hover:bg-surface-hover hover:text-on-surface"
                    >
                        {label}
                        <svg className="w-3 h-3 ml-1.5 opacity-50" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                        </svg>
                    </a>
                ))}
                {USEFUL_LINKS.map(({ key, label }) => {
                    const url = (trainingProviderProfile?.integrations as any)?.[key];
                    if (!url) return null;
                    return (
                        <a
                            key={key}
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center rounded-md px-3 py-2 text-sm font-medium transition-colors pl-8 text-on-surface-secondary hover:bg-surface-hover hover:text-on-surface"
                        >
                            {label}
                            <svg className="w-3 h-3 ml-1.5 opacity-50" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                            </svg>
                        </a>
                    );
                })}
            </NavSection>

            <NavSection title="Support Tickets" icon={IconName.Help} collapsed={collapsed} isOpen={openSections.supportTickets} onToggle={() => toggleSection('supportTickets')}>
                <NavItem page={AdminPage.SupportTickets} label="View All Tickets" isSubItem />
                <NavItem page={AdminPage.SigninRequests} label="Sign-in Requests" isSubItem />
            </NavSection>



        </nav>
    );
};

export default AdminSidebar;
