import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ThinkingBlock, ToolTimeline } from '@/components/chat/ThinkingBlock';

describe('thinking and tool progress', () => {
  it('shows a collapsible thinking skeleton and supplied progress', () => {
    const { container } = render(<ThinkingBlock active thoughts={['Checking the request']} />);
    expect(screen.getByText('Thinking...')).toBeTruthy();
    const details = container.querySelector('details')!;
    expect(details.open).toBe(false);
    fireEvent.click(screen.getByText('Thinking...'));
    expect(details.open).toBe(true);
    expect(screen.getByText('Checking the request')).toBeTruthy();
    expect(container.querySelector('.kv-thinking-skeleton')).toBeTruthy();
  });

  it('shows real tool status, arguments, failure and interrupted runs', () => {
    const { rerender } = render(
      <ToolTimeline
        streaming
        steps={[
          { index: 0, name: 'github.repos.list', arguments: '{"owner":"me"}', status: 'running' },
          { index: 1, name: 'other', status: 'error' },
        ]}
      />,
    );
    expect(screen.getByText('Running')).toBeTruthy();
    expect(screen.getByText('Failed')).toBeTruthy();
    fireEvent.click(screen.getByText('github.repos.list'));
    expect(screen.getByText('{"owner":"me"}')).toBeTruthy();
    rerender(
      <ToolTimeline
        streaming={false}
        steps={[{ index: 0, name: 'github.repos.list', status: 'running' }]}
      />,
    );
    expect(screen.getByText('Interrupted')).toBeTruthy();
    rerender(
      <ToolTimeline
        streaming={false}
        steps={[{ index: 0, name: 'github.repos.list', status: 'complete' }]}
      />,
    );
    expect(screen.getByText('Done')).toBeTruthy();
  });
});
