'use client';

import { useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { SettingsCard } from '../SettingsCard';
import { SettingsHeader } from '../SettingsHeader';
import { SettingsRow } from '../SettingsRow';
import { DeleteAllChats } from './DeleteAllChats';

interface AiLearningResponse {
  ok?: boolean;
  preference?: {
    enabled?: boolean;
  };
}

export function PrivacySection() {
  const [aiLearningEnabled, setAiLearningEnabled] = useState(false);
  const [loadingPreference, setLoadingPreference] = useState(true);
  const [savingPreference, setSavingPreference] = useState(false);
  const requestSeq = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/privacy/ai-learning', {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return;
        const body = (await response.json()) as AiLearningResponse;
        if (!controller.signal.aborted && typeof body.preference?.enabled === 'boolean') {
          setAiLearningEnabled(body.preference.enabled);
        }
      })
      .catch(() => {
        // Fail closed to disabled when offline or unavailable.
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingPreference(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, []);

  useEffect(() => {
    const handleDataDeleted = () => {
      setAiLearningEnabled(false);
    };
    window.addEventListener('kavora:data-deleted', handleDataDeleted);
    return () => {
      window.removeEventListener('kavora:data-deleted', handleDataDeleted);
    };
  }, []);

  const handleToggleAiLearning = async (next: boolean) => {
    if (savingPreference) return;
    const previous = aiLearningEnabled;
    const seq = ++requestSeq.current;
    setAiLearningEnabled(next);
    setSavingPreference(true);

    try {
      const response = await fetch('/api/privacy/ai-learning', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ enabled: next, consentVersion: 'v1' }),
      });
      if (!response.ok) {
        throw new Error(`HTTP_${response.status}`);
      }
      const body = (await response.json()) as AiLearningResponse;
      if (seq === requestSeq.current && typeof body.preference?.enabled === 'boolean') {
        setAiLearningEnabled(body.preference.enabled);
      }
    } catch {
      if (seq === requestSeq.current) {
        setAiLearningEnabled(previous);
        toast.error('Could not update your AI learning preference. Please try again.');
      }
    } finally {
      if (seq === requestSeq.current) {
        setSavingPreference(false);
      }
    }
  };

  return (
    <div className="kv-settings-page">
      <SettingsHeader title="Privacy" backHref="/settings" />
      <div className="kv-settings-cards">
        <SettingsCard label="Your data">
          <p className="kv-settings-copy">
            Chats are stored on this device and may be synchronized to the workspace backend.
            When signed in, settings sync to your account. Use Data controls to delete your chats.
          </p>
        </SettingsCard>
        <SettingsCard label="AI improvement">
          <SettingsRow
            label="Help improve Kavora"
            value={loadingPreference ? 'Loading…' : undefined}
            icon={Sparkles}
            toggle={{
              checked: aiLearningEnabled,
              onChange: (next) => {
                void handleToggleAiLearning(next);
              },
            }}
          />
          <p className="kv-settings-note">
            Off by default. When enabled, completed answers may be checked asynchronously after
            delivery using sanitized claim searches against external web search providers, and
            derived quality candidates require review before any use. Normal chat speed is
            unchanged, and you can turn this off or delete your data at any time.
          </p>
        </SettingsCard>
        <SettingsCard label="Danger zone">
          <DeleteAllChats />
        </SettingsCard>
      </div>
    </div>
  );
}
