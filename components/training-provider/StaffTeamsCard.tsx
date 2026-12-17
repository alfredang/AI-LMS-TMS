import React, { useEffect, useState } from 'react';

type TeamId = 'finance' | 'operations' | 'training';
interface Member { name: string; email: string }
interface Definition { id: TeamId; label: string; hint: string }

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/**
 * Company Setting → Teams: the Finance team and the Operations team, each member a name and an email.
 * Emails that copy a team (for example the SWDA form sent to a Direct Application learner) read it from here.
 */
const StaffTeamsCard: React.FC = () => {
  const [definitions, setDefinitions] = useState<Definition[]>([]);
  const [teams, setTeams] = useState<Record<TeamId, Member[]> | null>(null);
  const [busy, setBusy] = useState<TeamId | null>(null);
  const [message, setMessage] = useState<{ team: TeamId; type: 'success' | 'error'; text: string } | null>(null);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let live = true;
    fetch('/api/training-provider/staff-teams').then((r) => r.json()).then((d) => {
      if (!live) return;
      if (!d?.success) { setLoadError(d?.error || 'Could not load the teams.'); return; }
      setDefinitions(d.definitions); setTeams(d.teams);
    }).catch(() => live && setLoadError('Could not load the teams. Check your connection and reload.'));
    return () => { live = false; };
  }, []);

  if (loadError) return <div className="card mt-6 p-4 text-sm text-danger">{loadError}</div>;
  if (!teams) return null;

  const change = (team: TeamId, next: Member[]) => { setTeams({ ...teams, [team]: next }); setMessage(null); };
  const save = async (team: TeamId) => {
    const members = teams[team].filter((m) => m.name.trim() || m.email.trim());
    const bad = members.find((m) => !EMAIL.test(m.email.trim()));
    if (bad) { setMessage({ team, type: 'error', text: `"${bad.email || bad.name}" is not a valid email address.` }); return; }
    setBusy(team);
    try {
      const res = await fetch('/api/training-provider/staff-teams', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ team, members }),
      });
      const d = await res.json();
      if (!res.ok || !d.success) { setMessage({ team, type: 'error', text: d.error || 'Could not save.' }); return; }
      setTeams({ ...teams, [team]: d.members });
      setMessage({ team, type: 'success', text: `Saved: ${d.members.length} member${d.members.length === 1 ? '' : 's'}.` });
    } catch {
      setMessage({ team, type: 'error', text: 'Could not save. Check your connection and try again.' });
    } finally { setBusy(null); }
  };

  return (
    <div className="card mt-6">
      <div className="card-header">
        <h3 className="text-lg font-bold text-on-surface">Teams</h3>
        <p className="mt-0.5 text-sm text-on-surface-secondary">
          The people in each team, by name and email. Emails that copy a team read it from here: the SWDA form emailed to a Direct
          Application learner is copied (Cc) to both teams, a refused SSG enrolment is escalated to both teams, and the cancelled-application invoice alert goes to the Finance team.
        </p>
      </div>
      <div className="grid gap-6 p-4 md:grid-cols-2">
        {definitions.map((def) => {
          const members = teams[def.id] || [];
          return (
            <section key={def.id} aria-label={def.label}>
              <div className="flex items-baseline justify-between gap-2">
                <h4 className="font-bold text-on-surface">{def.label}</h4>
                <span className="text-xs text-muted">{members.length} member{members.length === 1 ? '' : 's'}</span>
              </div>
              <p className="text-xs text-on-surface-secondary">{def.hint}</p>
              <div className="mt-2 space-y-2">
                {members.length === 0 && <p className="text-sm text-muted">No members added yet.</p>}
                {members.map((m, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <input className="input w-2/5" placeholder="Name" aria-label={`${def.label} member ${i + 1} name`} value={m.name}
                      onChange={(e) => change(def.id, members.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                    <input className="input flex-1" type="email" placeholder="name@company.com" aria-label={`${def.label} member ${i + 1} email`} value={m.email}
                      onChange={(e) => change(def.id, members.map((x, j) => (j === i ? { ...x, email: e.target.value } : x)))} />
                    <button type="button" className="btn btn-ghost px-2 text-danger" aria-label={`Remove ${m.name || m.email || 'member'} from the ${def.label}`}
                      onClick={() => change(def.id, members.filter((_, j) => j !== i))}>✕</button>
                  </div>
                ))}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button type="button" className="btn btn-outline" onClick={() => change(def.id, [...members, { name: '', email: '' }])}>+ Add member</button>
                <button type="button" className="btn btn-primary" disabled={busy === def.id} onClick={() => save(def.id)}>
                  {busy === def.id ? 'Saving…' : `Save ${def.label}`}
                </button>
                {message?.team === def.id && (
                  <span role="status" className={`text-sm ${message.type === 'success' ? 'text-success' : 'text-danger'}`}>{message.text}</span>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
};

export default StaffTeamsCard;
