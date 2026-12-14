import React, { useEffect, useState } from 'react';
import Header from '../components/Header';
import Footer from '../components/Footer';
import { Icon, IconName } from '../components/ui/Icon';
import { useAppVersion } from '@hooks/useAppVersion';
import { useLms } from '../contexts/LmsContext';
import { View } from '@app-types';
import CourseList from '../components/CourseList';
import MyCalendarView from '../components/MyCalendarView';
import { ProfilePage } from '@components/ProfilePage';
import { CourseDetail } from '../components/CourseDetail';
import HelpAndSupportView from '../components/HelpAndSupportView';
import BillingHistoryView from '../components/BillingHistoryView';
import CertificateHistoryView from '../components/CertificateHistoryView';
import LearnerGrantCalculatorView from '../components/LearnerGrantCalculatorView';
import BrowseCoursesView from '../components/learner/BrowseCoursesView';
import ToolsMenu from '../components/ToolsMenu';
// Tools card pages shared with the trainer role (all static card grids).
import EdToolsPage from '../components/trainer/EdToolsPage';
import ProjectMgtToolsPage from '../components/trainer/ProjectMgtToolsPage';
import ProblemSolvingToolsPage from '../components/trainer/ProblemSolvingToolsPage';
import CyberSecurityToolsPage from '../components/trainer/CyberSecurityToolsPage';
import FinanceToolsPage from '../components/trainer/FinanceToolsPage';
import HRToolsPage from '../components/trainer/HRToolsPage';
import DataAnalyticsToolsPage from '../components/trainer/DataAnalyticsToolsPage';
import MLToolsPage from '../components/trainer/MLToolsPage';
import StatToolsPage from '../components/trainer/StatToolsPage';
import DoeToolsPage from '../components/trainer/DoeToolsPage';
import SpcToolsPage from '../components/trainer/SpcToolsPage';
import SustainabilityToolsPage from '../components/trainer/SustainabilityToolsPage';
import NetworkingToolsPage from '../components/trainer/NetworkingToolsPage';
import K8sToolsPage from '../components/trainer/K8sToolsPage';
import BlockchainToolsPage from '../components/trainer/BlockchainToolsPage';
import QuantumToolsPage from '../components/trainer/QuantumToolsPage';
import DesignToolsPage from '../components/trainer/DesignToolsPage';
import AgenticAIToolsPage from '../components/trainer/AgenticAIToolsPage';
import VirtualToolsPage from '../components/trainer/VirtualToolsPage';

// Tools card page per sidebar TOOL_GROUPS key (components/toolsData.ts).
// Groups without an entry (e.g. GenAI Tools) just expand their links.
const TOOLS_PAGES: Record<string, React.FC> = {
  edTools: EdToolsPage,
  projectMgt: ProjectMgtToolsPage,
  sixSigma: ProblemSolvingToolsPage,
  cyberSecurity: CyberSecurityToolsPage,
  finance: FinanceToolsPage,
  hr: HRToolsPage,
  dataAnalytics: DataAnalyticsToolsPage,
  ml: MLToolsPage,
  stat: StatToolsPage,
  doe: DoeToolsPage,
  spc: SpcToolsPage,
  sustainability: SustainabilityToolsPage,
  networking: NetworkingToolsPage,
  k8s: K8sToolsPage,
  blockchain: BlockchainToolsPage,
  quantum: QuantumToolsPage,
  design: DesignToolsPage,
  agenticAi: AgenticAIToolsPage,
  virtual: VirtualToolsPage,
};

interface NavItem {
  view: View;
  label: string;
  icon: IconName;
  href?: string;
}

const sidebarItems: NavItem[] = [
  { view: View.Courses, label: 'My Classes', icon: IconName.Courses },
  { view: View.Calendar, label: 'Learner Calendar', icon: IconName.Calendar },
  // My Profile stays in the header's profile menu.
  { view: View.BrowseCourses, label: 'Browse Courses', icon: IconName.Search },
  { view: View.GrantCalculator, label: 'Grant Calculator', icon: IconName.Calculator },
  { view: View.BillingHistory, label: 'Billing History', icon: IconName.DollarSign },
  { view: View.CertificateHistory, label: 'Certificate History', icon: IconName.Award },
];

