import { afterEach, describe, expect, it, vi } from 'vitest';
import { filesToAttachments, uploadAttachments } from '@/features/attachments/client';
import { MAX_ATTACHMENT_BYTES, MAX_TOTAL_ATTACHMENT_BYTES } from '@/features/attachments/contracts';

afterEach(() => vi.restoreAllMocks());

describe('client attachment size validation', () => {
  it('rejects a file over 3 MB before FileReader performs Base64 conversion', async () => {
    expect(MAX_ATTACHMENT_BYTES).toBe(3_000_000);
    const file = new File([new Uint8Array(MAX_ATTACHMENT_BYTES + 1)], 'large.txt', {
      type: 'text/plain',
    });
    const readAsDataURL = vi.spyOn(FileReader.prototype, 'readAsDataURL');

    await expect(filesToAttachments([file])).rejects.toThrow(
      'File too large. Kavora currently supports files up to 3MB.',
    );
    expect(readAsDataURL).not.toHaveBeenCalled();
  });

  it('rejects a combined selection over 3 MB before encoding any file', async () => {
    expect(MAX_TOTAL_ATTACHMENT_BYTES).toBe(3_000_000);
    const files = [
      new File([new Uint8Array(1_600_000)], 'one.txt', { type: 'text/plain' }),
      new File([new Uint8Array(1_600_000)], 'two.txt', { type: 'text/plain' }),
    ];
    const readAsDataURL = vi.spyOn(FileReader.prototype, 'readAsDataURL');

    await expect(uploadAttachments(files)).rejects.toThrow(
      'The combined attachment size must be 3MB or less.',
    );
    expect(readAsDataURL).not.toHaveBeenCalled();
  });
});
