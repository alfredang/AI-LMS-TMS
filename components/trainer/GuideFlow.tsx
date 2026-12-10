import React from 'react';
import { Icon, IconName } from '../ui/Icon';

/**
 * Shared step-by-step flow for the Trainer Guides (Physical / Virtual / Hybrid Class Guide and
 * the Assessment Guide): numbered cards coloured by who does the step.
 */
export type GuideActor = 'trainer' | 'learner' | 'both' | 'system';

export interface GuideStep {
  title: string;
  description: string;
  actor: GuideActor;
  icon: IconName;
  /** Extra points shown as a short list under the description. */
  points?: string[];
}

const actorColors: Record<GuideActor, { bg: string; border: string; badge: string; iconBg: string; iconText: string; number: string }> = {
  trainer: {
    bg: 'bg-info-bg',
    border: 'border-blue-200 dark:border-blue-800',
    badge: 'bg-info-bg text-primary',
    iconBg: 'bg-info-bg',
    iconText: 'text-primary',
    number: 'bg-blue-600 dark:bg-blue-500',
  },
  learner: {
    bg: 'bg-success-bg',
    border: 'border-green-200 dark:border-green-800',
    badge: 'bg-success-bg text-success',
    iconBg: 'bg-success-bg',
    iconText: 'text-success',
    number: 'bg-green-600 dark:bg-green-500',
  },
  both: {
    bg: 'bg-warning-bg',
    border: 'border-amber-200 dark:border-amber-800',
    badge: 'bg-warning-bg text-warning',
    iconBg: 'bg-warning-bg',
    iconText: 'text-warning',
    number: 'bg-amber-600 dark:bg-amber-500',
  },
  system: {
    bg: 'bg-purple-50 dark:bg-purple-900/20',
    border: 'border-purple-200 dark:border-purple-800',
    badge: 'bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300',
    iconBg: 'bg-purple-100 dark:bg-purple-900/40',
    iconText: 'text-purple-600 dark:text-purple-400',
    number: 'bg-purple-600 dark:bg-purple-500',
  },
};

const actorLabels: Record<GuideActor, string> = {
  trainer: 'Trainer',
  learner: 'Learner',
  both: 'Trainer & Learner',
  system: 'System',
};

const LEGEND_ORDER: GuideActor[] = ['trainer', 'learner', 'both', 'system'];

interface GuideFlowProps {
  heading: string;
  subheading: string;
  steps: GuideStep[];
  /** Optional note shown above the steps (e.g. how a hybrid class differs). */
  note?: React.ReactNode;
}

export const GuideFlow: React.FC<GuideFlowProps> = ({ heading, subheading, steps, note }) => {
  const used = new Set(steps.map((s) => s.actor));
  return (
    <div className="space-y-6">
      <div className="border-b border-default pb-5">
        <h3 className="text-2xl font-bold leading-6 text-on-surface flex items-center gap-2">
          <Icon name={IconName.BookOpen} className="w-7 h-7" />
          {heading}
        </h3>
        <p className="mt-2 max-w-4xl text-sm text-muted">{subheading}</p>
      </div>

      {note && (
        <div className="max-w-4xl rounded-lg border border-default bg-surface p-4 text-sm text-on-surface-secondary">
          {note}
        </div>
      )}

      {/* Legend */}
      <div className="flex flex-wrap gap-4">
        {LEGEND_ORDER.filter((a) => used.has(a)).map((actor) => (
          <div key={actor} className="flex items-center gap-2">
            <span className={`inline-block w-3 h-3 rounded-full ${actorColors[actor].number}`} />
            <span className="text-sm text-on-surface-secondary">{actorLabels[actor]}</span>
          </div>
        ))}
      </div>

      {/* Flow steps */}
      <ol className="relative">
        {steps.map((step, index) => {
          const colors = actorColors[step.actor];
          const isLast = index === steps.length - 1;
          return (
            <li key={`${index}-${step.title}`} className="relative flex gap-4">
              {/* Step number + vertical connector */}
              <div className="flex flex-col items-center">
                <div className={`w-10 h-10 rounded-full ${colors.number} text-white flex items-center justify-center text-sm font-bold flex-shrink-0 z-10`}>
                  {index + 1}
                </div>
                {!isLast && <div className="w-0 flex-1 border-l-2 border-default my-1" />}
              </div>

              {/* Step card */}
              <div className={`flex-1 mb-4 rounded-lg border ${colors.border} ${colors.bg} p-4`}>
                <div className="flex items-start gap-3">
                  <div className={`p-2 rounded-lg ${colors.iconBg} flex-shrink-0`}>
                    <Icon name={step.icon} className={`w-5 h-5 ${colors.iconText}`} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-sm font-semibold text-on-surface">{step.title}</h4>
                      <span className={`text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full ${colors.badge}`}>
                        {actorLabels[step.actor]}
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-on-surface-secondary">{step.description}</p>
                    {step.points && step.points.length > 0 && (
                      <ul className="mt-2 list-disc pl-5 space-y-1 text-sm text-on-surface-secondary">
                        {step.points.map((p) => <li key={p}>{p}</li>)}
                      </ul>
                    )}
                  </div>
                </div>
                {!isLast && (
                  <div className="flex justify-center mt-2">
                    <Icon name={IconName.ChevronDown} className="w-4 h-4 text-muted" />
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
};

export default GuideFlow;
