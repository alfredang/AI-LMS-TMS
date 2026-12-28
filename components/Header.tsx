import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useLms } from '@contexts/LmsContext';
import { View, UserRole, AdminPage, TrainerPage, DeveloperPage } from '@app-types';
import { Icon, IconName } from './ui/Icon';
import { getFileUrl } from '@/lib/urlHelpers';
import AdminSearchPalette from './admin/AdminSearchPalette';
import FinanceSearchPalette from './finance/FinanceSearchPalette';
import TrainingProviderSearchPalette from './training-provider/TrainingProviderSearchPalette';
import UserAvatar from './common/UserAvatar';
import HeaderThemeToggle from './common/HeaderThemeToggle';
import AppStoreBadges from './common/AppStoreBadges';

// ── Live SGT clock ───────────────────────────────────────────────────────────
// Two-line compact clock shown in the header next to the profile picture.
// Renders in Asia/Singapore regardless of the browser's local timezone so
// the display is consistent with every scheduler / log timestamp in the app.
// Ticks every 15 seconds — we don't show seconds, so a minute-aligned tick is
// enough and a 15s cadence makes the minute roll-over feel instant.
const SgtClock: React.FC = () => {
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    const tick = () => setNow(new Date());
    const intervalId = setInterval(tick, 15_000);
    return () => clearInterval(intervalId);
  }, []);

  const { dateStr, timeStr } = useMemo(() => {
    // Weekday + day + month in SGT, e.g. "Sat 11 Apr"
    const dateStr = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Singapore',
      weekday: 'short',
      day: '2-digit',
      month: 'short',
    }).format(now);
    // 12-hour format with AM/PM, e.g. "12:33 AM"
    const timeStr = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Singapore',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(now);
    return { dateStr, timeStr };
  }, [now]);

  return (
    <div
      className="hidden sm:flex flex-col items-end leading-tight select-none pl-1"
      title="Current Singapore Time (GMT+8)"
    >
      <span className="text-xs text-on-surface whitespace-nowrap">
        {dateStr}
      </span>
      <span className="text-xs font-bold tabular-nums text-on-surface whitespace-nowrap">
        {timeStr}
      </span>
    </div>
  );
};

// Helper to get display name for a role
const getRoleDisplayName = (role: UserRole): string => {
  switch (role) {
    case UserRole.Learner: return 'Learner';
    case UserRole.Trainer: return 'Trainer';
    case UserRole.Developer: return 'Developer';
    case UserRole.Admin: return 'Admin';
    case UserRole.Finance: return 'Finance';
    case UserRole.Payroll: return 'Payroll';
    case UserRole.TrainingProvider: return 'Training Provider';
    default: return role;
  }
};

// Helper to get role icon — line icons from the same set as the sidebar (no emoji)
const getRoleIcon = (role: UserRole): IconName => {
  switch (role) {
    case UserRole.Learner: return IconName.GraduationCap;
    case UserRole.Trainer: return IconName.Presentation;
    case UserRole.Developer: return IconName.BookOpen;
    case UserRole.Admin: return IconName.Shield;
    case UserRole.Finance: return IconName.DollarSign;
    case UserRole.Payroll: return IconName.Calculator;
    case UserRole.TrainingProvider: return IconName.Building;
    default: return IconName.User;
  }
};

