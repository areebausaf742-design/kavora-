import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttachmentTray } from '@/components/chat/AttachmentTray';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

import { toast } from 'sonner';

const toastError = vi.mocked(toast.error);

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('oversized attachment feedback', () => {
  it('shows the exact 3 MB limit toast for a file one byte over the per-file limit', async () => {
    render(<AttachmentTray attachments={[]} onChange={vi.fn()} />);
    const file = new File([new Uint8Array(3_000_001)], 'large.txt', {
      type: 'text/plain',
    });

    fireEvent.change(screen.getByLabelText('Choose photos and files'), {
      target: { files: [file] },
    });

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        'File too large. Kavora currently supports files up to 3MB.',
      ),
    );
    expect(screen.queryByText('large.txt')).not.toBeInTheDocument();
  });
});
