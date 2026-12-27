import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocationResult, LocationStatus } from '@/components/chat/LocationResult';
import { readLocationState, type LocationState } from '@/types/location';
import { persistableSnapshot } from '@/hooks/workspace-state';
import { createDefaultSnapshot } from '@/lib/workspace-storage';

const state: LocationState = { status: 'complete', places: [{ id: 'a', name: 'Start', address: 'Start, Lucknow', role: 'origin' }, { id: 'b', name: 'Finish', address: 'Finish, Lucknow', role: 'destination' }], route: { distanceMeters: 4900, durationSeconds: 540, mode: 'DRIVE', trafficAware: true } };
afterEach(() => vi.unstubAllEnvs());

describe('location presentation', () => {
  it('shows a named, live Maps activity rather than timed fake stages', () => {
    const { container, rerender } = render(<LocationStatus state={{ status: 'connecting' }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Connecting to Google Maps…');
    expect(container.querySelectorAll('[data-streaming-indicator="true"]')).toHaveLength(1);
    rerender(<LocationStatus state={{ status: 'routing' }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Checking your route…');
  });
  it('shows verified metrics, attribution and canonical directions without needing an embed key', () => {
    vi.stubEnv('NEXT_PUBLIC_GOOGLE_MAPS_EMBED_KEY', '');
    render(<LocationResult state={state} />);
    expect(screen.getByText('4.9 km')).toBeInTheDocument();
    expect(screen.getByText('About 9 min')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open directions/ })).toHaveAttribute('href', expect.stringContaining('origin_place_id=a'));
    expect(screen.queryByTitle('Route on Google Maps')).not.toBeInTheDocument();
  });
  it('uses only a separately configured public key for a Google-hosted map', () => {
    vi.stubEnv('NEXT_PUBLIC_GOOGLE_MAPS_EMBED_KEY', 'public-embed-fixture');
    render(<LocationResult state={state} />);
    expect(screen.getByTitle('Route on Google Maps')).toHaveAttribute('src', expect.stringContaining('https://www.google.com/maps/embed/v1/directions?'));
  });
  it('rejects unsafe IDs, nonfinite metrics, and routes without resolved endpoints', () => {
    expect(readLocationState({ ...state, places: [{ ...state.places![0], id: 'https://evil.test' }] })).toBeUndefined();
    expect(readLocationState({ ...state, route: { ...state.route, distanceMeters: Infinity } })).toBeUndefined();
    expect(readLocationState({ ...state, places: [] })).toBeUndefined();
  });
  it('does not persist Google Places payloads or route metrics', () => {
    const snapshot = createDefaultSnapshot();
    snapshot.conversations.example = [{ id: 'reply', role: 'assistant', content: 'See current result.', location: state }];
    const stored = persistableSnapshot(snapshot);
    expect(stored.conversations.example![0]!.location).toBeUndefined();
    expect(JSON.stringify(stored)).not.toContain('Start, Lucknow');
    expect(JSON.stringify(stored)).not.toContain('4900');
    expect(snapshot.conversations.example![0]!.location).toEqual(state);
  });
});