// Role switcher dropdown component
const RoleSwitcher: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { role, userRoles, switchRole } = useLms();

  const handleRoleSwitch = async (newRole: UserRole) => {
    if (newRole !== role) {
      try {
        await switchRole(newRole);
      } catch (error) {
        console.error('Failed to switch role:', error);
      }
    }
    onClose();
  };

  return (
    <div className="absolute top-full right-0 mt-2 w-56 bg-surface rounded-lg shadow-2xl z-50 border border-default overflow-hidden">
      <div className="px-3 py-2 bg-surface-elevated border-b border-default">
        <p className="text-xs font-medium text-on-surface-secondary uppercase tracking-wider">Switch Role</p>
      </div>
      <div className="p-2">
        {userRoles.map((r) => (
          <button
            key={r}
            onClick={() => handleRoleSwitch(r)}
            className={`w-full flex items-center space-x-3 px-3 py-2.5 text-sm rounded-md transition-colors ${r === role
              ? 'bg-primary/10 text-primary font-semibold'
              : 'text-on-surface-secondary hover:bg-surface-hover'
              }`}
          >
            <Icon name={getRoleIcon(r)} className={`w-5 h-5 flex-shrink-0 ${r === role ? 'text-primary' : 'text-muted'}`} />
            <span>{getRoleDisplayName(r)}</span>
            {r === role && (
              <svg className="w-4 h-4 ml-auto text-primary" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
              </svg>
            )}
          </button>
        ))}
      </div>
    </div>
  );
};

const ProfileDropdown: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { logout, handleNavigation, role } = useLms();

  const profileLabel = role === UserRole.TrainingProvider ? 'Company Setting' : 'My Profile';
  const menuItems = [
    { label: profileLabel, icon: IconName.MyAccount, view: View.Profile },
    ...(role === UserRole.Learner ? [
      { label: 'Grant Calculator', icon: IconName.Calculator, view: View.GrantCalculator },
      { label: 'Billing History', icon: IconName.DollarSign, view: View.BillingHistory },
      { label: 'Certificate History', icon: IconName.Award, view: View.CertificateHistory },
    ] : []),
    { label: 'Help and Support', icon: IconName.Help, view: View.HelpAndSupport },
  ];

  return (
    <div className="dropdown-panel absolute top-full right-0 mt-2 w-60 z-50 overflow-hidden">
      <div className="p-2">
        {menuItems.map(item => (
          <a
            href="#"
            key={item.label}
            onClick={(e) => {
              e.preventDefault();
              if (item.view) {
                handleNavigation(item.view);
              } else {
                alert(`${item.label} clicked`);
              }
              onClose();
            }}
            className="dropdown-item">
            <Icon name={item.icon} className="w-5 h-5" />
            <span>{item.label}</span>
          </a>
        ))}
        <button onClick={logout} className="dropdown-item">
          <Icon name={IconName.Logout} className="w-5 h-5" />
          <span>Logout</span>
        </button>
      </div>
    </div>
  );
};

