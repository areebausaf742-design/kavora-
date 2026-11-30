'use client';

import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { SettingsRow } from '../SettingsRow';
import { BottomSheet } from '../BottomSheet';
import { deleteAllChats } from '../data-actions';

/**
 * "Delete all chats" row with a confirm sheet. Deletes through the real
 * backend (/api/threads) and clears local state before reporting back.
 */
export function DeleteAllChats() {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const confirm = async () => {
    setDeleting(true);
    const { deleted, failed } = await deleteAllChats();
    setDeleting(false);
    setConfirmOpen(false);
    if (failed > 0 && deleted === 0) {
      toast.error('Could not delete your chats. Please try again.');
    } else if (failed > 0) {
      toast.error('Some chats could not be removed. Please try again.');
    } else {
      toast.success('All chats deleted');
    }
  };

  return (
    <>
      <SettingsRow
        label="Delete all chats"
        icon={Trash2}
        danger
        onClick={() => setConfirmOpen(true)}
      />
      <BottomSheet open={confirmOpen} onClose={() => setConfirmOpen(false)} title="Delete all chats?">
        <p className="kv-settings-sheet-copy">
          This permanently deletes every chat on this device and on the server. This cannot be undone.
        </p>
        <div className="kv-settings-sheet-actions">
          <button
            type="button"
            className="kv-settings-sheet-button is-danger"
            disabled={deleting}
            onClick={() => void confirm()}
          >
            {deleting ? 'Deleting…' : 'Delete all chats'}
          </button>
          <button
            type="button"
            className="kv-settings-sheet-button"
            disabled={deleting}
            onClick={() => setConfirmOpen(false)}
          >
            Cancel
          </button>
        </div>
      </BottomSheet>
    </>
  );
}
