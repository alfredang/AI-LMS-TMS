import { useState } from 'react';
import type { FormEvent } from 'react';

type Lookup = 'skills' | 'top-courses';
type Result = {
  data: Record<string, unknown>[];
  meta?: { total?: number };
  environment: string;
};

const LOOKUPS = {
  skills: {
    label: 'Get Skills Details',
    columns: [
      ['tscCode', 'TSC code'],
      ['skillTitle', 'Skill title'],
      ['sectorTitle', 'Sector'],
      ['proficiencyLevel', 'Level'],
      ['skillDescription', 'Description'],
    ],
  },
  'top-courses': {
    label: 'Get Top Courses',
    columns: [
      ['courseTitle', 'Course'],
      ['courseRef', 'Course reference'],
      ['trainingPartner', 'Training partner'],
      ['totalCompanyEnrollment', 'Company enrolments'],
      ['totalTraineeEnrollment', 'Trainee enrolments'],
    ],
  },
};

const PAGE_SIZE = 20;
const inputClass = 'w-full rounded-md border border-default bg-surface px-3 py-2 text-sm text-on-surface';
const buttonClass = 'rounded-md border border-default px-3 py-2 text-sm font-medium text-on-surface disabled:opacity-50';

function displayValue(value: unknown) {
  if (typeof value === 'string' || typeof value === 'number') return value;
  if (value && typeof value === 'object' && 'name' in value && typeof value.name === 'string') return value.name;
  return '—';
}

export default function SsgReferenceLookups() {
  const [lookup, setLookup] = useState<Lookup>('skills');
  const [lastSearch, setLastSearch] = useState<URLSearchParams | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const columns = LOOKUPS[lookup].columns;

  async function search(params: URLSearchParams, nextPage: number) {
    setLoading(true);
    setError('');
    try {
      const request = new URLSearchParams(params);
      request.set('page', String(nextPage));
      request.set('pageSize', String(PAGE_SIZE));
      const response = await fetch(`/api/ssg/reference?${request}`);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'The lookup failed.');
      setLastSearch(params);
      setPage(nextPage);
      setResult(body);
    } catch (cause) {
      setResult(null);
      setError(cause instanceof Error ? cause.message : 'The lookup failed.');
    } finally {
      setLoading(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams({ operation: lookup });
    for (const [name, value] of new FormData(event.currentTarget)) params.set(name, String(value));
    void search(params, 1);
  }

  return (
    <details className="rounded-lg border border-default bg-surface text-on-surface">
      <summary className="cursor-pointer px-4 py-3 font-semibold">SWDA skills and course lookups</summary>
      <div className="space-y-4 border-t border-default p-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label="SWDA lookup">
          {(Object.keys(LOOKUPS) as Lookup[]).map(item => (
            <button key={item} type="button" className={`${buttonClass} ${lookup === item ? 'bg-primary/10' : ''}`}
              aria-pressed={lookup === item} disabled={loading} onClick={() => {
                setLookup(item);
                setResult(null);
                setError('');
                setLastSearch(null);
              }}>
              {LOOKUPS[item].label}
            </button>
          ))}
        </div>
        <form key={lookup} onSubmit={submit} className="flex flex-wrap items-end gap-3">
          {lookup === 'skills' ? <>
            <label className="space-y-1 text-sm">TSC code<input name="tscCode" placeholder="WST-SPI-5002-1.1" maxLength={64} className={inputClass} /></label>
            <label className="space-y-1 text-sm">Skill title<input name="skillTitle" maxLength={160} className={inputClass} /></label>
          </> : <>
            <label className="space-y-1 text-sm">SSIC code<input name="ssic" inputMode="numeric" pattern="[0-9]{5}" maxLength={5} placeholder="62011" required className={inputClass} /></label>
            <label className="space-y-1 text-sm">From date<input name="fromDate" type="date" required className={inputClass} /></label>
            <label className="space-y-1 text-sm">To date<input name="toDate" type="date" required className={inputClass} /></label>
          </>}
          <button type="submit" className={buttonClass} disabled={loading}>{loading ? 'Searching…' : 'Search'}</button>
        </form>
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
        {result && <div className="space-y-3" aria-live="polite">
          <p className="text-sm text-on-surface-secondary">
            App 2 · {result.environment} · {typeof result.meta?.total === 'number' ? `${result.meta.total} matching records` : `${result.data.length} records on this page`}
          </p>
          {result.data.length === 0 ? <p className="text-sm">No records found.</p> : (
            <div className="overflow-x-auto rounded-md border border-default">
              <table className="w-full text-left text-sm">
                <thead className="bg-surface-elevated">
                  <tr>{columns.map(([key, label]) => <th key={key} scope="col" className="px-3 py-2">{label}</th>)}</tr>
                </thead>
                <tbody>
                  {result.data.map((row, index) => (
                    <tr key={index} className="border-t border-default">
                      {columns.map(([key]) => <td key={key} className="min-w-[7rem] px-3 py-2 align-top">{displayValue(row[key])}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {lastSearch && (page > 1 || (result.meta?.total ?? 0) > page * PAGE_SIZE || (result.meta?.total == null && result.data.length === PAGE_SIZE)) && (
            <div className="flex items-center gap-3 text-sm">
              <button type="button" className={buttonClass} disabled={loading || page === 1} onClick={() => void search(lastSearch, page - 1)}>Previous</button>
              <span>Page {page}</span>
              <button type="button" className={buttonClass} disabled={loading || (result.meta?.total == null ? result.data.length < PAGE_SIZE : result.meta.total <= page * PAGE_SIZE)} onClick={() => void search(lastSearch, page + 1)}>Next</button>
            </div>
          )}
        </div>}
      </div>
    </details>
  );
}
