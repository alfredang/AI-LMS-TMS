import React, { useEffect, useRef, useState } from 'react';
import Header from '../components/Header';
import Footer from '../components/Footer';
import AiChatbot from '../components/AiChatbot';
import { useAppVersion } from '@hooks/useAppVersion';
import { useLms } from '../contexts/LmsContext';
import { View, TrainerPage } from '@app-types';
import CalendarView from '../components/CalendarView';
import MyCalendarView from '../components/MyCalendarView';
import CourseList from '../components/CourseList';
import CreateView from '../components/CreateView';
import { ProfilePage } from '@components/ProfilePage';
import { CourseDetail } from '../components/CourseDetail';
import HelpAndSupportView from '../components/HelpAndSupportView';
import TrainerHomePage from '../components/trainer/TrainerHomePage';
import TrainerSidebar from '../components/trainer/TrainerSidebar';
import AssessmentGrading from '../components/trainer/AssessmentGrading';
import PastAttendance from '../components/trainer/PastAttendance';
import PastAssessment from '../components/trainer/PastAssessment';
import EdToolsPage from '../components/trainer/EdToolsPage';
import ProjectMgtToolsPage from '../components/trainer/ProjectMgtToolsPage';
import ProblemSolvingToolsPage from '../components/trainer/ProblemSolvingToolsPage';
import CyberSecurityToolsPage from '../components/trainer/CyberSecurityToolsPage';
import DataAnalyticsToolsPage from '../components/trainer/DataAnalyticsToolsPage';
import MLToolsPage from '../components/trainer/MLToolsPage';
import FinanceToolsPage from '../components/trainer/FinanceToolsPage';
import HRToolsPage from '../components/trainer/HRToolsPage';
import StatToolsPage from '../components/trainer/StatToolsPage';
import DoeToolsPage from '../components/trainer/DoeToolsPage';
import SpcToolsPage from '../components/trainer/SpcToolsPage';
import SustainabilityToolsPage from '../components/trainer/SustainabilityToolsPage';
import NetworkingToolsPage from '../components/trainer/NetworkingToolsPage';
import K8sToolsPage from '../components/trainer/K8sToolsPage';
import BlockchainToolsPage from '../components/trainer/BlockchainToolsPage';
import QuantumToolsPage from '../components/trainer/QuantumToolsPage';
import DesignToolsPage from '../components/trainer/DesignToolsPage';
import LessonDeliveryGuidePage from '../components/trainer/LessonDeliveryGuidePage';
import TrainerGuidesPage from '../components/trainer/TrainerGuidesPage';
import VirtualToolsPage from '../components/trainer/VirtualToolsPage';
import AgenticAIToolsPage from '../components/trainer/AgenticAIToolsPage';
import AssessmentGuidePage from '../components/trainer/AssessmentGuidePage';
import TrainingHoursPage from '../components/trainer/TrainingHoursPage';
import PaymentHistoryPage from '../components/trainer/PaymentHistoryPage';
import TrainerClassFeedbackPage from '../components/trainer/TrainerClassFeedbackPage';

const isPhoneWidth = () => typeof window !== 'undefined' && window.innerWidth < 768;

