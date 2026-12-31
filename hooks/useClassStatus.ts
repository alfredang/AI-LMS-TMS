import { useRef, useState } from 'react';
import { getApiUrl } from '@/lib/urlHelpers';
import type { BookingStatusChange, ClassStatus, ManualStatusChange } from '@/lib/class/classStatusRules';

export function useClassStatus() {
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ status?: ClassStatus; messages: string[] }>();
  async function save(change: ManualStatusChange | BookingStatusChange) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      const response = await fetch(getApiUrl('/api/admin/class-status'), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
      });
      const data = await response.json();
      if (!response.ok || !data.status) {
        setResult({ messages: [data.error || 'Refresh the class and check its status.'] });
      } else {
        setResult({ status: data.status, messages: data.messages });
      }
    } catch {
      setResult({ messages: ['Unable to verify the change. Refresh and check the class before trying again.'] });
    } finally {
      setBusy(false);
      saving.current = false;
    }
  }
  return { save, busy, result };
}
