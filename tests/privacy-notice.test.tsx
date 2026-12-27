import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import PrivacyPage from '@/app/privacy/page';

describe('privacy notice', () => {
  it('discloses the anonymous Pollinations fallback and third-party processing', () => {
    render(<PrivacyPage />);
    expect(screen.getByText(/Pollinations \(gen\.pollinations\.ai\)/)).toBeTruthy();
    expect(screen.getByText(/that request is anonymous/i)).toBeTruthy();
    expect(screen.getByText(/third-party AI service/i)).toBeTruthy();
  });
});