const TrainerLayout: React.FC = () => {
  const { currentView, trainerPage, selectedCourse } = useLms();
  const appVersion = useAppVersion();
  // The open menu is a fixed 256px, which leaves a phone almost no room for the
  // page, so phones start on the icon rail and return to it after navigating.
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => !isPhoneWidth());

  // The grading roster is wide, so auto-collapse the sidebar to the icon rail
  // when entering Assessment Grading, and restore it on leaving (unless the
  // trainer toggled it themselves in the meantime).
  const isGradingView =
    currentView !== View.Profile &&
    currentView !== View.HelpAndSupport &&
    !selectedCourse &&
    trainerPage === TrainerPage.AssessmentGrading;
  // The course page has its own Course Details column, so it fills the width
  // beside the menu instead of sitting in the centred max-width container.
  const isCourseDetailView =
    currentView !== View.Profile &&
    currentView !== View.HelpAndSupport &&
    !!selectedCourse;
  const autoCollapsedRef = useRef(false);
  const isSidebarOpenRef = useRef(isSidebarOpen);
  isSidebarOpenRef.current = isSidebarOpen;
  useEffect(() => {
    if (isGradingView) {
      autoCollapsedRef.current = isSidebarOpenRef.current;
      setIsSidebarOpen(false);
    } else if (autoCollapsedRef.current) {
      autoCollapsedRef.current = false;
      setIsSidebarOpen(true);
    }
  }, [isGradingView]);

  const renderContent = () => {
    if (currentView === View.Profile) return <ProfilePage />;
    if (currentView === View.HelpAndSupport) return <HelpAndSupportView />;
    if (selectedCourse) return <CourseDetail />;

    switch (trainerPage) {
      case TrainerPage.EAttendance:
        return <TrainerHomePage />;
      case TrainerPage.ClassFeedback:
        return <TrainerClassFeedbackPage />;
      case TrainerPage.AssessmentGrading:
        return <AssessmentGrading />;
      case TrainerPage.MyClasses:
        return <CourseList />;
      case TrainerPage.MyCalendar:
        return <MyCalendarView role="trainer" />;
      case TrainerPage.TrainingHours:
        return <TrainingHoursPage />;
      case TrainerPage.PastAttendance:
        return <PastAttendance />;
      case TrainerPage.PastAssessment:
        return <PastAssessment />;
      case TrainerPage.TaskList:
        return <CalendarView />;
      case TrainerPage.GenAIAuthoring:
        return <CreateView />;
      case TrainerPage.EdTools:
        return <EdToolsPage />;
      case TrainerPage.ProjectMgtTools:
        return <ProjectMgtToolsPage />;
      case TrainerPage.ProblemSolvingTools:
        return <ProblemSolvingToolsPage />;
      case TrainerPage.CyberSecurityTools:
        return <CyberSecurityToolsPage />;
      case TrainerPage.DataAnalyticsTools:
        return <DataAnalyticsToolsPage />;
      case TrainerPage.MLTools:
        return <MLToolsPage />;
      case TrainerPage.FinanceTools:
        return <FinanceToolsPage />;
      case TrainerPage.HRTools:
        return <HRToolsPage />;
      case TrainerPage.StatTools:
        return <StatToolsPage />;
      case TrainerPage.DoeTools:
        return <DoeToolsPage />;
      case TrainerPage.SpcTools:
        return <SpcToolsPage />;
      case TrainerPage.SustainabilityTools:
        return <SustainabilityToolsPage />;
      case TrainerPage.NetworkingTools:
        return <NetworkingToolsPage />;
      case TrainerPage.K8sTools:
        return <K8sToolsPage />;
      case TrainerPage.BlockchainTools:
        return <BlockchainToolsPage />;
      case TrainerPage.QuantumTools:
        return <QuantumToolsPage />;
      case TrainerPage.DesignTools:
        return <DesignToolsPage />;
      case TrainerPage.VirtualTools:
        return <VirtualToolsPage />;
      case TrainerPage.AgenticAITools:
        return <AgenticAIToolsPage />;
      case TrainerPage.TrainerGuides:
        return <TrainerGuidesPage />;
      case TrainerPage.LessonDeliveryGuide:
        return <LessonDeliveryGuidePage variant="physical" />;
      case TrainerPage.VirtualClassGuide:
        return <LessonDeliveryGuidePage variant="virtual" />;
      case TrainerPage.HybridClassGuide:
        return <LessonDeliveryGuidePage variant="hybrid" />;
      case TrainerPage.AssessmentGuide:
        return <AssessmentGuidePage />;
      case TrainerPage.PaymentHistory:
        return <PaymentHistoryPage />;
      default:
        return <TrainerHomePage />;
    }
  };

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
                onClick={() => {
                  autoCollapsedRef.current = false;
                  setIsSidebarOpen(prev => !prev);
                }}
                className="p-1 text-muted hover:text-on-surface transition-colors"
                title={isSidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
              >
                <svg className={`w-5 h-5 transition-transform ${isSidebarOpen ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                </svg>
              </button>
            </div>
            <div className="flex-1 overflow-y-auto" style={{ scrollbarWidth: 'none' }}>
              <TrainerSidebar
                collapsed={!isSidebarOpen}
                onNavigate={() => {
                  if (isPhoneWidth()) setIsSidebarOpen(false);
                }}
              />
            </div>
            {isSidebarOpen && <p className="px-3 py-2 text-[10px] text-muted font-mono border-t border-default">version {appVersion}</p>}
          </aside>
        </div>

        {/* Main Content Area */}
        <main className="flex-1 min-w-0 overflow-x-hidden">
          <div className={`${isCourseDetailView ? 'w-full lg:px-5' : 'w-full lg:px-8'} px-4 sm:px-6 py-6`}>
            {renderContent()}
          </div>
        </main>
      </div>

      <AiChatbot />
      <Footer />
    </div>
  );
};

export default TrainerLayout;