const Header: React.FC = () => {
  const { role, userRoles, currentView, adminPage, trainerPage, developerPage, financePage, setFinancePage, handleNavigation, setAdminPage, setTrainerPage, setDeveloperPage, setSelectedCourse, setEditingCourse, setCourseEditMode, resetCreateView, resetAdminView, trainingProviderProfile, currentUserProfile, logout } = useLms();
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isRoleSwitcherOpen, setIsRoleSwitcherOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);
  const roleSwitcherRef = useRef<HTMLDivElement>(null);

  // Check if user has multiple roles
  const hasMultipleRoles = userRoles.length > 1;
  const isAdmin = role === UserRole.Admin;
  const isFinance = role === UserRole.Finance;
  const isTrainingProvider = role === UserRole.TrainingProvider;
  const showSearchBar = isAdmin || isFinance || isTrainingProvider;
  const searchPlaceholder = isAdmin
    ? 'Search functions, e.g. cancel enrolment'
    : isFinance
      ? 'Search functions, e.g. cancel claim'
      : 'Search functions, e.g. company setting';

  // Cmd/Ctrl+K opens the function search (admin & finance)
  useEffect(() => {
    if (!showSearchBar) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsSearchOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showSearchBar]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(event.target as Node)) {
        setIsProfileOpen(false);
      }
      if (roleSwitcherRef.current && !roleSwitcherRef.current.contains(event.target as Node)) {
        setIsRoleSwitcherOpen(false);
      }
    };

    if (isProfileOpen || isRoleSwitcherOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isProfileOpen, isRoleSwitcherOpen]);

  // The Class Management hub (top nav) and the three class lists it opens.
  const classManagementPages = [AdminPage.ClassManagement, AdminPage.OngoingClasses, AdminPage.UpcomingClasses, AdminPage.CompletedClasses];
  const isClassManagementActive = currentView === View.Admin && classManagementPages.includes(adminPage);
  const isAdminCalendarActive = currentView === View.Admin && adminPage === AdminPage.Calendar;
  const tpgManagementPages = [
    AdminPage.TpgDirectApplication,
    AdminPage.TpgCourseRun,
    AdminPage.TpgCourseSession,
    AdminPage.TpgEnrollment,
    AdminPage.TpgGrant,
    AdminPage.TpgAttendance,
    AdminPage.TpgAssessment,
    AdminPage.TpgClaims,
    AdminPage.RetrieveDirectApplication,
    AdminPage.UploadDirectApplication,
    AdminPage.ViewDirectApplication,
    AdminPage.UpdateDirectApplication,
    AdminPage.CompanyApplication,
    AdminPage.UploadCompanyApplication,
    AdminPage.ViewCompanyApplication,
    AdminPage.SearchCourseRuns,
    AdminPage.ViewCourseRun,
    AdminPage.EditCourseRun,
    AdminPage.UploadCourseRuns,
    AdminPage.DeleteCourseRun,
    AdminPage.AddSessions,
    AdminPage.CourseSessionTiming,
    AdminPage.CourseSessions,
    AdminPage.CourseSessionAttendance,
    AdminPage.UploadEnrolments,
    AdminPage.SearchEnrolment,
    AdminPage.PaymentReceipt,
    AdminPage.ViewEnrolment,
    AdminPage.UpdateEnrolment,
    AdminPage.CancelEnrolment,
    AdminPage.UpdateEnrolmentFees,
    AdminPage.ApplyNewGrant,
    AdminPage.SearchGrant,
    AdminPage.ViewGrantStatus,
    AdminPage.CheckAttendance,
    AdminPage.SubmitAssessment,
    AdminPage.UpdateAssessment,
    AdminPage.SearchAssessments,
    AdminPage.ViewAssessment,
    AdminPage.ApplyNewClaim,
  ];

  // Finance: the TPG Management hub and every TPG page under it.
  const isFinanceTpgActive = currentView === View.Dashboard && typeof financePage === 'string' && financePage.startsWith('tpg');
  const centerHubActive = isFinance ? isFinanceTpgActive : isClassManagementActive;

  const isAdminPageActive = (item: any) => {
    if (currentView !== View.Admin || !('page' in item)) return false;
    if (item.label === 'Admin Dashboard') return adminPage === AdminPage.Dashboard;
    if (item.label === 'Class Management') return classManagementPages.includes(adminPage) || adminPage === AdminPage.ClassManagement;
    if (item.label === 'TPG Management') return tpgManagementPages.includes(adminPage) || adminPage === AdminPage.TpgManagement;
    return false;
  }

  const navConfig = {
    [UserRole.Learner]: [
      { view: View.Courses, label: 'My Classes', icon: IconName.BookOpen },
    ],
    [UserRole.Trainer]: [
      { view: View.Dashboard, label: 'My Classes', icon: IconName.BookOpen, trainerPage: TrainerPage.MyClasses },
      { view: View.Dashboard, label: 'Timer', icon: IconName.Clock, href: 'https://alfredang.github.io/musical-timer-countdown/' },
      { view: View.Dashboard, label: 'Whiteboard', icon: IconName.Edit, href: 'https://alfredang.github.io/whiteboard/' },
      { view: View.Dashboard, label: 'Poll', icon: IconName.Analytics, href: 'https://alfredang.github.io/livepoll/' },
    ],
    [UserRole.Developer]: [
      { view: View.Dashboard, label: 'Course Management', icon: IconName.Courses, developerPage: DeveloperPage.CourseList },
    ],
    [UserRole.Admin]: [
      { view: View.Admin, label: 'Admin Dashboard', icon: IconName.Admin, page: AdminPage.Dashboard },
      { view: View.Admin, label: 'Class Management', icon: IconName.Courses, page: AdminPage.ClassManagement },
      { view: View.Admin, label: 'TPG Management', icon: IconName.DollarSign, page: AdminPage.TpgManagement },
    ],
    [UserRole.Finance]: [
      { view: View.Dashboard, label: 'Financial Dashboard', icon: IconName.DollarSign, financePage: 'dashboard' },
      { view: View.Dashboard, label: 'TPG Management', icon: IconName.Settings, financePage: 'tpgManagement' },
      { view: View.Dashboard, label: 'Claim Management', icon: IconName.ClipboardCheck, financePage: 'claimManagement' },
    ],
    [UserRole.Payroll]: [],
    [UserRole.TrainingProvider]: [
      { view: View.Dashboard, label: 'Training Dashboard', icon: IconName.Dashboard },
      { view: View.Profile, label: 'Company Setting', icon: IconName.MyAccount },
      { view: View.Scheduler, label: 'Task Scheduler', icon: IconName.Calendar },
    ]
  };

  const navItems = navConfig[role];
  // A role with more than two links (Trainer) shows their labels on wide screens only; the icons carry a tooltip.
  const navLabelClass = navItems.length > 2 ? 'hidden xl:inline' : 'hidden lg:inline';

  return (
    <header className="bg-surface shadow-sm sticky top-0 z-30">
      <div className="w-full px-3 sm:px-4 lg:px-6">
        {/* The centre and the actions keep their own width; the company name gives way first (it truncates), so nothing overlaps on a narrow screen. With room to spare the two outer columns are equal and the centre sits in the middle. */}
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(max-content,1fr)] items-center gap-x-2 h-14 sm:h-16">
          {/* Left Section: Logo + Company Name */}
          <div className="flex items-center space-x-2 sm:space-x-3 min-w-0">
            <img
              src={trainingProviderProfile?.companyLogoUrl ? (trainingProviderProfile.companyLogoUrl.startsWith('http') ? trainingProviderProfile.companyLogoUrl : getFileUrl(trainingProviderProfile.companyLogoUrl)) : '/images/default-company-logo.png'}
              alt="Company Logo"
              className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg object-cover flex-shrink-0"
            />
            <span
              className="text-base sm:text-lg 2xl:text-xl font-bold text-on-surface hidden sm:block truncate"
              title={trainingProviderProfile?.companyShortname || trainingProviderProfile?.companyName || undefined}
            >
              {trainingProviderProfile?.companyShortname || trainingProviderProfile?.companyName || 'Training Provider'}
            </span>
          </div>

          {/* Center Section: Admin and Finance get their hub link and the app store badges (function search on ⌘K); Training Provider a search bar; other roles keep their nav. */}
          {isAdmin || isFinance ? (
            /* Admin: Class Management; Finance: TPG Management. Then the tenant's mobile app store badges in place of the search bar; the function search stays on ⌘K. */
            <div className="flex items-center justify-center gap-1.5 px-2">
              <a
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  if (isFinance) {
                    setFinancePage('tpgManagement');
                    handleNavigation(View.Dashboard);
                    return;
                  }
                  setSelectedCourse(null);
                  setEditingCourse(null);
                  setCourseEditMode(null);
                  setAdminPage(AdminPage.ClassManagement);
                  handleNavigation(View.Admin);
                }}
                title={isFinance ? 'TPG Management' : 'Class Management'}
                aria-current={centerHubActive ? 'page' : undefined}
                className={`flex items-center gap-1.5 px-2.5 xl:px-3 py-2 rounded-md text-xs xl:text-sm font-medium transition-colors whitespace-nowrap ${centerHubActive
                  ? 'text-primary bg-surface-elevated'
                  : 'text-on-surface hover:bg-surface-elevated hover:text-primary'
                  }`}
              >
                <Icon name={isFinance ? IconName.Globe : IconName.Briefcase} className="w-4 h-4 sm:w-5 sm:h-5 flex-shrink-0" />
                <span className="hidden lg:inline">{isFinance ? 'TPG Management' : 'Class Management'}</span>
              </a>
              {/* Admin only: the Admin Calendar, right of Class Management. */}
              {isAdmin && (
                <a
                  href="#"
                  onClick={(e) => {
                    e.preventDefault();
                    setSelectedCourse(null);
                    setEditingCourse(null);
                    setCourseEditMode(null);
                    setAdminPage(AdminPage.Calendar);
                    handleNavigation(View.Admin);
                  }}
                  title="Admin Calendar"
                  aria-current={isAdminCalendarActive ? 'page' : undefined}
                  className={`flex items-center gap-1.5 px-2.5 xl:px-3 py-2 rounded-md text-xs xl:text-sm font-medium transition-colors whitespace-nowrap ${isAdminCalendarActive
                    ? 'text-primary bg-surface-elevated'
                    : 'text-on-surface hover:bg-surface-elevated hover:text-primary'
                    }`}
                >
                  <Icon name={IconName.Calendar} className="w-4 h-4 sm:w-5 sm:h-5 flex-shrink-0" />
                  <span className="hidden lg:inline">Admin Calendar</span>
                </a>
              )}
              <AppStoreBadges
                iosUrl={trainingProviderProfile?.mobileAppIosUrl}
                androidUrl={trainingProviderProfile?.mobileAppAndroidUrl}
                size="outline"
                labelFrom="xl"
                className="hidden md:flex !flex-nowrap !gap-1.5"
              />
            </div>
          ) : showSearchBar ? (
            <div className="flex items-center justify-center px-2 w-[min(36rem,40vw)]">
              <button
                onClick={() => setIsSearchOpen(true)}
                title="Search functions (⌘K)"
                aria-label="Search functions"
                className="flex items-center gap-2 w-full max-w-xl px-3 sm:px-4 py-2 bg-surface-elevated hover:bg-surface-hover rounded-full text-sm font-medium text-on-surface-secondary transition-colors border border-default"
              >
                <Icon name={IconName.Search} className="w-4 h-4 flex-shrink-0" />
                <span className="flex-1 text-left truncate">{searchPlaceholder}</span>
                <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono text-on-surface-secondary border border-default rounded">⌘K</kbd>
              </button>
            </div>
          ) : (
          <nav className="flex items-center justify-center space-x-0.5 sm:space-x-1 2xl:space-x-2">
            {navItems.map(item => {
              // External link (opens in new tab)
              if ('href' in item && item.href) {
                return (
                  <a
                    key={item.label}
                    href={item.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={item.label}
                    className="flex items-center justify-center space-x-1 px-2 sm:px-2.5 2xl:px-3 py-2 rounded-md text-xs xl:text-sm font-medium transition-colors whitespace-nowrap text-on-surface hover:bg-surface-elevated hover:text-primary"
                  >
                    <Icon name={item.icon} className="w-4 h-4 sm:w-5 sm:h-5 flex-shrink-0" />
                    <span className={navLabelClass}>{item.label}</span>
                  </a>
                );
              }

              // Role-specific page navigation
              const isTrainerItem = 'trainerPage' in item && item.trainerPage;
              const isDeveloperItem = 'developerPage' in item && item.developerPage;
              const isFinanceItem = 'financePage' in item && item.financePage;
              const isActive = isTrainerItem
                ? trainerPage === item.trainerPage
                : isDeveloperItem
                  ? developerPage === item.developerPage
                  : isFinanceItem
                    ? financePage === item.financePage
                    : (role === UserRole.Admin && isAdminPageActive(item)) || (role !== UserRole.Admin && currentView === item.view);

              return (
                <a
                  key={item.label}
                  href="#"
                  onClick={(e) => {
                    e.preventDefault();

                    if (isTrainerItem) {
                      setSelectedCourse(null);
                      setTrainerPage(item.trainerPage);
                      handleNavigation(View.Dashboard);
                      return;
                    }

                    if (isDeveloperItem) {
                      setSelectedCourse(null);
                      setDeveloperPage(item.developerPage);
                      handleNavigation(View.Dashboard);
                      return;
                    }

                    if (role === UserRole.Admin && 'page' in item) {
                      if (item.page === AdminPage.Dashboard) {
                        resetAdminView();
                      }
                      setAdminPage(item.page);
                    }

                    if (role === UserRole.Finance && 'financePage' in item) {
                      setFinancePage(item.financePage);
                    }

                    if (item.view === View.Create && currentView === item.view) {
                      resetCreateView();
                    } else {
                      handleNavigation(item.view);
                    }
                  }}
                  title={item.label}
                  className={`flex items-center justify-center space-x-1 px-2 sm:px-2.5 2xl:px-3 py-2 rounded-md text-xs xl:text-sm font-medium transition-colors whitespace-nowrap ${isActive
                    ? 'text-primary'
                    : 'text-on-surface hover:bg-surface-elevated hover:text-primary'
                    }`}
                >
                  <Icon name={item.icon} className="w-4 h-4 sm:w-5 sm:h-5 flex-shrink-0" />
                  <span className={navLabelClass}>{item.label}</span>
                </a>
              );
            })}
            {/* Learners, trainers and developers: the tenant's mobile app store badges (only the stores configured; lib/mobileAppLinks.ts). */}
            {(role === UserRole.Learner || role === UserRole.Trainer || role === UserRole.Developer) && (
              <AppStoreBadges
                iosUrl={trainingProviderProfile?.mobileAppIosUrl}
                androidUrl={trainingProviderProfile?.mobileAppAndroidUrl}
                size="outline"
                labelFrom={role === UserRole.Trainer ? '2xl' : 'xl'}
                className="hidden md:flex !flex-nowrap !gap-1.5 pl-1 sm:pl-2"
              />
            )}
          </nav>
          )}

          {/* Right Section: Actions */}
          <div className="flex items-center justify-end space-x-1.5 sm:space-x-2">

            {/* Light / dark switch (all roles); System is on the profile page */}
            <HeaderThemeToggle />

            {/* Role Switcher - only show if user has multiple roles */}
            {hasMultipleRoles && (
              <div className="relative" ref={roleSwitcherRef}>
                <button
                  onClick={() => setIsRoleSwitcherOpen(prev => !prev)}
                  className="view-as-pill"
                  title="Switch Role"
                >
                  <Icon name={IconName.Eye} className="w-3.5 h-3.5 sm:w-4 sm:h-4 flex-shrink-0" />
                  <span className="hidden md:inline text-xs">View As:</span>
                  <span className="font-semibold text-on-surface truncate max-w-[80px] sm:max-w-none">{getRoleDisplayName(role)}</span>
                  <svg className={`w-3 h-3 sm:w-4 sm:h-4 transition-transform flex-shrink-0 ${isRoleSwitcherOpen ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
                {isRoleSwitcherOpen && <RoleSwitcher onClose={() => setIsRoleSwitcherOpen(false)} />}
              </div>
            )}

            {/* Profile Button (all roles) */}
            <div className="relative" ref={profileRef}>
              <button
                onClick={() => setIsProfileOpen(prev => !prev)}
                aria-label="Open profile menu"
                aria-expanded={isProfileOpen}
                className="flex rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                <UserAvatar name={currentUserProfile?.name} imageUrl={currentUserProfile?.profilePictureUrl} className="w-8 h-8 sm:w-10 sm:h-10" />
              </button>
              {isProfileOpen && <ProfileDropdown onClose={() => setIsProfileOpen(false)} />}
            </div>

            {/* Live SGT clock — sits at the far right of the header, right-aligned */}
            <SgtClock />
          </div>
        </div>
      </div>
      {isAdmin && <AdminSearchPalette isOpen={isSearchOpen} onClose={() => setIsSearchOpen(false)} />}
      {isFinance && <FinanceSearchPalette isOpen={isSearchOpen} onClose={() => setIsSearchOpen(false)} />}
      {isTrainingProvider && <TrainingProviderSearchPalette isOpen={isSearchOpen} onClose={() => setIsSearchOpen(false)} />}
    </header>
  );
};

export default Header;
