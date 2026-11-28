import { createElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MemoizedMarkdown } from '../src/components/chat/MemoizedMarkdown';
import { isSafeImageUrl } from '../src/components/chat/VisualExplanationCard';

describe('visual markdown', () => {
  it('renders a captioned card and opens and closes the lightbox', () => {
    render(createElement(MemoizedMarkdown, { content: '![Jupiter — Gas Giant Planet](https://upload.wikimedia.org/wikipedia/commons/e/e2/Jupiter.jpg)' }));
    expect(screen.getByTestId('visual-explanation-card')).toBeInTheDocument();
    expect(screen.getByText('Jupiter — Gas Giant Planet')).toBeInTheDocument();
    fireEvent.load(screen.getByRole('img', { name: 'Jupiter — Gas Giant Planet' }));
    expect(screen.queryByTestId('visual-explanation-skeleton')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /expand image/i }));
    expect(screen.getByRole('dialog', { name: 'Jupiter — Gas Giant Planet' })).toHaveAttribute('aria-modal', 'true');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('blocks unsafe images and does not render raw HTML', () => {
    const { container } = render(createElement(MemoizedMarkdown, { content: '![bad](javascript:alert(1))\n\n<img src="https://example.com/raw.jpg" onerror="alert(1)">' }));
    expect(container.querySelector('img')).toBeNull();
    expect(isSafeImageUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeImageUrl('data:text/html,<script>')).toBe(false);
  });
  it('shows a fallback when an image fails', () => {
    render(createElement(MemoizedMarkdown, { content: '![Broken](https://example.com/broken.jpg)' }));
    fireEvent.error(screen.getByRole('img', { name: 'Broken' }));
    expect(screen.getByTestId('visual-explanation-fallback')).toHaveTextContent('Image unavailable: Broken');
  });
});