const LearnerLayout: React.FC = () => {
  const { currentView, selectedCourse, handleNavigation } = useLms();
  const appVersion = useAppVersion();
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  // On a phone the open sidebar covers the page: start with the icon rail.
  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) setIsSidebarOpen(false);
  }, []);
  // Which sidebar tools group's card page is shown when currentView === View.Tools
  const [toolsGroup, setToolsGroup] = useState<string | null>(null);

  const navigateTo = (view: View) => {
    handleNavigation(view);
  };

  const handleToolsGroupSelect = (key: string) => {
    if (TOOLS_PAGES[key]) {
      setToolsGroup(key);
      handleNavigation(View.Tools);
    }
  };

  const renderContent = () => {
    if (selectedCourse) {
      return <CourseDetail />;
    }

    switch (currentView) {
      case View.Profile:
        return <ProfilePage />;
      case View.HelpAndSupport:
        return <HelpAndSupportView />;
      case View.BrowseCourses:
        return <BrowseCoursesView />;
      case View.GrantCalculator:
        return <LearnerGrantCalculatorView />;
      case View.BillingHistory:
        return <BillingHistoryView />;
      case View.CertificateHistory:
        return <CertificateHistoryView />;
      case View.Calendar:
        return <MyCalendarView role="learner" />;
      case View.EdTools:
        return <EdToolsPage />;
      case View.Tools: {
        const ToolsPage = toolsGroup ? TOOLS_PAGES[toolsGroup] : undefined;
        return ToolsPage ? <ToolsPage /> : <CourseList />;
      }
      case View.Courses:
      case View.Dashboard:
      default:
        return <CourseList />;
    }
  };

  const activeClass = 'nav-item-active font-semibold';
  const inactiveClass = 'text-on-surface hover:bg-surface-hover';

  return (
    <div className="min-h-screen flex flex-col bg-background font-sans text-on-surface">
      <Header />

      {/* Main Layout Container */}
      <div className="flex flex-1">
        {/* Sidebar: icon rail when collapsed, full panel when expanded */}
        <div className="flex flex-shrink-0">
          <aside className={`${isSidebarOpen ? 'w-64' : 'w-14'} bg-surface border-r border-default flex flex-col h-[calc(100vh-64px)] sticky top-[64px] transition-all duration-200`}>
            {/* Toggle arrow at top */}
            <div className={`flex ${isSidebarOpen ? 'justify-end' : 'justify-center'} px-2 py-2 border-b border-default`}>
              <button
                onClick={() => setIsSidebarOpen(prev => !prev)}
                className="p-1 text-muted hover:text-on-surface transition-colors"
                title={isSidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
              >
                <svg className={`w-5 h-5 transition-transform ${isSidebarOpen ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                </svg>
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-2 py-4 space-y-1" style={{ scrollbarWidth: 'none' }}>
              {sidebarItems.map((item) => {
                const isActive = !item.href && currentView === item.view && !selectedCourse;
                return (
                  <a
                    key={item.label}
                    href={item.href || '#'}
                    target={item.href ? '_blank' : undefined}
                    rel={item.href ? 'noopener noreferrer' : undefined}
                    onClick={item.href ? undefined : (e) => { e.preventDefault(); navigateTo(item.view); }}
                    title={!isSidebarOpen ? item.label : undefined}
                    className={`group flex items-center ${isSidebarOpen ? 'gap-3 px-3' : 'justify-center px-0'} w-full rounded-xl py-2.5 text-sm font-medium transition-all duration-150 ${
                      isActive ? activeClass : inactiveClass
                    }`}
                  >
                    <Icon
                      name={item.icon}
                      className={`w-[18px] h-[18px] flex-shrink-0 transition-colors ${
                        isActive ? 'text-primary' : 'text-muted'
                      }`}
                    />
                    {isSidebarOpen && <span className="truncate">{item.label}</span>}
                  </a>
                );
              })}

              {/* Full TOOLS section — same catalogue as the trainer sidebar */}
              <ToolsMenu
                collapsed={!isSidebarOpen}
                activeGroupKey={currentView === View.Tools && !selectedCourse ? toolsGroup : null}
                onSelectGroup={handleToolsGroupSelect}
              />
            </div>
            {isSidebarOpen && <p className="px-3 py-2 text-[10px] text-muted font-mono border-t border-default">version {appVersion}</p>}
          </aside>
        </div>

        {/* Main Content Area */}
        <main className="flex-1 min-w-0 overflow-x-hidden">
          <div className="container mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
            {renderContent()}
          </div>
        </main>
      </div>

      <Footer />
    </div>
  );
};

export default LearnerLayout;
