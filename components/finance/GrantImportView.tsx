import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { Icon, IconName } from '../ui/Icon';
import { useLms } from '@contexts/LmsContext';

type PreviewRow = {
  id: string;
  row_number: number;
  financial_transaction_id: string | null;
  enrolment_id: string | null;
  grant_id: string | null;
  scheme: string | null;
  trainee_name: string | null;
  employer_name: string | null;
  amount_raw: string | null;
  amount_parsed: string | null;
  payment_date_parsed: string | null;
  bank_reference_id: string | null;
  match_status: 'ready' | 'already_applied' | 'ambiguous' | 'unmatched' | 'invalid' | string;
  selected_for_apply: boolean;
  apply_status: string | null;
  apply_error: string | null;
  /** Set by preview API for live FMS/QB status */
  fms_updated_live?: boolean;
  qb_applied_live?: boolean;
  /** TC-prefixed main Customer Invoice DocNumber, for reference only — separate from the GRN grant invoice this feature writes to */
  tc_invoice_doc_number?: string | null;
};

type PreviewPayload = {
  batch: any;
  rows: PreviewRow[];
  enrolmentImpact: Array<{
    enrolmentId: string;
    expectedTotal: number | null;
    receivedSoFar: number;
    willReceiveIfApplied: number;
    projectedReceived: number;
    projectedPending: number | null;
    projectedStatus: 'NOT_RECEIVED' | 'PARTIAL' | 'FULLY_PAID';
  }>;
};

const badge = (s: string) => {
  const x = s.toLowerCase();
  if (x === 'ready') return 'bg-success-bg text-success';
  if (x === 'already_applied') return 'bg-warning-bg text-warning';
  if (x === 'unmatched' || x === 'ambiguous') return 'bg-danger-bg text-danger';
  if (x === 'invalid') return 'bg-surface-elevated text-on-surface-secondary';
  return 'bg-surface-elevated text-on-surface-secondary';
};

const applyBadge = (s: string | null | undefined) => {
  const x = String(s || '').toLowerCase();
  if (!x) return 'bg-surface-elevated text-on-surface-secondary';
  if (x === 'applied') return 'bg-success-bg text-success';
  if (x === 'pending') return 'bg-info-bg text-primary';
  if (x === 'skipped') return 'bg-warning-bg text-warning';
  if (x === 'failed') return 'bg-danger-bg text-danger';
  return 'bg-surface-elevated text-on-surface-secondary';
};

