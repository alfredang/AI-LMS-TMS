import React, { useState, useEffect, useCallback } from 'react';
import { useLms } from '@contexts/LmsContext';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { Icon, IconName } from '../ui/Icon';
import { getApiUrl } from '@/lib/urlHelpers';
import { getLocalYMD } from '@/lib/dateHelpers';

interface CourseRecord {
    id: string;
    title: string;
    courseCode: string;
    courseType: string;
    trainingHours: number;
    assessmentHours: number;
    startDate: string;
    endDate: string;
    courseRunCode: string;
    pax: number;
    durationDays: number;
}

interface Summary {
    totalCourses: number;
    totalTrainingHours: number;
    totalAssessmentHours: number;
    totalHours: number;
    totalPax?: number;
}

const TrainingHoursPage: React.FC = () => {
    const { currentUser } = useLms();
    const [courses, setCourses] = useState<CourseRecord[]>([]);
    const [summary, setSummary] = useState<Summary>({ totalCourses: 0, totalTrainingHours: 0, totalAssessmentHours: 0, totalHours: 0 });
    const [loading, setLoading] = useState(false);
    const [startDate, setStartDate] = useState('2026-01-01');
    const [endDate, setEndDate] = useState(getLocalYMD(new Date()));
    const [hasFetched, setHasFetched] = useState(false);

    const fetchHours = useCallback(async () => {
        if (!currentUser?.id) return;
        setLoading(true);
        try {
            const res = await fetch(getApiUrl(`/api/courses/trainer-hours?trainerId=${currentUser.id}&startDate=${startDate}&endDate=${endDate}`));
            const data = await res.json();
            if (data.success) {
                setCourses(data.data || []);
                setSummary(data.summary || { totalCourses: 0, totalTrainingHours: 0, totalAssessmentHours: 0, totalHours: 0 });
            }
        } catch (e) {
            console.error('Failed to fetch training hours:', e);
        } finally {
            setLoading(false);
            setHasFetched(true);
        }
    }, [currentUser?.id, startDate, endDate]);

    // Auto-fetch on mount
    useEffect(() => {
        fetchHours();
    }, [fetchHours]);

    const formatDate = (dateStr: string) => {
        if (!dateStr) return '—';
        return new Date(dateStr).toLocaleDateString('en-SG', { year: 'numeric', month: 'short', day: 'numeric' });
    };

    const downloadCSV = () => {
        const headers = ['Course Run ID', 'Start Date', 'End Date', 'Course Title', 'Course Code', 'Pax', 'Duration (days)', 'Training Hours', 'Assessment Hours', 'Total Hours'];
        const rows = courses.map(c => {
            const total = c.trainingHours + c.assessmentHours;
            return [
                c.courseRunCode || '—',
                `"${formatDate(c.startDate)}"`,
                `"${formatDate(c.endDate)}"`,
                `"${c.title.replace(/"/g, '""')}"`,
                c.courseCode || '—',
                c.pax,
                c.durationDays,
                c.trainingHours,
                c.assessmentHours,
                total,
            ].join(',');
        });

        rows.push(['', '', '', '', 'TOTAL', summary.totalPax ?? '', '', summary.totalTrainingHours, summary.totalAssessmentHours, summary.totalHours].join(','));

        const csv = [headers.join(','), ...rows].join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `training-hours-${startDate}-to-${endDate}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    return (
        <div>
            <div className="flex items-center justify-between mb-6">
                <div>
                    <h2 className="text-3xl font-bold dark:text-white">Training Hours</h2>
                    <p className="text-sm text-muted mt-1">
                        Cumulative training hours from completed classes. A class counts when it was not cancelled and has enrolled learners with e-attendance taken.
                    </p>
                </div>
                {courses.length > 0 && (
                    <Button onClick={downloadCSV} className="flex items-center gap-2">
                        <Icon name={IconName.Download} className="w-4 h-4" />
                        Export CSV
                    </Button>
                )}
            </div>

            {/* Date Range Filters + Refresh */}
            <Card className="p-4 mb-6">
                <div className="flex flex-wrap items-end gap-4">
                    <div>
                        <label className="block text-sm font-medium text-on-surface-secondary mb-1">From</label>
                        <input
                            type="date"
                            value={startDate}
                            onChange={(e) => setStartDate(e.target.value)}
                            className="px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                        />
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-on-surface-secondary mb-1">To</label>
                        <input
                            type="date"
                            value={endDate}
                            onChange={(e) => setEndDate(e.target.value)}
                            className="px-3 py-2 border border-strong rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm dark:bg-gray-700 dark:text-white"
                        />
                    </div>
                    <Button onClick={fetchHours} disabled={loading} className="flex items-center gap-2">
                        {loading ? (
                            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white" />
                        ) : (
                            <span>&#x21bb;</span>
                        )}
                        {loading ? 'Loading...' : 'Refresh'}
                    </Button>
                </div>
            </Card>

            {/* Summary Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 mb-6">
                <Card className="p-4 text-center">
                    <p className="text-sm text-muted">Completed Classes</p>
                    <p className="text-2xl font-bold text-on-surface">{summary.totalCourses}</p>
                </Card>
                <Card className="p-4 text-center">
                    <p className="text-sm text-muted">Training Hours</p>
                    <p className="text-2xl font-bold text-primary">{summary.totalTrainingHours}</p>
                </Card>
                <Card className="p-4 text-center">
                    <p className="text-sm text-muted">Assessment Hours</p>
                    <p className="text-2xl font-bold text-purple-600 dark:text-purple-400">{summary.totalAssessmentHours}</p>
                </Card>
                <Card className="p-4 text-center">
                    <p className="text-sm text-muted">Total Hours</p>
                    <p className="text-2xl font-bold text-success">{summary.totalHours}</p>
                </Card>
            </div>

            {/* Table */}
            {loading && !hasFetched ? (
                <div className="flex justify-center py-16">
                    <div className="text-center">
                        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-500 mx-auto" />
                        <p className="mt-4 text-on-surface-secondary">Loading training hours...</p>
                    </div>
                </div>
            ) : courses.length === 0 ? (
                <Card className="p-10">
                    <div className="text-center text-muted">
                        <Icon name={IconName.Clock} className="w-12 h-12 mx-auto mb-4 text-muted" />
                        <p className="text-lg font-medium">No completed courses found</p>
                        <p className="text-sm mt-1">
                            {hasFetched
                                ? 'No completed classes with enrolled learners and e-attendance in the selected range. Try adjusting the date range.'
                                : 'Click Refresh to load training hours.'}
                        </p>
                    </div>
                </Card>
            ) : (
                <Card className="overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="min-w-full divide-y divide-default">
                            <thead className="bg-surface-elevated">
                                <tr>
                                    <th className="px-3 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider w-10">#</th>
                                    <th className="px-3 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Course Run ID</th>
                                    <th className="px-3 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Start Date</th>
                                    <th className="px-3 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">End Date</th>
                                    <th className="px-3 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider">Course Title</th>
                                    <th className="px-3 py-3 text-left text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap">Course Code</th>
                                    <th className="px-3 py-3 text-right text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap w-16" title="Learners with e-attendance">Pax</th>
                                    <th className="px-3 py-3 text-right text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap w-20">Duration</th>
                                    <th className="px-3 py-3 text-right text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap w-20">Train Hrs</th>
                                    <th className="px-3 py-3 text-right text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap w-20">Assess Hrs</th>
                                    <th className="px-3 py-3 text-right text-xs font-medium text-muted uppercase tracking-wider whitespace-nowrap w-20">Total</th>
                                </tr>
                            </thead>
                            <tbody className="bg-surface divide-y divide-default">
                                {courses.map((course, idx) => {
                                    const total = course.trainingHours + course.assessmentHours;
                                    return (
                                        <tr key={`${course.id}-${idx}`} className="hover:bg-surface-hover">
                                            <td className="px-3 py-2.5 text-sm text-muted">{idx + 1}</td>
                                            <td className="px-3 py-2.5 text-sm text-on-surface font-mono whitespace-nowrap">{course.courseRunCode || '—'}</td>
                                            <td className="px-3 py-2.5 text-sm text-on-surface whitespace-nowrap">{formatDate(course.startDate)}</td>
                                            <td className="px-3 py-2.5 text-sm text-on-surface whitespace-nowrap">{formatDate(course.endDate)}</td>
                                            <td className="px-3 py-2.5 text-sm text-on-surface whitespace-nowrap">{course.title}</td>
                                            <td className="px-3 py-2.5 text-sm text-on-surface font-mono whitespace-nowrap">{course.courseCode || '—'}</td>
                                            <td className="px-3 py-2.5 text-sm text-on-surface text-right">{course.pax}</td>
                                            <td className="px-3 py-2.5 text-sm text-on-surface text-right whitespace-nowrap">{course.durationDays} {course.durationDays === 1 ? 'day' : 'days'}</td>
                                            <td className="px-3 py-2.5 text-sm text-on-surface text-right">{course.trainingHours}</td>
                                            <td className="px-3 py-2.5 text-sm text-on-surface text-right">{course.assessmentHours}</td>
                                            <td className="px-3 py-2.5 text-sm font-semibold text-on-surface text-right">{total}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                            <tfoot className="bg-surface-elevated">
                                <tr>
                                    <td colSpan={6} className="px-4 py-3 text-sm font-bold text-on-surface text-right">Total ({summary.totalCourses} classes)</td>
                                    <td className="px-3 py-3 text-sm font-bold text-on-surface text-right">{summary.totalPax ?? ''}</td>
                                    <td />
                                    <td className="px-4 py-3 text-sm font-bold text-primary text-right">{summary.totalTrainingHours}</td>
                                    <td className="px-4 py-3 text-sm font-bold text-purple-600 dark:text-purple-400 text-right">{summary.totalAssessmentHours}</td>
                                    <td className="px-4 py-3 text-sm font-bold text-success text-right">{summary.totalHours}</td>
                                </tr>
                            </tfoot>
                        </table>
                    </div>
                </Card>
            )}
        </div>
    );
};

export default TrainingHoursPage;
