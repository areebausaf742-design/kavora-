// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock('@/features/website-studio/ai', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/website-studio/ai')>(),
  requestStudioAi: requestMock,
}));
import { StudioWorkspace } from '@/features/website-studio/components/StudioWorkspace';

beforeEach(() => { localStorage.clear(); requestMock.mockReset(); });
const response = '```index.html\n<!doctype html><html><body><h1 data-studio-id="hero-title">Considered website</h1></body></html>\n```';
async function openStudio() {
  render(<StudioWorkspace nonce="test-nonce" />);
  await waitFor(() => expect(screen.queryByText('Opening Website Studio…')).not.toBeInTheDocument());
}
function send() {
  fireEvent.change(screen.getByRole('textbox', { name: 'What would you like to build?' }), { target: { value: 'Refine this website' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}
function preview() { return screen.getByTitle('North & Form isolated website preview').getAttribute('srcdoc'); }

describe('Studio assistant review workflow', () => {
  it('keeps pending work across Files, requires Apply, and preserves discard and undo', async () => {
    let resolveRequest!: (value: string) => void;
    requestMock.mockImplementationOnce(() => new Promise<string>((resolve) => { resolveRequest = resolve; }));
    await openStudio();
    const original = preview();
    send();
    await waitFor(() => expect(requestMock).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('tab', { name: 'Files' }));
    expect(requestMock.mock.calls[0][0].signal.aborted).toBe(false);
    fireEvent.click(screen.getByRole('tab', { name: 'Assistant' }));
    expect(within(document.querySelector('.studio-assistant-messages') as HTMLElement).getByText('Refine this website')).toBeInTheDocument();
    await act(async () => { resolveRequest(response); });
    const review = await screen.findByRole('dialog', { name: 'Review AI changes' });
    expect(preview()).toBe(original);
    fireEvent.click(within(review).getByRole('button', { name: 'Discard' }));
    expect(preview()).toBe(original);
    requestMock.mockResolvedValueOnce(response);
    send();
    const nextReview = await screen.findByRole('dialog', { name: 'Review AI changes' });
    fireEvent.click(within(nextReview).getByRole('button', { name: 'Apply changes' }));
    await waitFor(() => expect(preview()).toContain('Considered website'));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(preview()).toBe(original));
  });

  it('rejects a proposal if the project changed while the request was pending', async () => {
    let resolveRequest!: (value: string) => void;
    requestMock.mockImplementationOnce(() => new Promise<string>((resolve) => { resolveRequest = resolve; }));
    await openStudio();
    send();
    await waitFor(() => expect(requestMock).toHaveBeenCalledTimes(1));
    const modes = within(document.querySelector('.studio-mode-switch') as HTMLElement);
    fireEvent.click(modes.getByRole('button', { name: 'Code' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Code for index.html' }), { target: { value: '<h1>Manual edit</h1>' } });
    await act(async () => { resolveRequest(response); });
    expect(await screen.findByRole('alert')).toHaveTextContent('project changed while AI was working');
    expect(screen.queryByRole('dialog', { name: 'Review AI changes' })).not.toBeInTheDocument();
    expect((screen.getByRole('textbox', { name: 'Code for index.html' }) as HTMLTextAreaElement).value).toContain('Manual edit');
  });
});
