import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComposerDock } from '@/components/chat/ComposerDock';

const props = { streaming: false, onStop: vi.fn(), extended: false, onExtendedChange: vi.fn() };
afterEach(cleanup);

describe('composer send continuity', () => {
  it('keeps a rejected draft and only clears an accepted message', () => {
    const onSend = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<ComposerDock {...props} onSend={onSend} />);
    const field = screen.getByRole('textbox', { name: 'Message Kavora' });
    fireEvent.change(field, { target: { value: 'Keep this draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(field).toHaveValue('Keep this draft');
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(field).toHaveValue('');
    expect(onSend).toHaveBeenCalledTimes(2);
  });

  it('does not submit again while streaming and keeps Stop reachable', () => {
    const onSend = vi.fn(() => true);
    const onStop = vi.fn();
    const { container } = render(<ComposerDock {...props} streaming onSend={onSend} onStop={onStop} initialDraft="Next question" />);
    fireEvent.submit(container.querySelector('form')!);
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Stop response' }));
    expect(onStop).toHaveBeenCalledOnce();
    expect(screen.getByRole('textbox', { name: 'Message Kavora' })).toHaveValue('Next question');
  });

  it('blocks the keyboard submission path for an unavailable model', () => {
    const onSend = vi.fn(() => true);
    render(<ComposerDock {...props} onSend={onSend} modelId="unavailable-test-model" initialDraft="Keep me" />);
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message Kavora' }), { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Message Kavora' })).toHaveValue('Keep me');
  });
});