const fmtMoney = (v: number | null | undefined) =>
  v == null ? '-' : `$${Number(v).toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const CircularProgress: React.FC<{ pct: number; label?: string }> = ({ pct, label }) => {
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  return (
    <div className="flex items-center gap-2">
      <div
        className="relative h-5 w-5 rounded-full"
        style={{
          background: `conic-gradient(currentColor ${p}%, rgba(255,255,255,0.25) 0)`,
        }}
      >
        <div className="absolute inset-[2px] rounded-full bg-primary-foreground/0 bg-surface" />
      </div>
      <span className="text-xs font-semibold tabular-nums">{p}%</span>
      {label ? <span className="text-xs text-on-surface-secondary">{label}</span> : null}
    </div>
  );
};

const FETCH_PHASE_LABEL: Record<string, string> = {
  queued: 'Queued — waiting for the office machine…',
  starting: 'Starting…',
  awaiting_login: 'Waiting for Singpass login…',
  navigating: 'Navigating to Financial Transactions…',
  filtering: 'Applying filters…',
  downloading: 'Downloading export…',
  processing: 'Parsing & matching…',
  done: 'Done',
  cancelled: 'Cancelled',
  error: 'Error',
};

function extractDoneTotal(message: string): { done: number; total: number } | null {
  const m = String(message || '').match(/\((\d+)\s*\/\s*(\d+)\)/);
  if (!m) return null;
  const done = Number(m[1]);
  const total = Number(m[2]);
  if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) return null;
  return { done, total };
}

const UPLOAD_REQUEST_TIMEOUT_MS = 3 * 60 * 1000;

const GrantImportView: React.FC = () => {
  const { currentUser } = useLms();
  const actorUserId = currentUser?.id ? String(currentUser.id) : '';
  const fileInputId = useId();

  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewPayload | null>(null);
  const [batchId, setBatchId] = useState<string | null>(null);
  const showDryRunToggle = String(process.env.NEXT_PUBLIC_GRANT_IMPORT_SHOW_DRY_RUN || '').toLowerCase() === 'true';
  const [dryRun, setDryRun] = useState(false);
  const [allowOverwrite, setAllowOverwrite] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyResult, setApplyResult] = useState<any | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [uploadJobId, setUploadJobId] = useState<string | null>(null);
  const [uploadPct, setUploadPct] = useState(0);
  const [uploadMsg, setUploadMsg] = useState('Processing…');
  const [uploadCounts, setUploadCounts] = useState<{ done: number; total: number } | null>(null);
  // Another Bulk Grant run holds the one-at-a-time lock (upload answered 409) — offer "Clear".
  const [runBusy, setRunBusy] = useState(false);
  const [clearingRun, setClearingRun] = useState(false);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const [applyCounts, setApplyCounts] = useState<{ done: number; total: number } | null>(null);
  const [applyPct, setApplyPct] = useState(0);
  const [applyMsg, setApplyMsg] = useState('Applying payments…');
  const [rowFilter, setRowFilter] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // "Fetch from TPGateway" — automated Singpass login + scrape, alternative to manual Upload Excel.
  const [fetchStartDate, setFetchStartDate] = useState('');
  const [fetching, setFetching] = useState(false);
  const [fetchJobId, setFetchJobId] = useState<string | null>(null);
  const [fetchPhase, setFetchPhase] = useState<string>('');
  const [fetchMessage, setFetchMessage] = useState('');
  const [fetchLog, setFetchLog] = useState<Array<{ at: number; text: string }>>([]);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [fetchScreen, setFetchScreen] = useState<{ dataUrl: string; width: number; height: number; at: number } | null>(null);
  const [fetchNeedsOperator, setFetchNeedsOperator] = useState(false);
  const [fetchRowsFound, setFetchRowsFound] = useState(0);
  const [fetchProgress, setFetchProgress] = useState(0);
  const [fetchStartedAtMs, setFetchStartedAtMs] = useState<number | null>(null);
  const [fetchNowMs, setFetchNowMs] = useState(() => Date.now());
  // Whether an office-agent machine is needed/online for this environment — null while unknown.
  const [fetchHelper, setFetchHelper] = useState<{ notNeeded: boolean; online: boolean } | null>(null);

  const fileValidationError = useMemo(() => {
    if (!file) return null;
    const name = file.name.toLowerCase();
    if (name.endsWith('.xlsx')) return null;
    return 'Invalid file type. Please upload an Excel file (.xlsx).';
  }, [file]);

  // A row keeps match_status 'ready' even after it's been successfully applied — that
  // field reflects the upload-time match, not the current apply state. Once apply_status
  // is 'applied', the row belongs only in the Applied tab, not Ready, or it'd show up
  // (and be re-selectable) in both at once.
  const isStillReady = (r: any) => String(r.match_status) === 'ready' && String(r.apply_status || '').toLowerCase() !== 'applied';

  // Rows that already had a correct QuickBooks payment before this apply run (match_status
  // 'already_applied' from stage1) also get apply_status 'applied' once Apply recognizes and
  // confirms them — but that's the outcome of a read-only idempotency check, not a new write.
  // The "Applied" tab is meant to show what THIS apply run actually did, so it must exclude
  // these — they belong exclusively in the "Already Applied" tab, not double-counted in both.
  const isFreshlyApplied = (r: any) =>
    String(r.apply_status || '').toLowerCase() === 'applied' && String(r.match_status) !== 'already_applied';

  const counts = useMemo(() => {
    const rows = preview?.rows || [];
    const total = rows.length;
    const by = (k: string) => rows.filter((r) => String(r.match_status) === k).length;
    const problem = by('unmatched') + by('ambiguous') + by('invalid');
    // Matches export.ts's mode=problem filter exactly: match-time problems PLUS rows that
    // matched fine but failed at apply time (e.g. "no QuickBooks invoice found") — the
    // Download Failed Rows button needs this, not just `problem`, or a batch of otherwise-
    // ready rows that all failed on apply would show a disabled button with count 0.
    const failedToDownload = rows.filter((r) => {
      const ms = String(r.match_status || '');
      const as = String(r.apply_status || '');
      return ms === 'unmatched' || ms === 'ambiguous' || ms === 'invalid' || as === 'failed';
    }).length;
    return {
      total,
      ready: rows.filter(isStillReady).length,
      already: by('already_applied'),
      unmatched: by('unmatched'),
      ambiguous: by('ambiguous'),
      invalid: by('invalid'),
      problem,
      failedToDownload,
    };
  }, [preview]);

  const filteredRows = useMemo(() => {
    if (!preview) return [];
    const applyStatuses = ['applied', 'skipped', 'failed', 'pending'];
    let result = preview.rows;
    if (rowFilter !== 'all') {
      if (rowFilter === 'applied') result = result.filter(isFreshlyApplied);
      else if (applyStatuses.includes(rowFilter))
        result = result.filter((r) => String(r.apply_status || '').toLowerCase() === rowFilter);
      else if (rowFilter === 'ready')
        result = result.filter(isStillReady);
      else
        result = result.filter((r) => String(r.match_status) === rowFilter);
    }
    if (dateFrom) result = result.filter((r) => r.payment_date_parsed != null && r.payment_date_parsed >= dateFrom);
    if (dateTo) result = result.filter((r) => r.payment_date_parsed != null && r.payment_date_parsed <= dateTo);
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      result = result.filter(
        (r) =>
          (r.enrolment_id && r.enrolment_id.toLowerCase().includes(q)) ||
          (r.grant_id && r.grant_id.toLowerCase().includes(q))
      );
    }
    return result;
  }, [preview, rowFilter, dateFrom, dateTo, searchQuery]);

  /** Count of selected+ready rows in the currently-visible (date-filtered) view. */
  const selectedCount = useMemo(
    () => filteredRows.filter((r) => r.selected_for_apply && isStillReady(r)).length,
    [filteredRows]
  );

  const loadPreview = useCallback(
    async (id: string) => {
      const res = await fetch(`/api/grant-import/batches/${encodeURIComponent(id)}/preview`, {
        headers: { 'x-actor-user-id': actorUserId },
      });
      // A proxy error page (e.g. "Bad Gateway") is not JSON — say so instead of "Unexpected token 'B'".
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.error || `Failed to load preview (HTTP ${res.status}). Please try again.`);
      setPreview(json.data);
    },
    [actorUserId]
  );

  const upload = async () => {
    if (!file) return;
    setError(null);
    setInfo(null);
    setApplyResult(null);
    setRowFilter('all');
    setDateFrom('');
    setDateTo('');
    setSearchQuery('');
    setUploading(true);
    setUploadJobId(null);
    setUploadPct(0);
    setUploadMsg('Uploading…');
    setUploadCounts(null);
    setRunBusy(false);
    // The upload request only sends the file and starts the job, so it should answer in seconds.
    // Never let it hang the dialog at "Uploading… 0%": give up after UPLOAD_REQUEST_TIMEOUT_MS.
    const ctrl = new AbortController();
    uploadAbortRef.current = ctrl;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, UPLOAD_REQUEST_TIMEOUT_MS);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/grant-import/upload', {
        method: 'POST',
        headers: { 'x-actor-user-id': actorUserId },
        body: fd,
        signal: ctrl.signal,
      });
      const json = await res.json().catch(() => null);
      if (res.status === 409) setRunBusy(true);
      if (!res.ok || !json?.success) throw new Error(json?.error || `Upload failed (HTTP ${res.status})`);
      const jobId = String(json?.data?.jobId || '').trim();
      if (!jobId) throw new Error('Upload job did not start');
      setUploadJobId(jobId);
    } catch (e: any) {
      // Close the progress dialog too — otherwise a failed upload left it stuck at "Uploading… 0%".
      if (e?.name === 'AbortError') {
        if (timedOut) {
          setError('The upload did not get a reply from the server in time. Please try again — if it keeps happening, use "Clear stuck run" below first.');
          setRunBusy(true);
        }
      } else {
        setError(e?.message === 'Failed to fetch' ? 'Upload failed — the connection to the server dropped. Please try again.' : e?.message || 'Upload failed');
      }
      setUploading(false);
      setUploadPct(0);
    } finally {
      clearTimeout(timer);
      if (uploadAbortRef.current === ctrl) uploadAbortRef.current = null;
    }
  };

  // Stops whatever Bulk Grant upload is still queued/running on the server and frees the
  // one-at-a-time lock. Never touches QuickBooks (Step 1 is read-only there).
  const clearStuckRun = async (): Promise<boolean> => {
    setClearingRun(true);
    try {
      const res = await fetch('/api/grant-import/run-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-actor-user-id': actorUserId },
        body: JSON.stringify({ action: 'clear' }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.error || `Clear failed (HTTP ${res.status})`);
      const n = Number(json?.data?.clearedJobs || 0);
      const h = json?.data?.clearedHolder;
      setRunBusy(false);
      setError(null);
      setInfo(
        h || n > 0
          ? `Cleared: ${n} upload job(s) stopped${h ? `; freed the run started by ${h.actorName}` : ''}. You can upload the file now.`
          : 'Nothing else was running. You can upload the file now.'
      );
      return true;
    } catch (e: any) {
      setError(e?.message || 'Clear failed');
      return false;
    } finally {
      setClearingRun(false);
    }
  };

  // "Cancel" in the progress dialog: stop waiting here and stop the job on the server.
  const cancelUpload = async () => {
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    setUploadJobId(null);
    setUploading(false);
    setUploadPct(0);
    setUploadCounts(null);
    await clearStuckRun();
  };

  // Poll upload job progress until it finishes (accurate backend progress).
  useEffect(() => {
    if (!uploadJobId) return;
    let cancelled = false;

    const tick = async () => {
      try {
        const res = await fetch(`/api/grant-import/jobs/${encodeURIComponent(uploadJobId)}`, {
          headers: { 'x-actor-user-id': actorUserId },
        });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) throw new Error(json?.error || `Failed to fetch upload progress (HTTP ${res.status})`);
        const job = json.data as { status: string; pct: number; message: string; result?: any; error?: string };
        if (cancelled) return;
        setUploadPct(Number(job.pct) || 0);
        const msg = String(job.message || 'Processing…');
        setUploadMsg(msg);
        setUploadCounts(extractDoneTotal(msg));

        if (job.status === 'done') {
          const data = job.result;
          const doneBatchId = String(data?.batch?.id || '');
          if (!doneBatchId) throw new Error('Upload finished but no batch was returned');
          // The job reply carries no rows (too large for big files); load them from the slim preview route.
          setUploadPct(99);
          setUploadMsg('Loading preview…');
          await loadPreview(doneBatchId);
          if (cancelled) return;
          setBatchId(doneBatchId);
          const synced = Number(data?.summary?.qbSyncedRows || 0);
          if (synced > 0) {
            setInfo(`Updated in FMS: ${synced} row(s) (found in QuickBooks, not previously recorded in FMS).`);
          }
          setUploading(false);
          setUploadJobId(null);
          setUploadCounts(null);
          return;
        }

        if (job.status === 'failed') {
          setError(String(job.error || 'Upload processing failed'));
          setUploading(false);
          setUploadJobId(null);
          setUploadCounts(null);
          return;
        }
      } catch (e: any) {
        if (cancelled) return;
        setError(e?.message || 'Upload progress failed');
        setUploading(false);
        setUploadJobId(null);
        setUploadCounts(null);
        return;
      }

      setTimeout(tick, 500);
    };

    setUploading(true);
    void tick();
    return () => {
      cancelled = true;
    };
  }, [uploadJobId, actorUserId, loadPreview]);

  // <input type="date"> gives/needs ISO (YYYY-MM-DD); TPGateway's own Payment From
  // field uses DD-MM-YYYY, so convert only at the boundary.
  const isoToDdMmYyyy = (iso: string): string => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
  };

  const startFetch = async () => {
    if (!actorUserId) {
      setError('Login required.');
      return;
    }
    const startDateDdMmYyyy = isoToDdMmYyyy(fetchStartDate);
    if (!startDateDdMmYyyy) {
      setFetchError('Pick a start date.');
      return;
    }
    setFetchError(null);
    setError(null);
    setApplyResult(null);
    setRowFilter('all');
    setDateFrom('');
    setDateTo('');
    setSearchQuery('');
    setFetching(true);
    setFetchJobId(null);
    setFetchPhase('starting');
    setFetchMessage('Starting…');
    setFetchLog([]);
    setFetchScreen(null);
    setFetchNeedsOperator(false);
    setFetchStartedAtMs(Date.now());
    setFetchProgress(0);
    try {
      const res = await fetch('/api/finance/grant-fetch/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-actor-user-id': actorUserId },
        body: JSON.stringify({ startDate: startDateDdMmYyyy }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        // A 409 here means a PREVIOUS run is stuck (e.g. its office-machine relay was
        // interrupted mid-handshake by a deploy) rather than something actually running —
        // it still carries that job's id so it can be cancelled. Without capturing it here,
        // the Cancel button (gated on fetchJobId) never appears and there is no way to
        // clear it from the UI at all.
        const stuckJobId = String(json?.jobId || '').trim();
        if (stuckJobId) {
          setFetchJobId(stuckJobId);
          setFetchError(
            `${json?.error || 'A previous fetch is stuck.'} Click Cancel below to clear it, then try again.`
          );
        } else {
          setFetchError(json?.error || 'Failed to start fetch');
        }
        setFetching(false);
        return;
      }
      const jobId = String(json?.jobId || '').trim();
      if (!jobId) throw new Error('Fetch job did not start');
      setFetchJobId(jobId);
    } catch (e: any) {
      setFetchError(e?.message || 'Failed to start fetch');
      setFetching(false);
    }
  };

  const cancelFetch = async () => {
    if (!fetchJobId) return;
    try {
      await fetch('/api/finance/grant-fetch/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-actor-user-id': actorUserId },
        body: JSON.stringify({ jobId: fetchJobId }),
      });
    } catch {
      /* status poll will reflect the outcome regardless */
    }
  };

  /** Forward a click/type/key gesture to the headless browser during the Singpass step. */
  const sendFetchInput = async (input: { kind: 'click'; x: number; y: number } | { kind: 'type'; text: string } | { kind: 'key'; key: string }) => {
    if (!fetchJobId) return;
    try {
      await fetch('/api/finance/grant-fetch/input', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-actor-user-id': actorUserId },
        body: JSON.stringify({ jobId: fetchJobId, ...input }),
      });
    } catch {
      /* best-effort — the operator can simply try again */
    }
  };

  // Poll "Fetch from TPGateway" job progress until it finishes.
  useEffect(() => {
    if (!fetchJobId) return;
    let cancelled = false;
    // A single bad poll (proxy restart, brief network blip) must not kill a job that's
    // still running for another 1-2 minutes server-side — only give up after several
    // consecutive failures in a row. Reset on every successful poll.
    let consecutiveFailures = 0;
    const MAX_CONSECUTIVE_FAILURES = 5;

    const tick = async () => {
      try {
        const res = await fetch(`/api/finance/grant-fetch/status?jobId=${encodeURIComponent(fetchJobId)}`, {
          headers: { 'x-actor-user-id': actorUserId },
        });
        // A reverse-proxy hiccup (container restart, brief outage) returns a plain-text
        // "Bad Gateway" body, not JSON — read as text first so that doesn't crash res.json().
        const bodyText = await res.text();
        let json: any;
        try {
          json = JSON.parse(bodyText);
        } catch {
          throw new Error(res.ok ? 'Server returned a non-JSON response' : `Server temporarily unavailable (HTTP ${res.status})`);
        }
        if (!res.ok || !json?.success) throw new Error(json?.error || 'Failed to fetch progress');
        consecutiveFailures = 0;
        const job = json.data as {
          phase: string;
          message: string;
          log: Array<{ at: number; text: string }>;
          screen: { dataUrl: string; width: number; height: number; at: number } | null;
          needsOperator: boolean;
          rowsFound: number;
          result?: any;
          error?: string | null;
        };
        if (cancelled) return;

        setFetchPhase(job.phase);
        setFetchMessage(String(job.message || ''));
        setFetchLog(job.log || []);
        setFetchScreen(job.screen || null);
        setFetchNeedsOperator(!!job.needsOperator);
        setFetchRowsFound(Number(job.rowsFound) || 0);

        if (job.phase === 'done') {
          const data = job.result;
          const doneBatchId = String(data?.batch?.id || '');
          if (doneBatchId) {
            // Rows are not in the job reply (too large); load them from the slim preview route.
            setBatchId(doneBatchId);
            await loadPreview(doneBatchId).catch((e: any) => setFetchError(e?.message || 'Failed to load preview'));
          }
          setFetching(false);
          setFetchJobId(null);
          setFetchScreen(null);
          setFetchNeedsOperator(false);
          return;
        }
        if (job.phase === 'error' || job.phase === 'cancelled') {
          setFetchError(job.phase === 'error' ? job.error || 'Fetch failed' : null);
          setFetching(false);
          setFetchJobId(null);
          setFetchScreen(null);
          setFetchNeedsOperator(false);
          return;
        }
      } catch (e: any) {
        if (cancelled) return;
        consecutiveFailures += 1;
        if (consecutiveFailures < MAX_CONSECUTIVE_FAILURES) {
          // Transient — the job is likely still running server-side. Keep polling;
          // don't surface an error or stop for a single bad response.
          setTimeout(tick, 1500);
          return;
        }
        setFetchError(e?.message || 'Fetch progress failed');
        setFetching(false);
        setFetchJobId(null);
        return;
      }

      setTimeout(tick, 1500);
    };

    void tick();
    return () => {
      cancelled = true;
    };
  }, [fetchJobId, actorUserId, loadPreview]);

  // Where the bar "wants" to be for the current phase — the creep eases toward this,
  // same idea as the Direct Application "Confirm & fetch from TPGateway" panel.
  const fetchTargetPct = (phase: string): number => {
    if (phase === 'done') return 100;
    // Genuinely 0% — nothing has started. Letting the bar creep here would
    // suggest progress that does not exist yet (same reasoning as tpgTargetPct
    // for the Direct Application panel).
    if (phase === 'queued') return 0;
    const base: Record<string, number> = {
      starting: 4,
      awaiting_login: 12,
      navigating: 28,
      filtering: 38,
      downloading: 55,
      processing: 85,
      error: 100,
    };
    return base[phase] ?? 5;
  };

  // Continuously ease the displayed bar toward its phase target so it always looks like
  // it's moving (never frozen), and surges forward on phase changes.
  useEffect(() => {
    if (!fetching) return;
    const iv = setInterval(() => {
      setFetchProgress((prev) => {
        const target = fetchTargetPct(fetchPhase);
        const softCap = Math.min(target + 6, 97);
        if (prev >= softCap) return prev;
        return Math.min(softCap, prev + Math.max(0.3, (softCap - prev) * 0.08));
      });
    }, 180);
    return () => clearInterval(iv);
  }, [fetching, fetchPhase]);

  // Ticking clock for the elapsed-time readout while a fetch is running.
  useEffect(() => {
    if (!fetching) return;
    setFetchNowMs(Date.now());
    const iv = setInterval(() => setFetchNowMs(Date.now()), 1000);
    return () => clearInterval(iv);
  }, [fetching]);

  const fmtElapsed = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`);
  const fetchElapsedSec = fetchStartedAtMs ? Math.max(0, Math.round((fetchNowMs - fetchStartedAtMs) / 1000)) : 0;

  // Is an office-agent machine listening? On local dev this always reports notNeeded — the
  // browser opens right here. On the deployed site, staff otherwise click Fetch & Upload and
  // the run either starts or waits indefinitely with nothing to tell them which.
  useEffect(() => {
    if (!actorUserId) return;
    let cancelled = false;
    const check = async () => {
      try {
        const res = await fetch('/api/finance/grant-fetch/helper', { headers: { 'x-actor-user-id': actorUserId } });
        const json = await res.json();
        if (cancelled) return;
        if (res.ok && json?.success) setFetchHelper({ notNeeded: !!json.notNeeded, online: !!json.online });
      } catch {
        /* leave fetchHelper as-is — a transient failure here shouldn't flip the button state */
      }
    };
    void check();
    const iv = setInterval(check, 15000);
    return () => {
      cancelled = true;
      clearInterval(iv);
    };
  }, [actorUserId]);

  const handleDragEvents = (e: React.DragEvent<HTMLDivElement>, isOver: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(isOver);
  };

  const applySelectedFile = (selected: File | null) => {
    setFile(selected);
    setError(null);
    setApplyResult(null);
    setPreview(null);
    setBatchId(null);
    setDateFrom('');
    setDateTo('');
    setSearchQuery('');
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    const droppedFile = e.dataTransfer.files?.[0] || null;
    applySelectedFile(droppedFile);
  };

  const toggleRow = async (rowId: string, selected: boolean) => {
    if (!batchId) return;
    setPreview((p) =>
      p
        ? {
            ...p,
            rows: p.rows.map((r) => (r.id === rowId ? { ...r, selected_for_apply: selected } : r)),
          }
        : p
    );
    await fetch(`/api/grant-import/batches/${encodeURIComponent(batchId)}/rows`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-actor-user-id': actorUserId },
      body: JSON.stringify({ updates: [{ id: rowId, selected }] }),
    }).catch(() => {});
    await loadPreview(batchId);
  };

  const patchRowSelections = async (batchId: string, updates: Array<{ id: string; selected: boolean }>) => {
    const CHUNK = 500; // API limit in `pages/api/grant-import/batches/[batchId]/rows.ts`
    for (let i = 0; i < updates.length; i += CHUNK) {
      const chunk = updates.slice(i, i + CHUNK);
      const res = await fetch(`/api/grant-import/batches/${encodeURIComponent(batchId)}/rows`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-actor-user-id': actorUserId },
        body: JSON.stringify({ updates: chunk }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.error || `Failed to update row selection (chunk ${i + 1}-${i + chunk.length})`);
    }
  };

  const [downloadingFailed, setDownloadingFailed] = useState(false);

  /** Download failed/unmatched/ambiguous/invalid rows as a CSV (Excel opens these directly) for sharing. */
  const downloadFailedRows = async () => {
    if (!batchId) return;
    setDownloadingFailed(true);
    try {
      const res = await fetch(`/api/grant-import/batches/${encodeURIComponent(batchId)}/export?mode=problem`, {
        headers: { 'x-actor-user-id': actorUserId },
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(text || `Download failed (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const match = /filename="([^"]+)"/.exec(disposition);
      const filename = match?.[1] || `grant_import_failed_${batchId}.csv`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      setFetchError(e?.message || 'Could not download failed rows');
    } finally {
      setDownloadingFailed(false);
    }
  };

  const selectAllReady = async (selected: boolean) => {
    if (!preview || !batchId) return;
    const filteredIds = new Set(filteredRows.map((r) => r.id));
    const updates = filteredRows
      .filter((r) => String(r.match_status) === 'ready')
      .map((r) => ({ id: r.id, selected }));
    if (updates.length === 0) return;
    setPreview((p) =>
      p
        ? {
            ...p,
            rows: p.rows.map((r) =>
              String(r.match_status) === 'ready' && filteredIds.has(r.id) ? { ...r, selected_for_apply: selected } : r
            ),
          }
        : p
    );
    try {
      await patchRowSelections(batchId, updates);
      await loadPreview(batchId);
    } catch (e: any) {
      setError(e?.message || 'Failed to update selections');
      await loadPreview(batchId);
    }
  };

  const setAllSelectable = async (selected: boolean) => {
    if (!preview || !batchId) return;
    const filteredIds = new Set(filteredRows.map((r) => r.id));
    const updates = filteredRows
      .filter((r) => String(r.match_status) === 'ready')
      .map((r) => ({ id: r.id, selected }));
    if (updates.length === 0) return;
    setPreview((p) =>
      p
        ? {
            ...p,
            rows: p.rows.map((r) =>
              String(r.match_status) === 'ready' && filteredIds.has(r.id)
                ? { ...r, selected_for_apply: selected }
                : r
            ),
          }
        : p
    );
    try {
      await patchRowSelections(batchId, updates);
      await loadPreview(batchId);
    } catch (e: any) {
      setError(e?.message || 'Failed to update selections');
      await loadPreview(batchId);
    }
  };

  const apply = async () => {
    if (!batchId) return;
    setError(null);
    setApplyCounts({ done: 0, total: Math.max(0, selectedCount) });
    setApplyPct(0);
    setApplyMsg('Applying payments…');
    setApplying(true);
    try {
      const res = await fetch(`/api/grant-import/batches/${encodeURIComponent(batchId)}/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-actor-user-id': actorUserId },
        body: JSON.stringify({
          dryRun,
          allowOverwriteAlreadyApplied: allowOverwrite,
          rowIds: filteredRows
            .filter((r) => !!r.selected_for_apply && String(r.match_status) === 'ready')
            .map((r) => r.id),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) throw new Error(json?.error || 'Apply failed');
      setApplyResult(json.data);
    } catch (e: any) {
      setError(e?.message || 'Apply failed');
    } finally {
      setApplying(false);
      setApplyCounts(null);
      setApplyPct(0);
      // Refresh preview after modal closes so UI doesn't feel "stuck" at 100%.
      void loadPreview(batchId).catch(() => {});
    }
  };

  // During apply, poll a lightweight endpoint (counts only), not the full preview.
  useEffect(() => {
    if (!applying || !batchId) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/grant-import/batches/${encodeURIComponent(batchId)}/apply-progress`, {
          headers: { 'x-actor-user-id': actorUserId },
        });
        const json = await res.json();
        const data = json?.data as
          | {
              total_selected_ready?: number;
              done_selected_ready?: number;
            }
          | null
          | undefined;
        if (cancelled || !data) return;
        const total = Number(data.total_selected_ready ?? 0);
        const done = Number(data.done_selected_ready ?? 0);
        setApplyCounts((prev) => ({ done: Math.min(done, total), total: Math.max(total, prev?.total ?? 0) }));
        const pct = total > 0 ? Math.round((done / total) * 100) : 0;
        setApplyPct(pct);
        setApplyMsg(done >= total ? `Finishing… (${done}/${total})` : `Processing… (${done}/${total})`);
      } catch {
        // ignore
      }
    };
    void tick();
    const id = setInterval(() => void tick(), 800);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [applying, batchId, actorUserId]);

  useEffect(() => {
    if (!batchId) return;
    void loadPreview(batchId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchId]);

  return (
    <div className="space-y-6">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-2xl font-bold text-on-surface">Bulk Grant Payment Sync</h2>
      </div>

      <Card className="p-4 space-y-4">
        <div className="bg-purple-50 border border-purple-200 rounded-lg p-4">
          <h4 className="font-semibold text-purple-800 mb-1">Fetch from TPGateway</h4>
          <p className="text-sm text-purple-700">
            Scan the Singpass QR right here on this page — this signs in to TPGateway, opens Financial Transactions,
            filters to Paid from the start date below, and extracts every matching record directly into Step 2 for
            review. No Excel download/upload needed. Once it lands in Step 2, use the <strong>Payment Date</strong>{' '}
            filter there to narrow it down further. On the deployed site this is relayed through an office machine
            (same as Direct Application &quot;Confirm &amp; fetch from TPGateway&quot;) — see the status below. Use{' '}
            <strong>Upload Excel</strong> below as a fallback any time.
          </p>
        </div>

        {/* TPGateway's own constraint, straight from its Financial Transactions page — worth
            knowing here since it caps how far back "Fetch from TPGateway" can actually reach. */}
        <div className="bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-800 rounded-lg p-3">
          <p className="text-xs text-indigo-800 dark:text-indigo-300">
            TPGateway itself defaults to the last 30 days and caps how far back it will show at{' '}
            <strong>180 days</strong> from today, regardless of the start date you pick below.
          </p>
        </div>

        {/* Whether an office machine is listening for queued runs — only meaningful on the
            deployed site (notNeeded is true on local dev, where the browser opens right here). */}
        {fetchHelper && !fetchHelper.notNeeded && (
          <div className="flex items-center gap-2 text-xs">
            <span
              className={`inline-block w-2 h-2 rounded-full ${fetchHelper.online ? 'bg-emerald-500' : 'bg-gray-400'}`}
            />
            <span className="text-on-surface-secondary">
              Office machine: {fetchHelper.online ? 'online' : 'offline — a run will queue until one connects'}
            </span>
          </div>
        )}

        <div className="flex items-end gap-3 flex-wrap">
          <div className="min-w-0">
            <label className="block text-xs font-semibold text-on-surface-secondary mb-1">Start date</label>
            <input
              type="date"
              value={fetchStartDate}
              onChange={(e) => setFetchStartDate(e.target.value)}
              disabled={fetching}
              className="px-3 py-2 rounded-lg border border-default bg-surface text-sm disabled:opacity-50"
            />
          </div>
          <Button
            type="button"
            onClick={() => void startFetch()}
            disabled={fetching || !actorUserId || (fetchHelper !== null && !fetchHelper.notNeeded && !fetchHelper.online)}
          >
            {fetching ? 'Fetching…' : 'Fetch & Upload'}
          </Button>
          {(fetching || fetchJobId) && (
            <Button type="button" variant="outline" onClick={() => void cancelFetch()}>
              Cancel
            </Button>
          )}
        </div>

        {fetchError && (
          <div className="p-3 bg-danger-bg text-danger rounded-lg text-sm whitespace-pre-line">
            {fetchError}
          </div>
        )}

        {fetching && (
          <div className="rounded-lg border border-default bg-surface-elevated p-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                <span className="inline-block w-4 h-4 border-2 border-purple-400 border-t-transparent rounded-full animate-spin" />
                <span className="text-sm font-semibold text-on-surface">{FETCH_PHASE_LABEL[fetchPhase] || fetchPhase || 'Working…'}</span>
              </div>
              <span className="text-xs text-on-surface-secondary text-right">{fetchMessage}</span>
            </div>

            {fetchRowsFound > 0 && (
              <p className="text-[11px] mt-1 text-on-surface-secondary">{fetchRowsFound} row(s) extracted so far.</p>
            )}

            {/* Same eased "always moving" bar as the Direct Application Confirm & fetch panel —
                Playwright steps have no natural byte/row count, so this is a phase-based estimate. */}
            <div className="mt-3">
              <div className="flex justify-between text-[11px] text-on-surface-secondary mb-1">
                <span>{FETCH_PHASE_LABEL[fetchPhase] || 'Working…'}</span>
                <span className="tabular-nums">{fmtElapsed(fetchElapsedSec)} · {Math.round(fetchProgress)}%</span>
              </div>
              <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2 overflow-hidden">
                <div
                  className="h-2 rounded-full bg-purple-500 transition-all duration-200 ease-out"
                  style={{ width: `${fetchProgress}%` }}
                />
              </div>
            </div>

            {/* The Singpass step. The browser is headless, so the operator cannot see it
                directly — these are live frames of it, streamed into this panel. Clicking
                the picture forwards a click at the same spot on the real page, which is all
                this flow needs: a tap or two, then scan the QR. */}
            {fetchNeedsOperator && fetchScreen && (
              <div className="mt-4 rounded-lg border border-blue-300 dark:border-blue-800 bg-info-bg p-4">
                <div className="flex items-start justify-between gap-3 flex-wrap mb-3">
                  <div>
                    <p className="text-sm font-semibold text-blue-900 dark:text-blue-200">Sign in with Singpass to continue</p>
                    <p className="text-xs text-info mt-1 max-w-2xl">
                      This is the live browser running for this fetch. Scan the QR with the Singpass app on your
                      phone — you are signing in as yourself. Click the picture if you need to press something on
                      the page.
                    </p>
                  </div>
                  <span className="text-[11px] text-primary tabular-nums">
                    updated {new Date(fetchScreen.at).toLocaleTimeString([], { hour12: false })}
                  </span>
                </div>
                <img
                  src={fetchScreen.dataUrl}
                  alt="Live view of the TPGateway sign-in page"
                  onClick={(e) => {
                    // Map the click from however large the image is rendered back to the page's own coordinate system.
                    const r = (e.target as HTMLImageElement).getBoundingClientRect();
                    const x = ((e.clientX - r.left) / r.width) * (fetchScreen.width || 1);
                    const y = ((e.clientY - r.top) / r.height) * (fetchScreen.height || 1);
                    void sendFetchInput({ kind: 'click', x: Math.round(x), y: Math.round(y) });
                  }}
                  className="w-full rounded border border-blue-200 dark:border-blue-800 cursor-pointer bg-white"
                />
              </div>
            )}

            {/* Activity feed — what the run is touching right now. Threaded dots, newest last,
                same styling as the Direct Application Confirm & fetch panel. */}
            {fetchLog.length > 0 && (
              <div className="mt-4">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-on-surface-secondary">Activity</p>
                  <span className="flex items-center gap-1.5 text-[10px] font-medium text-purple-500 dark:text-purple-400">
                    <span className="relative flex w-1.5 h-1.5">
                      <span className="absolute inline-flex w-full h-full rounded-full bg-purple-400 opacity-75 animate-ping" />
                      <span className="relative inline-flex w-1.5 h-1.5 rounded-full bg-purple-500" />
                    </span>
                    Live
                  </span>
                </div>
                <div className="max-h-44 overflow-y-auto rounded-xl border border-default bg-surface px-4 py-3">
                  <ol className="space-y-3">
                    {fetchLog.slice(-12).map((entry, i, shown) => {
                      const isLast = i === shown.length - 1;
                      return (
                        <li key={`${entry.at}-${i}`} className="relative flex gap-3">
                          {!isLast && (
                            <span aria-hidden className="absolute left-[4px] top-3 -bottom-3 w-px bg-default" />
                          )}
                          <span className="relative flex-shrink-0 mt-1.5 w-[9px] h-[9px]">
                            {isLast ? (
                              <>
                                <span className="absolute inset-0 rounded-full bg-purple-400 opacity-60 animate-ping" />
                                <span className="relative block w-[9px] h-[9px] rounded-full bg-purple-500" />
                              </>
                            ) : (
                              <span className="block w-[9px] h-[9px] rounded-full bg-gray-300 dark:bg-gray-600 ring-4 ring-surface" />
                            )}
                          </span>
                          <div className="min-w-0 flex-1 flex items-baseline justify-between gap-3">
                            <span className={`text-xs leading-relaxed ${isLast ? 'font-semibold text-on-surface' : 'text-on-surface-secondary'}`}>
                              {entry.text}
                            </span>
                            <span className="flex-shrink-0 text-[10px] tabular-nums text-on-surface-secondary">
                              {new Date(entry.at).toLocaleTimeString([], { hour12: false })}
                            </span>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                </div>
              </div>
            )}
          </div>
        )}
      </Card>

      <Card className="p-4 space-y-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!actorUserId) {
              setError('Login required.');
              return;
            }
            if (!file) {
              setError('Please choose an Excel file (.xlsx) to upload.');
              return;
            }
            if (fileValidationError) {
              setError(fileValidationError);
              return;
            }
            void upload();
          }}
          className="space-y-4"
        >
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
            <h4 className="font-semibold text-amber-800 mb-1">Step 1 — Upload & Preview</h4>
            <div className="text-sm text-amber-700">
              Upload the TPGateway Disbursement Excel (.xlsx). We will parse, validate, match and show a full preview. No QB writes happen
              in Step 1.
            </div>
          </div>

          <div className="text-center">
            <h3 className="text-xl font-bold dark:text-white">Upload Disbursement File</h3>
            <p className="text-muted mt-1">
              Upload a TPGateway disbursement export to preview matches before applying any QB updates.
            </p>
          </div>

          <div
            onDragOver={(e) => handleDragEvents(e, true)}
            onDragLeave={(e) => handleDragEvents(e, false)}
            onDrop={handleDrop}
            className={`p-10 border-2 border-dashed rounded-lg text-center cursor-pointer transition-colors ${
              isDragOver ? 'border-blue-500 bg-info-bg' : 'border-strong hover:border-blue-500'
            }`}
          >
            <input
              id={fileInputId}
              type="file"
              className="hidden"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(e) => applySelectedFile(e.target.files?.[0] || null)}
            />
            <label htmlFor={fileInputId} className="cursor-pointer">
              <Icon name={IconName.Upload} className="w-12 h-12 mx-auto text-muted" />
              <p className="mt-2 font-semibold text-on-surface">
                {file ? file.name : 'Drag & drop your file here, or click to browse'}
              </p>
              <p className="text-xs text-muted mt-1">XLSX file format</p>
              {file && <p className="text-xs text-muted mt-1">{(file.size / 1024 / 1024).toFixed(2)} MB</p>}
            </label>
          </div>

          {fileValidationError && !error && (
            <div className="p-3 bg-warning-bg text-warning rounded-lg text-sm">
              {fileValidationError}
            </div>
          )}

          {error && (
            <div className="mt-4 bg-danger-bg border border-red-200 dark:border-red-800 rounded-lg p-4 flex items-start gap-3">
              <div className="flex-shrink-0 w-10 h-10 bg-white dark:bg-red-900/50 border border-red-200 dark:border-red-700 rounded-full flex items-center justify-center">
                <Icon name={IconName.Close} className="w-5 h-5 text-red-500 dark:text-red-400" />
              </div>
              <div className="flex-1 min-w-0">
                <h4 className="font-semibold text-on-surface">Something went wrong!</h4>
                <p className="text-sm text-on-surface-secondary mt-1 whitespace-pre-line">{error}</p>
                {runBusy && (
                  <button
                    type="button"
                    className="btn btn-outline mt-3 text-sm"
                    disabled={clearingRun}
                    onClick={() => void clearStuckRun()}
                    title="Stops any Bulk Grant upload still running on the server and frees it for a new upload. Does not change QuickBooks."
                  >
                    {clearingRun ? 'Clearing…' : 'Clear stuck run'}
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setError(null)}
                className="flex-shrink-0 text-muted hover:text-gray-600 dark:hover:text-gray-300"
              >
                <Icon name={IconName.Close} className="w-5 h-5" />
              </button>
            </div>
          )}

          {info && !error && (
            <div className="p-3 bg-success-bg text-success rounded-lg text-sm">
              {info}
            </div>
          )}

          {batchId && (
            <div className="p-3 bg-surface-elevated rounded-lg text-xs text-on-surface-secondary">
              Batch: <span className="font-mono">{batchId}</span>
            </div>
          )}

          <div className="flex justify-end items-center">
            <Button type="submit" disabled={!file || uploading || !!fileValidationError || !actorUserId}>
              {uploading ? 'Processing…' : 'Upload & Process'}
            </Button>
          </div>

          {!actorUserId && <p className="text-xs text-danger">Login required.</p>}
        </form>
      </Card>

      {preview && (
        <>
          <Card className="p-4">
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
              <h4 className="font-semibold text-amber-800 mb-1">Step 2 — Review & Select</h4>
              <div className="text-sm text-amber-700">
                Review the preview rows and keep only <span className="font-semibold">READY</span> rows selected. Unmatched / Ambiguous /
                Invalid rows cannot be applied.
              </div>
              <div className="mt-2 text-xs text-amber-700">
                <span className="font-semibold">Ambiguous</span> = Grant ID matches more than one record (needs manual fix).{' '}
                <span className="font-semibold">Unmatched</span> = Grant ID / enrolment isn’t found in our system yet (add it first, then re-upload).
              </div>
            </div>
          </Card>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Card className="p-3 text-center">
              <div className="text-lg font-bold text-on-surface">{counts.total}</div>
              <div className="text-[11px] text-on-surface-secondary">Total</div>
            </Card>
            <Card className="p-3 text-center border border-emerald-500/30 bg-emerald-50/40 dark:bg-emerald-900/10">
              <div className="text-lg font-bold text-success">{counts.ready}</div>
              <div className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">Ready</div>
            </Card>
            <Card className="p-3 text-center border border-amber-500/30 bg-amber-50/40 dark:bg-amber-900/10">
              <div className="text-lg font-bold text-warning">{counts.already}</div>
              <div className="text-[11px] text-amber-700/80 dark:text-amber-300/80">Already Applied</div>
            </Card>
            <Card className="p-3 text-center border border-red-500/30 bg-red-50/40 dark:bg-red-900/10">
              <div className="text-lg font-bold text-danger">{counts.problem}</div>
              <div className="text-[11px] text-red-700/80 dark:text-red-300/80">Need Attention</div>
            </Card>
          </div>

          <Card className="p-5">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
              <div className="flex items-center gap-2 flex-wrap">
                <Button variant="outline" onClick={() => void selectAllReady(true)}>
                  Select all Ready
                </Button>
                <Button variant="outline" onClick={() => void selectAllReady(false)}>
                  Deselect all Ready
                </Button>
                <span className="text-xs text-on-surface-secondary">
                  Selected: <span className="font-semibold text-on-surface">{selectedCount}</span>
                </span>
                <Button
                  variant="outline"
                  onClick={() => void downloadFailedRows()}
                  disabled={downloadingFailed || !batchId || counts.failedToDownload === 0}
                  title="Download failed / unmatched / ambiguous / invalid rows as CSV (opens in Excel)"
                >
                  {downloadingFailed ? 'Downloading…' : `Download Failed Rows (${counts.failedToDownload})`}
                </Button>
              </div>

              <div className="flex items-center gap-3 flex-wrap justify-end">
                {showDryRunToggle && (
                  <label className="flex items-center gap-2 text-xs text-on-surface-secondary">
                    <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
                    Dry-run (no QB writes)
                  </label>
                )}
                <label className="flex items-center gap-2 text-xs text-on-surface-secondary">
                  <input
                    type="checkbox"
                    checked={allowOverwrite}
                    onChange={(e) => setAllowOverwrite(e.target.checked)}
                  />
                  Allow overwrite already-applied
                </label>
                <Button onClick={() => void apply()} disabled={applying || !batchId || selectedCount === 0}>
                  {applying ? 'Applying…' : `Apply Selected (${selectedCount})`}
                </Button>
              </div>
            </div>
          </Card>

          {applyResult && (
            <>
              <Card className="p-4">
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
                  <h4 className="font-semibold text-amber-800 mb-1">Step 3 — Apply & Results</h4>
                  <div className="text-sm text-amber-700">
                    Click <span className="font-semibold">Apply Selected</span> to update QB and then recalculate enrolment grant payment
                    status. Review the results below.
                  </div>
                </div>
              </Card>

              <Card className="p-5">
                <div className="flex items-center gap-2">
                  <Icon name={IconName.CheckCircle} className="w-5 h-5 text-success" />
                  <div className="text-sm font-semibold text-on-surface">Apply finished</div>
                </div>
                <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    { label: 'Total selected', value: applyResult?.summary?.totalSelected ?? '-' },
                    { label: 'Applied', value: applyResult?.summary?.applied ?? '-' },
                    { label: 'Skipped', value: applyResult?.summary?.skipped ?? '-' },
                    { label: 'Failed', value: applyResult?.summary?.failed ?? '-' },
                  ].map((x) => (
                    <div key={x.label} className="rounded-xl border border-default bg-surface p-3">
                      <div className="text-xs text-on-surface-secondary">{x.label}</div>
                      <div className="text-2xl font-bold text-on-surface">{x.value}</div>
                    </div>
                  ))}
                </div>

                {Array.isArray(applyResult?.results) && applyResult.results.some((r: any) => r?.status === 'failed') && (
                  <div className="mt-4 rounded-xl border border-red-200 dark:border-red-800 bg-red-50/70 dark:bg-red-900/20 p-3">
                    <div className="text-sm font-semibold text-danger">Failed rows</div>
                    <ul className="mt-2 space-y-1 text-xs text-danger">
                      {applyResult.results
                        .filter((r: any) => r?.status === 'failed')
                        .slice(0, 10)
                        .map((r: any) => (
                          <li key={String(r.rowId)} className="font-mono whitespace-pre-wrap">
                            {String(r.rowId)} — {String(r.error || 'Failed')}
                          </li>
                        ))}
                    </ul>
                    {applyResult.results.filter((r: any) => r?.status === 'failed').length > 10 && (
                      <div className="mt-2 text-[11px] text-danger">
                        Showing first 10 failures. See table for per-row errors.
                      </div>
                    )}
                  </div>
                )}
              </Card>
            </>
          )}

          <Card className="overflow-hidden">
            {/* Filter pill bar */}
            <div className="flex items-center gap-2 flex-wrap px-4 py-3 border-b border-default bg-surface-elevated">
              <span className="text-[11px] font-semibold text-on-surface-secondary uppercase tracking-wider mr-1">Filter:</span>
              {(
                [
                  { key: 'all',            label: 'All',            count: preview.rows.length,                                                                     activeClass: 'bg-gray-700 text-white dark:bg-gray-200 dark:text-gray-900' },
                  { key: 'ready',          label: 'Ready',          count: counts.ready,                                                                            activeClass: 'bg-emerald-700 text-white' },
                  { key: 'already_applied',label: 'Already Applied',count: counts.already,                                                                          activeClass: 'bg-amber-700 text-white' },
                  { key: 'unmatched',      label: 'Unmatched',      count: counts.unmatched,                                                                        activeClass: 'bg-red-600 text-white' },
                  { key: 'ambiguous',      label: 'Ambiguous',      count: counts.ambiguous,                                                                        activeClass: 'bg-red-600 text-white' },
                  { key: 'invalid',        label: 'Invalid',        count: counts.invalid,                                                                          activeClass: 'bg-gray-500 text-white' },
                  ...(applyResult ? [
                    { key: 'applied', label: 'Applied', count: preview.rows.filter(isFreshlyApplied).length, activeClass: 'bg-emerald-700 text-white' },
                    { key: 'skipped', label: 'Skipped', count: preview.rows.filter((r) => String(r.apply_status || '') === 'skipped').length, activeClass: 'bg-amber-700 text-white' },
                    { key: 'failed',  label: 'Failed',  count: preview.rows.filter((r) => String(r.apply_status || '') === 'failed').length,  activeClass: 'bg-red-600 text-white' },
                  ] : []),
                ] as Array<{ key: string; label: string; count: number; activeClass: string }>
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setRowFilter(opt.key)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors ${
                    rowFilter === opt.key
                      ? opt.activeClass
                      : 'bg-surface text-on-surface-secondary border border-default hover:bg-surface-hover'
                  }`}
                >
                  {opt.label} ({opt.count})
                </button>
              ))}
              {(rowFilter !== 'all' || dateFrom || dateTo) && (
                <span className="ml-auto text-[11px] text-on-surface-secondary">
                  Showing {filteredRows.length} of {preview.rows.length} rows
                </span>
              )}
            </div>
            {/* Payment date range filter */}
            <div className="flex items-center gap-3 flex-wrap px-4 py-2.5 border-b border-default bg-surface-elevated/60">
              <span className="text-[11px] font-semibold text-on-surface-secondary uppercase tracking-wider mr-1">Payment Date:</span>
              <div className="flex items-center gap-2">
                <label className="text-[11px] text-on-surface-secondary">From</label>
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="px-2 py-1 rounded border border-default bg-surface text-xs text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
              <div className="flex items-center gap-2">
                <label className="text-[11px] text-on-surface-secondary">To</label>
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="px-2 py-1 rounded border border-default bg-surface text-xs text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
              {(dateFrom || dateTo) && (
                <button
                  type="button"
                  onClick={() => { setDateFrom(''); setDateTo(''); }}
                  className="text-[11px] text-on-surface-secondary hover:text-on-surface underline"
                >
                  Clear dates
                </button>
              )}
            </div>
            {/* ENR / GRN search */}
            <div className="flex items-center gap-3 flex-wrap px-4 py-2.5 border-b border-default bg-surface-elevated/60">
              <span className="text-[11px] font-semibold text-on-surface-secondary uppercase tracking-wider mr-1">Search:</span>
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="ENR or GRN…"
                  className="pl-2 pr-7 py-1 rounded border border-default bg-surface text-xs text-on-surface focus:outline-none focus:ring-1 focus:ring-primary w-52"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-1.5 text-on-surface-secondary hover:text-on-surface"
                    aria-label="Clear search"
                  >
                    <Icon name={IconName.Close} className="w-3 h-3" />
                  </button>
                )}
              </div>
              {searchQuery.trim() && (
                <span className="text-[11px] text-on-surface-secondary">
                  {filteredRows.length} match{filteredRows.length !== 1 ? 'es' : ''}
                </span>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="border-b border-default bg-surface-elevated">
                    <th className="px-3 py-2 text-xs text-left">
                      {(() => {
                        const selectable = filteredRows.filter(isStillReady);
                        const allSelected = selectable.length > 0 && selectable.every((r) => !!r.selected_for_apply);
                        const someSelected = selectable.some((r) => !!r.selected_for_apply);
                        const nextChecked = !allSelected;
                        return (
                          <button
                            type="button"
                            onClick={() => void setAllSelectable(nextChecked)}
                            className="inline-flex items-center justify-center -m-2 p-2 rounded-md hover:bg-surface-hover cursor-pointer"
                            title="Select / deselect all READY rows"
                            aria-label="Select / deselect all READY rows"
                          >
                            <input
                              type="checkbox"
                              checked={allSelected}
                              ref={(el) => {
                                if (el) el.indeterminate = !allSelected && someSelected;
                              }}
                              onChange={() => {}}
                              className="pointer-events-none"
                            />
                          </button>
                        );
                      })()}
                    </th>
                    <th className="px-3 py-2 text-xs text-left">#</th>
                    <th className="px-3 py-2 text-xs text-left">ENR</th>
                    <th className="px-3 py-2 text-xs text-left">GRN</th>
                    <th className="px-3 py-2 text-xs text-left">TC Invoice</th>
                    <th className="px-3 py-2 text-xs text-left">Scheme</th>
                    <th className="px-3 py-2 text-xs text-right">Amount</th>
                    <th className="px-3 py-2 text-xs text-left">Payment Date</th>
                    <th className="px-3 py-2 text-xs text-left">Bank Ref</th>
                    <th className="px-3 py-2 text-xs text-left">FMS status</th>
                    <th className="px-3 py-2 text-xs text-left">QuickBooks</th>
                    <th className="px-3 py-2 text-xs text-left">Error</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-default">
                  {filteredRows.length === 0 && (
                    <tr>
                      <td colSpan={12} className="px-4 py-6 text-center text-xs text-on-surface-secondary">
                        No rows match the selected filter.
                      </td>
                    </tr>
                  )}
                  {filteredRows.map((r) => {
                    const disabled = ['unmatched', 'ambiguous', 'invalid'].includes(String(r.match_status));
                    const selectable = isStillReady(r);
                    const disabledAny = disabled || !selectable;
                    const fmsStatus = r.fms_updated_live ? 'updated' : 'not updated';
                    const qbStatus = r.qb_applied_live ? 'applied' : 'not applied';
                    return (
                      <tr
                        key={r.id}
                        className={
                          String(r.match_status) === 'already_applied'
                            ? 'bg-amber-50/40 dark:bg-amber-900/10'
                            : disabled
                              ? 'bg-red-50/30 dark:bg-red-900/10'
                              : ''
                        }
                      >
                        <td className="px-3 py-2">
                          <button
                            type="button"
                            disabled={disabledAny}
                            onClick={() => void toggleRow(r.id, !r.selected_for_apply)}
                            className={`inline-flex items-center justify-center -m-2 p-2 rounded-md ${
                              disabledAny ? 'cursor-not-allowed opacity-50' : 'hover:bg-surface-hover cursor-pointer'
                            }`}
                            title={disabledAny ? 'Only READY rows can be selected' : 'Select / deselect row'}
                            aria-label={disabledAny ? 'Only READY rows can be selected' : 'Select / deselect row'}
                          >
                            <input
                              type="checkbox"
                              checked={!!r.selected_for_apply}
                              disabled={disabledAny}
                              onChange={() => {}}
                              className="pointer-events-none"
                            />
                          </button>
                        </td>
                        <td className="px-3 py-2 text-xs font-mono">{r.row_number}</td>
                        <td className="px-3 py-2 text-xs font-mono">{r.enrolment_id || '-'}</td>
                        <td className="px-3 py-2 text-xs font-mono">{r.grant_id || '-'}</td>
                        <td className="px-3 py-2 text-xs font-mono">{r.tc_invoice_doc_number || '-'}</td>
                        <td className="px-3 py-2 text-xs">{r.scheme || '-'}</td>
                        <td className="px-3 py-2 text-xs text-right font-mono">
                          {r.amount_raw || (r.amount_parsed ? fmtMoney(Number(r.amount_parsed)) : '-') }
                        </td>
                        <td className="px-3 py-2 text-xs font-mono">{r.payment_date_parsed || '-'}</td>
                        <td className="px-3 py-2 text-xs font-mono">{r.bank_reference_id || '-'}</td>
                        <td className="px-3 py-2">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded text-[11px] font-semibold ${
                              fmsStatus === 'updated'
                                ? 'bg-success-bg text-success'
                                : 'bg-surface-elevated text-on-surface-secondary'
                            }`}
                          >
                            {fmsStatus}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded text-[11px] font-semibold ${
                              qbStatus === 'applied'
                                ? 'bg-success-bg text-success'
                                : 'bg-surface-elevated text-on-surface-secondary'
                            }`}
                          >
                            {qbStatus}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-xs text-on-surface-secondary whitespace-pre-wrap max-w-[420px]">
                          {r.apply_error ? String(r.apply_error) : ''}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}

      {uploading && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="w-[460px] max-w-[92vw] rounded-xl border border-default bg-surface p-6 shadow-2xl">
            <div className="text-base font-semibold text-on-surface">Processing file…</div>
            <div className="mt-1 text-xs text-on-surface-secondary">{uploadMsg}</div>
            {uploadCounts ? (
              <div className="mt-1 text-xs text-on-surface-secondary">
                {uploadCounts.done}/{uploadCounts.total}
              </div>
            ) : null}

            <div className="mt-5 flex items-center justify-center">
              <CircularProgress pct={uploadPct} label={uploadMsg} />
            </div>

            <div className="mt-4 h-2 w-full rounded-full bg-surface-elevated overflow-hidden">
              <div className="h-full bg-primary transition-all" style={{ width: `${Math.max(0, Math.min(100, uploadPct))}%` }} />
            </div>

            <div className="mt-3 text-[11px] text-on-surface-secondary text-center">
              This step does read-only QuickBooks checks and builds the preview.
            </div>

            <div className="mt-4 flex justify-center">
              <button
                type="button"
                className="btn btn-ghost text-sm"
                disabled={clearingRun}
                onClick={() => void cancelUpload()}
                title="Stop this upload. Nothing is written to QuickBooks in this step."
              >
                {clearingRun ? 'Cancelling…' : 'Cancel'}
              </button>
            </div>
          </div>
        </div>
      )}

      {applying && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="w-[460px] max-w-[92vw] rounded-xl border border-default bg-surface p-6 shadow-2xl">
            <div className="text-base font-semibold text-on-surface">Applying payments (Step 2)…</div>
            <div className="mt-1 text-xs text-on-surface-secondary">{applyMsg}</div>
            {applyCounts && applyCounts.total > 0 ? (
              <div className="mt-1 text-xs font-semibold tabular-nums text-on-surface">
                {applyCounts.done}/{applyCounts.total}
              </div>
            ) : null}

            <div className="mt-5 flex items-center justify-center">
              <CircularProgress pct={applyPct} label={applyMsg} />
            </div>

            <div className="mt-4 h-2 w-full rounded-full bg-surface-elevated overflow-hidden">
              <div className="h-full bg-primary transition-all" style={{ width: `${Math.max(0, Math.min(100, applyPct))}%` }} />
            </div>

            <div className="mt-3 text-[11px] text-on-surface-secondary text-center">
              Updates QuickBooks and FMS as each selected row finishes. You can leave this page open until it completes.
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default GrantImportView;

